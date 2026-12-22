import { METRO_LINES, metroFare, stationLines } from './MetroLines.js';

/**
 * [捷運逼卡] 捷運的時刻表：列車照固定的班距一直在跑，不是為某一個玩家開的車。
 *
 * 為什麼這樣做：之後要多人連線，大家看到的是同一班車；每個人在哪一站上車、哪一站下車都不一樣，
 * 所以列車在哪裡只看「現在幾點」（transit.clock，之後換成伺服器的時間），不看誰在車上。
 *
 * - 每條線兩個方向：dir +1 往 line.ends[1]（list 的最後一站），dir −1 往 line.ends[0]。
 * - 第 k 班從起點站開出：k × HEADWAY（反方向錯開半個班距）。
 * - 每一站：開門停 DWELL 秒（乘客上下車），站和站之間開 RUN 秒。
 * - 最後一站（地圖裡這條線的最後一站）：列車「在本站終點」，全部的人下車。
 *
 * 位置用「方向上的第幾站」pos（0 = 這個方向的起點站）。
 */

export const RUN = 16; // 站和站之間開多久（秒）
export const DWELL = 20; // 每一站開門停多久（秒；真實世界大約 30 秒～1 分鐘，遊戲裡縮短）
export const HEADWAY = 60; // 同一個方向每幾秒一班
export const APPROACH = 7; // 進站前幾秒看得到列車滑進月台（月台上的動畫）
export const LEAVE = 6; // 出站後幾秒還看得到列車離開
const CYCLE = RUN + DWELL;

/** 這個方向上的站（照列車經過的順序） */
export function stopsOf(line, dir) {
  return dir > 0 ? line.list : [...line.list].reverse();
}

/** 站在這個方向上是第幾站 */
export function posOf(station, dir) {
  const n = station.line.list.length;
  return dir > 0 ? station.index : n - 1 - station.index;
}

/** 這條線這個方向要往哪裡（看板上的「往 ○○」） */
export function towards(line, dir) {
  return line.ends[dir > 0 ? 1 : 0];
}

function offset(line, dir) {
  const lineShift = (METRO_LINES.indexOf(line) * 17) % HEADWAY;
  return lineShift + (dir > 0 ? 0 : HEADWAY / 2);
}

/** 第 k 班在第 pos 站：到站、開走的時間 */
export function stopTimes(line, dir, k, pos) {
  const arrive = k * HEADWAY + offset(line, dir) + pos * CYCLE;
  return { arrive, depart: arrive + DWELL };
}

/** 在這一站（pos）還沒開走的下一班（現在停在站上的也算）：{ k, arrive, depart } */
export function nextTrain(line, dir, pos, T) {
  const base = offset(line, dir) + pos * CYCLE;
  const k = Math.ceil((T - DWELL - base) / HEADWAY - 1e-9);
  return { k, ...stopTimes(line, dir, k, pos) };
}

/**
 * 第 k 班現在的狀態：
 * { phase: 'wait'（還沒發車）| 'dwell'（停在 pos 站，t = 停了幾秒）| 'run'（從 pos−1 開往 pos，t = 開了幾秒）| 'done'（到終點了）, pos, t }
 */
export function trainState(line, dir, k, T) {
  const n = line.list.length;
  const start = k * HEADWAY + offset(line, dir);
  const e = T - start;
  if (e < 0) return { phase: 'wait', pos: 0, t: e };
  const pos = Math.floor(e / CYCLE);
  const r = e - pos * CYCLE;
  if (pos > n - 1 || (pos === n - 1 && r >= DWELL)) return { phase: 'done', pos: n - 1, t: e - (n - 1) * CYCLE - DWELL };
  if (r < DWELL) return { phase: 'dwell', pos, t: r };
  return { phase: 'run', pos: pos + 1, t: r - DWELL };
}

/**
 * 月台上看得到的列車（這個方向、這一站）：{ k, phase: 'in'（滑進來）| 'dwell'（停著開門）| 'out'（開走）, t, left（還剩幾秒）} 或 null
 * 也回傳下一班幾秒後到（eta）。
 */
export function platformTrain(line, dir, pos, T) {
  const next = nextTrain(line, dir, pos, T);
  const last = pos === line.list.length - 1;
  // 剛開走的上一班
  const prev = stopTimes(line, dir, next.k - 1, pos);
  if (!last && T >= prev.depart && T < prev.depart + LEAVE) return { k: next.k - 1, phase: 'out', t: T - prev.depart, eta: next.arrive - T, next };
  if (last && T >= prev.depart && T < prev.depart + LEAVE) return { k: next.k - 1, phase: 'out', t: T - prev.depart, eta: next.arrive - T, next };
  if (T >= next.arrive) return { k: next.k, phase: 'dwell', t: T - next.arrive, left: next.depart - T, eta: 0, next };
  if (pos > 0 && next.arrive - T <= APPROACH) return { k: next.k, phase: 'in', t: APPROACH - (next.arrive - T), eta: next.arrive - T, next };
  if (pos === 0 && next.arrive - T <= APPROACH) return { k: next.k, phase: 'in', t: APPROACH - (next.arrive - T), eta: next.arrive - T, next }; // 起點站：從尾軌開進來
  return { k: null, phase: null, eta: next.arrive - T, next };
}

/** 兩個站（站名）之間最少坐幾站（可以轉乘），算車資用 */
export function hopsBetween(fromName, toName) {
  if (fromName === toName) return 0;
  const seen = new Map([[fromName, 0]]);
  let frontier = [fromName];
  while (frontier.length) {
    const next = [];
    for (const name of frontier) {
      for (const line of METRO_LINES) {
        const list = line.list ?? [];
        const i = list.findIndex((s) => s.name === name);
        if (i < 0) continue;
        for (const j of [i - 1, i + 1]) {
          const other = list[j];
          if (!other || seen.has(other.name)) continue;
          seen.set(other.name, seen.get(name) + 1);
          if (other.name === toName) return seen.get(other.name);
          next.push(other.name);
        }
      }
    }
    frontier = next;
  }
  return 1;
}

/** 進站和出站的站名 → 車資（同一站進出也要付最低的 $20） */
export function fareBetween(fromName, toName) {
  return metroFare(Math.max(1, hopsBetween(fromName, toName)));
}

/** 這個站每一條線、每一個方向的下一班（App 和看板用）：[{ line, dir, towards, eta, here }] */
export function departures(station, T) {
  const out = [];
  for (const here of stationLines(station)) {
    const line = here.line;
    for (const dir of [1, -1]) {
      const pos = posOf(here, dir);
      if (pos >= line.list.length - 1) continue; // 這個方向的終點站：沒有往前的車
      const next = nextTrain(line, dir, pos, T);
      out.push({ line, dir, towards: towards(line, dir), eta: Math.max(0, next.arrive - T), dwell: T >= next.arrive, left: next.depart - T, here });
    }
  }
  return out;
}
