/**
 * [即時天氣] 台北現在的時間和天氣。
 *
 * - 時間：台灣沒有日光節約時間，固定是 UTC+8，用電腦的時鐘換算，不需要網路。
 * - 天氣：Open-Meteo（https://open-meteo.com）：免費、不用金鑰；資料以 CC BY 4.0 授權，
 *   畫面上要註明「天氣：Open-Meteo.com」。只送出台北 101 附近的固定座標，不會送出任何玩家的資料。
 * - 抓不到（離線、服務暫停）：遊戲照舊用自己的天氣變化，3 分鐘後再試。
 */

const TAIPEI_OFFSET_HOURS = 8;
const LATITUDE = 25.033; // 台北 101 附近
const LONGITUDE = 121.565;
const API =
  'https://api.open-meteo.com/v1/forecast' +
  `?latitude=${LATITUDE}&longitude=${LONGITUDE}` +
  '&current=temperature_2m,weather_code,cloud_cover,precipitation,wind_speed_10m' +
  '&timezone=Asia%2FTaipei';
const REFRESH_MS = 10 * 60 * 1000; // 每 10 分鐘更新一次
const RETRY_MS = 3 * 60 * 1000; // 抓不到時 3 分鐘後再試
const TIMEOUT_MS = 8000; // 8 秒沒回應就算失敗
const STALE_MS = 60 * 60 * 1000; // 資料超過 1 小時沒更新就不用了

export const WEATHER_CREDIT = '天氣：Open-Meteo.com';

/** 台北現在幾點（小時，含小數，例如 19.5 是 19:30）和幾月（1～12） */
export function taipeiNow(now = Date.now()) {
  const d = new Date(now + TAIPEI_OFFSET_HOURS * 3600 * 1000);
  return {
    hour: d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600,
    month: d.getUTCMonth() + 1,
  };
}

// 台北大約的月平均氣溫（°C），沒有即時資料時用來估計氣溫
const MONTHLY_MEAN = [16.6, 17.3, 19.1, 22.6, 25.9, 28.2, 30, 29.7, 28, 25.3, 22.2, 18.2];

/** 估計的氣溫：看月份（季節）和時間，下午兩點最熱、半夜最涼，下雨再涼一點 */
export function estimateTemperature(hour, month, rain = 0) {
  const mean = MONTHLY_MEAN[(((month - 1) % 12) + 12) % 12];
  return mean + 3.5 * Math.cos(((hour - 14) / 24) * Math.PI * 2) - rain * 2.5;
}

/**
 * WMO 天氣代碼 → 遊戲的天氣。label 畫面上的說明、state 遊戲的四種天氣（晴天、陰天、下雨、暴風雨）、
 * rain 雨量（0～1）、thunder 會不會打雷閃電。晴到陰（0～3）的說明和雲量看實際的雲量。
 */
const CODES = [
  { codes: [45, 48], label: '有霧', state: 'cloudy', overcast: 0.9, rain: 0 },
  { codes: [51, 53, 55, 56, 57], label: '毛毛雨', state: 'rain', overcast: 1, rain: 0.22 },
  { codes: [61, 66, 80], label: '小雨', state: 'rain', overcast: 1, rain: 0.4 },
  { codes: [63, 81], label: '下雨', state: 'rain', overcast: 1, rain: 0.6 },
  { codes: [65, 67, 82], label: '大雨', state: 'rain', overcast: 1, rain: 0.85 },
  { codes: [71, 73, 75, 77, 85, 86], label: '下雪', state: 'cloudy', overcast: 0.95, rain: 0 }, // 台北市區幾乎不會下雪；遊戲裡沒有雪，畫成陰天
  { codes: [95, 96, 99], label: '雷雨', state: 'storm', overcast: 1, rain: 1, thunder: true },
];

function cloudLabel(cover) {
  if (cover < 20) return '晴';
  if (cover < 50) return '晴時多雲';
  if (cover < 85) return '多雲';
  return '陰';
}

/** 把 Open-Meteo 的回應換成遊戲用的天氣（看不懂的資料會丟出錯誤） */
export function parseWeather(json, receivedAt = Date.now()) {
  const c = json?.current;
  const code = Number(c?.weather_code);
  const temperature = Number(c?.temperature_2m);
  if (!c || !Number.isFinite(code) || !Number.isFinite(temperature)) throw new Error('天氣資料格式不對');
  const cover = Math.min(100, Math.max(0, Number(c.cloud_cover) || 0));
  const windKmh = Math.max(0, Number(c.wind_speed_10m) || 0);
  const kind = CODES.find((k) => k.codes.includes(code));
  const clear = !kind;
  const overcast = clear ? Math.min(1, Math.max(0, (cover - 10) / 80)) * 0.9 : kind.overcast;
  return {
    code,
    label: clear ? cloudLabel(cover) : kind.label,
    state: clear ? (cover >= 70 ? 'cloudy' : 'clear') : kind.state,
    overcast,
    rain: clear ? 0 : kind.rain,
    thunder: !clear && kind.thunder === true,
    wind: Math.min(12, Math.max(0.5, windKmh / 3.6)), // 公尺／秒
    temperature,
    cloudCover: cover,
    time: String(c.time ?? ''), // 資料的時間（台北時間，例如 2026-12-14T19:45）
    receivedAt,
  };
}

/**
 * 定時抓台北現在的天氣。update() 每格畫面呼叫（時間到了才真的去抓），
 * 抓到時呼叫 onData(data)，失敗時呼叫 onError(error)。
 */
export class LiveWeather {
  constructor({ onData, onError, fetcher } = {}) {
    this.onData = onData;
    this.onError = onError;
    this.fetcher = fetcher ?? ((url, options) => fetch(url, options));
    this.data = null; // 最近一次抓到的天氣
    this.status = 'idle'; // idle 還沒抓、loading 抓取中、ok 有資料、offline 抓不到
    this._busy = false;
    this._next = 0;
  }

  /** 有沒有可以用的資料（抓到過，而且不是太久以前） */
  get usable() {
    return !!this.data && Date.now() - this.data.receivedAt < STALE_MS;
  }

  update(now = Date.now()) {
    if (!this._busy && now >= this._next) this.refresh();
  }

  async refresh() {
    if (this._busy) return;
    this._busy = true;
    if (!this.data) this.status = 'loading';
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), TIMEOUT_MS);
    try {
      const response = await this.fetcher(API, { signal: controller?.signal, cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.data = parseWeather(await response.json());
      this.status = 'ok';
      this._next = Date.now() + REFRESH_MS;
      this.onData?.(this.data);
    } catch (error) {
      this.status = this.usable ? 'ok' : 'offline'; // 剛抓到的資料還能用就先繼續用
      this._next = Date.now() + RETRY_MS;
      this.onError?.(error);
    } finally {
      clearTimeout(timer);
      this._busy = false;
    }
  }
}
