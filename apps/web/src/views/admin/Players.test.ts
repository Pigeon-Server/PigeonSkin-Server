// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdminPlayers from './Players.vue';
import { accessToken } from '@/lib/token-store';
import type { adminApi } from '@/api';

const { players, requestBlob } = vi.hoisted(() => ({ players: vi.fn(), requestBlob: vi.fn() }));
vi.mock('@/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api')>()),
  adminApi: { players },
  requestBlob,
}));
vi.mock('@/stores/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

type Row = Awaited<ReturnType<typeof adminApi.players>>['items'][number];
const player: Row = {
  id: 7, name: 'Test Player', ownerId: 2, ownerName: 'Owner', updatedAt: 0,
  skinTextureId: 1, skinHash: 'a'.repeat(64), skinModel: 'slim', skinVisibility: 'private',
  capeTextureId: 2, capeHash: 'b'.repeat(64), capeVisibility: 'public',
};

function mountPlayers(row: Row) {
  players.mockResolvedValue({ items: [row], totalPages: 1 });
  return mount(AdminPlayers, { global: { stubs: {
    AppButton: true, AppIcon: true, AppSkeleton: true, PageHeader: true, SearchExpressionField: true, AppDialog: true,
    AppForm: true, AppInput: true, AppNumberField: true,
  } } });
}

beforeEach(() => {
  accessToken.value = 'test-session';
  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: vi.fn(() => 'blob:private-thumbnail'),
    revokeObjectURL: vi.fn(),
  }));
});

afterEach(() => {
  accessToken.value = '';
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('Admin player thumbnails', () => {
  it('uses an authenticated fetch for a private skin but leaves the public cape directly cacheable', async () => {
    requestBlob.mockResolvedValue(new Blob(['image']));
    const view = mountPlayers(player);
    await flushPromises();
    expect(requestBlob).toHaveBeenCalledTimes(1);
    expect(requestBlob).toHaveBeenCalledWith(expect.stringContaining(`/preview/${player.skinHash}?`), { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(view.findAll('img').map(image => image.attributes('src'))).toEqual(['blob:private-thumbnail', expect.stringContaining(`/preview/${player.capeHash}?`)]);
    view.unmount();
  });

  it('does not fall back to a guest request when a private cape thumbnail is denied', async () => {
    requestBlob.mockRejectedValue(new Error('Not found'));
    const view = mountPlayers({ ...player, skinVisibility: 'public', capeVisibility: 'private' });
    await flushPromises();
    const [skin, cape] = view.findAll('img');
    expect(skin?.attributes('src')).toContain(`/preview/${player.skinHash}?`);
    expect(cape?.attributes('src')).toBeUndefined();
    expect(cape?.attributes('data-media-state')).toBe('error');
    expect(requestBlob).toHaveBeenCalledWith(expect.stringContaining(`/preview/${player.capeHash}?`), expect.anything());
    view.unmount();
  });
});
