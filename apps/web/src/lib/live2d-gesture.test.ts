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
    const setPartsOpacity = vi.fn();
    const ids = ['PARAM_ANGLE_Y', 'PARAM_EYE_L_OPEN', 'PARAM_EYE_R_OPEN', 'PARAM_ARM_L_B', 'PARAM_ARM_R_B'];
    const parts = ['PARTS_ARM_01_L', 'PARTS_ARM_02_L', 'PARTS_ARM_01_R', 'PARTS_ARM_02_R'];
    const { model, render, callbacks, setOpacity } = fixture({
      setParamFloat, setPartsOpacity, getPartsDataIndex: (part: string) => parts.indexOf(part),
      getPartsOpacity: (index: number) => index % 2 === 0 ? 1 : 0,
      getModelContext: () => ({ _$pb: ids.map(id => ({ id })) }),
    });
    const bow = playGesture(model, 'farewell', true, setOpacity);
    setParamFloat.mockClear();
    vi.advanceTimersByTime(715);
    render();
    expect(setParamFloat).toHaveBeenCalledWith(0, expect.closeTo(-29, 2), 1);
    expect(setParamFloat.mock.calls.slice(1)).toEqual([[1, 0, 1], [2, 0, 1], [3, -8, 1], [4, -5, 1]]);
    expect(setPartsOpacity.mock.calls.slice(-4)).toEqual([[0, 0], [1, 1], [2, 0], [3, 1]]);
    expect(model.alpha).toBe(1);
    vi.advanceTimersByTime(gestureDuration.farewell - 715);
    await bow.finished;
    render();
    expect(model.alpha).toBe(0);
    expect(model.x).toBe(120);
    bow.cancel();
    expect(callbacks.size).toBe(0);
    expect(model.alpha).toBe(1);
    expect(model.x).toBe(120);
    expect(setPartsOpacity.mock.calls.slice(-4)).toEqual([[0, 1], [1, 0], [2, 1], [3, 0]]);
    const greet = playGesture(model, 'greet', false, setOpacity);
    setParamFloat.mockClear();
    render();
    expect(setParamFloat.mock.calls).toEqual([[0, -13, 1], [1, 1, 1], [2, 1, 1]]);
    expect(model.alpha).toBe(0);
    expect(model.y).toBe(320);
    vi.advanceTimersByTime(330);
    render();
    expect(model.alpha).toBe(1);
    expect(model.y).toBe(320);
    greet.cancel();
    await greet.finished;
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the departing actor in place and visible until the arriving actor is ready', async () => {
    const setParameterValueByIndex = vi.fn();
    const { model, render, setOpacity } = fixture({ setParameterValueByIndex, getModel: () => ({ parameters: { ids: ['Other', 'ParamAngleX'] } }) });
    const pass = playGesture(model, 'pass', false, setOpacity);
    setParameterValueByIndex.mockClear();
    vi.advanceTimersByTime(gestureDuration.pass);
    await pass.finished;
    render();
    expect(setParameterValueByIndex).toHaveBeenCalledTimes(1);
    expect(setParameterValueByIndex.mock.calls[0]![0]).toBe(1);
    expect(setParameterValueByIndex.mock.calls[0]![1]).toBe(0);
    expect(model.x).toBe(120);
    expect(model.alpha).toBe(1);
    pass.cancel();
    const receive = playGesture(model, 'receive', false, setOpacity);
    render();
    expect(setParameterValueByIndex).toHaveBeenLastCalledWith(1, 17, 1);
    expect(model.x).toBe(120);
    expect(model.alpha).toBe(0);
    vi.advanceTimersByTime(gestureDuration.receive);
    await receive.finished;
    expect(model.x).toBe(120);
    expect(model.alpha).toBe(1);
  });

  it('does not invent channels or move the model for an unsupported rig', () => {
    const setParamFloat = vi.fn();
    const { model, callbacks, render, setOpacity } = fixture({ setParamFloat, getModelContext: () => ({}) });
    const receive = playGesture(model, 'receive', false, setOpacity);
    render();
    expect(model.x).toBe(120);
    expect(setParamFloat).not.toHaveBeenCalled();
    receive.cancel();
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
