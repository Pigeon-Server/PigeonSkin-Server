import { type Bindings } from './../core/env.ts';
import { importPKCS8, SignJWT } from 'jose';
import { chunkBind, jsonArrayPairRows, leastOf, randomId32, supportsReturning, textCast } from '@pigeon-skin/db';
import { readSettingsSnapshot } from '../core/settings-snapshot.ts';
import { backgroundAllowed, noteD1Failure } from '../core/usage-budget.ts';

type Env = { DB: Bindings['DB']; APP_URL?: string; SEARCH_SUBMISSIONS?: Pick<NonNullable<Bindings['SEARCH_SUBMISSIONS']>, 'sendBatch'> };
export const searchEngines = ['google', 'bing', 'baidu'] as const;
export type SearchEngine = typeof searchEngines[number];
type Engine = SearchEngine;
export type SearchQueueMessage = { engine: Engine };
type Job = { engine: Engine; texture_id: number; revision: string; attempts: number };
const BATCH_SIZE = 100;

export async function searchConfiguration(env: Env) {
  const values = Object.fromEntries(Object.entries(await readSettingsSnapshot(env)).filter(([key]) => key.startsWith('search_') || key === 'site_url'));
  let root = '';
  try {
    const url = new URL(values.site_url || env.APP_URL || '');
    if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) root = url.origin;
  } catch { root = ''; }
  return { values, root };
}

function enabled(values: Record<string, string>, engine: Engine): boolean {
  return values[`search_${engine}_enabled`] === 'true';
}

