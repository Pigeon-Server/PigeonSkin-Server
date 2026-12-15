<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { closetApi, textureApi, type TextureSummary } from '@/api';
import { useSessionStore } from '@/stores/session';
import { useI18n } from '@/stores/i18n';
import TextureCard from '@/components/texture/TextureCard.vue';
import { skinlibCache } from '@/lib/skinlib-cache';
import { apiErrorMessage } from '@/lib/api-error';
import { withSkinlibChallenge } from '@/stores/skinlib-challenge';
import SearchHelpButton from '@/components/search/SearchHelpButton.vue';
import { appendSearchExample } from '@/lib/search-expression';
import { SEARCH_LIMITS } from '@pigeon-skin/shared/search';

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const i18n = useI18n();

const FILTERS = ['all', 'skin', 'steve', 'alex', 'cape', 'official'] as const;
type Filter = (typeof FILTERS)[number];

const filter = ref<Filter>('all');
const searchInput = ref('');

const appliedKeyword = ref('');
const uploader = ref(0);
const uploaderNickname = ref('');
const mine = ref(false);
const sort = ref<'created' | 'likes'>('created');
const page = ref(1);
const perPage = 24;

const items = ref<TextureSummary[]>([]);
const total = ref(0);
const totalPages = ref(1);
const loading = ref(true);
const loadingMore = ref(false);
const error = ref('');
const actionError = ref('');
const closet = ref<Set<number>>(new Set());
const busyId = ref<number | null>(null);

const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;
let activeRequestId = 0;
let activeCacheKey = '';

const hasMore = computed(() => page.value < totalPages.value);

const filterLabel = (f: Filter): string => {
  switch (f) {
    case 'all':
      return i18n.t('common.all');
    case 'official':
      return i18n.t('skinlib.filter.official');
    case 'steve':
    case 'alex':
    case 'skin':
    case 'cape':
      return i18n.t(`skinlib.filter.${f}`);
  }
};

const hasFilters = computed(() => {
  return (
    filter.value !== 'all' ||
    Boolean(appliedKeyword.value) ||
    Boolean(uploader.value) ||
    mine.value ||
    sort.value !== 'created'
  );
});

function queryPage() {
  const value = Number(route.query.page);
  return Number.isInteger(value) && value > 0 ? value : 1;
}

function parseQuery() {
  const queryFilter = route.query.filter as string;
  filter.value = FILTERS.includes(queryFilter as Filter) ? (queryFilter as Filter) : 'all';

  const queryKeyword = typeof route.query.keyword === 'string' ? route.query.keyword.trim() : '';
  searchInput.value = queryKeyword;
  appliedKeyword.value = queryKeyword;

  const queryUploader = Number(route.query.uploader);
  const parsedUploader = Number.isInteger(queryUploader) && queryUploader > 0 ? queryUploader : 0;
  if (parsedUploader !== uploader.value) {
    uploaderNickname.value = '';
  }
  uploader.value = parsedUploader;

  mine.value = route.query.mine === 'true';
  sort.value = route.query.sort === 'likes' ? 'likes' : 'created';

  page.value = queryPage();
}

function updateQuery() {
  const newQuery: Record<string, string> = {};

  if (filter.value !== 'all') newQuery.filter = filter.value;
  if (appliedKeyword.value) newQuery.keyword = appliedKeyword.value;
  if (uploader.value > 0) newQuery.uploader = String(uploader.value);
  if (mine.value) newQuery.mine = 'true';
  if (sort.value !== 'created') newQuery.sort = sort.value;

  void router.push({ query: newQuery });
}

function buildCacheKey(targetPage = page.value): string {
  const parameters = {
    filter: filter.value,
    keyword: appliedKeyword.value,
    uploader: uploader.value,
    mine: mine.value,
    sort: sort.value,
    page: targetPage,
    locale: i18n.locale.value,
    uid: session.user.value?.id ?? 0,
    role: session.user.value?.role ?? 'guest',
  };
  return JSON.stringify(parameters);
}

function buildParams(targetPage: number) {
  return {
    kind:
      filter.value === 'all' || filter.value === 'official'
        ? undefined
        : filter.value === 'cape'
          ? ('cape' as const)
          : ('skin' as const),
    model:
      filter.value === 'alex'
        ? ('slim' as const)
        : filter.value === 'steve'
          ? ('default' as const)
          : undefined,
    official: filter.value === 'official' ? true : undefined,
    uploader: uploader.value > 0 ? uploader.value : undefined,
    keyword: appliedKeyword.value || undefined,
    mine: mine.value || undefined,
    sort: sort.value,
    // 材质名按当前语言的 AI 译文覆盖（无译文回退原文）
    locale: i18n.locale.value,
    page: targetPage,
    perPage,
  };
}

