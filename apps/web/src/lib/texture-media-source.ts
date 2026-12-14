import { computed, toValue, watch, ref, type MaybeRefOrGetter } from 'vue';
import { requestBlob } from '@/api';
import { accessToken } from '@/lib/token-store';
import { useSessionStore } from '@/stores/session';

export function useTextureMediaSource(
  path: MaybeRefOrGetter<string | null>,
  authenticated: MaybeRefOrGetter<boolean>,
  ready: MaybeRefOrGetter<boolean> = true,
) {
  const session = useSessionStore();
  const objectUrl = ref<string | null>(null);
  const failed = ref(false);

  watch(
    [
      () => toValue(authenticated) && toValue(ready) && !!accessToken.value ? toValue(path) : null,
      () => toValue(authenticated) ? session.user.value?.id : undefined,
    ],
    async ([url], _, onCleanup) => {
      failed.value = false;
      if (!url) return;
      let created: string | undefined;
      const controller = new AbortController();
      onCleanup(() => {
        controller.abort();
        if (created) URL.revokeObjectURL(created);
        objectUrl.value = null;
      });

      try {
        const blob = await requestBlob(url, {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        });
        if (!controller.signal.aborted) objectUrl.value = created = URL.createObjectURL(blob);
      } catch {
        if (!controller.signal.aborted) failed.value = true;
        // 不用不带认证的图片请求重试私密材质。
      }
    },
    { immediate: true, flush: 'sync' },
  );

  return { source: computed(() => toValue(authenticated) ? objectUrl.value : toValue(path)), failed };
}
