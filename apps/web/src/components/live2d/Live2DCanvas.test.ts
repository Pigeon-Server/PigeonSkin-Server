// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Live2DModelInfo } from '@pigeon-skin/shared/live2d';
import Live2DCanvas from '@/components/live2d/Live2DCanvas.vue';

const fixture = vi.hoisted(() => ({
  loadCore: vi.fn<() => Promise<void>>(),
  render: vi.fn(),
  destroy: vi.fn(),
  emitModel: vi.fn(),
  modelFrom: vi.fn(),
}));

vi.mock('@/lib/live2d', () => ({ loadLive2DCore: fixture.loadCore, motionVoice: vi.fn((definition: { sound?: string }) => definition.sound), selectTapMotion: vi.fn((_areas, groups: string[]) => groups[0]) }));
vi.mock('@/stores/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/composables/live2d-voice', async () => {
  const { ref } = await import('vue');
  return { useLive2DVoice: () => ({ muted: ref(false), toggle: vi.fn() }) };
});
vi.mock('@/components/live2d/Live2DToolbar.vue', () => ({ default: { template: '<button type="button">Tools</button>' } }));
vi.mock('pixi.js', () => ({
  Application: class {
    ticker: { add: ReturnType<typeof vi.fn>; deltaMS: number } | null = { add: vi.fn(), deltaMS: 0 };
    renderer = { CONTEXT_UID: 1, gl: { isContextLost: () => false, isTexture: () => true } };
    stage = { addChild: vi.fn() };
    render = fixture.render;
    start() {}
    stop() {}
    destroy() { fixture.destroy(); this.ticker = null; }
  },
  Ticker: {},
  utils: { isWebGLSupported: () => true, TextureCache: {}, BaseTextureCache: {} },
}));
vi.mock('pixi-live2d-display/cubism2', () => ({
  Live2DModel: { registerTicker: vi.fn(), fromSync: fixture.modelFrom },
  Cubism2ModelSettings: class {},
  MotionPreloadStrategy: { IDLE: 0 },
  MotionPriority: { FORCE: 0 },
  config: { sound: false },
}));

const model: Live2DModelInfo = { id: 'test', name: 'Test model', url: '/live2d/test.json', version: 2, builtin: true, sizeBytes: 0 };
const fetchMock = vi.fn<typeof fetch>();
const loadedModel = {
  textures: [{ valid: true, baseTexture: { valid: true, _glTextures: { 1: { texture: {} } } } }],
  internalModel: {
    localTransform: { tx: 0, ty: 0 },
    motionManager: {
      definitions: {} as Record<string, { sound?: string }[]>,
      motionGroups: {} as Record<string, unknown[]>,
      settings: { resolveURL: (file: string) => '/live2d/' + file },
      groups: { idle: 'idle' },
      loadMotion: vi.fn(),
    },
  },
  motion: vi.fn().mockResolvedValue(true),
  hitTest: () => ['head'],
  scale: { set: vi.fn() }, anchor: { set: vi.fn() }, position: { set: vi.fn() },
  width: 200, height: 300, update: vi.fn(), destroy: vi.fn(),
};
const makeBlob = vi.fn();
const releaseBlob = vi.fn();

let current: VueWrapper | undefined;
function renderCanvas(options: { showLoading?: boolean; allowTransform?: boolean } = {}) {
  const wrapper = mount(Live2DCanvas, { props: { model, ...options }, global: { stubs: ['AppDialog'] } });
  current = wrapper;
  return wrapper;
}