function observeSentinel() {
  if (sentinel.value) observer?.observe(sentinel.value);
}

function saveCache() {
  if (!items.value.length || error.value) return;
  const key = buildCacheKey();
  activeCacheKey = key;
  skinlibCache.set(key, {
    items: items.value,
    total: total.value,
    totalPages: totalPages.value,
    page: page.value,
    savedAt: Date.now(),
    scrollY: window.scrollY,
  });
  while (skinlibCache.size > 16) {
    skinlibCache.delete(skinlibCache.keys().next().value!);
  }
}

async function loadData() {
  const requestId = ++activeRequestId;
  if (!session.loaded.value) {
    await session.fetchSession();
  }
  if (requestId !== activeRequestId) return;

  const target = queryPage();
  const params = buildParams(1);
  const cacheKey = buildCacheKey(target);
  activeCacheKey = cacheKey;
  loadingMore.value = false;

  // 检查内存缓存（2 分钟内有效）
  const cached = skinlibCache.get(cacheKey);
  if (cached && Date.now() - cached.savedAt < 120_000) {
    items.value = cached.items;
    total.value = cached.total;
    totalPages.value = cached.totalPages;
    page.value = cached.page;
    loading.value = false;
    error.value = '';
    await nextTick();
    if (requestId !== activeRequestId) return;
    observeSentinel();
    if (cached.scrollY > 0) {
      window.scrollTo({ top: cached.scrollY, behavior: 'instant' });
    }
    return;
  }

  // URL 中的 page 表示已加载到第几页，需要从第 1 页依次补齐
  loading.value = true;
  error.value = '';

  try {
    const result = await withSkinlibChallenge((headers) => textureApi.list(params, headers));
    if (requestId !== activeRequestId) return;

    items.value = result.items;
    total.value = result.total;
    totalPages.value = Math.max(1, result.totalPages);
    page.value = result.page;

    for (let next = 2; next <= Math.min(target, totalPages.value); next++) {
      const current = await withSkinlibChallenge((headers) => textureApi.list({ ...params, page: next }, headers));
      if (requestId !== activeRequestId) return;

      items.value = [...items.value, ...current.items];
      total.value = current.total;
      totalPages.value = Math.max(1, current.totalPages);
      page.value = current.page;
    }

    // 如果指定了上传者且暂未拿到其昵称，尝试从列表中匹配
    if (uploader.value > 0 && !uploaderNickname.value) {
      const match = items.value.find((item) => item.uploaderId === uploader.value);
      if (match?.uploaderName) {
        uploaderNickname.value = match.uploaderName;
      }
    }

    await nextTick();
    if (requestId !== activeRequestId) return;
    observeSentinel();
    saveCache();
  } catch (err) {
    if (requestId !== activeRequestId) return;
    error.value = apiErrorMessage(err);
  } finally {
    if (requestId === activeRequestId) {
      loading.value = false;
    }
  }
}

async function loadMore() {
  if (loading.value || loadingMore.value || !hasMore.value) return;

  const requestId = activeRequestId;
  const params = buildParams(page.value + 1);
  loadingMore.value = true;
  error.value = '';

  try {
    const result = await withSkinlibChallenge((headers) => textureApi.list(params, headers));
    if (requestId !== activeRequestId) return;

    items.value = [...items.value, ...result.items];
    total.value = result.total;
    totalPages.value = Math.max(1, result.totalPages);
    page.value = result.page;

    saveCache();
    void router.replace({ query: { ...route.query, page: String(page.value) } });
  } catch (err) {
    if (requestId !== activeRequestId) return;
    error.value = apiErrorMessage(err);
  } finally {
    if (requestId === activeRequestId) {
      loadingMore.value = false;
    }
  }
}

async function loadCloset() {
  if (!session.user.value) {
    closet.value = new Set();
    return;
  }
  try {
    const res = await closetApi.list({ perPage: 1000 });
    closet.value = new Set(res.items.map((x) => x.textureId));
  } catch {
    // 忽略非关键衣柜拉取错误
  }
}

