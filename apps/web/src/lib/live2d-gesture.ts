import type { Cubism2InternalModel, Cubism4InternalModel, Live2DModel } from 'pixi-live2d-display';

export const gestureDuration = { greet: 1250, farewell: 950, pass: 820, receive: 1100 };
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
type Keyframe = [time: number, weight: number, pose: Partial<Pose>];
const neutral: Pose = {
  turn: 0, nod: 0, tilt: 0, body: 0, bend: 0, lean: 0, gaze: 0,
  leftEye: 1, rightEye: 1, leftSmile: 0, rightSmile: 0,
  smile: 0, mouth: 0, leftArm: 0, rightArm: 0,
};
const happyEyes = { leftEye: 0, rightEye: 0, leftSmile: 1, rightSmile: 1 };
const poses: Record<Gesture, Keyframe[]> = {
  greet: [
    [0, 0, {}],
    [0.2, 1, { nod: -20, bend: -7, smile: 0.6, ...happyEyes }],
    [0.45, 1, { nod: 12, tilt: -14, lean: -6, smile: 1, mouth: 0.45, leftArm: 4, rightArm: 4 }],
    [0.69, 1, { nod: 4, tilt: -12, lean: -4, smile: 1, leftArm: 2, rightArm: 2 }],
    [1, 0, {}],
  ],
  farewell: [
    [0, 0, {}],
    [0.22, 1, { nod: 8, smile: 1, mouth: 0.24 }],
    [0.6, 1, { nod: -29, bend: -10, smile: 0.8, leftArm: -4, rightArm: -4, ...happyEyes }],
    [1, 1, { nod: -24, bend: -9, smile: 0.8, leftArm: -4, rightArm: -4, ...happyEyes }],
  ],
  pass: [
    [0, 0, {}],
    [0.24, 0.9, { turn: 9, gaze: 1, smile: 0.6 }],
    [0.68, 1, { turn: 28, gaze: 0.7, body: 10, lean: -6, tilt: -12, leftArm: 5, smile: 1, mouth: 0.32 }],
    [1, 1, { turn: 25, gaze: 0.65, body: 9, nod: -7, tilt: -6, leftArm: 4, smile: 1 }],
  ],
  receive: [
    [0, 1, { turn: -27, gaze: -0.9, body: -10, tilt: 12, lean: 6, rightArm: 4 }],
    [0.32, 1, { turn: -19, gaze: -0.4, body: -7, nod: -14, smile: 1, ...happyEyes }],
    [0.68, 1, { turn: 6, nod: 7, tilt: -8, lean: -4, smile: 1, mouth: 0.32 }],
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
  if (!bindings.length) return;
  return (from: Keyframe, to: Keyframe, progress: number) => {
    const u = (progress - from[0]) / (to[0] - from[0]);
    const t = u * u * (3 - 2 * u);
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

export function playGesture(model: Live2DModel, kind: Gesture, aoba: boolean) {
  const apply = bindRig(model, aoba);
  if (!apply) return;
  const frames = poses[kind];
  const start = performance.now();
  const duration = gestureDuration[kind];
  const update = () => {
    const progress = Math.min(1, (performance.now() - start) / duration);
    let index = 1;
    while (index < frames.length - 1 && frames[index]![0] < progress) index++;
    apply(frames[index - 1]!, frames[index]!, progress);
  };
  const rig = model.internalModel;
  rig.on('beforeModelUpdate', update);
  let cancel!: () => void;
  const finished = new Promise<void>(resolve => {
    const timer = window.setTimeout(() => cancel(), duration);
    cancel = () => {
      window.clearTimeout(timer);
      rig.off('beforeModelUpdate', update);
      resolve();
    };
  });
  return { cancel, finished };
}
