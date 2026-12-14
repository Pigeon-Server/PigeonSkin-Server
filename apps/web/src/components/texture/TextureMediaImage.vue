<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useTextureMediaSource } from '@/lib/texture-media-source';

const props = defineProps<{ path: string; alt: string; privateTexture: boolean; lazy?: boolean }>();
const target = ref<HTMLImageElement | null>(null);
const visible = ref(false);
let observer: IntersectionObserver | undefined;

const { source, failed } = useTextureMediaSource(
  () => props.path,
  () => props.privateTexture,
  () => !props.lazy || visible.value,
);

onMounted(() => {
  if (!props.privateTexture || !props.lazy || !('IntersectionObserver' in window) || !target.value) {
    visible.value = true;
    return;
  }
  observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      visible.value = true;
      observer?.disconnect();
    }
  }, { rootMargin: '240px' });
  observer.observe(target.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <img
    ref="target"
    :src="source ?? undefined"
    :alt="alt"
    :loading="lazy ? 'lazy' : undefined"
    :class="{ invisible: privateTexture && !source && !failed }"
  />
</template>
