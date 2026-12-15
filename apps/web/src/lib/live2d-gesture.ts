import type { Cubism2InternalModel, Cubism4InternalModel, Live2DModel } from 'pixi-live2d-display';

export const gestureDuration = { greet: 1360, farewell: 1520, pass: 920, receive: 1040 };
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
  leftElbow: ['PARAM_ARM_L_B', ''],
  rightElbow: ['PARAM_ARM_R_B', ''],
  rightWrist: ['PARAM_ARM_R3_B', ''],
  upperBody: ['PARAM_UPPER_BODY', ''],
  leftSleeve: ['PARAM_ARML_ANGLE_Z', ''],
  rightSleeve: ['PARAM_ARMR_ANGLE_Z', ''],
  shoulderTilt: ['PARAM_BODY2_ANGLE_Z', ''],
  waistTilt: ['PARAM_BODY3_ANGLE_Z', ''],
  leftFoot: ['PARAM_LEGL_ANGLE_Z', ''],
} as const;
type Channel = keyof typeof channels;
type Pose = Partial<Record<Channel, number>>;
type Keyframe = [time: number, weight: number, pose: Pose, opacity?: number];
const neutral: Pose = { leftEye: 1, rightEye: 1 };
const happyEyes = { leftEye: 0, rightEye: 0, leftSmile: 1, rightSmile: 1 };
const hello = { rightElbow: -4, rightWrist: 4, rightSleeve: -1, smile: 1 };
const handsTogether = { leftElbow: -8, rightElbow: -5, rightWrist: -3, leftSleeve: -1, rightSleeve: -1 };
const poses: Record<Gesture, Keyframe[]> = {
  greet: [
    [0, 1, { nod: -13, tilt: -6 }, 0],
    [0.24, 1, { ...hello, nod: 12, tilt: -7, lean: -7, shoulderTilt: -4 }],
    [0.40, 1, { ...hello, rightWrist: -7, tilt: 8, lean: 6, waistTilt: 2 }],
    [0.58, 1, { ...hello, rightWrist: 4, tilt: -12, lean: -5, shoulderTilt: -4, ...happyEyes }],
    [0.76, 1, { ...hello, rightWrist: -3, nod: 4, tilt: -4, lean: 3 }],
    [1, 0, {}],
  ],
  farewell: [
    [0, 0, {}],
    [0.22, 1, { ...handsTogether, nod: 8, smile: 1 }],
    [0.47, 1, { ...handsTogether, nod: -29, bend: -10, body: -9, lean: -8, upperBody: -0.85, shoulderTilt: -5, waistTilt: -2, leftFoot: 0.8, smile: 1, ...happyEyes }],
    [0.61, 1, { ...handsTogether, nod: -28, bend: -10, body: -8, lean: -8, upperBody: -0.85, shoulderTilt: -5, leftFoot: 0.8, smile: 1, ...happyEyes }],
    [0.83, 1, { nod: 2, tilt: -5, smile: 1 }],
    [1, 1, { tilt: -5, smile: 1 }, 0],
  ],
  pass: [
    [0, 0, {}],
    [0.24, 1, { ...hello, turn: -15, gaze: -0.8, tilt: -7 }],
    [0.48, 1, { ...hello, rightWrist: -6, turn: -18, gaze: -0.8, tilt: 5, lean: 5 }],
    [0.72, 1, { ...hello, nod: -15, tilt: -9, lean: -5, ...happyEyes }],
    [1, 1, { nod: 1, tilt: -6, smile: 1 }],
  ],
  receive: [
    [0, 1, { turn: 17, gaze: 0.8, tilt: 8 }, 0],
    [0.27, 1, { ...hello, turn: 14, gaze: 0.5, tilt: 8, lean: 5, waistTilt: 2 }],
    [0.52, 1, { ...hello, rightWrist: -5, nod: -15, tilt: -8, lean: -6, shoulderTilt: -5, ...happyEyes }],
    [0.74, 1, { nod: 6, tilt: -7, smile: 1 }],
    [1, 0, {}],
  ],
};

const aobaChannels = new Set<Channel>(['leftElbow', 'rightElbow', 'rightWrist', 'upperBody']);

function bindRig(model: Live2DModel, aoba: boolean) {
  const core = (model.internalModel as Cubism2InternalModel | Cubism4InternalModel).coreModel;
  const legacy = 'setParamFloat' in core;
  // Cubism 2 的 getParamIndex 会为不存在的 ID 新建参数。只读本站运行库已有的 ID 表。
  const context = legacy ? core.getModelContext() as { _$pb?: { id: string }[] } : null;
  const ids = legacy ? (Array.isArray(context?._$pb) ? context._$pb.map(entry => entry?.id) : []) : core.getModel().parameters.ids;
  const bindings: Array<[Channel, number]> = [];
  for (const key of Object.keys(channels) as Channel[]) {
    if (!aoba && aobaChannels.has(key)) continue;
    const id = channels[key][legacy ? 0 : 1];
    const index = id ? ids.indexOf(id) : -1;
    if (index >= 0) bindings.push([key, index]);
  }
  const armParts = legacy && aoba
    ? ['L', 'R'].map(side => {
      const rest = core.getPartsDataIndex(`PARTS_ARM_01_${side}`);
      const active = core.getPartsDataIndex(`PARTS_ARM_02_${side}`);
      return { rest, active, restOpacity: core.getPartsOpacity(rest), activeOpacity: core.getPartsOpacity(active) };
    })
    : [];
  const paint = (from: Keyframe, to: Keyframe, t: number) => {
    const weight = from[1] + (to[1] - from[1]) * t;
    for (const [key, index] of bindings) {
      const start = from[2][key] ?? neutral[key] ?? 0;
      const end = to[2][key] ?? neutral[key] ?? 0;
      const value = start + (end - start) * t;
      if (legacy) core.setParamFloat(index, value, weight);
      else core.setParameterValueByIndex(index, value, weight);
    }
    if (!legacy) return;
    armParts.forEach(({ rest, active, restOpacity, activeOpacity }, i) => {
      if (rest < 0 || active < 0) return;
      const pose = (frame: Keyframe) => Math.abs((i === 0 ? frame[2].leftElbow : frame[2].rightElbow) ?? 0) > 0 ? frame[1] : 0;
      const raisedWeight = pose(from) + (pose(to) - pose(from)) * t;
      if (raisedWeight > 0 || pose(from) > 0) {
        core.setPartsOpacity(rest, restOpacity * (1 - raisedWeight));
        core.setPartsOpacity(active, activeOpacity + (1 - activeOpacity) * raisedWeight);
      }
    });
  };
  const reset = () => {
    if (!legacy) return;
    armParts.forEach(({ rest, active, restOpacity, activeOpacity }) => {
      if (rest >= 0 && active >= 0) {
        core.setPartsOpacity(rest, restOpacity);
        core.setPartsOpacity(active, activeOpacity);
      }
    });
  };
  return { paint, reset };
}

export function playGesture(model: Live2DModel, kind: Gesture, aoba: boolean, setOpacity: (opacity: number) => void) {
  const apply = bindRig(model, aoba);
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
    const alpha = from[3] ?? 1;
    const nextAlpha = to[3] ?? 1;
    setOpacity(alpha + (nextAlpha - alpha) * t);
    apply.paint(from, to, t);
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
    apply.reset();
    setOpacity(1);
    resolve();
  }
  return { cancel, finished };
}
