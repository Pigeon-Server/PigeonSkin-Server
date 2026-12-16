// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SearchSubmissionPanel from './SearchSubmissionPanel.vue';

const { api } = vi.hoisted(() => ({
  api: { searchSubmissions: vi.fn(), submitPublicTextures: vi.fn() },
}));
vi.mock('@/api', () => ({ adminApi: api, ApiError: Error }));
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ user: { value: { role: 'super_admin' } } }) }));
vi.mock('@/stores/i18n', () => ({
  useI18n: () => ({ t: (key: string, params?: Record<string, string>) => [key, ...Object.values(params ?? {})].join(' '), n: String }),
}));

afterEach(() => vi.resetAllMocks());

describe('Search submission settings', () => {
  it('queues one enabled engine from settings and reports an empty backfill for all engines', async () => {
    api.searchSubmissions.mockResolvedValue({
      root: 'https://skin.example.com',
      sitemapUrl: 'https://skin.example.com/sitemap.xml',
      queueConfigured: true,
      enabled: { google: true, bing: true, baidu: false },
      counts: [],
      recent: [],
    });
    api.submitPublicTextures.mockResolvedValueOnce({ queued: 1 }).mockResolvedValueOnce({ queued: 0 });
    const view = mount(SearchSubmissionPanel, { global: { stubs: {
      AppButton: { template: '<button><slot /></button>' }, AppIcon: true, CopyField: true,
    } } });
    const button = (label: string) => view.findAll('button').find(item => item.text() === label);
    await flushPromises();

    expect(button('integration.search.queue_engine Baidu')).toBeUndefined();
    await button('integration.search.queue_engine Google')!.trigger('click');
    await flushPromises();
    expect(api.submitPublicTextures).toHaveBeenNthCalledWith(1, 'google');
    expect(view.get('[role="status"]').text()).toBe('integration.search.queued 1');

    await button('integration.search.submit_all')!.trigger('click');
    await flushPromises();
    expect(api.submitPublicTextures).toHaveBeenNthCalledWith(2, undefined);
    expect(view.get('[role="status"]').text()).toBe('integration.search.queue_empty');
    view.unmount();
  });
});
