// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BackgroundTasks from './BackgroundTasks.vue';

const { api, user } = vi.hoisted(() => ({
  api: {
    aiJobs: vi.fn(), aiQuota: vi.fn(), searchSubmissionRecords: vi.fn(),
    searchSubmissions: vi.fn(), submitPublicTextures: vi.fn(), retrySearchSubmissions: vi.fn(),
  },
  user: { value: { role: 'super_admin' } },
}));
vi.mock('@/api', () => ({ adminApi: api, ApiError: Error }));
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ user }) }));
vi.mock('@/stores/i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, string>) => [key, ...Object.values(params ?? {})].join(' '),
    n: String,
  }),
}));

async function openSearch(role = 'super_admin') {
  user.value.role = role;
  api.aiJobs.mockResolvedValue({ items: [], total: 0, totalPages: 1 });
  api.aiQuota.mockResolvedValue({ paused: false });
  api.searchSubmissionRecords.mockResolvedValue({ items: [], total: 0, totalPages: 1 });
  api.searchSubmissions.mockResolvedValue({ root: 'https://skin.example.com', enabled: { google: true, bing: true, baidu: true } });
  const view = mount(BackgroundTasks, { global: { stubs: {
    AppButton: { template: '<button><slot /></button>' },
    AppSelect: true, PageHeader: true, AppPagination: true, AppSkeleton: true, RouterLink: true,
  } } });
  await flushPromises();
  await view.findAll('button').find(button => button.text() === 'admin.tasks_search_submissions')!.trigger('click');
  await flushPromises();
  return view;
}

afterEach(() => vi.resetAllMocks());

describe('Search submission tasks', () => {
  it.each([['google', 'Google'], ['bing', 'Bing'], ['baidu', 'Baidu']])('queues only %s from an empty table and shows the actual count or no new jobs', async (engine, name) => {
    api.submitPublicTextures.mockResolvedValueOnce({ queued: 5 }).mockResolvedValueOnce({ queued: 0 });
    const view = await openSearch();
    const queueEngine = () => view.findAll('button').find(button => button.text() === `integration.search.queue_engine ${name}`)!;
    await queueEngine().trigger('click');
    await flushPromises();
    expect(api.submitPublicTextures.mock.calls).toEqual([[engine]]);
    expect(view.get('[role="status"]').text()).toBe('integration.search.queued 5');
    await queueEngine().trigger('click');
    await flushPromises();
    expect(view.get('[role="status"]').text()).toBe('integration.search.queue_empty');
    view.unmount();
  });

  it('shows existing errors and keeps retry distinct from enqueue for ordinary admins', async () => {
    api.retrySearchSubmissions.mockResolvedValue({ reset: 0 });
    const view = await openSearch('admin');
    expect(view.findAll('button').some(button => button.text().includes('queue_engine'))).toBe(false);
    api.searchSubmissionRecords.mockResolvedValue({ items: [{ engine: 'bing', textureId: 5, status: 'failed', attempts: 5, error: 'http_429' }, { engine: 'google', textureId: 0, status: 'submitted', attempts: 1, error: null }], totalPages: 1 });
    await view.findAll('button').find(button => button.text() === 'admin.task_retry Bing')!.trigger('click');
    await flushPromises();
    expect(api.retrySearchSubmissions).toHaveBeenCalledWith('bing');
    expect(api.submitPublicTextures).not.toHaveBeenCalled();
    expect(view.get('[role="status"]').text()).toBe('integration.search.retry_empty');
    expect(view.get('[title="http_429"]').text()).toBe('http_429');
    expect(view.text()).toContain('/sitemap.xml');
    expect(view.text()).toContain('/skinlib/5');
    view.unmount();
  });
});
