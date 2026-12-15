// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refreshToken = 'r'.repeat(43);
const user = { id: 42, role: 'super_admin', email: 'admin@example.test' };

function jwt(offsetSeconds: number) {
  const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + offsetSeconds })).replace(/=+$/, '');
  return `header.${payload}.signature`;
}

function grant() {
  return Response.json({ accessToken: jwt(900), refreshToken, expiresIn: 900, user });
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  history.replaceState({}, '', '/');
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('remembered session recovery', () => {
  it('a temporary refresh failure on an admin deep link opens recovery, not login', async () => {
    localStorage.setItem('ps_web_at', jwt(-10));
    localStorage.setItem('ps_web_rt', refreshToken);
    const refresh = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockImplementationOnce(grant);
    vi.stubGlobal('fetch', (url: string) => url === '/api/v1/auth/refresh' ? refresh() : Response.json({}));
    const { router } = await import('@/router');
    const { useSessionStore } = await import('./session');
    const session = useSessionStore();

    await router.push('/admin/integrations?module=search');
    expect(router.currentRoute.value.path).toBe('/auth/session-recovery');
    expect(router.currentRoute.value.query.redirect).toBe('/admin/integrations?module=search');
    expect(session.user.value).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('ps_web_rt')).toBe(refreshToken);

    await session.fetchSession(true);
    await router.replace(String(router.currentRoute.value.query.redirect));
    expect(router.currentRoute.value.fullPath).toBe('/admin/integrations?module=search');
    expect(session.user.value).toMatchObject(user);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('the first protected navigation and app bootstrap share one refresh', async () => {
    localStorage.setItem('ps_web_rt', refreshToken);
    const fetch = vi.fn().mockImplementation(grant);
    vi.stubGlobal('fetch', fetch);
    const { useSessionStore } = await import('./session');
    const session = useSessionStore();
    await Promise.all([session.initAuth(), session.initAuth()]);
    expect(session.user.value).toMatchObject(user);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/v1/auth/refresh');
  });

  it('keeps the confirmed user and retries a failed proactive refresh', async () => {
    localStorage.setItem('ps_web_at', jwt(92));
    localStorage.setItem('ps_web_rt', refreshToken);
    const fetch = vi.fn()
      .mockImplementationOnce(() => Response.json(user))
      .mockImplementationOnce(() => new Response(null, { status: 503 }))
      .mockImplementationOnce(grant);
    vi.stubGlobal('fetch', fetch);
    const { useSessionStore } = await import('./session');
    const session = useSessionStore();
    await session.initAuth();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(session.user.value).toMatchObject(user);
    expect(localStorage.getItem('ps_web_rt')).toBe(refreshToken);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(session.user.value).toMatchObject(user);
  });

  it('a failed session profile request does not discard an already confirmed user', async () => {
    localStorage.setItem('ps_web_at', jwt(900));
    localStorage.setItem('ps_web_rt', refreshToken);
    vi.stubGlobal('fetch', vi.fn()
      .mockImplementationOnce(() => Response.json(user))
      .mockImplementationOnce(() => new Response(null, { status: 503 })));
    const { useSessionStore } = await import('./session');
    const session = useSessionStore();
    await session.initAuth();
    await session.fetchSession(true);
    expect(session.user.value).toMatchObject(user);
    expect(session.recoveryNeeded.value).toBe(true);
    expect(localStorage.getItem('ps_web_rt')).toBe(refreshToken);
  });

  it('a genuine server rejection sends a protected route to login', async () => {
    localStorage.setItem('ps_web_at', jwt(-10));
    localStorage.setItem('ps_web_rt', refreshToken);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Response.json({ error: 'common.unauthorized' }, { status: 401 })));
    const { router } = await import('@/router');
    await router.push('/closet');
    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.redirect).toBe('/closet');
    expect(localStorage.getItem('ps_web_rt')).toBeNull();
  });
});