async function upsert(env: Env, engine: Engine, id: number) {
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO search_submissions (engine, texture_id, revision, next_at, updated_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(engine, texture_id) DO UPDATE SET
    revision = excluded.revision, status = 'pending', attempts = 0, next_at = excluded.next_at,
    http_status = NULL, error = NULL, updated_at = excluded.updated_at`)
    .bind(engine, id, crypto.randomUUID(), now, now).run();
}

export async function queueTextureSubmission(env: Env, id: number): Promise<void> {
  try {
    const { values } = await searchConfiguration(env);
    const texture = await env.DB.prepare("SELECT id FROM textures WHERE id = ? AND visibility = 'public'").bind(id).first();
    if (!texture) await env.DB.prepare("DELETE FROM search_submissions WHERE texture_id = ?").bind(id).run();
    for (const engine of searchEngines) {
      if (!enabled(values, engine)) continue;
      if (engine === 'google') await upsert(env, engine, 0);
      else if (texture) await upsert(env, engine, id);
    }
  } catch {
    console.error('search submission queue failed');
  }
}

/**
 * 批量版的搜索引擎队列维护，语义与逐条 queueTextureSubmission 等价：
 * 仍公开的 id 重新入队，"不再公开或已消失"的 id 清掉待提交行。
 *
 * 入队也按多行 upsert 合并：逐条 upsert 会按「条数 × 启用引擎数」乘出子请求，
 * 批量治理（一次整页）正好卡在这个乘数上。每行 5 个绑定参数，一片 16 行 = 80。
 */
export async function queueTextureSubmissions(env: Env, ids: readonly number[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  try {
    const { values } = await searchConfiguration(env);
    const publicIds: number[] = [];
    const staleIds: number[] = [];
    for (const part of chunkBind(unique)) {
      const placeholders = part.map(() => '?').join(',');
      const { results } = await env.DB.prepare(
        `SELECT id FROM textures WHERE visibility = 'public' AND id IN (${placeholders})`,
      ).bind(...part).all<{ id: number }>();
      const found = new Set((results ?? []).map(row => row.id));
      for (const id of part) (found.has(id) ? publicIds : staleIds).push(id);
    }
    for (const part of chunkBind(staleIds)) {
      const placeholders = part.map(() => '?').join(',');
      await env.DB.prepare(`DELETE FROM search_submissions WHERE texture_id IN (${placeholders})`)
        .bind(...part).run();
    }
    for (const engine of searchEngines) {
      if (!enabled(values, engine)) continue;
      if (engine === 'google') { await upsert(env, engine, 0); continue; }
      const now = Date.now();
      for (const part of chunkBind(publicIds, 16)) {
        const placeholders = part.map(() => '(?, ?, ?, ?, ?)').join(',');
        const binds = part.flatMap(id => [engine, id, crypto.randomUUID(), now, now]);
        await env.DB.prepare(`INSERT INTO search_submissions (engine, texture_id, revision, next_at, updated_at)
          VALUES ${placeholders} ON CONFLICT(engine, texture_id) DO UPDATE SET
          revision = excluded.revision, status = 'pending', attempts = 0, next_at = excluded.next_at,
          http_status = NULL, error = NULL, updated_at = excluded.updated_at`).bind(...binds).run();
      }
    }
  } catch {
    console.error('search submission queue failed');
  }
}

export async function queuePublicSubmissions(env: Env, onlyEngine?: SearchEngine): Promise<number> {
  const { root, values } = await searchConfiguration(env);
  if (!root) return 0;
  let count = 0;
  for (const engine of onlyEngine ? [onlyEngine] : searchEngines) {
    if (!enabled(values, engine)) continue;
    const now = Date.now();
    const insert = 'INSERT OR IGNORE INTO search_submissions (engine, texture_id, revision, next_at, updated_at)';
    const result = engine === 'google'
      ? await env.DB.prepare(`${insert} VALUES ('google', 0, ?, ?, ?)`).bind(crypto.randomUUID(), now, now).run()
      : await env.DB.prepare(`${insert}
          SELECT ?, id, ${randomId32()}, ?, ? FROM textures WHERE visibility = 'public'`)
        .bind(engine, now, now).run();
    count += result.meta.changes ?? 0;
  }
  return count;
}

async function post(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: controller.signal });
    const body = await response.text();
    return new Response([204, 205, 304].includes(response.status) ? null : body, { status: response.status, headers: response.headers });
  }
  finally { clearTimeout(timer); }
}

async function submitGoogle(values: Record<string, string>, root: string): Promise<Response> {
  const account = JSON.parse(values.search_google_credentials || '{}') as { client_email: string; private_key: string };
  const key = await importPKCS8(account.private_key, 'RS256');
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/webmasters' })
    .setProtectedHeader({ alg: 'RS256' }).setIssuer(account.client_email)
    .setAudience('https://oauth2.googleapis.com/token').setIssuedAt().setExpirationTime('5m').sign(key);
  const tokenResponse = await post('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!tokenResponse.ok) return tokenResponse;
  const token = await tokenResponse.json<{ access_token?: string }>();
  if (!token.access_token) throw new Error('invalid_token');
  const property = values.search_google_property || `${root}/`;
  return post(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/sitemaps/${encodeURIComponent(`${root}/sitemap.xml`)}`, {
    method: 'PUT', headers: { authorization: `Bearer ${token.access_token}` },
  });
}

export async function dispatchSearchSubmissions(env: Env, engines: readonly SearchEngine[] = searchEngines): Promise<void> {
  if (!env.SEARCH_SUBMISSIONS) return;
  const { values, root } = await searchConfiguration(env);
  if (!root) return;
  const messages: Array<{ body: SearchQueueMessage }> = [];
  for (const engine of engines) {
    if (!enabled(values, engine)) continue;
    const pending = await env.DB.prepare("SELECT 1 FROM search_submissions WHERE engine = ? AND status = 'pending' AND next_at <= ? LIMIT 1").bind(engine, Date.now()).first();
    if (pending) messages.push({ body: { engine } });
  }
  if (messages.length) await env.SEARCH_SUBMISSIONS.sendBatch(messages);
}

