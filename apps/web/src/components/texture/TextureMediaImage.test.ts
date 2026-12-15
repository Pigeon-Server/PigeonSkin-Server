// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import TextureMediaImage from './TextureMediaImage.vue';
import { accessToken } from '@/lib/token-store';

const { requestBlob } = vi.hoisted(() => ({ requestBlob: vi.fn() }));
vi.mock('@/api', () => ({ requestBlob }));
const currentUser = ref<{ id: number } | null>(null);
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ user: currentUser }) }));

const path = '/preview/' + 'a'.repeat(64) + '?kind=skin&model=slim';
const createUrl = vi.fn(() => 'blob:private-texture');
const revokeUrl = vi.fn();

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: createUrl,
    revokeObjectURL: revokeUrl,
  }));
  accessToken.value = 'session';
  currentUser.value = { id: 1 };
  requestBlob.mockResolvedValue(new Blob(['image'], { type: 'image/png' }));
});

afterEach(() => {
  accessToken.value = '';
  currentUser.value = null;
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  createUrl.mockReturnValue('blob:private-texture');
});

describe('TextureMediaImage', () => {
  it('keeps public images as native cacheable links without authenticated fetch', async () => {
    const wrapper = mount(TextureMediaImage, { props: { path, alt: 'test', privateTexture: false, lazy: true } });
    await flushPromises();
    expect(wrapper.attributes('src')).toBe(path);
    expect(wrapper.attributes('loading')).toBe('lazy');
    expect(wrapper.classes()).not.toContain('invisible');
    expect(requestBlob).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('tracks public image loading and failure separately from the list request', async () => {
    const wrapper = mount(TextureMediaImage, { props: { path, alt: 'test', privateTexture: false } });
    expect(wrapper.attributes('data-media-state')).toBe('loading');
    await wrapper.trigger('load');
    expect(wrapper.attributes('data-media-state')).toBe('ready');

    const previous = wrapper.element;
    await wrapper.setProps({ path: '/preview/another' });
    expect(wrapper.element).not.toBe(previous);
    expect(wrapper.attributes('data-media-state')).toBe('loading');
    previous.dispatchEvent(new Event('load'));
    await flushPromises();
    expect(wrapper.attributes('data-media-state')).toBe('loading');
    await wrapper.trigger('error');
    expect(wrapper.attributes('data-media-state')).toBe('error');
    expect(requestBlob).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('recognizes an already cached image even without a new load event', async () => {
    const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    const width = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(64);
    try {
      const wrapper = mount(TextureMediaImage, { props: { path, alt: 'test', privateTexture: false } });
      await flushPromises();
      expect(wrapper.attributes('data-media-state')).toBe('ready');
      wrapper.unmount();
    } finally {
      complete.mockRestore();
      width.mockRestore();
    }
  });

  it('loads private images with authenticated fetch and revokes their URLs on logout', async () => {
    const wrapper = mount(TextureMediaImage, { props: { path, alt: 'test', privateTexture: true } });
    expect(wrapper.attributes('src')).toBeUndefined();
    expect(wrapper.classes()).toContain('invisible');
    await flushPromises();
    expect(requestBlob).toHaveBeenCalledWith(path, { cache: 'no-store', signal: expect.any(AbortSignal) });
    expect(wrapper.attributes('src')).toBe('blob:private-texture');
    expect(wrapper.classes()).not.toContain('invisible');

    // Renewing the same session does not redownload already visible private tiles.
    accessToken.value = 'renewed-session';
    await flushPromises();
    expect(requestBlob).toHaveBeenCalledTimes(1);
    accessToken.value = '';
    await flushPromises();
    expect(revokeUrl).toHaveBeenCalledWith('blob:private-texture');
    expect(wrapper.attributes('src')).toBeUndefined();
    expect(wrapper.classes()).toContain('invisible');
    wrapper.unmount();
  });

  it('keeps the lazy image box observable without showing an empty image during the download', async () => {
    let observed: IntersectionObserverCallback | undefined;
    const observe = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { observed = callback; }
      observe = observe;
      unobserve = vi.fn();
      disconnect = vi.fn();
    });
    let complete: (value: Blob) => void = () => {};
    requestBlob.mockReturnValueOnce(new Promise<Blob>(resolve => { complete = resolve; }));
    const wrapper = mount(TextureMediaImage, { props: { path, alt: 'test', privateTexture: true, lazy: true } });
    await flushPromises();
    expect(observe).toHaveBeenCalledWith(wrapper.element);
    expect(requestBlob).not.toHaveBeenCalled();
    expect(wrapper.classes()).toContain('invisible');
    expect(wrapper.attributes('data-media-state')).toBe('idle');

    observed?.([{ target: wrapper.element, isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver);
    await flushPromises();
    expect(requestBlob).toHaveBeenCalledTimes(1);
    expect(wrapper.attributes('src')).toBeUndefined();
    expect(wrapper.classes()).toContain('invisible');
    expect(wrapper.attributes('data-media-state')).toBe('loading');

    complete(new Blob(['preview bytes'], { type: 'image/png' }));
    await flushPromises();
    expect(wrapper.attributes('src')).toBe('blob:private-texture');
    expect(wrapper.classes()).not.toContain('invisible');
    expect(wrapper.attributes('data-media-state')).toBe('loading');
    await wrapper.trigger('load');
    expect(wrapper.attributes('data-media-state')).toBe('ready');
    wrapper.unmount();
  });

  it('ignores late bytes returned after unmount and aborts in-flight private fetches', async () => {
    let complete: (value: Blob) => void = () => {};
    requestBlob.mockReturnValueOnce(new Promise<Blob>(resolve => { complete = resolve; }));
    const wrapper = mount(TextureMediaImage, { props: { path, alt: 'test', privateTexture: true } });
    const signal: AbortSignal = requestBlob.mock.calls[0]?.[1]?.signal;
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    complete(new Blob(['late private bytes']));
    await flushPromises();
    expect(createUrl).not.toHaveBeenCalled();
  });

  it('does not fall back to a direct request if the viewer is denied', async () => {
    requestBlob.mockRejectedValueOnce(new Error('not found'));
    const wrapper = mount(TextureMediaImage, { props: { path, alt: 'test', privateTexture: true } });
    await flushPromises();
    expect(wrapper.attributes('src')).toBeUndefined();
    expect(createUrl).not.toHaveBeenCalled();
    expect(wrapper.classes()).not.toContain('invisible');
    expect(wrapper.attributes('data-media-state')).toBe('error');
    wrapper.unmount();
  });
});
