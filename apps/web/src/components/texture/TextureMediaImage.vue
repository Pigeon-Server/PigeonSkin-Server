<script lang="ts">
const imageVisibilityCallbacks = new Map<Element, () => void>();
let imageVisibilityObserver: IntersectionObserver | undefined;

function observeImageVisibility(image: HTMLImageElement, onVisible: () => void) {
  imageVisibilityObserver ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const callback = imageVisibilityCallbacks.get(entry.target);
      stopObserving(entry.target);
      callback?.();
    }
  }, { rootMargin: '240px' });
  imageVisibilityCallbacks.set(image, onVisible);
  imageVisibilityObserver.observe(image);
  return () => stopObserving(image);
}

function stopObserving(image: Element) {
  if (!imageVisibilityCallbacks.delete(image)) return;
  imageVisibilityObserver?.unobserve(image);
  if (!imageVisibilityCallbacks.size) {
    imageVisibilityObserver?.disconnect();
    imageVisibilityObserver = undefined;
  }
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useTextureMediaSource } from '@/lib/texture-media-source';

const props = defineProps<{ path: string; alt: string; privateTexture: boolean; lazy?: boolean }>();
const target = ref<HTMLImageElement | null>(null);
const visible = ref(false);
const imageResult = ref<'ready' | 'error'>();

const { source, failed } = useTextureMediaSource(
  () => props.path,
  () => props.privateTexture,
  () => !props.lazy || visible.value,
);

const mediaState = computed(() => {
  if (failed.value) return 'error';
  if (imageResult.value) return imageResult.value;
  return !props.lazy || visible.value ? 'loading' : 'idle';
});

watch(source, () => { imageResult.value = undefined; }, { flush: 'sync' });
watch([target, () => props.lazy], ([image, lazy], _, onCleanup) => {
  if (!image) return;
  if (source.value && image.complete && image.naturalWidth > 0) imageResult.value = 'ready';
  if (visible.value) return;
  if (!lazy || typeof IntersectionObserver === 'undefined') {
    visible.value = true;
    return;
  }
  onCleanup(observeImageVisibility(image, () => { visible.value = true; }));
}, { flush: 'post' });

function settleImage(event: Event, result: 'ready' | 'error') {
  if (source.value && event.currentTarget === target.value) imageResult.value = result;
}
</script>

<template>
  <img
    :key="source ?? ''"
    ref="target"
    :src="source ?? undefined"
    :alt="alt"
    :loading="lazy ? 'lazy' : undefined"
    :data-media-state="mediaState"
    :class="{ invisible: privateTexture && !source && !failed }"
    @load="settleImage($event, 'ready')"
    @error="settleImage($event, 'error')"
  />
</template>
