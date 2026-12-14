/**
 * 開發用測試小工具（不會被打包進遊戲）：在測試分頁裡一格一格跑遊戲，量 V12 超跑的狀態。
 * 分頁在背景時 requestAnimationFrame 不會跑，所以改成自己呼叫 game._frame()。
 *
 * 用法（開發伺服器開著時，在測試分頁的主控台）：
 *   const h = await import('/tools/svj-harness.js');
 *   await h.setup();            // 等遊戲載入、存檔改寫到記憶體、停掉自動迴圈、開始遊戲
 *   await h.drive();            // 坐進超跑（第一人稱、中午），等引擎發動
 *   h.step(60, { render: true });
 *
 * 存檔一律改寫到記憶體：測試分頁不會蓋掉同一個瀏覽器裡其他分頁的存檔。
 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const game = () => window.__GO_CITY__;

/** 等遊戲載入完（世界、輸入、超跑都建好） */
export async function ready(timeout = 60000) {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    const g = game();
    if (g?.input && g.playerCar && g.vehicles?.cars?.length) return g;
    await wait(250);
  }
  throw new Error('遊戲沒有在時間內載入');
}

/** 存檔改寫到記憶體 */
export function isolateSave(g = game()) {
  const data = new Map();
  g.save.storage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

/** 跑 n 格（預設 1/60 秒一格；render 為 true 才真的畫） */
export function step(n, { dt = 1 / 60, render = false } = {}) {
  const g = game();
  const timer = g.timer;
  const getDelta = timer.getDelta;
  const renderer = g.renderer;
  const draw = renderer.render;
  const mirrors = g.cockpit.renderMirrors;
  timer.getDelta = () => dt;
  if (!render) {
    renderer.render = () => {};
    g.cockpit.renderMirrors = () => {};
  }
  try {
    for (let i = 0; i < n; i++) g._frame();
  } finally {
    timer.getDelta = getDelta;
    renderer.render = draw;
    g.cockpit.renderMirrors = mirrors;
  }
}

/** 畫面上 7 x 7 個點的亮度（0～255），要在 step(…, { render: true }) 之後馬上呼叫 */
export function sample(ys = [0.05, 0.3, 0.55, 0.65, 0.75, 0.85, 0.95], xs = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95]) {
  const gl = game().renderer.getContext();
  const w = gl.drawingBufferWidth;
  const h = gl.drawingBufferHeight;
  const px = new Uint8Array(4);
  return ys.map((fy) => {
    const row = xs.map((fx) => {
      gl.readPixels(Math.floor(fx * w), Math.floor((1 - fy) * h), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return Math.round((px[0] + px[1] + px[2]) / 3);
    });
    return `${fy}: ${row.join(' ')}`;
  });
}

/** 等載入、隔離存檔、停掉自動迴圈、開始遊戲 */
export async function setup() {
  const g = await ready();
  isolateSave(g);
  g.renderer.setAnimationLoop(null);
  if (!g.playing) g._requestPlay();
  for (let i = 0; i < 20 && !g.playing; i++) await wait(100);
  g.hud.showPlaying();
  return g;
}

/** 坐進超跑：設定時間、視角，跑幾秒讓引擎發動 */
export async function drive({ hour = 12.5, view = 'first', settle = 240 } = {}) {
  const g = game();
  const car = g.vehicles.cars.find((c) => c.custom);
  g.dayNight.setHour(hour);
  if (g.vehicle !== car) g._enterVehicle(car);
  if (g.view !== view) g._toggleView();
  step(settle);
  step(1, { render: true });
  return car;
}

/** 按一下鍵（一格） */
export function tap(code, frames = 1) {
  const g = game();
  g.input.pressed.add(code);
  step(frames);
}

/** 按住鍵 */
export function hold(code, on = true) {
  const keys = game().input.keys;
  if (on) keys.add(code);
  else keys.delete(code);
}
