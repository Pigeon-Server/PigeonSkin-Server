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

vi.mock('@/lib/live2d', () => ({ loadLive2DCore: fixture.loadCore, motionVoice: vi.fn(), selectTapMotion: vi.fn() }));
vi.mock('@/stores/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/composables/live2d-voice', async () => {
  const { ref } = await import('vue');
  return { useLive2DVoice: () => ({ muted: ref(true), toggle: vi.fn() }) };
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
  internalModel: { localTransform: { tx: 0, ty: 0 }, motionManager: { definitions: {} } },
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
  beforeEach(() => {
    vi.clearAllMocks();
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

  it('skips pose changes and farewell delays for reduced motion', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const wrapper = renderCanvas();
    await flushPromises();
    expect(wrapper.emitted('ready')).toHaveLength(1);
    expect(wrapper.vm.act('greet')).toBeUndefined();
    expect(wrapper.vm.act('farewell')).toBeUndefined();
  });

  it('copies only a ready frame and tolerates unavailable 2D canvases', async () => {
    const wrapper = renderCanvas();
    const target = document.createElement('canvas');
    const drawImage = vi.fn();
    const pixels = { drawImage, globalAlpha: 1 };
    const context = vi.spyOn(target, 'getContext').mockReturnValue(pixels as unknown as CanvasRenderingContext2D);
    expect(wrapper.vm.copyFrame(target)).toBe(false);
    await flushPromises();
    wrapper.get('canvas').element.style.opacity = '0.8';
    expect(wrapper.vm.copyFrame(target)).toBe(true);
    expect(drawImage).toHaveBeenCalledWith(wrapper.get('canvas').element, 0, 0);
    expect(pixels.globalAlpha).toBe(0.8);
    context.mockReturnValue(null);
    expect(wrapper.vm.copyFrame(target)).toBe(false);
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
});
