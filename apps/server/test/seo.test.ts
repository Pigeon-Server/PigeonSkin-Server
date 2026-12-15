import { type Bindings } from './../src/core/env.ts';
import { invalidateSettingsCache } from './../src/core/settings-reader.ts';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from './setup.ts';
import { createApp } from '../src/app.ts';

import { renderSearchContent } from '../src/services/seo.ts';

import { publishSitemap } from '../src/services/sitemap-publication.ts';

beforeAll(runMigrations);

const assets = {
  fetch: async (request: Request | URL | string) => {
    const path = new URL(request instanceof Request ? request.url : String(request)).pathname;
    if (path === '/manual-content.json') return Response.json({ welcome: '欢迎阅读用户手册。', 'customskinloader': '## 配置游戏\n\n下载配置后加载皮肤。\n\n[新手指引](/manual/quick-start)' });
    if (path.startsWith('/assets/')) return new Response('asset', { headers: { 'content-type': 'text/javascript' } });
    return new Response('<!doctype html><html lang="zh-CN"><head><title>Pigeon Skin Server</title></head><body><div id="app"></div><script src="/assets/app.js"></script></body></html>', { headers: { 'content-type': 'text/html' } });
  },
} as unknown as Fetcher;

const CRAWLER_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

async function request(path: string, headers: Record<string, string> = { 'user-agent': CRAWLER_UA }) {
  invalidateSettingsCache();
  const context = createExecutionContext();
  const response = await createApp().fetch(new Request(`https://skin.example${path}`, { headers }), { ...env, ASSETS: assets } as Bindings, context);
  await waitOnExecutionContext(context);
  return response;
}

async function texture(visibility: string, name: string) {
  const hash = crypto.randomUUID().replaceAll('-', '').padEnd(64, '0');
  const result = await env.DB.prepare("INSERT INTO textures(hash, kind, model, name, size_bytes, visibility, width, height, created_at, updated_at) VALUES (?, 'skin', 'default', ?, 100, ?, 64, 64, 1700000000000, 1700000000000) RETURNING id").bind(hash, name, visibility).first<{ id: number }>();
  return result!.id;
}

