import { afterEach, expect, it, vi } from 'vitest';
import { SqliteD1 } from '../../src/node/d1/sqlite.ts';
import { runMigrationsForNode } from '../../src/node/migrate.ts';
import { processSearchSubmissions, queuePublicSubmissions } from '../../src/services/search-submissions.ts';

vi.mock('@pigeon-skin/db', async importOriginal => ({
  ...await importOriginal<typeof import('@pigeon-skin/db')>(),
  supportsReturning: () => false,
}));

afterEach(() => vi.unstubAllGlobals());

it('claims an overdue job exactly once when UPDATE RETURNING is unavailable', async () => {
  const db = new SqliteD1({ path: ':memory:' });
  try {
    await runMigrationsForNode(db);
    const env = { DB: db as unknown as D1Database, APP_URL: 'https://skin.example.test' };
    await db.batch([
      db.prepare("INSERT INTO settings(key, locale, value, updated_at) VALUES ('search_bing_enabled', '', 'true', 0), ('search_bing_key', '', 'test-indexnow-key', 0)"),
      db.prepare("INSERT INTO textures (id, hash, kind, model, name, size_bytes, visibility, width, height, created_at, updated_at) VALUES (1, 'hash-one', 'skin', 'default', 'Skin', 100, 'public', 64, 64, 0, 0)"),
    ]);
    expect(await queuePublicSubmissions(env, 'bing')).toBe(1);
    await db.prepare('UPDATE search_submissions SET next_at = 0').run();
    const send = vi.fn(async () => new Response('', { status: 202 }));
    vi.stubGlobal('fetch', send);

    await Promise.all([processSearchSubmissions(env, 'bing'), processSearchSubmissions(env, 'bing')]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.prepare('SELECT status, attempts FROM search_submissions').first()).toEqual({ status: 'submitted', attempts: 1 });
  } finally {
    db.close();
  }
});
