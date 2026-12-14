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
  const model = { internalModel } as unknown as Live2DModel;
  return { model, callbacks, render: () => callbacks.forEach(fn => fn()) };
}

describe('Live2D model gestures', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('bows, closes both eyes, and then releases the Cubism 2 pose without changing idle', async () => {
    const setParamFloat = vi.fn();
    const ids = ['PARAM_ANGLE_Y', 'PARAM_EYE_L_OPEN', 'PARAM_EYE_R_OPEN', 'PARAM_ARM_L_A'];
    const { model, render, callbacks } = fixture({ setParamFloat, getModelContext: () => ({ _$pb: ids.map(id => ({ id })) }) });
    const bow = playGesture(model, 'farewell', true)!;
    vi.advanceTimersByTime(570);
    render();
    expect(setParamFloat.mock.calls).toEqual([[0, -29, 1], [1, 0, 1], [2, 0, 1], [3, -4, 1]]);
    vi.advanceTimersByTime(gestureDuration.farewell - 570);
    await bow.finished;
    expect(callbacks.size).toBe(0);
    const greet = playGesture(model, 'greet', false)!;
    setParamFloat.mockClear();
    vi.advanceTimersByTime(250);
    render();
    expect(setParamFloat.mock.calls).toEqual([[0, -20, 1], [1, 0, 1], [2, 0, 1]]);
    greet.cancel();
    await greet.finished;
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('passes the gaze in opposite directions on a partial Cubism 4 rig', () => {
    const setParameterValueByIndex = vi.fn();
    const { model, render } = fixture({ setParameterValueByIndex, getModel: () => ({ parameters: { ids: ['Other', 'ParamAngleX'] } }) });
    const pass = playGesture(model, 'pass', false)!;
    vi.advanceTimersByTime(550);
    render();
    expect(setParameterValueByIndex).toHaveBeenCalledTimes(1);
    expect(setParameterValueByIndex.mock.calls[0]![0]).toBe(1);
    expect(setParameterValueByIndex.mock.calls[0]![1]).toBeGreaterThan(20);
    pass.cancel();
    const receive = playGesture(model, 'receive', false)!;
    render();
    expect(setParameterValueByIndex).toHaveBeenLastCalledWith(1, -27, 1);
    receive.cancel();
  });

  it('does not invent channels or delay a handoff for an unsupported rig', () => {
    const { model, callbacks } = fixture({ setParamFloat: vi.fn(), getModelContext: () => ({}) });
    expect(playGesture(model, 'pass', false)).toBeUndefined();
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
