// @vitest-environment jsdom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Live2DDisplay } from '@pigeon-skin/shared/live2d';
import Live2DWidget from '@/components/live2d/Live2DWidget.vue';
import Live2DCanvas from '@/components/live2d/Live2DCanvas.vue';

const { fetchDisplay } = vi.hoisted(() => ({ fetchDisplay: vi.fn<() => Promise<Live2DDisplay>>() }));
const { act, stopVoice, copyFrame } = vi.hoisted(() => ({
  act: vi.fn<(kind: string) => Promise<void> | undefined>(), stopVoice: vi.fn(), copyFrame: vi.fn(() => true),
}));
vi.mock('@/api', () => ({ live2dApi: { display: fetchDisplay } }));
vi.mock('@/stores/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ isAdmin: { value: false } }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/composables/live2d-voice', () => ({ useLive2DVoice: () => ({ muted: { value: true } }) }));
vi.mock('@/components/live2d/Live2DCanvas.vue', async () => {
  const { defineComponent } = await import('vue');
  return {
    default: defineComponent({
      emits: ['ready', 'pending', 'error'],
      props: ['model'],
      methods: { act, stopVoice, copyFrame, cancelGesture() {} },
      mounted() { if (this.model.id === 'test') this.$emit('ready', { hasVoice: false }); },
      render() { return null; },
    }),
  };
});
vi.mock('@/components/live2d/Live2DToolbar.vue', () => ({
  default: { emits: ['hide'], template: '<button class="hide-widget" @click="$emit(\'hide\')">Hide</button>' },
}));

const enabled: Live2DDisplay = {
  enabled: true,
  modelId: 'test',
  model: { id: 'test', name: 'Test model', url: '/live2d/test.json', version: 2, builtin: true, sizeBytes: 0 },
};

enableAutoUnmount(afterEach);

async function changeModel(id: string) {
  fetchDisplay.mockResolvedValueOnce({ enabled: true, modelId: id, model: { ...enabled.model!, id, url: '/live2d/' + id + '.json' } });
  window.dispatchEvent(new Event('live2d-updated'));
  await flushPromises();
}

function renderWidget() {
  return mount(Live2DWidget, { global: { stubs: ['AppIcon'] } });
}

