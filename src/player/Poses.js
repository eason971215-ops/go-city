import { lerp } from '../utils/math.js';

/**
 * [上下車] 人物的姿勢：玩家（CharacterModel）和路人（PedestrianCrowd）的關節結構一樣，共用同一組姿勢。
 * 每個姿勢是各關節的角度（弧度）：L 左、R 右；hip 大腿往前、knee 膝蓋（負的往後彎）、
 * arm 手臂往前、out 手臂往外張、elbow 手肘；y 骨盆離腳底的高度；lean 上半身（負的往前彎）、twist 上半身左右轉
 */
export const pose = (values = {}) => ({ hipL: 0, hipR: 0, kneeL: -0.03, kneeR: -0.03, armL: 0, armR: 0, outL: 0.07, outR: 0.07, elbowL: 0.15, elbowR: 0.15, y: 0.92, lean: 0, twist: 0, ...values });

export const STAND = pose();
/** 坐在汽車座位上（腳往前伸），手放腿上；開車時手握方向盤 */
export const SEATED = pose({ hipL: 1.82, hipR: 1.82, kneeL: -0.95, kneeR: -0.95, armL: 0.5, armR: 0.5, elbowL: 0.8, elbowR: 0.8, y: 0.5, lean: 0.16 });
export const DRIVING = pose({ ...SEATED, armL: 1.05, armR: 1.05, outL: 0.02, outR: 0.02, elbowL: 0.55, elbowR: 0.55 });
/** [自動駕駛] 坐在駕駛座、手放開方向盤：靠著椅背，雙手擱在大腿上 */
export const AUTOPILOT_REST = pose({ ...SEATED, armL: 0.38, armR: 0.38, outL: 0.1, outR: 0.1, elbowL: 0.95, elbowR: 0.95, lean: 0.22 });
/** 人質：手舉起來縮著 */
export const SCARED_SEAT = pose({ ...SEATED, armL: 1.0, armR: 1.0, outL: -0.1, outR: -0.1, elbowL: 2.0, elbowR: 2.0, lean: -0.12 });
export const HANDS_UP = pose({ armL: 2.5, armR: 2.5, outL: 0.35, outR: 0.35, elbowL: 0.7, elbowR: 0.7, lean: 0.06 });
/** 騎機車 */
export const RIDING = pose({ hipL: 1.33, hipR: 1.33, kneeL: -1.2, kneeR: -1.2, armL: 0.98, armR: 0.98, outL: 0.17, outR: 0.17, elbowL: 0.34, elbowR: 0.34, y: 0.5, lean: -0.26 });
/** 伸手開門、抓人 */
export const REACH = pose({ armL: 0.5, armR: 1.35, outL: 0.15, outR: 0, elbowL: 0.5, elbowR: 0.25, lean: -0.12 });
export const GRAB = pose({ armL: 1.4, armR: 1.4, outL: -0.05, outR: -0.05, elbowL: 0.3, elbowR: 0.3, lean: -0.32, hipL: 0.35, kneeL: -0.4 });
/** 用力往後拉 */
export const PULL = pose({ armL: 1.1, armR: 1.1, outL: 0, outR: 0, elbowL: 1.1, elbowR: 1.1, lean: 0.25, hipR: -0.35, kneeL: -0.35, y: 0.87 });
export const PUSH = pose({ armL: 1.3, armR: 1.3, elbowL: 0.55, elbowR: 0.55, lean: -0.22 });
/** 被拉下車：手腳亂揮 */
export const DRAGGED = pose({ hipL: 0.8, hipR: 0.25, kneeL: -1.0, kneeR: -0.6, armL: 1.7, armR: 2.2, outL: 0.6, outR: 0.5, elbowL: 0.5, elbowR: 0.8, y: 0.72, lean: -0.45, twist: 0.35 });

