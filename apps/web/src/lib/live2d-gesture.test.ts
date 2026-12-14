// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Live2DModel } from 'pixi-live2d-display';
import { gestureDuration, playGesture } from '@/lib/live2d-gesture';

function fixture(coreModel: object) {
  const callbacks = new Set<() => void>();
  const internalModel = {
    coreModel,
    on: (event: string, fn: () => void) => { if (event === 'beforeModelUpdate') callbacks.add(fn); },
    off: (_: string, fn: () => void) => callbacks.delete(fn),
  };
  const sprite = { x: 120, y: 320, alpha: 1, position: { set(x: number, y: number) { sprite.x = x; sprite.y = y; } } };
  const model = Object.assign(sprite, { internalModel }) as unknown as Live2DModel;
  return { model, callbacks, render: () => callbacks.forEach(fn => fn()), setOpacity: (alpha: number) => { sprite.alpha = alpha; } };
}

describe('Live2D model gestures', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('renders a visible farewell pose before fading, then holds the end until cleanup', async () => {
    const setParamFloat = vi.fn();
    const ids = ['PARAM_ANGLE_Y', 'PARAM_EYE_L_OPEN', 'PARAM_EYE_R_OPEN', 'PARAM_ARM_L_A'];
    const { model, render, callbacks, setOpacity } = fixture({ setParamFloat, getModelContext: () => ({ _$pb: ids.map(id => ({ id })) }) });
    const bow = playGesture(model, 'farewell', true, setOpacity);
    setParamFloat.mockClear();
    vi.advanceTimersByTime(495);
    render();
    expect(setParamFloat.mock.calls).toEqual([[0, -29, 1], [1, 0, 1], [2, 0, 1], [3, 0, 1]]);
    expect(model.alpha).toBe(1);
    vi.advanceTimersByTime(gestureDuration.farewell - 495);
    await bow.finished;
    render();
    expect(model.alpha).toBe(0);
    expect(model.x).toBe(140);
    bow.cancel();
    expect(callbacks.size).toBe(0);
    expect(model.alpha).toBe(1);
    expect(model.x).toBe(120);
    const greet = playGesture(model, 'greet', false, setOpacity);
    setParamFloat.mockClear();
    render();
    expect(setParamFloat.mock.calls).toEqual([[0, -16, 1], [1, 1, 1], [2, 1, 1]]);
    expect(model.alpha).toBe(0);
    expect(model.y).toBe(340);
    vi.advanceTimersByTime(300);
    render();
    expect(model.alpha).toBe(1);
    expect(model.y).toBeLessThan(320);
    greet.cancel();
    await greet.finished;
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('moves both actors in matching directions with opposing gaze on a partial Cubism 4 rig', async () => {
    const setParameterValueByIndex = vi.fn();
    const { model, render, setOpacity } = fixture({ setParameterValueByIndex, getModel: () => ({ parameters: { ids: ['Other', 'ParamAngleX'] } }) });
    const pass = playGesture(model, 'pass', false, setOpacity);
    setParameterValueByIndex.mockClear();
    vi.advanceTimersByTime(gestureDuration.pass);
    await pass.finished;
    render();
    expect(setParameterValueByIndex).toHaveBeenCalledTimes(1);
    expect(setParameterValueByIndex.mock.calls[0]![0]).toBe(1);
    expect(setParameterValueByIndex.mock.calls[0]![1]).toBe(-24);
    expect(model.x).toBe(143);
    expect(model.alpha).toBe(0.8);
    pass.cancel();
    const receive = playGesture(model, 'receive', false, setOpacity);
    render();
    expect(setParameterValueByIndex).toHaveBeenLastCalledWith(1, 25, 1);
    expect(model.x).toBe(95);
    expect(model.alpha).toBe(0.25);
    vi.advanceTimersByTime(gestureDuration.receive);
    await receive.finished;
    expect(model.x).toBe(120);
    expect(model.alpha).toBe(1);
  });

  it('moves the model without inventing channels for an unsupported rig', () => {
    const setParamFloat = vi.fn();
    const { model, callbacks, render, setOpacity } = fixture({ setParamFloat, getModelContext: () => ({}) });
    const receive = playGesture(model, 'receive', false, setOpacity);
    render();
    expect(model.x).toBe(95);
    expect(setParamFloat).not.toHaveBeenCalled();
    receive.cancel();
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