export async function kickSearchSubmissions(env: Bindings, engines?: readonly SearchEngine[]): Promise<void> {
  if (!env.SEARCH_SUBMISSIONS) return;
  try {
    if (await backgroundAllowed(env)) await dispatchSearchSubmissions(env, engines);
  } catch (error) {
    await noteD1Failure(env, error);
    console.error('search submissions dispatch failed');
  }
}

function claimedPairs(jobs: readonly Job[]): string {
  return JSON.stringify(jobs.map(({ texture_id, revision }) => [String(texture_id), revision]));
}

export async function processSearchSubmissions(env: Env, onlyEngine?: Engine): Promise<SearchEngine[]> {
  const fullBatches: SearchEngine[] = [];
  const { values, root } = await searchConfiguration(env);
  if (!root) return fullBatches;
  for (const engine of searchEngines) {
    if (onlyEngine && engine !== onlyEngine) continue;
    if (!enabled(values, engine)) continue;
    const now = Date.now();
    const lease = now + 60_000;
    // MySQL 不支持 UPDATE ... RETURNING，使用唯一领取标记区分并发队列消费者。
    let claimed: Job[];
    if (supportsReturning()) {
      const rows = await env.DB.prepare(`UPDATE search_submissions SET next_at = ? WHERE engine = ?
        AND status = 'pending' AND next_at <= ? AND texture_id IN
        (SELECT texture_id FROM search_submissions WHERE engine = ? AND status = 'pending' AND next_at <= ? ORDER BY next_at, texture_id LIMIT ${BATCH_SIZE})
        RETURNING engine, texture_id, revision, attempts`).bind(lease, engine, now, engine, now).all<Job>();
      claimed = rows.results;
    } else {
      const rows = await env.DB.prepare(`SELECT engine, texture_id, revision, attempts FROM search_submissions WHERE engine = ?
        AND status = 'pending' AND next_at <= ? ORDER BY next_at, texture_id LIMIT ${BATCH_SIZE}`).bind(engine, now).all<Job>();
      claimed = [];
      if (rows.results.length) {
        const claim = crypto.randomUUID();
        const result = await env.DB.prepare(`UPDATE search_submissions SET next_at = ?, revision = ? WHERE engine = ?
          AND status = 'pending' AND next_at <= ?
          AND EXISTS (SELECT 1 FROM ${jsonArrayPairRows('?', '', '')} AS candidate
            WHERE candidate.value0 = ${textCast('search_submissions.texture_id')} AND candidate.value1 = search_submissions.revision)`)
          .bind(lease, claim, engine, now, claimedPairs(rows.results)).run();
        if (result.meta.changes) {
          const updated = await env.DB.prepare(`SELECT engine, texture_id, revision, attempts FROM search_submissions
            WHERE engine = ? AND next_at = ? AND revision = ?`).bind(engine, lease, claim).all<Job>();
          claimed = updated.results;
        }
      }
    }
    const jobs = claimed;
    if (!jobs.length) continue;
    if (jobs.length === BATCH_SIZE) fullBatches.push(engine);
    const current = await env.DB.prepare(`SELECT id FROM textures WHERE visibility = 'public' AND id IN (${jobs.map(() => '?').join(',')})`).bind(...jobs.map(job => job.texture_id)).all<{ id: number }>();
    const publicIds = new Set(current.results.map(row => row.id));
    const active = jobs.filter(job => engine === 'google' || publicIds.has(job.texture_id));
    const inactive = jobs.filter(job => !active.includes(job));
    if (inactive.length) await env.DB.prepare(`DELETE FROM search_submissions WHERE engine = ? AND next_at = ?
      AND EXISTS (SELECT 1 FROM ${jsonArrayPairRows('?', '', '')} AS claimed
        WHERE claimed.value0 = ${textCast('search_submissions.texture_id')} AND claimed.value1 = search_submissions.revision)`)
      .bind(engine, lease, claimedPairs(inactive)).run();
    if (!active.length) continue;
    let response: Response | undefined;
    let error: string | null = null;
    try {
      const urls = active.map(job => `${root}/skinlib/${job.texture_id}`);
      if (engine === 'google') response = await submitGoogle(values, root);
      if (engine === 'bing') {
        const key = values.search_bing_key || '';
        if (!/^[a-zA-Z0-9-]{8,128}$/.test(key)) throw new Error('missing_key');
        response = await post('https://www.bing.com/indexnow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ host: new URL(root).host, key, keyLocation: `${root}/${key}.txt`, urlList: urls }) });
      }
      if (engine === 'baidu') {
        const token = values.search_baidu_token;
        if (!token) throw new Error('missing_token');
        const endpoint = new URL('https://data.zz.baidu.com/urls');
        endpoint.searchParams.set('site', root);
        endpoint.searchParams.set('token', token);
        response = await post(endpoint.href, { method: 'POST', headers: { 'content-type': 'text/plain; charset=utf-8' }, body: urls.join('\n') });
        if (response.ok) {
          const result = await response.json<{ success?: number; error?: number; not_same_site?: unknown[]; not_valid?: unknown[] }>();
          if (result.error || result.success !== urls.length || result.not_same_site?.length || result.not_valid?.length) error = 'provider_rejected';
        }
      }
      if (!response?.ok) error = `http_${response?.status ?? 0}`;
    } catch { error = 'request_failed'; }
    await env.DB.prepare(`UPDATE search_submissions SET
      status = CASE WHEN ? IS NULL THEN 'submitted' WHEN attempts >= 4 THEN 'failed' ELSE 'pending' END,
      attempts = attempts + 1, next_at = ? + ${leastOf('3600000', '60000 * (1 << (attempts + 1))')},
      http_status = ?, error = ?, updated_at = ? WHERE engine = ? AND next_at = ?
      AND EXISTS (SELECT 1 FROM ${jsonArrayPairRows('?', '', '')} AS claimed
        WHERE claimed.value0 = ${textCast('search_submissions.texture_id')} AND claimed.value1 = search_submissions.revision)`)
      .bind(error, Date.now(), response?.status ?? null, error, Date.now(), engine, lease, claimedPairs(active)).run();
  }
  return fullBatches;
}

export async function searchSubmissionStatus(env: Env) {
  const { root, values } = await searchConfiguration(env);
  const counts = await env.DB.prepare('SELECT engine, status, count(*) AS count FROM search_submissions GROUP BY engine, status').all<{ engine: string; status: string; count: number }>();
  const recent = await env.DB.prepare('SELECT engine, texture_id AS textureId, status, attempts, http_status AS httpStatus, error, updated_at AS updatedAt FROM search_submissions ORDER BY updated_at DESC LIMIT 30').all();
  const blockedReason = !root ? 'invalid_site_url' : !env.SEARCH_SUBMISSIONS ? 'queue_unavailable' : null;
  return { root, queueConfigured: !!env.SEARCH_SUBMISSIONS, blockedReason, sitemapUrl: root ? `${root}/sitemap.xml` : '', enabled: Object.fromEntries(searchEngines.map(engine => [engine, enabled(values, engine)])), counts: counts.results, recent: recent.results };
}

/** 管理员重试：把指定引擎的失败记录重置回 pending 并立即到期。 */
export async function resetSearchSubmissions(env: Env, engine: Engine): Promise<number> {
  const now = Date.now();
  const result = await env.DB.prepare(
    `UPDATE search_submissions SET status = 'pending', next_at = ?, attempts = 0, updated_at = ?
     WHERE engine = ? AND status = 'failed'
       AND ((engine = 'google' AND texture_id = 0) OR texture_id IN (SELECT id FROM textures WHERE visibility = 'public'))`,
  ).bind(now, now, engine).run();
  return result.meta.changes ?? 0;
}