/** 上車中間的動作：先彎腰跨一隻腳，再坐下、收另一隻腳。inner 是靠車子那邊的腳（'L' 或 'R'） */
export function stepIn(inner) {
  const o = inner === 'L' ? 'R' : 'L';
  return [
    pose({ [`hip${inner}`]: 1.05, [`knee${inner}`]: -1.15, lean: -0.35, y: 0.88, [`arm${o}`]: 0.9, [`elbow${o}`]: 0.5, [`arm${inner}`]: 1.0 }),
    pose({ [`hip${inner}`]: 1.75, [`knee${inner}`]: -1.0, [`hip${o}`]: 0.95, [`knee${o}`]: -1.25, lean: -0.5, y: 0.6, [`arm${o}`]: 0.8, [`elbow${o}`]: 0.7, [`arm${inner}`]: 0.9 }),
  ];
}

/** 跨上機車：over 是要跨過去的那隻腳 */
export function swingOver(over) {
  const o = over === 'L' ? 'R' : 'L';
  return [
    pose({ [`hip${over}`]: -0.75, [`knee${over}`]: -1.25, [`hip${o}`]: 0.1, armL: 0.95, armR: 0.95, elbowL: 0.35, elbowR: 0.35, lean: -0.4, [`leg${over}`]: 0.75 }),
    pose({ [`hip${over}`]: 0.55, [`knee${over}`]: -1.0, [`hip${o}`]: 0.45, [`knee${o}`]: -0.4, armL: 1.0, armR: 1.0, elbowL: 0.35, elbowR: 0.35, lean: -0.3, y: 0.78, [`leg${over}`]: 0.4 }),
  ];
}

const KEYS = Object.keys(pose());

/** 兩個姿勢之間（out 會被改寫） */
export function mixPose(a, b, t, out) {
  for (const key of KEYS) out[key] = lerp(a[key], b[key], t);
  out.legL = lerp(a.legL ?? 0, b.legL ?? 0, t);
  out.legR = lerp(a.legR ?? 0, b.legR ?? 0, t);
  return out;
}

/** 走路、跑步的姿勢（phase 步伐循環，run 0 走～1 跑）；arms：手改用這個姿勢（例如舉著手走） */
export function walkPose(phase, run, out, arms = null) {
  const s = Math.sin(phase);
  const c = Math.cos(phase);
  const swing = 0.55 + 0.25 * run;
  const lift = 0.7 + 0.7 * run;
  Object.assign(out, STAND);
  out.legL = 0;
  out.legR = 0;
  out.hipL = s * swing;
  out.hipR = -s * swing;
  out.kneeL = -(0.08 + lift * Math.pow(Math.max(0, c), 1.5));
  out.kneeR = -(0.08 + lift * Math.pow(Math.max(0, -c), 1.5));
  const arm = 0.4 + 0.4 * run;
  out.armL = -s * arm;
  out.armR = s * arm;
  out.elbowL = 0.35 + run;
  out.elbowR = 0.35 + run;
  out.y = 0.92 - (0.02 + 0.045 * run) * s * s;
  out.lean = -(0.05 + 0.2 * run);
  out.twist = s * 0.1;
  if (arms) for (const key of ['armL', 'armR', 'outL', 'outR', 'elbowL', 'elbowR']) out[key] = arms[key];
  return out;
}

/** 把姿勢套到關節上。rig：{ hips:[左,右], knees, shoulders, elbows, body, torso }（three.js 物件） */
export function applyPose(rig, p) {
  rig.hips[0].rotation.set(p.hipL, 0, -(p.legL ?? 0));
  rig.hips[1].rotation.set(p.hipR, 0, p.legR ?? 0);
  rig.knees[0].rotation.x = p.kneeL;
  rig.knees[1].rotation.x = p.kneeR;
  rig.shoulders[0].rotation.set(p.armL, 0, -p.outL);
  rig.shoulders[1].rotation.set(p.armR, 0, p.outR);
  rig.elbows[0].rotation.x = p.elbowL;
  rig.elbows[1].rotation.x = p.elbowR;
  rig.body.position.y = p.y;
  rig.torso.rotation.set(p.lean, p.twist, 0);
}
