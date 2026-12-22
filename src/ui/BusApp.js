import { formatDistance } from '../game/Navigation.js';
import { stopPoint } from '../jobs/BusJob.js';
import { metroFare, stationLines } from '../transit/MetroLines.js';
import { departures } from '../transit/MetroTimetable.js'; // [捷運逼卡] 照時刻表的下一班
import './busApp.css';

/**
 * [公車到站] GO Phone 的「公車捷運」App（[捷運刷卡] 2026-12-22 起也列出捷運站）。
 *
 * - 定位：找出離角色最近的公車站牌、捷運站（在室內就用建築門口的位置）。
 * - 公車站牌（最近 5 個）：站名、這一側的公車往哪開、在哪條路、多遠、往哪個方向（箭頭跟著你面向的方向轉）、
 *   往前會停哪幾站、公車幾秒到（都是遊戲裡真的會發生的）：
 *   你叫的公車正開過來 → 還要幾秒進站；路上有公車正往這個站牌開 → 幾秒後經過（可以揮手攔車）；
 *   都沒有 → 到站牌按 E 叫車，大約幾秒進站。
 * - 捷運站（最近 3 個，用最近的出入口算距離）：站名、有哪幾條線（轉乘站一起列）、最近的出入口多遠、票價、
 *   你在車上時：下一站、還有幾站。
 * - 點一列：導航過去（捷運站是導航到最近的出入口），手機收起來。
 */

const BUS_LIST = 5; // 列出最近幾個公車站牌
const METRO_LIST = 3; // 列出最近幾個捷運站
const CALL_ETA = Math.round(110 / 10 + 4); // 到站牌按 E 叫車，公車從 110 公尺外開過來（BusRide 的 APPROACH_BACK / CRUISE + 4）
const DIRS = ['北', '西北', '西', '西南', '南', '東南', '東', '東北'];

export class BusApp {
  constructor(phone) {
    this.phone = phone;
    this.game = phone.game;
    this._next = new Map(); // 站牌 → 往前會停的站（算一次就記住）
    this._items = { bus: [], metro: [] };
    this._rows = { bus: [], metro: [] };
  }

  build() {
    const el = document.createElement('section');
    el.className = 'gophone-page gophone-busapp';
    el.innerHTML = `${this.phone._header('公車捷運')}
      <div class="busapp-here"><span class="busapp-pin">📍</span><span class="busapp-here-text"></span></div>
      <div class="gophone-list busapp-scroll">
        <h3 class="busapp-title">🚏 公車站牌</h3>
        <div class="busapp-list" data-kind="bus"></div>
        <h3 class="busapp-title">🚇 捷運站</h3>
        <div class="busapp-list" data-kind="metro"></div>
        <p class="busapp-foot">點一列就會導航過去。公車：到站牌按 E 選目的地，公車進站時用手機刷卡 $15。捷運：進站走到月台門前按 E 選目的地，用手機刷卡（$20 起，每多一站加 $5）。都是先扣現金，不夠扣存款。</p>
      </div>`;
    this.phone._wireBack(el);
    this.hereEl = el.querySelector('.busapp-here-text');
    this.lists = { bus: el.querySelector('[data-kind="bus"]'), metro: el.querySelector('[data-kind="metro"]') };
    for (const [kind, list] of Object.entries(this.lists)) {
      list.addEventListener('click', (event) => {
        const row = event.target.closest('.busapp-row');
        if (!row) return;
        const item = this._items[kind][Number(row.dataset.index)];
        if (item) this._navigate(item.nav);
      });
    }
    this.el = el;
    return el;
  }

