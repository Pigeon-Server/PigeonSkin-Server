import { currentAdmin, currentUser, fail, paginate, readPagination } from '../../core/framework.ts';
import { getSetting } from '../../core/settings-reader.ts';
import { type AppEnv } from '../../core/user.ts';
import { Hono } from 'hono';

import { appendFragment, readSearch } from '../../search/index.ts';
import { kickSearchSubmissions, searchConfiguration, searchEngines, searchSubmissionStatus, queuePublicSubmissions, type SearchEngine } from '../../services/search-submissions.ts';
import { createSkinConfigs } from '@pigeon-skin/shared/skin-config';
import { readPublic } from '../../services/settings.ts';

import { configurationValues } from '../../services/configuration.ts';
import { inspectSigningKey } from '../../services/ygg-key.ts';
import { audit } from '../../services/audit.ts';
import { officialResourceStatus, syncOfficialResources } from '../../services/official-updates.ts';
import { startTextureSanitize, textureSanitizeStatus } from '../../services/texture-sanitize.ts';
import { normalizeLocale } from './../../core/i18n.ts';

export const integrationRoutes = new Hono<AppEnv>();
integrationRoutes.get('/admin/official-resources', async c => {
  currentAdmin(c);
  return c.json(await officialResourceStatus(c.env));
});
integrationRoutes.post('/admin/official-resources/sync', async c => {
  currentAdmin(c);
  return c.json(await syncOfficialResources(c.env, true), 202);
});

/** 存量材质净化进度（规范 §2.7 要求的元数据剥离，历史数据由 DO 分批补齐）。 */
integrationRoutes.get('/admin/texture-sanitizer', async c => {
  currentAdmin(c);
  return c.json(await textureSanitizeStatus(c.env));
});

/** 启动/续跑存量材质净化。幂等：已在跑的作业直接返回当前进度。 */
integrationRoutes.post('/admin/texture-sanitizer/start', async c => {
  const actor = currentAdmin(c);
  const result = await startTextureSanitize(c.env);
  await audit(c.env, { actorId: actor.id, action: 'admin.texture.sanitize', detail: `cursor:${result.cursor ?? 0}` });
  return c.json(result, 202);
});

integrationRoutes.get('/admin/search-submissions/summary', async (c) => {
  currentAdmin(c);
  return c.json(await searchSubmissionStatus(c.env));
});

integrationRoutes.post('/admin/search-submissions', async (c) => {
  const actor = currentAdmin(c);
  if (actor.role !== 'super_admin') throw fail.forbidden();
  const engine = c.req.query('engine') as SearchEngine | undefined;
  if (engine !== undefined && !searchEngines.includes(engine)) throw fail.invalid();
  const { root, values } = await searchConfiguration(c.env);
  if (!root || !(engine ? [engine] : searchEngines).some(id => values[`search_${id}_enabled`] === 'true')) throw fail.invalid();
  const queued = await queuePublicSubmissions(c.env, engine);
  await audit(c.env, { actorId: actor.id, action: 'admin.search.submit', detail: engine ? `${engine}:queued:${queued}` : `queued:${queued}` });
  c.executionCtx.waitUntil(kickSearchSubmissions(c.env, engine ? [engine] : undefined));
  return c.json({ queued }, 202);
});

integrationRoutes.get('/config/extra-list', async (c) => {
  currentUser(c);
  const settings = await readPublic(c.env, normalizeLocale(c.req.query('locale')));
  const name = settings.site_name || 'Pigeon Skin Server';
  const configuration = createSkinConfigs(name, c.env.APP_URL, settings.csl_first === 'mojang' ? 'mojang' : 'self');
  const filename = name.replace(/[<>:"/\\|?*]/g, '_').replace(/\p{Cc}/gu, '_') + '.json';
  c.header('Content-Disposition', `attachment; filename="skin-server.json"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  c.header('Content-Type', 'application/json; charset=utf-8');
  c.header('Cache-Control', 'no-store');
  return c.body(JSON.stringify(configuration.extraList));
});

integrationRoutes.get('/admin/integrations', async (c) => {
  currentAdmin(c);
  const root = c.env.APP_URL.replace(/\/$/, '');
  const values = await configurationValues(c.env);
  const providers = [
    {
      id: 'github',
      clientId: !!c.env.GITHUB_CLIENT_ID,
      clientSecret: !!c.env.GITHUB_CLIENT_SECRET,
    },
    {
      id: 'littleskin',
      clientId: !!c.env.LITTLESKIN_CLIENT_ID,
      clientSecret: !!c.env.LITTLESKIN_CLIENT_SECRET,
    },
    {
      id: 'microsoft',
      clientId: !!c.env.MICROSOFT_CLIENT_ID,
      clientSecret: !!c.env.MICROSOFT_CLIENT_SECRET,
    },
  ].map((provider) => ({
    ...provider,
    configured: provider.clientId && provider.clientSecret,
    callbackUrl: values[`${provider.id}_redirect_uri`] || `${root}/auth/oauth/${provider.id}/callback`,
  }));
  return c.json({
    apiRoot: `${root}/api/yggdrasil`,
    providers,
    mojang: {
      configured:
        (c.env.MOJANG_CLIENT_ID || c.env.MOJANG_CLIENT_SECRET) ? !!(c.env.MOJANG_CLIENT_ID && c.env.MOJANG_CLIENT_SECRET) : !!(c.env.MICROSOFT_CLIENT_ID && c.env.MICROSOFT_CLIENT_SECRET),
      callbackUrl: values.mojang_redirect_uri || `${root}/mojang/callback`,
      usesMicrosoft: !(c.env.MOJANG_CLIENT_ID || c.env.MOJANG_CLIENT_SECRET),
    },
    signingKey: await inspectSigningKey(await getSetting(c.env, 'ygg_private_key')),
  });
});

integrationRoutes.get('/admin/yggdrasil/logs', async (c) => {
  currentAdmin(c);
  const page = readPagination(c);
  const action = c.req.query('action') || '';
  // 搜索表达式可能引用 players/users 的列（player:name、user:alice），
  // 因此计数查询与实际查询必须使用同一套 join。
  const joins = 'FROM ygg_log y LEFT JOIN users u ON u.id = y.user_id LEFT JOIN players p ON p.id = y.player_id';
  const conditions = ["(? = '' OR y.action = ?)"];
  const binds: unknown[] = [action, action];
  appendFragment(conditions, binds, readSearch(c, 'yggLogs'));
  const where = conditions.join(' AND ');
  const total = await c.env.DB.prepare(`SELECT count(*) AS n ${joins} WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const { results } = await c.env.DB.prepare(
    `SELECT y.id, y.ip, y.action, y.body, y.user_id AS userId, y.player_id AS playerId, y.created_at AS createdAt ${joins} WHERE ${where} ORDER BY y.created_at DESC, y.id DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, page.perPage, page.offset)
    .all<{
      id: number;
      ip: string | null;
      action: string;
      body: string | null;
      userId: number | null;
      playerId: number | null;
      createdAt: number;
    }>();
  return c.json(paginate(results, total?.n ?? 0, page));
});