async function toggleCollect(item: TextureSummary) {
  if (!session.user.value) {
    void router.push({ path: '/login', query: { redirect: route.fullPath } });
    return;
  }
  if (busyId.value !== null) return;

  busyId.value = item.id;
  actionError.value = '';
  const isCollected = closet.value.has(item.id);

  // 乐观更新
  if (isCollected) {
    closet.value.delete(item.id);
    item.likes = Math.max(0, item.likes - 1);
  } else {
    closet.value.add(item.id);
    item.likes += 1;
  }

  try {
    if (isCollected) {
      await closetApi.remove(item.id);
    } else {
      await closetApi.add(item.id);
    }
    await session.fetchSession();
  } catch (e) {
    // 回滚状态
    if (isCollected) {
      closet.value.add(item.id);
      item.likes += 1;
    } else {
      closet.value.delete(item.id);
      item.likes = Math.max(0, item.likes - 1);
    }
    actionError.value = apiErrorMessage(e);
  } finally {
    busyId.value = null;
  }
}

function handleSearchSubmit() {
  appliedKeyword.value = searchInput.value.trim();
  updateQuery();
}

function handleSearchClear() {
  searchInput.value = '';
  if (appliedKeyword.value) {
    appliedKeyword.value = '';
    updateQuery();
  }
}

function handleFilterChange(newFilter: Filter) {
  if (filter.value === newFilter) return;
  filter.value = newFilter;
  updateQuery();
}

function handleSortChange(newSort: 'created' | 'likes') {
  if (sort.value === newSort) return;
  sort.value = newSort;
  updateQuery();
}

function handleToggleMine() {
  mine.value = !mine.value;
  if (mine.value) {
    uploader.value = 0;
    uploaderNickname.value = '';
  }
  updateQuery();
}

function handleUploaderClick(uid: number) {
  // 点卡片作者名 → 跳转创作者主页；站内筛选保留 ?uploader= URL 语义
  if (!uid) return;
  void router.push(`/user/${uid}`);
}

function handleClearUploader() {
  uploader.value = 0;
  uploaderNickname.value = '';
  updateQuery();
}

function resetFilters() {
  filter.value = 'all';
  searchInput.value = '';
  appliedKeyword.value = '';
  uploader.value = 0;
  uploaderNickname.value = '';
  mine.value = false;
  sort.value = 'created';
  updateQuery();
}

function saveScrollPosition() {
  if (!activeCacheKey) return;
  const existing = skinlibCache.get(activeCacheKey);
  if (existing) {
    existing.scrollY = window.scrollY;
  }
}

watch(
  () => route.query,
  (query, previous) => {
    // 滚动加载时 URL 只同步当前已加载页，这种情况不需要重新拉取列表
    const queryKeys = Object.keys({ ...query, ...previous });
    const pageOnlyChange =
      queryKeys.every((key) => key === 'page' || query[key] === previous?.[key]) &&
      (Number(query.page) || 1) === page.value;
    if (items.value.length && pageOnlyChange) return;

    parseQuery();
    void loadData();
  },
);

watch(
  () => [session.user.value?.id, session.user.value?.role],
  () => {
    skinlibCache.clear();
    parseQuery();
    void loadData();
    void loadCloset();
  },
);

watch(i18n.locale, () => {
  saveScrollPosition();
  void loadData();
});

parseQuery();

onMounted(() => {
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((entry) => entry.isIntersecting) &&
          hasMore.value &&
          !loading.value &&
          !loadingMore.value &&
          !error.value
        ) {
          void loadMore();
        }
      },
      { rootMargin: '480px' },
    );
  }
  void loadData();
  void loadCloset();
});

onBeforeUnmount(() => {
  activeRequestId++;
  saveScrollPosition();
  observer?.disconnect();
});
</script>

