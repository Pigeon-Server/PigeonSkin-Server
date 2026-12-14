import { beforeAll, expect, it } from 'vitest';
import { env, SELF } from 'cloudflare:test';
import { inspectPng, sha256Hex, textureObjectKey } from '@pigeon-skin/minecraft';
import { makePng } from '../../../packages/minecraft/test/png-builder.ts';
import { invalidateSettingsCache } from '../src/core/settings-reader.ts';
import { makeAdmin, runMigrations } from './setup.ts';

beforeAll(runMigrations);

const password = 'correct-horse-9';

async function signIn(name: string, admin = false) {
  const email = `${name}@example.com`;
  const registration = await SELF.fetch('https://x/api/v1/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, playerName: name }),
  });
  expect(registration.status).toBe(201);
  const { id } = await registration.json<{ id: number }>();
  if (admin) await makeAdmin(id);
  const session = await SELF.fetch('https://x/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: email, password }),
  });
  expect(session.status).toBe(200);
  const { accessToken } = await session.json<{ accessToken: string }>();
  return { id, accessToken };
}

async function configure(key: string, value: string) {
  await env.DB.prepare("INSERT INTO settings(key,locale,value,updated_at) VALUES(?, '', ?, ?) ON CONFLICT(key,locale) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .bind(key, value, Date.now()).run();
  invalidateSettingsCache();
}

function read(path: string, token?: string) {
  return SELF.fetch(`https://x${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : {});
}

it('serves private texture media only to its uploader or an administrator without caching', async () => {
  const owner = await signIn('MediaOwner');
  const admin = await signIn('MediaAdmin', true);
  const outsider = await signIn('MediaOutsider');
  const png = makePng({ width: 64, height: 64, seed: 58 });
  const hash = await sha256Hex(png);
  await env.BUCKET.put(textureObjectKey(hash), png);
  const now = Date.now();
  const item = await env.DB.prepare("INSERT INTO textures(hash,kind,model,name,uploader_id,size_bytes,visibility,width,height,created_at,updated_at) VALUES(?,'skin','default','Test skin',?,?,'private',64,64,?,?) RETURNING id")
    .bind(hash, owner.id, png.length, now, now).first<{ id: number }>();
  const raw = `/raw/${item!.id}`;
  await configure('allow_texture_download', 'true');
  await configure('allow_anonymous_download', 'true');
  await configure('private_texture_status', '404');

  for (const path of [`/preview/${hash}?render=3&kind=skin&model=default`, `/textures/${hash}`, raw]) {
    for (const token of [owner.accessToken, admin.accessToken]) {
      const accepted = await read(path, token);
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get('cache-control')).toBe('private, no-store');
      expect(inspectPng(new Uint8Array(await accepted.arrayBuffer())).ok).toBe(true);
    }
    for (const token of [outsider.accessToken, undefined]) {
      const denied = await read(path, token);
      expect(denied.status).toBe(404);
      await denied.arrayBuffer();
    }
  }

  await configure('allow_anonymous_download', 'false');
  const signedOut = await read(raw);
  expect(signedOut.status).toBe(401);
  await signedOut.arrayBuffer();
  await configure('allow_texture_download', 'false');
  const disabled = await read(raw, admin.accessToken);
  expect(disabled.status).toBe(403);
  await disabled.arrayBuffer();
});
