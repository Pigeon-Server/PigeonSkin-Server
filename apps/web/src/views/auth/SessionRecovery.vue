<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from '@/stores/i18n';
import { useSessionStore } from '@/stores/session';

const route = useRoute();
const router = useRouter();
const i18n = useI18n();
const session = useSessionStore();
const busy = ref(false);

async function resume() {
  if (busy.value) return;
  busy.value = true;
  try {
    if (!session.loaded.value) await session.initAuth();
    else if (session.recoveryNeeded.value) await session.fetchSession(true);
    if (session.recoveryNeeded.value || route.path !== '/auth/session-recovery') return;
    const redirect = route.query.redirect;
    const path = typeof redirect === 'string' && redirect.startsWith('/') && !/^\/[\\/]/.test(redirect) ? redirect : '/user';
    const target = router.resolve(path);
    await router.replace(target.path === '/auth/session-recovery' ? '/user' : target.fullPath);
  } finally {
    busy.value = false;
  }
}

watch(session.recoveryNeeded, needed => { if (!needed) void resume(); });
onMounted(() => {
  window.addEventListener('online', resume);
  if (!session.recoveryNeeded.value || !session.loaded.value) void resume();
});
onBeforeUnmount(() => window.removeEventListener('online', resume));
</script>

<template>
  <section class="space-y-4">
    <AppAlert variant="warning" role="alert">{{ i18n.t('common.network') }}</AppAlert>
    <AppButton :loading="busy" @click="resume">{{ i18n.t('common.retry') }}</AppButton>
  </section>
</template>