<template>
  <div class="page page--dense">
    <!-- 头部与操作区 -->
    <PageHeader dense :title="i18n.t('general.skinlib')">
      <template #meta>
        <span v-if="total > 0" class="resource-count">
          {{ i18n.t('common.count', { count: i18n.n(total) }, total) }}
        </span>
      </template>
      <div v-if="session.user.value" class="flex flex-wrap items-center gap-2">
        <router-link to="/skinlib/upload" class="btn">
          <AppIcon name="upload" />
          {{ i18n.t('skinlib.upload.title') }}
        </router-link>
        <router-link to="/skinlib/create" class="btn btn-primary">
          <AppIcon name="brush" />
          {{ i18n.t('skinlib.create.title') }}
        </router-link>
      </div>
    </PageHeader>

    <!-- 综合控制工具栏 -->
    <div class="resource-toolbar resource-toolbar--stack">
      <!-- 搜索、排序与快捷操作 -->
      <div class="toolbar-row">
        <!-- 搜索字段：输入框与提交按钮共用一条边框 -->
        <form class="search-field" @submit.prevent="handleSearchSubmit">
          <div class="search-field__control">
            <AppInput
              v-model="searchInput"
              class="search-field__input !bg-surface"
              :aria-label="i18n.t('general.search')"
              :placeholder="i18n.t('general.search')"
              :maxlength="SEARCH_LIMITS.maxLength"
            />
            <button
              v-if="searchInput"
              type="button"
              class="search-field__clear"
              :title="i18n.t('general.close')"
              :aria-label="i18n.t('general.close')"
              @click="handleSearchClear"
            >
              <AppIcon name="close" class="!text-sm" />
            </button>
          </div>
          <AppButton
            type="submit"
            class="search-field__submit"
            :aria-label="i18n.t('general.search')"
          >
            <AppIcon name="search" class="!text-lg" />
          </AppButton>
        </form>

        <!-- 高级搜索：语法速查与本页可用字段 -->
        <SearchHelpButton schema-key="textures" @use="searchInput = appendSearchExample(searchInput, $event)" />

        <!-- 排序方式与快捷动作组 -->
        <div class="toolbar-actions">
          <!-- 排序切换 -->
          <div class="filter-tabs" role="group" :aria-label="i18n.t('skinlib.sort.title')">
            <AppButton
              :class="{ selected: sort === 'created' }"
              :aria-pressed="sort === 'created'"
              @click="handleSortChange('created')"
            >
              {{ i18n.t('skinlib.sort.time') }}
            </AppButton>
            <AppButton
              :class="{ selected: sort === 'likes' }"
              :aria-pressed="sort === 'likes'"
              @click="handleSortChange('likes')"
            >
              {{ i18n.t('skinlib.sort.likes') }}
            </AppButton>
          </div>

          <!-- 只看我上传的：与排序组同一套切换外观 -->
          <div v-if="session.user.value" class="filter-tabs">
            <AppButton
              :class="{ selected: mine }"
              :aria-pressed="mine"
              @click="handleToggleMine"
            >
              <AppIcon name="person" class="!text-lg" />
              <span>{{ i18n.t('skinlib.seeMyUpload') }}</span>
            </AppButton>
          </div>

          <!-- 清除全部筛选 -->
          <AppButton
            v-if="hasFilters"
            class="btn-icon"
            :title="i18n.t('skinlib.reset')"
            :aria-label="i18n.t('skinlib.reset')"
            @click="resetFilters"
          >
            <AppIcon name="filter_alt_off" class="!text-xl" />
          </AppButton>
        </div>
      </div>

      <!-- 材质分类胶囊选项卡：左边缘与下方卡片网格严格对齐 -->
      <div class="toolbar-row toolbar-row--scroll no-scrollbar">
        <div
          class="filter-tabs flex-nowrap shrink-0"
          role="group"
          :aria-label="i18n.t('skinlib.texture_type')"
        >
          <AppButton
            v-for="f in FILTERS"
            :key="f"
            :class="{ selected: filter === f }"
            :aria-pressed="filter === f"
            @click="handleFilterChange(f)"
          >
            {{ filterLabel(f) }}
          </AppButton>
        </div>
      </div>

      <!-- 指定上传者提示横幅 -->
      <div
        v-if="uploader > 0"
        class="flex items-center justify-between rounded-md border border-line bg-surface-2 px-3 py-1.5 text-xs text-muted"
      >
        <div class="flex items-center gap-1.5">
          <AppIcon name="account_circle" class="!text-base text-brand-600" />
          <span>
            {{
              uploaderNickname
                ? `${uploaderNickname} (UID: ${uploader})`
                : i18n.t('skinlib.filter.uploader', { uid: uploader })
            }}
          </span>
        </div>
        <AppButton class="btn-sm !px-2 !text-xs" @click="handleClearUploader">
          <span>{{ i18n.t('skinlib.filter.allUsers') }}</span>
          <AppIcon name="close" class="!text-xs" />
        </AppButton>
      </div>
    </div>

    <!-- 材质画廊展示区 -->
    <section
      class="resource-gallery"
      :class="{ 'resource-gallery-refreshing': loading && items.length > 0 }"
      :aria-label="i18n.t('general.skinlib')"
      :aria-busy="loading"
    >
      <!-- 操作轻量报错提示 -->
      <Transition name="skinlib-message">
        <p v-if="actionError" class="mb-3 text-sm text-danger" role="alert">{{ actionError }}</p>
      </Transition>

      <!-- 首次加载骨架屏 -->
      <div v-if="loading && !items.length" class="texture-grid" aria-hidden="true">
        <div
          v-for="n in 12"
          :key="n"
          class="texture-card motion-safe:animate-pulse"
        >
          <div class="h-[210px] w-full bg-surface-2" />
          <div class="meta space-y-2 !p-3">
            <div class="h-4 w-3/4 rounded bg-surface-2" />
            <div class="h-3 w-1/2 rounded bg-surface-2" />
            <div class="mt-2 flex items-center justify-between pt-1">
              <div class="h-3 w-1/3 rounded bg-surface-2" />
              <div class="h-5 w-12 rounded bg-surface-2" />
            </div>
          </div>
        </div>
      </div>

      <!-- 错误状态与重试 -->
      <Transition name="skinlib-message">
        <div v-if="error && !loading && !items.length" class="resource-error" role="alert">
          <AppIcon name="cloud_off" />
          <span>{{ error }}</span>
          <AppButton class="btn-sm" @click="loadData">{{ i18n.t('common.retry') }}</AppButton>
        </div>
      </Transition>

      <!-- 材质列表网格 -->
      <TransitionGroup v-if="items.length" tag="div" name="skinlib-card" class="texture-grid" appear>
        <TextureCard
          v-for="(item, index) in items"
          :key="item.id"
          :style="{ '--skinlib-card-delay': `${Math.min(index % perPage, 7) * 22}ms` }"
          :texture="item"
          :collected="closet.has(item.id)"
          :busy="busyId === item.id"
          @collect="toggleCollect(item)"
          @uploader="handleUploaderClick"
        />
      </TransitionGroup>

      <!-- 空状态 -->
      <EmptyState v-if="!loading && !error && !items.length" :title="i18n.t('general.noResult')" icon="search_off">
        <AppButton v-if="hasFilters" @click="resetFilters">
          {{ i18n.t('skinlib.reset') }}
        </AppButton>
      </EmptyState>

      <!-- 筛选切换时的轻量刷新提示：覆盖在原有结果上，不打断上面的状态链 -->
      <Transition name="skinlib-message">
        <div v-if="loading && items.length > 0" class="resource-refresh-status" role="status">
          <AppIcon name="sync" class="motion-safe:animate-spin !text-sm" />
          <span>{{ i18n.t('common.loading') }}</span>
        </div>
      </Transition>

      <!-- 滚动加载哨兵 -->
      <div
        v-if="items.length"
        ref="sentinel"
        class="skinlib-sentinel min-h-14 py-4"
        aria-live="polite"
      >
        <Transition name="skinlib-message">
          <div v-if="loadingMore" key="loading-more" class="skinlib-sentinel-content">
            <AppIcon name="sync" class="motion-safe:animate-spin !text-base" />
            <span class="text-sm text-muted">{{ i18n.t('skinlib.loading_more') }}</span>
          </div>
          <div v-else-if="error" key="error" class="skinlib-sentinel-content">
            <span class="text-sm text-danger" role="alert">{{ error }}</span>
            <AppButton class="btn-sm" @click="loadMore">{{ i18n.t('common.retry') }}</AppButton>
          </div>
          <div v-else-if="hasMore" key="more" class="skinlib-sentinel-content">
            <AppButton class="btn-sm" @click="loadMore">{{ i18n.t('skinlib.load_more') }}</AppButton>
          </div>
          <div v-else key="end" class="skinlib-sentinel-content text-xs text-muted">
            {{ i18n.t('skinlib.loaded_all') }}
          </div>
        </Transition>
      </div>
    </section>
  </div>
</template>

<style scoped>
.skinlib-sentinel {
  display: grid;
  place-items: center;
}

.skinlib-sentinel-content {
  grid-area: 1 / 1;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

@media (prefers-reduced-motion: no-preference) {
  .skinlib-card-enter-active {
    transition: opacity 220ms ease-out, translate 220ms cubic-bezier(0.2, 0.7, 0.3, 1);
    transition-delay: var(--skinlib-card-delay, 0ms);
  }

  .skinlib-card-enter-from {
    opacity: 0;
    translate: 0 8px;
  }

  .skinlib-card-enter-active:focus-within {
    opacity: 1;
    translate: none;
    transition: none;
  }

  .skinlib-message-enter-active,
  .skinlib-message-leave-active {
    transition: opacity 160ms ease, translate 160ms ease;
  }

  .skinlib-message-enter-from,
  .skinlib-message-leave-to {
    opacity: 0;
    translate: 0 6px;
  }
}

.skinlib-message-leave-active {
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .resource-gallery {
    transition: none;
  }
}
</style>