describe('Live2DWidget display polling', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    localStorage.clear();
    fetchDisplay.mockReset().mockResolvedValue(enabled);
    act.mockReset();
    copyFrame.mockClear();
    stopVoice.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('stops polling when hidden and refreshes and resumes when restored', async () => {
    const widget = renderWidget();
    await flushPromises();
    expect(fetchDisplay).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(2);

    await widget.get('.hide-widget').trigger('click');
    expect(localStorage.getItem('live2d-hidden')).toBe('true');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(2);

    await widget.get('.live2d-restore').trigger('click');
    await flushPromises();
    expect(fetchDisplay).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem('live2d-hidden')).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(4);
  });

  it('keeps overlay controls disabled until ready and removes the widget when the renderer fails', async () => {
    const widget = renderWidget();
    await flushPromises();
    const canvas = widget.getComponent(Live2DCanvas);
    expect(widget.get('.live2d-widget').classes()).toContain('is-ready');
    expect(widget.find('.hide-widget').exists()).toBe(true);

    canvas.vm.$emit('pending');
    await flushPromises();
    expect(widget.get('.live2d-widget').attributes('aria-hidden')).toBe('true');
    expect(widget.get('.live2d-widget').classes()).not.toContain('is-ready');
    expect(widget.find('.hide-widget').exists()).toBe(false);

    canvas.vm.$emit('error', new Error('model load failed'));
    await flushPromises();
    expect(widget.find('.live2d-widget').exists()).toBe(false);
  });

  it('waits for a silent farewell before removing the model and restoring the button', async () => {
    const widget = renderWidget();
    await flushPromises();
    expect(act).toHaveBeenCalledWith('greet');
    let finish!: () => void;
    act.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await widget.get('.hide-widget').trigger('click');
    expect(act).toHaveBeenLastCalledWith('farewell');
    expect(stopVoice).toHaveBeenCalledOnce();
    expect(widget.get('.live2d-widget').attributes('inert')).toBeDefined();
    expect(widget.find('.live2d-restore').exists()).toBe(false);
    finish();
    await flushPromises();
    expect(widget.find('.live2d-widget').exists()).toBe(false);
    expect(widget.find('.live2d-restore').exists()).toBe(true);
  });

  it('keeps the last pose until the newest model takes over', async () => {
    const widget = mount(Live2DWidget, { attachTo: document.body, global: { stubs: ['AppIcon'] } });
    await flushPromises();
    await changeModel('second');
    expect(act).toHaveBeenLastCalledWith('pass');
    expect(copyFrame).toHaveBeenCalledOnce();
    const second = widget.getComponent(Live2DCanvas);
    expect(widget.get('.live2d-still').isVisible()).toBe(true);
    expect(widget.find('.hide-widget').exists()).toBe(false);
    await changeModel('third');
    second.vm.$emit('ready', { hasVoice: false });
    await flushPromises();
    expect(widget.get('.live2d-still').isVisible()).toBe(true);
    expect(widget.findAllComponents(Live2DCanvas)).toHaveLength(1);
    let received!: () => void;
    act.mockImplementationOnce(() => new Promise<void>(resolve => { received = resolve; }));
    widget.getComponent(Live2DCanvas).vm.$emit('ready', { hasVoice: true });
    await flushPromises();
    expect(widget.get('.live2d-still').isVisible()).toBe(true);
    expect(widget.get('.live2d-widget').attributes('inert')).toBeUndefined();
    expect(act).toHaveBeenLastCalledWith('receive');
    received();
    await flushPromises();
    expect(widget.get('.live2d-still').isVisible()).toBe(false);
  });

  it('removes the held pose on load failure', async () => {
    const widget = renderWidget();
    await flushPromises();
    await changeModel('broken');
    widget.getComponent(Live2DCanvas).vm.$emit('error', new Error('broken'));
    await flushPromises();
    expect(widget.find('.live2d-widget').exists()).toBe(false);
  });

  it('keeps status events working while hidden without restarting periodic requests', async () => {
    localStorage.setItem('live2d-hidden', 'true');
    const widget = renderWidget();
    await flushPromises();
    expect(widget.find('.live2d-restore').exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(1);

    fetchDisplay.mockResolvedValueOnce({ enabled: false, modelId: '', model: null });
    window.dispatchEvent(new Event('live2d-updated'));
    await flushPromises();
    expect(widget.find('.live2d-restore').exists()).toBe(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(widget.find('.live2d-restore').exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(3);
  });

  it('does not restart polling when an existing request finishes after hiding', async () => {
    const widget = renderWidget();
    await flushPromises();
    let finish!: (result: Live2DDisplay) => void;
    fetchDisplay.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(2);

    await widget.get('.hide-widget').trigger('click');
    finish(enabled);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(2);
  });

  it('retries a failed hidden mount once and then remains idle', async () => {
    localStorage.setItem('live2d-hidden', 'true');
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('network failure');
    fetchDisplay.mockRejectedValueOnce(error);
    const widget = renderWidget();
    await flushPromises();
    expect(reportError).toHaveBeenCalledWith('Live2D display settings failed to load', error);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(widget.find('.live2d-restore').exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(2);
  });

  it('does not keep retrying when the hidden bootstrap and its retry both fail', async () => {
    localStorage.setItem('live2d-hidden', 'true');
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('network failure');
    fetchDisplay.mockRejectedValue(error);
    const widget = renderWidget();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(180_000);

    expect(widget.find('.live2d-restore').exists()).toBe(false);
    expect(fetchDisplay).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it('preserves the restore button when a hidden status update fails', async () => {
    localStorage.setItem('live2d-hidden', 'true');
    const widget = renderWidget();
    await flushPromises();
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('network failure');
    fetchDisplay.mockRejectedValueOnce(error);
    window.dispatchEvent(new Event('live2d-updated'));
    await flushPromises();
    expect(reportError).toHaveBeenCalledWith('Live2D display settings failed to load', error);
    expect(widget.find('.live2d-restore').exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(2);
  });

  it('retries after a failed refresh on restore', async () => {
    localStorage.setItem('live2d-hidden', 'true');
    const widget = renderWidget();
    await flushPromises();
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('network failure');
    fetchDisplay.mockRejectedValueOnce(error);

    await widget.get('.live2d-restore').trigger('click');
    await flushPromises();
    expect(reportError).toHaveBeenCalledWith('Live2D display settings failed to load', error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchDisplay).toHaveBeenCalledTimes(3);
    expect(widget.find('.live2d-widget').exists()).toBe(true);
  });
});