  /** 打開 App、每 0.5 秒：重新定位、更新到站時間 */
  fill() {
    const game = this.game;
    const transit = game.transit;
    const jobs = game.jobs;
    if (!transit || (!transit.busRide && !transit.stations?.length)) {
      this.hereEl.textContent = '公車、捷運只有信義區（真實地圖）才有';
      this._render('bus', []);
      this._render('metro', []);
      return;
    }
    const p = game._worldPosition();
    const face = this._facing();
    const road = game.navigation.roadNameAt?.(p.x, p.z);
    const inside = game.interiors.active ? '（你在室內，從門口算）' : '';
    this.hereEl.textContent = `你在${road ? `「${road}」附近` : '這裡'}${inside}・離你最近的公車站牌和捷運站`;

    let bus = [];
    if (transit.busRide && jobs && (jobs._ready || jobs._init?.())) {
      bus = jobs.busStops
        .map((stop) => ({ stop, d: Math.hypot(stop.x - p.x, stop.z - p.z) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, BUS_LIST)
        .map(({ stop, d }, index) => this._busItem(stop, d, index, p, face));
    }
    this._render('bus', bus);
    this._render('metro', this._metroItems(p, face));
  }

  // ---------- 公車 ----------

  _busItem(stop, d, index, p, face) {
    const ride = this.game.transit.busRide;
    const heading = compass(Math.atan2(-stop.tx, -stop.tz)); // 這一側的公車往哪開（同名的站牌在馬路兩邊）
    const eta = this._busEta(stop);
    const next = this._nextStops(stop);
    const at = { x: stop.x, z: stop.z };
    return {
      key: stop,
      nearest: index === 0,
      title: `${index === 0 ? '最近・' : ''}${ride.nameOf(stop)}（往${heading}）`,
      where: `${stop.road || '路邊'}・${placeText(at, d, p)}`,
      eta: eta.text,
      live: eta.live,
      more: next.length ? `往：${next.join(' → ')}` : '這一站往前沒有別的站',
      badge: eta.badge,
      turn: turnTo(at, p, face),
      nav: () => {
        const point = stopPoint(this.game.jobs, stop);
        return { x: point.x, z: point.z, name: `公車站「${ride.nameOf(stop)}」`, key: `busstop:${Math.round(stop.x)}:${Math.round(stop.z)}`, hint: '到了按 E 搭公車' };
      },
    };
  }

  /** 這個站牌的公車什麼時候到 */
  _busEta(stop) {
    const ride = this.game.transit.busRide;
    // [公車逼卡] 城市裡正在跑的那台公車：停在這一站／幾秒後到／你在車上
    const eta = ride.etaTo?.(stop);
    if (eta != null) {
      if (ride.riding) return { text: eta <= 0 ? '你坐的公車現在停在這一站（按 F 逼卡下車）' : `你坐的公車約 ${Math.max(1, Math.round(eta))} 秒到這一站`, badge: '車上', live: true };
      if (eta <= 0) return { text: '公車停在這一站！走到站牌按 E 逼卡上車', badge: '進站', live: true };
      const secs = Math.max(1, Math.round(eta));
      return { text: `公車約 ${secs} 秒進站（往「${ride.nameOf(ride.to)}」）`, badge: `${secs} 秒`, live: true };
    }
    // 路上正開過來的公車
    const hail = ride._hailFor?.(stop);
    if (hail) {
      const secs = Math.max(1, Math.round(hail.distance / Math.max(Math.abs(hail.car.forwardSpeed), 6)));
      return { text: `有公車正開過來：約 ${secs} 秒經過（站在站牌旁邊按 E 可以揮手攔車）`, badge: `${secs} 秒`, live: true };
    }
    return { text: `到站牌按 E 等公車：約 ${CALL_ETA} 秒進站，上下車都要逼卡`, badge: '每站都停', live: false };
  }

  /** 這一站往前會停的站（最多 3 個名字） */
  _nextStops(stop) {
    if (!this._next.has(stop)) {
      const ride = this.game.transit.busRide;
      let names = [];
      try {
        names = ride._plan(stop).slice(0, 3).map((leg) => ride.nameOf(leg.stop));
      } catch {
        names = [];
      }
      this._next.set(stop, names);
    }
    return this._next.get(stop);
  }

  // ---------- 捷運 ----------

  /** 最近的捷運站（同名的轉乘站算一站），用最近的出入口算距離 */
  _metroItems(p, face) {
    const transit = this.game.transit;
    const byName = new Map();
    for (const station of transit.stations ?? []) {
      for (const door of station.entrances) {
        const d = Math.hypot(door.ax - p.x, door.az - p.z);
        const best = byName.get(station.name);
        if (!best || d < best.d) byName.set(station.name, { station, door, d });
      }
    }
    const ride = transit.metro?.rideInfo(); // [捷運逼卡]
    const T = transit.metro?.clock ?? 0;
    return [...byName.values()]
      .sort((a, b) => a.d - b.d)
      .slice(0, METRO_LIST)
      .map(({ station, door, d }, index) => {
        const lines = stationLines(station).map((s) => s.line);
        const at = { x: door.ax, z: door.az };
        // [捷運逼卡] 下一班：每個方向幾秒後進站
        const next = departures(station, T)
          .map((d) => `往${d.towards} ${d.dwell ? '在站' : `${Math.ceil(d.eta)} 秒`}`)
          .join('、');
        let eta = { text: next ? `下一班：${next}・出站逼卡 $${metroFare(1)} 起` : '本站終點', badge: lines.length > 1 ? '轉乘站' : '每 60 秒一班', live: false };
        const left = ride?.stopsTo(station.name);
        if (ride && left != null) eta = { text: `你在${ride.line.name}上，${left === 0 ? '現在就停在這一站（右邊車門按 E 下車）' : left === 1 ? '下一站就是這裡' : `還有 ${left} 站到這裡`}`, badge: left <= 1 ? '下一站' : '車上', live: true };
        return {
          key: station.name,
          nearest: index === 0,
          title: `${index === 0 ? '最近・' : ''}捷運${station.name}站`,
          titleColors: lines.map((l) => l.color),
          where: `${lines.map((l) => l.name).join('、')}・最近的出入口${placeText(at, d, p)}`,
          eta: eta.text,
          live: eta.live,
          more: lines.map((l) => `${l.name}：${l.list.map((s) => s.name).join('－')}`).join('｜'),
          badge: eta.badge,
          turn: turnTo(at, p, face),
          nav: () => ({ x: door.ax, z: door.az, name: `捷運${station.name}站出入口`, key: `metro:${Math.round(door.ax)}:${Math.round(door.az)}`, hint: '到了按 E 進站' }),
        };
      });
  }

  // ---------- 畫面 ----------

  /** 畫一個清單；同樣的站就只換文字（整個換掉的話，手指按下去的那一下會被吃掉） */
  _render(kind, items) {
    this._items[kind] = items;
    const list = this.lists[kind];
    const old = this._rows[kind];
    const same = old.length === items.length && old.every((row, i) => row._key === items[i].key);
    const rows = items.map((item, index) => this._row(item, index, same ? old[index] : null));
    if (!same) {
      if (rows.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'busapp-empty';
        empty.textContent = kind === 'bus' ? '這張地圖沒有公車站牌' : '這張地圖沒有捷運站';
        list.replaceChildren(empty);
      } else list.replaceChildren(...rows);
    }
    this._rows[kind] = rows;
  }

  _row(item, index, old = null) {
    const row = old ?? document.createElement('button');
    if (!old) {
      row.type = 'button';
      row.innerHTML = `
        <span class="busapp-arrow">▲</span>
        <span class="gophone-row-main">
          <b></b>
          <small class="busapp-where"></small>
          <small class="busapp-eta"></small>
          <small class="busapp-next"></small>
        </span>
        <span class="gophone-row-note"></span>`;
    }
    row._key = item.key;
    row.className = `gophone-row busapp-row${item.nearest ? ' is-nearest' : ''}`;
    row.dataset.index = String(index);
    row.querySelector('.busapp-arrow').style.transform = `rotate(${item.turn.toFixed(0)}deg)`;
    const title = row.querySelector('b');
    title.textContent = item.title;
    if (item.titleColors) {
      for (const color of item.titleColors) {
        const dot = document.createElement('i');
        dot.className = 'busapp-line';
        dot.style.background = color;
        title.append(dot);
      }
    }
    row.querySelector('.busapp-where').textContent = item.where;
    const etaEl = row.querySelector('.busapp-eta');
    etaEl.textContent = item.eta;
    etaEl.classList.toggle('is-live', item.live);
    row.querySelector('.busapp-next').textContent = item.more;
    row.querySelector('.gophone-row-note').textContent = item.badge;
    return row;
  }

  /** 角色（開車時是車子）面向哪裡；在室內不知道外面的方向就不轉箭頭 */
  _facing() {
    const game = this.game;
    if (game.interiors.active) return null;
    if (game.mode === 'driving') return game.vehicle.yaw;
    return game.camera.rotation.y;
  }

  _navigate(make) {
    const game = this.game;
    const target = make();
    const ok = game.navigation.setTarget({ x: target.x, z: target.z, name: target.name, key: target.key });
    if (!ok) return;
    this.phone.close();
    game.hud.showToast(`導航到${target.name}（${target.hint}）`, 2800);
  }
}

/** yaw 0 = 北（-z），往左轉 yaw 變大 */
function compass(yaw) {
  return DIRS[Math.round(((yaw % (Math.PI * 2)) + Math.PI * 2) / (Math.PI / 4)) % 8];
}

function placeText(at, d, p) {
  return `往${compass(Math.atan2(-(at.x - p.x), -(at.z - p.z)))} ${formatDistance(d)}・走路約 ${walkText(d)}`;
}

/** 箭頭要轉幾度（-180～180，順時針是正的） */
function turnTo(at, p, face) {
  if (face === null) return 0;
  const yaw = Math.atan2(-(at.x - p.x), -(at.z - p.z));
  const turn = -((yaw - face) * 180) / Math.PI;
  return ((((turn + 180) % 360) + 360) % 360) - 180;
}

function walkText(d) {
  const secs = d / 1.6; // 走路大約每秒 1.6 公尺
  if (secs < 60) return `${Math.max(5, Math.round(secs / 5) * 5)} 秒`;
  return `${Math.round(secs / 60)} 分鐘`;
}
