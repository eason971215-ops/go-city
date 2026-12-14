import { clamp, lerp } from '../utils/math.js';

/** 自動變速箱：車速超過這些值（公尺/秒）就換到下一檔 */
export const GEARS = [0, 9, 17, 25, 33, 42, 60];
export const IDLE_RPM = 800;
export const MAX_RPM = 7000;
export const REDLINE_RPM = 6300;

/**
 * 依照車速與油門算出檔位與引擎轉速。引擎聲和儀表板的轉速表共用這一份，兩邊才會一致。
 * speed：沿著車頭方向的速度（倒車為負）；throttle：油門 0～1；running：引擎有沒有發動（有人開）
 * 回傳 out：{ gear 檔位數字, label 顯示用（D3、R、N）, load 0～1（引擎聲用）, rpm 每分鐘轉速 }
 */
export function engineState(speed, throttle, running, out = {}) {
  const v = Math.abs(speed);
  let gear = 1;
  while (gear < GEARS.length - 1 && v > GEARS[gear]) gear++;
  const low = GEARS[gear - 1];
  const high = GEARS[gear];
  const inGear = clamp((v - low) / (high - low), 0, 1);
  const load = running ? clamp(lerp(0.3, 0.95, inGear) * (v < 0.5 ? 0.45 : 1) + throttle * 0.08, 0.14, 1) : 0;
  out.gear = gear;
  out.label = !running ? 'P' : speed < -0.3 ? 'R' : v < 0.3 && throttle <= 0 ? 'N' : `D${gear}`;
  out.load = load;
  out.rpm = running ? IDLE_RPM + ((load - 0.14) / 0.86) * (MAX_RPM - IDLE_RPM) : 0;
  return out;
}
