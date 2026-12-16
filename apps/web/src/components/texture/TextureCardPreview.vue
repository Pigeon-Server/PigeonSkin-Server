<script setup lang="ts">
import { previewUrl } from '@/api';
import TextureMediaImage from '@/components/texture/TextureMediaImage.vue';

defineProps<{
  texture: { hash: string; kind: 'skin' | 'cape'; model: 'default' | 'slim' | null; visibility: 'public' | 'private' };
  alt: string;
}>();
</script>

<template>
  <TextureMediaImage
    class="texture-preview-image"
    :path="previewUrl(texture.hash, texture)"
    :alt="alt"
    :private-texture="texture.visibility === 'private'"
    lazy
  />
  <span class="texture-preview-loading" aria-hidden="true" />
  <AppIcon name="broken_image" class="texture-preview-unavailable" aria-hidden="true" />
</template>

<style scoped>
.texture-preview-image:not([data-media-state='ready']) {
  visibility: hidden;
}

.texture-preview-loading,
.texture-preview-unavailable {
  display: none;
  position: absolute;
  pointer-events: none;
  color: var(--v0-muted);
}

.texture-preview-image[data-media-state='loading'] ~ .texture-preview-loading,
.texture-preview-image[data-media-state='error'] ~ .texture-preview-unavailable {
  display: block;
}

.texture-preview-loading {
  width: 1.5rem;
  height: 1.5rem;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
}

@media (prefers-reduced-motion: no-preference) {
  .texture-preview-loading {
    animation: texture-preview-spin 0.9s linear infinite;
  }
}

@keyframes texture-preview-spin {
  to { transform: rotate(1turn); }
}
</style>