describe('公开 HTML 与搜索元数据', () => {
  it('按语言读取自定义手册正文，sitemap 收录日语专属页面', async () => {
    const slug = `locale-page-${Date.now()}`;
    await env.DB.prepare("INSERT INTO manual_documents(slug, locale, value, updated_at) VALUES (?, 'ja_JP', ?, 1700000000000)").bind(slug, JSON.stringify({ title: '日本語の手冊', description: '日本語の説明', content: '## 手順\n\n日本語の本文', group: 'Guides' })).run();
    const response = await request(`/manual/${slug}?lang=ja_JP`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('日本語の本文');
    expect(html).toContain('hreflang="ja"');
    expect(html).not.toContain('hreflang="en"');
    expect((await request(`/manual/${slug}?lang=en`)).status).toBe(404);
    await publishSitemap({ ...env, ASSETS: assets } as Bindings);
    const sitemap = await (await request('/sitemap.xml')).text();
    expect(sitemap).toContain(`/manual/${slug}?lang=ja_JP`);
  });
  it('爬虫快照包含正文与公开材质链接', async () => {
    const id = await texture('public', '公开皮肤');
    const response = await request('/');
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain(`<a href="/skinlib/${id}">公开皮肤</a>`);
    expect(html).toContain('rel="canonical"');
    expect(html).toContain('application/ld+json');
    expect(html).toContain('Minecraft 皮肤与披风');
    expect(html).toContain('/manual/quick-start');
  });
  it('快照只投放给爬虫：普通浏览器拿到原始 SPA 入口，不注入快照与元数据', async () => {
    await texture('public', '公开皮肤');
    const response = await request('/', { 'user-agent': BROWSER_UA });
    const html = await response.text();
    expect(response.status).toBe(200);
    // 与资产层返回的 index.html 逐字一致：无快照正文、无 prerender 头、无隐藏脚本
    expect(html).toBe(await (await assets.fetch(new Request('https://skin.example/index.html'))).text());
    expect(html).not.toContain('公开皮肤');
    expect(html).not.toContain('data-seo-fallback');
    expect(html).not.toContain('rel="canonical"');
  });
  it('快照注入即可见，浏览器端隐藏脚本已移除', async () => {
    const html = await (await request('/')).text();
    expect(html).toContain('<main>');
    expect(html).not.toContain('data-seo-fallback');
  });
  it('缓存的 HTML 按受众分键：爬虫与浏览器的版本互不串用', async () => {
    await texture('public', '公开皮肤');
    const crawler = await (await request('/')).text();
    const browser = await (await request('/', { 'user-agent': BROWSER_UA })).text();
    expect(crawler).toContain('<main>');
    expect(browser).not.toContain('<main>');
    expect(await (await request('/')).text()).toBe(crawler);
    expect(await (await request('/', { 'user-agent': BROWSER_UA })).text()).toBe(browser);
  });
  it('爬虫快照标注不进共享缓存，浏览器响应可缓存且不含快照', async () => {
    await texture('public', '公开皮肤');
    const notShareable = (value: string | null) => !!value && /private|no-store|no-cache/.test(value);
    expect(notShareable((await request('/')).headers.get('cache-control'))).toBe(true);
    // 请求两次确保命中路径（头部在读取之后施加）也保持同一口径
    expect(notShareable((await request('/')).headers.get('cache-control'))).toBe(true);
    const browser = await request('/', { 'user-agent': BROWSER_UA });
    expect(browser.headers.get('cache-control') ?? '').not.toContain('no-store');
    expect(await browser.text()).not.toContain('公开皮肤');
  });
  it('协议端点与未知路径对普通浏览器同样返回 404，不回 SPA 入口', async () => {
    for (const path of ['/textures/invalid-hash', '/avatar/' + 'b'.repeat(64) + '?size=999', '/whatever/junk', '/skinlib/not-a-number']) {
      expect((await request(path, { 'user-agent': BROWSER_UA })).status, path).toBe(404);
      expect((await request(path)).status, path).toBe(404);
    }
  });
  it('公开详情具有独立标题和真实结构化数据，私有详情不泄露正文', async () => {
    const publicId = await texture('public', '创作 <测试>');
    const privateId = await texture('private', '私有内容不得泄露');
    const response = await request(`/skinlib/${publicId}`);
    const html = await response.text();
    expect(html).toContain('创作 &lt;测试&gt;');
    expect(html).toContain('CreativeWork');
    expect(html).toContain('og:image');
    const privateResponse = await request(`/skinlib/${privateId}`);
    expect(privateResponse.headers.get('x-robots-tag')).toContain('noindex');
    expect(await privateResponse.text()).not.toContain('私有内容不得泄露');
  });
  it('手册正文与内链直接出现在 HTML，新增手册进入 sitemap', async () => {
    const html = await (await request('/manual/customskinloader')).text();
    expect(html).toContain('<h2 id="section-1">配置游戏</h2>');
    expect(html).toContain('下载配置后加载皮肤');
    expect(html).toContain('TechArticle');
    const slug = `seo-${Date.now()}`;
    await env.DB.prepare("INSERT INTO manual_documents(slug, locale, value, updated_at) VALUES (?, '', ?, ?)").bind(slug, JSON.stringify({ title: '服务器指南', description: '连接指南', content: '## 接入\n\n{{site_url}}', group: '帮助' }), 1700000000000).run();
    await publishSitemap({ ...env, ASSETS: assets } as Bindings);
    const page = await (await request(`/manual/${slug}`)).text();
    expect(page).toContain('服务器指南');
    const sitemap = await (await request('/sitemap.xml')).text();
    expect(sitemap).toContain(`/manual/${slug}`);
    expect(sitemap).toContain('/manual/customskinloader');
    expect(sitemap).toContain('<lastmod>2023-11-14</lastmod>');
  });
  it('不存在的页面返回 404，后台和筛选页禁止索引，旧详情地址永久重定向', async () => {
    for (const path of ['/not-a-page', '/manual/unknown-document', '/skinlib/999999999', '/skinlib?page=1.5']) {
      const response = await request(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('x-robots-tag')).toContain('noindex');
    }
    for (const path of ['/admin', '/login', '/skinlib?keyword=search']) {
      const response = await request(path);
      expect(response.headers.get('x-robots-tag')).toContain('noindex');
    }
    const redirect = await request('/skinlib/show/123');
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get('location')).toBe('/skinlib/123');
  });
  it('robots 允许渲染依赖，静态资源保持原有响应', async () => {
    const robots = await (await request('/robots.txt')).text();
    expect(robots).toContain('Allow: /api/v1/textures');
    expect(robots).toContain('Allow: /api/v1/manual');
    const asset = await request('/assets/app.js');
    expect(asset.headers.get('content-type')).toBe('text/javascript');
    expect(await asset.text()).toBe('asset');
  });
  it('Markdown 的脚本与危险链接不进入公开 HTML', () => {
    const html = renderSearchContent('<script>alert(1)</script>\n\n[点击](javascript:alert)\n\n![图片](data:text/html,bad)\n\n[手册](/manual)');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).toContain('href="/manual"');
  });
  it('serves translated metadata and explicit language canonicals with hreflang links', async () => {
    const response = await request('/?lang=ja_JP');
    const html = await response.text();
    expect(response.headers.get('content-language')).toBe('ja');
    expect(html).toContain('lang="ja"');
    expect(html).toContain('lang=ja_JP');
    expect(html).toContain('hreflang="zh-TW"');
    expect(html).toContain('hreflang="x-default"');
    expect(html).not.toContain('Minecraft 皮肤与披风');
    expect(html).toContain('/manual/quick-start?lang=ja_JP');
    expect(html).toContain('スキンとマントを自分のものにしましょう');
  });
  it('uses existing translations on crawlable skin listings and detail pages', async () => {
    const id = await texture('public', '原始皮肤');
    const privateId = await texture('private', '原始私密皮肤');
    for (const [tid, name] of [[id, '日本語のスキン'], [privateId, '非公開の翻訳']] as const) {
      await env.DB.prepare("INSERT INTO texture_translations(tid,locale,name,description,created_at,updated_at) VALUES (?,'ja_JP',?,'日本語の説明',0,0)").bind(tid, name).run();
    }
    const list = await (await request('/skinlib?lang=ja_JP')).text();
    expect(list).toContain(`href="/skinlib/${id}?lang=ja_JP">日本語のスキン`);
    expect(list).not.toContain('非公開の翻訳');
    const detail = await (await request(`/skinlib/${id}?lang=ja_JP`)).text();
    expect(detail).toContain('<h1>日本語のスキン</h1>');
    expect(detail).toContain('日本語の説明');
    expect(detail).toContain('"inLanguage":"ja"');
    const privateResponse = await request(`/skinlib/${privateId}?lang=ja_JP`);
    expect(privateResponse.headers.get('x-robots-tag')).toContain('noindex');
    expect(await privateResponse.text()).not.toContain('非公開の翻訳');
  });
  it('serves only the configured host’s public IndexNow verification file', async () => {
    const key = 'test-indexnow-key';
    const context = createExecutionContext();
    const source = { ...env, ASSETS: assets, APP_URL: 'https://skin.example', INDEXNOW_KEY: key } as Bindings;
    const app = createApp();
    const url = 'https://skin.example/indexnow-key.txt';
    const get = await app.fetch(new Request(url), source, context);
    expect(get.status).toBe(200);
    expect(await get.text()).toBe(key);
    expect(get.headers.get('x-robots-tag')).toBe('noindex');
    const head = await app.fetch(new Request(url, { method: 'HEAD' }), source, context);
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect((await app.fetch(new Request(url), { ...source, INDEXNOW_KEY: '' }, context)).status).toBe(404);
    expect((await app.fetch(new Request('https://other.example/indexnow-key.txt'), source, context)).status).toBe(404);
    await waitOnExecutionContext(context);
  });
});
