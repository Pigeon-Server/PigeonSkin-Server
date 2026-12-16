<script setup lang="ts">
defineProps<{ previewHeight: number; listHeight: number; cardHeight: number; label: string }>();
</script>

<template>
  <div class="player-workspace-skeleton grid gap-5 lg:grid-cols-12" role="status" :aria-label="label">
    <div class="space-y-4 lg:col-span-5" aria-hidden="true">
      <div class="panel !p-4">
        <div class="skeleton mb-2 h-4 w-16 rounded" />
        <div class="skeleton h-10 rounded-md" />
        <div class="mt-4 flex items-center gap-3 border-t border-line pt-4">
          <div class="skeleton size-10 shrink-0 rounded" />
          <div class="flex-1 space-y-1.5">
            <div class="skeleton h-4 w-24 rounded" />
            <div class="skeleton h-3 w-16 rounded" />
          </div>
          <div class="skeleton h-8 w-16 rounded" />
        </div>
        <div class="mt-3 grid grid-cols-2 gap-2">
          <div v-for="slot in 2" :key="slot" class="skeleton h-[50px] rounded" />
        </div>
      </div>

      <div class="panel !p-0 overflow-hidden">
        <div class="border-b border-line px-3 py-2">
          <div class="skeleton h-9 w-36 rounded" />
        </div>
        <div class="flex items-center justify-between border-b border-line px-3 py-2">
          <div class="skeleton h-5 w-16 rounded" />
          <div class="skeleton h-[34px] w-32 rounded" />
        </div>
        <div
          class="player-preview-skeleton grid place-items-center bg-surface-2"
          :style="{ height: `${previewHeight}px` }"
        >
          <div class="skeleton aspect-[2/5] h-2/3 rounded-lg" />
        </div>
        <div class="flex justify-between border-t border-line px-3 py-2">
          <div class="skeleton h-8 w-28 rounded" />
          <div class="skeleton h-8 w-28 rounded" />
        </div>
      </div>

      <div class="panel !p-4 space-y-2">
        <div class="skeleton h-4 w-2/3 rounded" />
        <div class="border-t border-line pt-2">
          <div class="skeleton h-4 w-1/2 rounded" />
        </div>
      </div>
    </div>

    <div class="lg:col-span-7" aria-hidden="true">
      <div class="panel !p-4">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <div class="skeleton h-9 w-24 rounded" />
          <div class="skeleton h-8 w-24 rounded" />
        </div>
        <div class="my-3 flex flex-wrap items-center gap-2">
          <div class="skeleton h-10 min-w-[160px] flex-1 rounded" />
          <div class="skeleton h-10 w-[120px] rounded" />
        </div>
        <div class="player-material-skeleton-window overflow-hidden pr-1" :style="{ height: `${listHeight}px` }">
          <div class="player-material-skeleton-grid grid gap-3 pt-3">
            <div
              v-for="tile in 12"
              :key="tile"
              class="player-material-skeleton-card overflow-hidden rounded-lg border border-line"
              :style="{ height: `${cardHeight}px` }"
            >
              <div class="px-2 pt-2 pb-1.5"><div class="skeleton h-3 w-14 rounded" /></div>
              <div class="skeleton h-36" />
              <div class="px-2 py-3"><div class="skeleton mx-auto h-3 w-2/3 rounded" /></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.player-material-skeleton-window {
  container: player-materials / inline-size;
}

.player-material-skeleton-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

@container player-materials (min-width: 480px) {
  .player-material-skeleton-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@container player-materials (min-width: 780px) {
  .player-material-skeleton-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

@media (prefers-reduced-motion: reduce) {
  .skeleton {
    animation: none;
  }
}
</style>
