import type { Cubism2InternalModel, Cubism4InternalModel, Live2DModel } from 'pixi-live2d-display';

export const gestureDuration = { greet: 1040, farewell: 900, pass: 560, receive: 840 };
export type Gesture = keyof typeof gestureDuration;

const channels = {
  turn: ['PARAM_ANGLE_X', 'ParamAngleX'],
  nod: ['PARAM_ANGLE_Y', 'ParamAngleY'],
  tilt: ['PARAM_ANGLE_Z', 'ParamAngleZ'],
  body: ['PARAM_BODY_ANGLE_X', 'ParamBodyAngleX'],
  bend: ['PARAM_BODY_ANGLE_Y', 'ParamBodyAngleY'],
  lean: ['PARAM_BODY_ANGLE_Z', 'ParamBodyAngleZ'],
  gaze: ['PARAM_EYE_BALL_X', 'ParamEyeBallX'],
  leftEye: ['PARAM_EYE_L_OPEN', 'ParamEyeLOpen'],
  rightEye: ['PARAM_EYE_R_OPEN', 'ParamEyeROpen'],
  leftSmile: ['PARAM_EYE_L_SMILE', 'ParamEyeLSmile'],
  rightSmile: ['PARAM_EYE_R_SMILE', 'ParamEyeRSmile'],
  smile: ['PARAM_MOUTH_FORM', 'ParamMouthForm'],
  mouth: ['PARAM_MOUTH_OPEN_Y', 'ParamMouthOpenY'],
  leftArm: ['PARAM_ARM_L_A', ''],
  rightArm: ['PARAM_ARM_R_A', ''],
} as const;
type Channel = keyof typeof channels;
type Pose = Record<Channel, number>;
type Stage = [x: number, y: number, alpha: number];
type Keyframe = [time: number, weight: number, pose: Partial<Pose>, stage?: Stage];
const neutral: Pose = {
  turn: 0, nod: 0, tilt: 0, body: 0, bend: 0, lean: 0, gaze: 0,
  leftEye: 1, rightEye: 1, leftSmile: 0, rightSmile: 0,
  smile: 0, mouth: 0, leftArm: 0, rightArm: 0,
};
const happyEyes = { leftEye: 0, rightEye: 0, leftSmile: 1, rightSmile: 1 };
const poses: Record<Gesture, Keyframe[]> = {
  greet: [
    [0, 1, { nod: -16, turn: -10, tilt: -6 }, [0, 20, 0]],
    [0.28, 1, { nod: 10, gaze: 0.15, tilt: -8, smile: 1, rightArm: 5 }, [0, -4, 1]],
    [0.54, 1, { nod: -12, tilt: -13, lean: -7, smile: 1, ...happyEyes }, [0, 3, 1]],
    [0.77, 1, { nod: 4, tilt: -9, smile: 1 }],
    [1, 0, {}],
  ],
  farewell: [
    [0, 0, {}],
    [0.22, 1, { nod: 8, tilt: -8, smile: 1, rightArm: 5 }, [2, -3, 1]],
    [0.55, 1, { nod: -29, bend: -10, tilt: 7, lean: 5, smile: 1, ...happyEyes }, [5, 4, 1]],
    [1, 1, { nod: -22, bend: -7, tilt: 12, lean: 6, smile: 1, ...happyEyes }, [20, 21, 0]],
  ],
  pass: [
    [0, 0, {}],
    [0.27, 1, { turn: -16, gaze: -1, tilt: -9, smile: 0.7 }],
    [0.67, 1, { turn: -28, gaze: -0.8, body: -10, lean: 6, tilt: -12, leftArm: 5, smile: 1 }, [13, 0, 1]],
    [1, 1, { turn: -24, gaze: -0.8, body: -8, tilt: -10, leftArm: 4, smile: 1 }, [23, 5, 0.8]],
  ],
  receive: [
    [0, 1, { turn: 25, gaze: 0.9, body: 8, tilt: 9, lean: 5, rightArm: 4 }, [-25, 7, 0.25]],
    [0.3, 1, { turn: 18, gaze: 0.6, body: 5, tilt: 9, smile: 1 }, [-7, -4, 1]],
    [0.57, 1, { nod: -12, tilt: -7, lean: -4, smile: 1, ...happyEyes }, [2, 1, 1]],
    [1, 0, {}],
  ],
};

function bindRig(model: Live2DModel, aoba: boolean) {
  const core = (model.internalModel as Cubism2InternalModel | Cubism4InternalModel).coreModel;
  const legacy = 'setParamFloat' in core;
  // Cubism 2 的 getParamIndex 会为不存在的 ID 新建参数。只读本站运行库已有的 ID 表。
  const context = legacy ? core.getModelContext() as { _$pb?: { id: string }[] } : null;
  const ids = legacy ? (Array.isArray(context?._$pb) ? context._$pb.map(entry => entry?.id) : []) : core.getModel().parameters.ids;
  const bindings: Array<[Channel, number]> = [];
  for (const key of Object.keys(channels) as Channel[]) {
    if (!aoba && (key === 'leftArm' || key === 'rightArm')) continue;
    const id = channels[key][legacy ? 0 : 1];
    const index = id ? ids.indexOf(id) : -1;
    if (index >= 0) bindings.push([key, index]);
  }
  return (from: Keyframe, to: Keyframe, t: number) => {
    const weight = from[1] + (to[1] - from[1]) * t;
    for (const [key, index] of bindings) {
      const start = from[2][key] ?? neutral[key];
      const end = to[2][key] ?? neutral[key];
      const value = start + (end - start) * t;
      if (legacy) core.setParamFloat(index, value, weight);
      else core.setParameterValueByIndex(index, value, weight);
    }
  };
}

export function playGesture(model: Live2DModel, kind: Gesture, aoba: boolean, setOpacity: (opacity: number) => void) {
  const apply = bindRig(model, aoba);
  const home = { x: model.x, y: model.y };
  const rest: Stage = [0, 0, 1];
  const hold = kind === 'pass' || kind === 'farewell';
  const frames = poses[kind];
  const start = performance.now();
  const duration = gestureDuration[kind];
  const draw = (progress: number) => {
    let index = 1;
    while (index < frames.length - 1 && frames[index]![0] < progress) index++;
    const from = frames[index - 1]!;
    const to = frames[index]!;
    const u = (progress - from[0]) / (to[0] - from[0]);
    const t = u * u * (3 - 2 * u);
    const [x, y, alpha] = from[3] ?? rest;
    const [nextX, nextY, nextAlpha] = to[3] ?? rest;
    model.position.set(home.x + x + (nextX - x) * t, home.y + y + (nextY - y) * t);
    setOpacity(alpha + (nextAlpha - alpha) * t);
    apply(from, to, t);
  };
  let ended = false;
  const update = () => draw(ended ? 1 : Math.min(1, (performance.now() - start) / duration));
  const rig = model.internalModel;
  rig.on('beforeModelUpdate', update);
  draw(0);
  let resolve!: () => void;
  const finished = new Promise<void>(done => { resolve = done; });
  let cancelled = false;
  const timer = window.setTimeout(() => {
    ended = true;
    if (!hold) cancel();
    resolve();
  }, duration);
  function cancel() {
    if (cancelled) return;
    cancelled = true;
    window.clearTimeout(timer);
    rig.off('beforeModelUpdate', update);
    model.position.set(home.x, home.y);
    setOpacity(1);
    resolve();
  }
  return { cancel, finished };
}
