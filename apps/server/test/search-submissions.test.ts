import { type Bindings } from './../src/core/env.ts';
import { invalidateSettingsCache } from './../src/core/settings-reader.ts';
import { env, SELF, fetchMock, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { generateKeyPair, exportPKCS8 } from 'jose';
import { runMigrations, makeAdmin } from './setup.ts';

import { queueTextureSubmission, queueTextureSubmissions, queuePublicSubmissions, processSearchSubmissions, dispatchSearchSubmissions, resetSearchSubmissions, searchSubmissionStatus, type SearchQueueMessage } from '../src/services/search-submissions.ts';
import { writeMany } from '../src/services/settings.ts';
import { makePng } from '../../../packages/minecraft/test/png-builder.ts';
import { createApp } from '../src/app.ts';

import worker from '../src/index.ts';

const root = 'https://skin.example.com';
const searchEnv = { DB: env.DB, APP_URL: root };
const indexKey = 'indexnow-test-key-1234';
beforeAll(runMigrations);
beforeEach(async () => {
  await env.DB.prepare('DELETE FROM search_submissions').run();
  await env.DB.prepare("DELETE FROM settings WHERE key LIKE 'search_%' OR key = 'site_url'").run();
  await configure({ site_url: root });
  invalidateSettingsCache();
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => { fetchMock.assertNoPendingInterceptors(); fetchMock.deactivate(); });

async function configure(values: Record<string, string>) {
  await env.DB.batch(Object.entries(values).map(([key, value]) => env.DB.prepare("INSERT INTO settings (key, locale, value, updated_at) VALUES (?, '', ?, ?) ON CONFLICT(key, locale) DO UPDATE SET value = excluded.value").bind(key, value, Date.now())));
  invalidateSettingsCache();
}
async function texture(visibility = 'public') {
  const now = Date.now();
  const result = await env.DB.prepare("INSERT INTO textures (hash, kind, model, name, size_bytes, visibility, width, height, created_at, updated_at) VALUES (?, 'skin', 'default', 'Skin', 100, ?, 64, 64, ?, ?)").bind(crypto.randomUUID(), visibility, now, now).run();
  return Number(result.meta.last_row_id);
}
async function adminCookie(role = 'super_admin') {
  const email = `${crypto.randomUUID()}@example.com`;
  const password = 'search-test-password-9';
  const response = await SELF.fetch('https://x/api/v1/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, playerName: `Search${crypto.randomUUID().replaceAll('-', '').slice(0, 9)}` }) });
  expect(response.status).toBe(201);
  const { id } = await response.json<{ id: number }>();
  await makeAdmin(id);
  if (role !== 'super_admin') await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(role, id).run();
  const login = await SELF.fetch('https://x/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: email, password }) });
  return (await login.json<{ accessToken: string }>()).accessToken;
}

describe('search submissions', () => {
  it('deduplicates jobs, excludes private textures, and validates current visibility before sending', async () => {
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    const id = await texture();
    const privateId = await texture('private');
    await queueTextureSubmission(searchEnv, id);
    await queueTextureSubmission(searchEnv, id);
    await queueTextureSubmission(searchEnv, privateId);
    expect((await searchSubmissionStatus(searchEnv)).recent).toHaveLength(1);
    await env.DB.prepare("UPDATE textures SET visibility = 'private' WHERE id = ?").bind(id).run();
    await processSearchSubmissions(searchEnv);
    expect((await searchSubmissionStatus(searchEnv)).recent).toHaveLength(0);
  });

  it('queues a batch larger than the upsert chunk in one pass', async () => {
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    // 17 条公开 id：跨过 chunkBind(publicIds, 16) 的边界，同时覆盖
    // 多行 upsert 的占位符/binds 拼接（16 + 1 两片）
    const ids: number[] = [];
    for (let i = 0; i < 17; i++) ids.push(await texture());
    await queueTextureSubmissions(searchEnv, ids);

    const recent = (await searchSubmissionStatus(searchEnv)).recent;
    expect(recent).toHaveLength(17);
    expect(new Set(recent.map(row => row.textureId))).toEqual(new Set(ids));
    expect(recent.every(row => row.status === 'pending' && row.attempts === 0)).toBe(true);
  });

  it('reconciles the queue for a batch of ids that are public, private or gone', async () => {
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    const id = await texture();
    await queueTextureSubmissions(searchEnv, [id]);
    expect((await searchSubmissionStatus(searchEnv)).recent.map(row => row.textureId)).toEqual([id]);

    // 一批里混有"不再公开"与"已删除"的 id：它们的待提交行要被清掉，
    // 仍公开的那些重新入队
    const gone = await texture();
    const stillPrivate = await texture('private');
    await env.DB.prepare('DELETE FROM textures WHERE id = ?').bind(gone).run();
    await queueTextureSubmissions(searchEnv, [id, gone, stillPrivate]);
    expect((await searchSubmissionStatus(searchEnv)).recent.map(row => row.textureId)).toEqual([id]);

    await env.DB.prepare('DELETE FROM textures WHERE id = ?').bind(id).run();
    await queueTextureSubmissions(searchEnv, [id]);
    expect((await searchSubmissionStatus(searchEnv)).recent).toHaveLength(0);
  });

  it('submits public detail URLs with IndexNow and serves the matching key file', async () => {
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    const id = await texture();
    await texture('private');
    expect(await queuePublicSubmissions(searchEnv)).toBe(1);
    fetchMock.get('https://www.bing.com').intercept({ path: '/indexnow', method: 'POST', body: JSON.stringify({ host: 'skin.example.com', key: indexKey, keyLocation: `${root}/${indexKey}.txt`, urlList: [`${root}/skinlib/${id}`] }) }).reply(202, '');
    await processSearchSubmissions(searchEnv);
    expect((await searchSubmissionStatus(searchEnv)).recent[0]).toMatchObject({ status: 'submitted', httpStatus: 202 });
    const key = await SELF.fetch(`https://x/${indexKey}.txt`);
    expect(await key.text()).toBe(indexKey);
    expect(key.headers.get('cache-control')).toBe('no-store');
  });

  it('checks Baidu response counts and retries failures without exposing tokens', async () => {
    await configure({ search_baidu_enabled: 'true', search_baidu_token: 'baidu-test-token' });
    const id = await texture();
    await queueTextureSubmission(searchEnv, id);
    fetchMock.get('https://data.zz.baidu.com').intercept({ path: '/urls?site=https%3A%2F%2Fskin.example.com&token=baidu-test-token', method: 'POST', body: `${root}/skinlib/${id}` }).reply(200, { success: 0, remain: 0 });
    await processSearchSubmissions(searchEnv);
    let state = await searchSubmissionStatus(searchEnv);
    expect(state.recent[0]).toMatchObject({ status: 'pending', attempts: 1, error: 'provider_rejected' });
    expect(JSON.stringify(state)).not.toContain('baidu-test-token');
    await env.DB.prepare("UPDATE search_submissions SET next_at = 0, attempts = 4").run();
    fetchMock.get('https://data.zz.baidu.com').intercept({ path: /\/urls\?/, method: 'POST' }).reply(429, '');
    await processSearchSubmissions(searchEnv);
    state = await searchSubmissionStatus(searchEnv);
    expect(state.recent[0]).toMatchObject({ status: 'failed', attempts: 5, httpStatus: 429 });
    expect(await queuePublicSubmissions(searchEnv)).toBe(0);
    expect(await resetSearchSubmissions(searchEnv, 'baidu')).toBe(1);
    fetchMock.get('https://data.zz.baidu.com').intercept({ path: /\/urls\?/, method: 'POST' }).reply(200, { success: 1, remain: 100 });
    await processSearchSubmissions(searchEnv);
    expect((await searchSubmissionStatus(searchEnv)).recent[0]).toMatchObject({ status: 'submitted', attempts: 1, error: null });
  });

  it('submits Google Sitemaps through OAuth instead of using the Indexing API', async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    const account = { type: 'service_account', client_email: 'search@example.iam.gserviceaccount.com', private_key: await exportPKCS8(pair.privateKey) };
    await configure({ search_google_enabled: 'true', search_google_credentials: JSON.stringify(account), search_google_property: 'sc-domain:example.com' });
    await queueTextureSubmission(searchEnv, await texture());
    await queueTextureSubmission(searchEnv, await texture());
    expect((await searchSubmissionStatus(searchEnv)).recent).toHaveLength(1);
    fetchMock.get('https://oauth2.googleapis.com').intercept({ path: '/token', method: 'POST' }).reply(200, { access_token: 'test-access-token' });
    fetchMock.get('https://www.googleapis.com').intercept({ path: `/webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps/${encodeURIComponent(`${root}/sitemap.xml`)}`, method: 'PUT', headers: { authorization: 'Bearer test-access-token' } }).reply(204, '');
    await processSearchSubmissions(searchEnv);
    expect((await searchSubmissionStatus(searchEnv)).recent[0]).toMatchObject({ engine: 'google', textureId: 0, status: 'submitted' });
  });

  it('does not submit disabled engines or localhost sites', async () => {
    await queueTextureSubmission(searchEnv, await texture());
    expect(await queuePublicSubmissions(searchEnv)).toBe(0);
    await configure({ site_url: 'http://localhost:5175', search_bing_enabled: 'true', search_bing_key: indexKey });
    expect(await queuePublicSubmissions(searchEnv)).toBe(0);
    await processSearchSubmissions(searchEnv);
    expect(await searchSubmissionStatus(searchEnv)).toMatchObject({ blockedReason: 'invalid_site_url', recent: [] });
  });

  it('claims a queued URL only once when processors overlap', async () => {
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    await queueTextureSubmission(searchEnv, await texture());
    fetchMock.get('https://www.bing.com').intercept({ path: '/indexnow', method: 'POST' }).reply(200, '');
    await Promise.all([processSearchSubmissions(searchEnv), processSearchSubmissions(searchEnv)]);
    expect((await searchSubmissionStatus(searchEnv)).recent[0]).toMatchObject({ status: 'submitted', attempts: 1 });
  });

  it('accepts a super-admin bulk request without calling external APIs', async () => {
    const cookie = await adminCookie();
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    const id = await texture();
    await texture('private');
    const sendBatch = vi.fn();
    const ctx = createExecutionContext();
    const response = await createApp().fetch(new Request('https://x/api/v1/admin/search-submissions', { method: 'POST', headers: { authorization: `Bearer ${cookie}`, 'sec-fetch-site': 'same-origin' } }), { ...env, SEARCH_SUBMISSIONS: { sendBatch } } as unknown as Bindings, ctx);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ queued: 1 });
    await waitOnExecutionContext(ctx);
    expect(sendBatch.mock.calls).toEqual([[[{ body: { engine: 'bing' } }]]]);
    expect((await searchSubmissionStatus(searchEnv)).recent).toEqual([expect.objectContaining({ textureId: id, status: 'pending', attempts: 0 })]);
    expect(await env.DB.prepare("SELECT action FROM audit_log WHERE action = 'admin.search.submit'").first()).toBeTruthy();
  });

  it('seeds only the newly enabled engine after saving settings and preserves existing jobs on submit-all', async () => {
    const token = await adminCookie();
    await configure({ search_baidu_enabled: 'true', search_baidu_token: 'baidu-test-token' });
    const first = await texture();
    const second = await texture();
    const third = await texture();
    await texture('private');
    const submitted = await texture();
    const next = Date.now() + 86_400_000;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO search_submissions (engine, texture_id, revision, status, attempts, next_at, updated_at) VALUES ('bing', ?, 'keep', 'submitted', 1, 0, 0)").bind(submitted),
      env.DB.prepare("INSERT INTO search_submissions (engine, texture_id, revision, status, attempts, next_at, updated_at) VALUES ('baidu', ?, 'fail', 'failed', 5, 0, 0)").bind(first),
      env.DB.prepare("INSERT INTO search_submissions (engine, texture_id, revision, status, attempts, next_at, updated_at) VALUES ('baidu', ?, 'backoff', 'pending', 2, ?, 0)").bind(second, next),
    ]);
    const sendBatch = vi.fn();
    const app = createApp();
    const bound = { ...env, SEARCH_SUBMISSIONS: { sendBatch } } as unknown as Bindings;
    const request = async (path: string, method: string, settings?: {key: string; value: string}[]) => {
      const ctx = createExecutionContext();
      const res = await app.fetch(new Request(`https://x/api/v1/admin/${path}`, {
        method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
        ...(settings ? { body: JSON.stringify({ settings }) } : {}),
      }), bound, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    };
    const settings = [{ key: 'search_bing_key', value: indexKey }, { key: 'search_bing_enabled', value: 'true' }];
    const saved = await request('settings', 'PATCH', settings);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, searchBackfill: [{ engine: 'bing', queued: 3 }] });
    expect(sendBatch.mock.calls).toEqual([[[{ body: { engine: 'bing' } }]]]);
    const savedAgain = await request('settings', 'PATCH', settings);
    expect(await savedAgain.json()).not.toHaveProperty('searchBackfill');
    expect(sendBatch).toHaveBeenCalledTimes(1);

    expect(await (await request('search-submissions', 'POST')).json()).toEqual({ queued: 2 });
    expect(await (await request('search-submissions', 'POST')).json()).toEqual({ queued: 0 });
    const rows = (await env.DB.prepare('SELECT engine, texture_id, status, revision, attempts, next_at FROM search_submissions').all()).results;
    expect(rows).toHaveLength(8);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ engine: 'bing', texture_id: submitted, status: 'submitted', revision: 'keep' }),
      expect.objectContaining({ engine: 'baidu', texture_id: first, status: 'failed', revision: 'fail', attempts: 5 }),
      expect.objectContaining({ engine: 'baidu', texture_id: second, status: 'pending', revision: 'backoff', attempts: 2, next_at: next }),
      expect.objectContaining({ engine: 'baidu', texture_id: third, status: 'pending', attempts: 0 }),
    ]));
    sendBatch.mockClear();
    expect(await (await request('search-submissions/baidu/retry', 'POST')).json()).toEqual({ ok: true, reset: 1 });
    expect(sendBatch.mock.calls).toEqual([[[{ body: { engine: 'baidu' } }]]]);
    await configure({ search_baidu_enabled: 'false' });
    await env.DB.prepare("UPDATE search_submissions SET status = 'failed' WHERE engine = 'baidu' AND texture_id = ?").bind(first).run();
    expect((await request('search-submissions/baidu/retry', 'POST')).status).toBe(422);
    expect(await env.DB.prepare("SELECT status FROM search_submissions WHERE engine = 'baidu' AND texture_id = ?").bind(first).first('status')).toBe('failed');
  });

  it('continues a full provider batch without the next cron and ignores retry backoff', async () => {
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    const ids = await Promise.all(Array.from({ length: 102 }, () => texture()));
    expect(await queuePublicSubmissions(searchEnv, 'bing')).toBe(102);
    await env.DB.prepare("UPDATE search_submissions SET next_at = ? WHERE texture_id = ?").bind(Date.now() + 86_400_000, ids[101]).run();
    const sendBatch = vi.fn();
    const { WORKLOADS: unused, ...bindings } = env as Bindings;
    void unused;
    const bound = { ...bindings, SEARCH_SUBMISSIONS: { sendBatch } } as unknown as Bindings;
    const ack = vi.fn(), retry = vi.fn();
    const message = { messages: [{ body: { engine: 'bing' }, ack, retry }] } as unknown as MessageBatch<SearchQueueMessage>;
    const origin = fetchMock.get('https://www.bing.com');
    origin.intercept({ path: '/indexnow', method: 'POST' }).reply(200, '');
    await worker.queue(message, bound);
    expect(sendBatch.mock.calls).toEqual([[[{ body: { engine: 'bing' } }]]]);
    origin.intercept({ path: '/indexnow', method: 'POST' }).reply(200, '');
    await worker.queue(message, bound);
    expect(sendBatch).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledTimes(2);
    expect((await searchSubmissionStatus(searchEnv)).counts).toEqual([
      { engine: 'bing', status: 'pending', count: 1 },
      { engine: 'bing', status: 'submitted', count: 101 },
    ]);
  });

  it('creates only missing Bing records, keeps list and summary separate, and retries only failed public records', async () => {
    const token = await adminCookie();
    const admin = await adminCookie('admin');
    await configure({ search_google_enabled: 'true', search_bing_enabled: 'true', search_baidu_enabled: 'true' });
    const urls = 'https://x/api/v1/admin/search-submissions';
    const headers = { authorization: `Bearer ${token}`, 'sec-fetch-site': 'same-origin' };
    const from = (suffix: string, method = 'GET') => SELF.fetch(urls + suffix, { method, headers });
    expect((await SELF.fetch(urls + '/summary')).status).toBe(401);
    expect((await SELF.fetch(urls + '?engine=bing', { method: 'POST', headers: { ...headers, authorization: `Bearer ${admin}` } })).status).toBe(403);
    expect((await from('?engine=unknown', 'POST')).status).toBe(422);
    expect(await (await from('/bing/retry', 'POST')).json()).toEqual({ ok: true, reset: 0 });
    const eligible = await texture();
    const submitted = await texture();
    const privateId = await texture('private');
    const now = Date.now();
    await env.DB.prepare("INSERT INTO search_submissions (engine, texture_id, status, revision, next_at, updated_at) VALUES ('bing', ?, 'submitted', 'keep', ?, ?)").bind(submitted, now, now).run();

    const response = await from('?engine=bing', 'POST');
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ queued: 1 });
    expect(await (await from('?engine=bing', 'POST')).json()).toEqual({ queued: 0 });
    expect(await (await from('/bing/retry', 'POST')).json()).toEqual({ ok: true, reset: 0 });

    const records = await (await from('?page=1')).json<{ total: number; items: unknown[] }>();
    expect(records).toMatchObject({
      total: 2,
      items: expect.arrayContaining([
        expect.objectContaining({ engine: 'bing', textureId: eligible, status: 'pending' }),
        expect.objectContaining({ engine: 'bing', textureId: submitted, status: 'submitted', revision: 'keep' }),
      ]),
    });
    const summary = await (await from('/summary')).json();
    expect(summary).toMatchObject({ root, enabled: { google: true, bing: true, baidu: true }, counts: expect.arrayContaining([{ engine: 'bing', status: 'submitted', count: 1 }]) });
    expect(summary).not.toHaveProperty('items');

    await env.DB.batch([
      env.DB.prepare("UPDATE search_submissions SET status = 'failed', error = 'http_429', attempts = 5 WHERE engine = 'bing' AND texture_id = ?").bind(eligible),
      env.DB.prepare("INSERT INTO search_submissions (engine, texture_id, status, revision, next_at, updated_at) VALUES ('bing', ?, 'failed', 'private', ?, ?)").bind(privateId, now, now),
    ]);
    expect(await (await from('?page=1')).json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ textureId: eligible, error: 'http_429' })]) });
    expect(await (await from('/bing/retry', 'POST')).json()).toEqual({ ok: true, reset: 1 });
    expect(await env.DB.prepare("SELECT status FROM search_submissions WHERE engine = 'bing' AND texture_id = ?").bind(privateId).first('status')).toBe('failed');
  });

  it('dispatches engine-level queue messages and submits only from the queue consumer', async () => {
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    await queueTextureSubmission(searchEnv, await texture());
    const sendBatch = vi.fn(async () => ({ metadata: { metrics: { backlogCount: 1, backlogBytes: 32 } } }));
    await dispatchSearchSubmissions({ ...searchEnv, SEARCH_SUBMISSIONS: { sendBatch } });
    expect(sendBatch).toHaveBeenCalledOnce();
    expect(sendBatch).toHaveBeenCalledWith([{ body: { engine: 'bing' } }]);
    expect((await searchSubmissionStatus(searchEnv)).recent[0]).toMatchObject({ status: 'pending', attempts: 0 });
    fetchMock.get('https://www.bing.com').intercept({ path: '/indexnow', method: 'POST' }).reply(200, '');
    const ack = vi.fn();
    const retry = vi.fn();
    await worker.queue({ messages: [{ body: { engine: 'bing' }, ack, retry }] } as unknown as MessageBatch<SearchQueueMessage>, env as Bindings);
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    expect((await searchSubmissionStatus(searchEnv)).recent[0]).toMatchObject({ status: 'submitted' });
  });

  it('validates credentials, masks admin secrets, and restricts bulk submission to super admins', async () => {
    await expect(writeMany(env, [{ key: 'search_bing_enabled', value: 'true' }], { isSuperAdmin: true })).rejects.toThrow();
    await expect(writeMany(env, [{ key: 'search_bing_key', value: '../invalid' }], { isSuperAdmin: true })).rejects.toThrow();
    await expect(writeMany(env, [{ key: 'search_google_credentials', value: '{}' }], { isSuperAdmin: true })).rejects.toThrow();
    await writeMany(env, [{ key: 'search_bing_key', value: indexKey }], { isSuperAdmin: true });
    const cookie = await adminCookie();
    const settings = await (await SELF.fetch('https://x/api/v1/admin/settings', { headers: { authorization: `Bearer ${cookie}` } })).json<{ values: Record<string, string> }>();
    expect(settings.values.search_bing_key).toBe('********');
    expect(await (await SELF.fetch('https://x/api/v1/settings/public')).text()).not.toContain(indexKey);
    const normalAdmin = await adminCookie('admin');
    const response = await SELF.fetch('https://x/api/v1/admin/search-submissions', { method: 'POST', headers: { authorization: `Bearer ${normalAdmin}`, 'sec-fetch-site': 'same-origin' } });
    expect(response.status).toBe(403);
    expect((await SELF.fetch('https://x/api/v1/admin/search-submissions')).status).toBe(401);
  });

  it('queues jobs from the actual upload and visibility-change routes', async () => {
    const cookie = await adminCookie();
    await configure({ search_bing_enabled: 'true', search_bing_key: indexKey });
    const form = new FormData();
    form.set('file', new Blob([makePng({ width: 64, height: 64 })]), 'skin.png');
    form.set('name', 'SearchSkin');
    form.set('kind', 'skin');
    form.set('model', 'default');
    form.set('visibility', 'private');
    const upload = await SELF.fetch('https://x/api/v1/textures', { method: 'POST', headers: { authorization: `Bearer ${cookie}`, 'sec-fetch-site': 'same-origin' }, body: form });
    expect(upload.status).toBe(201);
    const { id } = await upload.json<{ id: number }>();
    expect((await searchSubmissionStatus(searchEnv)).recent).toHaveLength(0);
    const changed = await SELF.fetch(`https://x/api/v1/textures/${id}`, { method: 'PATCH', headers: { authorization: `Bearer ${cookie}`, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ visibility: 'public' }) });
    expect(changed.status).toBe(200);
    expect((await searchSubmissionStatus(searchEnv)).recent[0]).toMatchObject({ textureId: id, engine: 'bing', status: 'pending' });
  });
});
