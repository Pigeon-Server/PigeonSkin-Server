// 会话状态：当前用户 + 登录/登出/令牌。角色判定集中在这里。
import { computed, ref } from 'vue';
import { ApiError, api, type CurrentUser } from '@/api';
import {
  accessToken, clearTokens, hydrateTokens, onAuthChanged,
  readRefreshToken, refreshTokens, saveTokens, tokenExpiry, type TokenGrant,
} from '@/lib/token-store';

const user = ref<CurrentUser | null>(null);
const loaded = ref(false);
const recoveryNeeded = ref(false);
const error = ref('');
const logoutBusy = ref(false);
let inflight: Promise<void> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let recoveryTimer: ReturnType<typeof setTimeout> | null = null;

/** 主动刷新提前量：在 access token 到期前 90 秒换新，避免请求撞上 401 */
const REFRESH_LEAD_MS = 90_000;
const REFRESH_RETRY_MS = 60_000;

function setRecoveryNeeded(needed: boolean): void {
  recoveryNeeded.value = needed;
  if (!needed) {
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = null;
  } else if (!recoveryTimer) {
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (readRefreshToken() || accessToken.value) void useSessionStore().fetchSession(true);
      else setRecoveryNeeded(false);
    }, REFRESH_RETRY_MS);
  }
}

function cancelRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}

async function proactiveRefresh(): Promise<void> {
  refreshTimer = null;
  const refresh = readRefreshToken();
  if (!refresh) return;
  const grant = await refreshTokens();
  if (!grant && !refreshTimer && readRefreshToken() === refresh) {
    refreshTimer = setTimeout(() => { void proactiveRefresh(); }, REFRESH_RETRY_MS);
  }
}

function scheduleProactiveRefresh(): void {
  cancelRefresh();
  const exp = tokenExpiry(accessToken.value);
  if (!exp) return;
  const delay = Math.max(0, exp * 1000 - Date.now() - REFRESH_LEAD_MS);
  refreshTimer = setTimeout(() => { void proactiveRefresh(); }, Math.min(delay, 2 ** 31 - 1));
}

function applyGrant(grant: TokenGrant): void {
  saveTokens(grant.accessToken, grant.refreshToken);
  user.value = grant.user as CurrentUser;
  setRecoveryNeeded(false);
  loaded.value = true;
  scheduleProactiveRefresh();
}

onAuthChanged(grant => {
  user.value = grant ? grant.user as CurrentUser : null;
  setRecoveryNeeded(false);
  loaded.value = true;
  if (grant) scheduleProactiveRefresh();
  else cancelRefresh();
});

export function useSessionStore() {
  async function initAuth() {
    if (loaded.value) return;
    hydrateTokens();
    await fetchSession();
  }

  async function fetchSession(force = false) {
    if (!inflight && !force && loaded.value && !recoveryNeeded.value) return;
    if (!inflight) {
      const refresh = readRefreshToken();
      const access = accessToken.value;
      const sameSession = () => refresh ? readRefreshToken() === refresh : accessToken.value === access;
      inflight = (async () => {
        if (!access && !refresh) return;
        const expiry = tokenExpiry(access);
        try {
          if (refresh && (!expiry || expiry * 1000 <= Date.now())) {
            if (!await refreshTokens() && sameSession()) setRecoveryNeeded(true);
            return;
          }
          const current = await api.session();
          if (!sameSession()) return;
          user.value = current;
          setRecoveryNeeded(false);
          scheduleProactiveRefresh();
        } catch (cause) {
          if (!sameSession()) return;
          if (!refresh && cause instanceof ApiError && cause.status === 401 && cause.code === 'common.unauthorized') {
            clearTokens();
            user.value = null;
            setRecoveryNeeded(false);
            cancelRefresh();
          } else {
            setRecoveryNeeded(true);
          }
        }
      })().finally(() => {
        loaded.value = true;
        inflight = null;
      });
    }
    await inflight;
  }

  async function login(input: {
    identifier: string;
    password: string;
    keep?: boolean;
    destination?: string;
    captchaToken?: string;
    captchaRandstr?: string;
    retainUserId?: number;
    conflictPasswords?: Array<{ userId: number; password: string }>;
  }) {
    const result = await api.login(input);
    if ('accessToken' in result && result.accessToken) applyGrant(result);
    return result;
  }

  async function register(input: {
    email: string;
    password: string;
    playerName?: string;
    nickname?: string;
    captchaToken?: string;
    captchaRandstr?: string;
  }) {
    const result = await api.register(input);
    applyGrant(result);
    return result;
  }

  async function logout() {
    if (logoutBusy.value) return;
    logoutBusy.value = true;
    error.value = '';
    try {
      await api.logout();
    } catch { /* 服务端撤销失败也照常本地登出 */ }
    finally {
      clearTokens();
      cancelRefresh();
      setRecoveryNeeded(false);
      user.value = null;
      location.href = '/';
    }
  }

  const isAdmin = computed(
    () => user.value?.role === 'admin' || user.value?.role === 'super_admin',
  );

  // 暴露为 computed，模板里直接 session.user 自动解包
  const userView = computed(() => user.value);
  return {
    user: userView,
    loaded,
    recoveryNeeded: computed(() => recoveryNeeded.value),
    isAdmin,
    error,
    logoutBusy,
    login,
    register,
    logout,
    fetchSession,
    initAuth,
    /** 登录/2FA/初始化等响应自带令牌组时，直接落库并更新用户状态 */
    applyGrant,
  };
}