describe('Live2DCanvas readiness', () => {
  it('keeps the renderer for equivalent model objects and rebuilds on a new URL', async () => {
    const wrapper = renderCanvas();
    await flushPromises();
    expect(fixture.modelFrom).toHaveBeenCalledTimes(1);
    await wrapper.setProps({ model: { ...model, name: 'Updated title' } });
    await flushPromises();
    expect(fixture.modelFrom).toHaveBeenCalledTimes(1);
    expect(fixture.destroy).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(Response.json({ textures: ['test.png'] }));
    fetchMock.mockResolvedValueOnce(new Response('test-png'));
    await wrapper.setProps({ model: { ...model, url: '/live2d/new.json' } });
    await flushPromises();
    expect(fixture.modelFrom).toHaveBeenCalledTimes(2);
    expect(fixture.destroy).toHaveBeenCalledTimes(1);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    loadedModel.motion.mockReset().mockResolvedValue(true);
    loadedModel.internalModel.motionManager.definitions = {};
    loadedModel.internalModel.motionManager.motionGroups = {};
    loadedModel.internalModel.motionManager.loadMotion.mockReset();
    vi.stubGlobal('fetch', fetchMock.mockReset());
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const url = window.URL;
    vi.stubGlobal('URL', class extends url {
      static override createObjectURL = makeBlob.mockReturnValue('blob:test');
      static override revokeObjectURL = releaseBlob;
    });
    fixture.loadCore.mockReset().mockResolvedValue(undefined);
    fixture.modelFrom.mockReset().mockImplementation((_settings, options: { onLoad: () => void }) => {
      options.onLoad();
      return loadedModel;
    });
    fetchMock.mockResolvedValueOnce(Response.json({ textures: ['test.png'] }));
    fetchMock.mockResolvedValueOnce(new Response('test-png', { headers: { 'content-type': 'image/png' } }));
  });

  afterEach(() => {
    current?.unmount();
    current = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('leaves the public canvas invisible and unfocusable while loading', async () => {
    fixture.loadCore.mockReturnValueOnce(new Promise(() => {}));
    const wrapper = renderCanvas({ showLoading: false });
    await flushPromises();
    const canvas = wrapper.get('canvas');
    expect(canvas.classes()).not.toContain('ready');
    expect(canvas.attributes('aria-hidden')).toBe('true');
    expect(canvas.attributes('tabindex')).toBe('-1');
    expect(wrapper.find('[role="status"]').exists()).toBe(false);
    expect(wrapper.emitted('ready')).toBeUndefined();
  });

  it('reveals the canvas after rendering and hides it again on context loss', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wrapper = renderCanvas({ allowTransform: true });
    await flushPromises();
    const canvas = wrapper.get('canvas');
    expect(fixture.render).toHaveBeenCalledTimes(1);
    expect(canvas.classes()).toContain('ready');
    expect(canvas.attributes('tabindex')).toBe('0');
    expect(wrapper.emitted('ready')).toEqual([[{ hasVoice: false }]]);

    await canvas.trigger('webglcontextlost');
    expect(canvas.classes()).not.toContain('ready');
    expect(wrapper.isVisible()).toBe(false);
    expect(wrapper.find('button').exists()).toBe(false);
    expect(wrapper.emitted('error')).toHaveLength(1);
    expect(logged).toHaveBeenCalledWith('Live2D rendering failed', model.url, expect.any(Error));
  });

  it('treats a model fetch timeout as failure rather than revealing an empty canvas', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const timeout = new DOMException('Timed out', 'TimeoutError');
    fetchMock.mockReset().mockRejectedValueOnce(timeout);
    const wrapper = renderCanvas({ showLoading: false });
    await flushPromises();
    expect(wrapper.isVisible()).toBe(false);
    expect(wrapper.get('canvas').classes()).not.toContain('ready');
    expect(wrapper.emitted('ready')).toBeUndefined();
    expect(wrapper.emitted('error')).toEqual([[timeout]]);
    expect(fixture.destroy).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('Live2D model failed to load', model.url, timeout);
  });

  it('does not reveal the widget if the first frame cannot be drawn', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('GPU render failed');
    fixture.render.mockImplementationOnce(() => { throw error; });
    const wrapper = renderCanvas({ showLoading: false });
    await flushPromises();
    expect(wrapper.isVisible()).toBe(false);
    expect(wrapper.emitted('ready')).toBeUndefined();
    expect(wrapper.emitted('error')).toEqual([[error]]);
    expect(logged).toHaveBeenCalledWith('Live2D rendering failed', model.url, error);
  });

  it('cancels pending model initialization on unmount and releases the renderer and texture URLs once', async () => {
    fixture.modelFrom.mockReturnValueOnce({ emit: fixture.emitModel });
    const wrapper = renderCanvas({ showLoading: false });
    await flushPromises();
    expect(fixture.modelFrom).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    current = undefined;
    await flushPromises();

    expect(wrapper.emitted('error')).toBeUndefined();
    expect(wrapper.emitted('ready')).toBeUndefined();
    expect(fixture.emitModel).toHaveBeenCalledWith('destroy');
    expect(fixture.destroy).toHaveBeenCalledTimes(1);
    expect(releaseBlob).toHaveBeenCalledTimes(1);
    expect(releaseBlob).toHaveBeenCalledWith('blob:test');
  });
  async function renderVoicedCanvas(cached = true) {
    const manager = loadedModel.internalModel.motionManager;
    manager.definitions = { tap: [{ sound: 'voice.mp3' }] };
    if (cached) manager.motionGroups = { tap: [{}] };
    const player = vi.spyOn(HTMLMediaElement.prototype, 'play');
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const wrapper = renderCanvas();
    await flushPromises();
    return { canvas: wrapper.get('canvas'), manager, player };
  }

  it('waits for an uncached motion to finish loading and for the voice to start before animating', async () => {
    const { canvas, manager, player } = await renderVoicedCanvas(false);
    let decoded!: (value: object) => void;
    manager.loadMotion.mockImplementation(() => new Promise(resolve => { decoded = resolve; }));
    let audible!: () => void;
    player.mockImplementation(() => new Promise<void>(resolve => { audible = resolve; }));

    await canvas.trigger('click');
    expect(manager.loadMotion).toHaveBeenCalledWith('tap', 0);
    expect(player).not.toHaveBeenCalled();
    decoded({});
    await flushPromises();
    expect(player).toHaveBeenCalledOnce();
    expect(loadedModel.motion).not.toHaveBeenCalled();
    audible();
    await flushPromises();
    expect(loadedModel.motion).toHaveBeenCalledOnce();
  });

  it('falls back to animation when playback is rejected or hangs', async () => {
    const { canvas, player } = await renderVoicedCanvas();
    player.mockRejectedValueOnce(new DOMException('Voice cancelled', 'AbortError'));
    await canvas.trigger('click');
    await flushPromises();
    expect(loadedModel.motion).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    let latePlayback!: () => void;
    player.mockImplementationOnce(() => new Promise<void>(resolve => { latePlayback = resolve; }));
    await canvas.trigger('click');
    expect(loadedModel.motion).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(loadedModel.motion).toHaveBeenCalledTimes(2);
    latePlayback();
    await vi.advanceTimersByTimeAsync(0);
    expect(loadedModel.motion).toHaveBeenCalledTimes(2);
  });

  it('does not let a superseded voice cancel the new request or start a stale motion', async () => {
    const { canvas, player } = await renderVoicedCanvas();
    const media: HTMLAudioElement[] = [];
    const audible: (() => void)[] = [];
    player.mockImplementation(function (this: HTMLAudioElement) {
      media.push(this);
      return new Promise<void>(resolve => audible.push(resolve));
    });
    await canvas.trigger('click');
    await canvas.trigger('click');
    expect(media).toHaveLength(2);
    expect(media[0]?.hasAttribute('src')).toBe(false);
    audible[0]?.();
    await flushPromises();
    expect(loadedModel.motion).not.toHaveBeenCalled();
    expect(media[1]?.getAttribute('src')).toBe('/live2d/voice.mp3');
    audible[1]?.();
    await flushPromises();
    expect(loadedModel.motion).toHaveBeenCalledOnce();
  });

  it('does not let the previous voice fade change the new media source or volume', async () => {
    const { canvas, player } = await renderVoicedCanvas();
    const media: HTMLAudioElement[] = [];
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockReturnValue(false);
    player.mockImplementation(function (this: HTMLAudioElement) {
      media.push(this);
      return Promise.resolve();
    });
    await canvas.trigger('click');
    await flushPromises();
    await canvas.trigger('click');
    await vi.waitFor(() => expect(media[0]?.hasAttribute('src')).toBe(false));
    expect(loadedModel.motion).toHaveBeenCalledTimes(2);
    expect(media[1]?.getAttribute('src')).toBe('/live2d/voice.mp3');
    expect(media[1]?.volume).toBe(1);
  });

  it('animates a soundless motion immediately without waiting on audio', async () => {
    const { canvas, manager, player } = await renderVoicedCanvas(false);
    manager.definitions = { tap: [{}] };
    await canvas.trigger('click');
    expect(player).not.toHaveBeenCalled();
    expect(manager.loadMotion).not.toHaveBeenCalled();
    expect(loadedModel.motion).toHaveBeenCalledOnce();
  });

  it('cancels a pending voiced action when the tab becomes hidden', async () => {
    const { canvas, player } = await renderVoicedCanvas();
    let audible!: () => void;
    player.mockImplementation(() => new Promise<void>(resolve => { audible = resolve; }));
    await canvas.trigger('click');
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    audible();
    await flushPromises();
    expect(loadedModel.motion).not.toHaveBeenCalled();
  });

});
