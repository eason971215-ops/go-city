/**
 * [飛機啟動] 客機的系統開關：上飛機時是「冷艙」（全部關著），要照順序打開才能起飛。
 *
 *  1 電瓶        ── 儀表板的螢幕才會亮
 *  2 輔助動力 APU ── 要先有電瓶；啟動要 4 秒（APU 提供啟動引擎的壓縮空氣）
 *  3 燃油泵      ── 要先有電瓶
 *  4 左引擎啟動  ── 要 APU 運轉＋燃油泵；轉速慢慢爬升，大約 6 秒到慢車
 *  5 右引擎啟動  ── 同上
 *  6 外部燈光    ── 防撞燈（紅色閃）、航行燈（左紅右綠）、白色閃光燈
 *  7 襟翼        ── 放到「起飛」：時速 215 公里就能抬頭；收起來要 260 公里
 *  8 停留煞車    ── 一開始是拉著的，要放開飛機才會動
 *  9 自動檢查    ── 照順序一個一個幫你按（還是要等 APU、引擎轉起來）
 *
 * 在地上可以把引擎關掉；空中關掉引擎會變成滑翔。燃油泵關掉，引擎會熄火。
 */

export const SWITCHES = [
  { id: 'bat', key: '1', label: '電瓶', en: 'BAT' },
  { id: 'apu', key: '2', label: '輔助動力 APU', touch: 'APU', en: 'APU' },
  { id: 'pump', key: '3', label: '燃油泵', en: 'FUEL PUMP' },
  { id: 'eng0', key: '4', label: '左引擎啟動', touch: '左引擎', en: 'ENG 1 START' },
  { id: 'eng1', key: '5', label: '右引擎啟動', touch: '右引擎', en: 'ENG 2 START' },
  { id: 'lights', key: '6', label: '外部燈光', en: 'BEACON / NAV / STROBE' },
  { id: 'flaps', key: '7', label: '襟翼（起飛）', touch: '襟翼', en: 'FLAPS T/O' },
  { id: 'park', key: '8', label: '放開停留煞車', touch: '放開煞車', en: 'PARK BRAKE' },
];

const APU_TIME = 4;
const SPOOL_TIME = 6;

export class PlaneSystems {
  constructor() {
    this.cold();
  }

  /** 冷艙：全部關著、停留煞車拉著 */
  cold() {
    this.bat = false;
    this.apu = 0; // 0 關｜0～1 啟動中｜1 運轉
    this.apuOn = false;
    this.pump = false;
    this.eng = [0, 0]; // 轉速 0～1（1 = 慢車以上可以推油門）
    this.engOn = [false, false];
    this.lights = false;
    this.flaps = false;
    this.park = true;
    this._auto = null;
    this.version = (this.version ?? 0) + 1;
  }

  /** 已經在飛（劫機接手、空中）：全部打開 */
  hot() {
    this.bat = true;
    this.apu = 0;
    this.apuOn = false;
    this.pump = true;
    this.eng = [1, 1];
    this.engOn = [true, true];
    this.lights = true;
    this.flaps = false;
    this.park = false;
    this._auto = null;
    this.version++;
  }

  get running() {
    return this.engOn[0] && this.engOn[1] && this.eng[0] >= 1 && this.eng[1] >= 1;
  }

  /** 推力（0～1）：每具引擎轉起來的部分各一半 */
  get thrust() {
    let t = 0;
    for (let i = 0; i < 2; i++) if (this.engOn[i]) t += 0.5 * Math.max(0, (this.eng[i] - 0.6) / 0.4);
    return t;
  }

  /** 螢幕有沒有電（電瓶，或引擎在轉發電） */
  get powered() {
    return this.bat || this.eng[0] > 0.5 || this.eng[1] > 0.5;
  }

  /** 每一項現在的狀態：'on' 好了｜'busy' 進行中｜'off' 還沒｜'blocked' 前面的還沒好（不能按） */
  status(id) {
    switch (id) {
      case 'bat':
        return this.bat ? 'on' : 'off';
      case 'apu':
        if (this.apuOn) return this.apu >= 1 ? 'on' : 'busy';
        return this.bat ? 'off' : 'blocked';
      case 'pump':
        if (this.pump) return 'on';
        return this.bat ? 'off' : 'blocked';
      case 'eng0':
      case 'eng1': {
        const i = id === 'eng0' ? 0 : 1;
        if (this.engOn[i]) return this.eng[i] >= 1 ? 'on' : 'busy';
        return this.apu >= 1 && this.pump ? 'off' : 'blocked';
      }
      case 'lights':
        if (this.lights) return 'on';
        return this.bat ? 'off' : 'blocked';
      case 'flaps':
        return this.flaps ? 'on' : this.powered ? 'off' : 'blocked';
      case 'park':
        return this.park ? 'off' : 'on';
      default:
        return 'off';
    }
  }

  /** 為什麼不能按（給畫面提示） */
  why(id) {
    if (id === 'apu' || id === 'pump' || id === 'lights') return '要先打開電瓶（1）';
    if (id === 'eng0' || id === 'eng1') return !this.bat ? '要先打開電瓶（1）' : this.apu < 1 ? '要等 APU 運轉（2）' : '要先打開燃油泵（3）';
    if (id === 'flaps') return '沒有電，襟翼不會動';
    return '';
  }

  /** 按一個開關。回傳 { ok, text } */
  toggle(id, { airborne = false } = {}) {
    const st = this.status(id);
    if (st === 'blocked') return { ok: false, text: this.why(id) };
    let text = '';
    switch (id) {
      case 'bat':
        this.bat = !this.bat;
        if (!this.bat) {
          this.apuOn = false;
          this.apu = 0;
          this.pump = false;
          this.lights = false;
        }
        text = this.bat ? '電瓶：開（儀表板亮了）' : '電瓶：關';
        break;
      case 'apu':
        this.apuOn = !this.apuOn;
        if (!this.apuOn) this.apu = 0;
        text = this.apuOn ? 'APU 啟動中…（大約 4 秒）' : 'APU：關';
        break;
      case 'pump':
        this.pump = !this.pump;
        text = this.pump ? '燃油泵：開' : '燃油泵：關（引擎會熄火）';
        break;
      case 'eng0':
      case 'eng1': {
        const i = id === 'eng0' ? 0 : 1;
        const name = i === 0 ? '左引擎' : '右引擎';
        if (this.engOn[i]) {
          this.engOn[i] = false;
          text = airborne ? `${name}：關（空中關引擎會變成滑翔！）` : `${name}：關`;
        } else {
          this.engOn[i] = true;
          text = `${name}啟動中…（轉速爬升大約 6 秒）`;
        }
        break;
      }
      case 'lights':
        this.lights = !this.lights;
        text = this.lights ? '外部燈光：開（防撞燈、航行燈、閃光燈）' : '外部燈光：關';
        break;
      case 'flaps':
        this.flaps = !this.flaps;
        text = this.flaps ? '襟翼：起飛位置（時速 215 公里就能抬頭）' : '襟翼：收起（要時速 260 公里才能抬頭）';
        break;
      case 'park':
        this.park = !this.park;
        text = this.park ? '停留煞車：拉起' : '停留煞車：放開（可以滑行了）';
        break;
      default:
        return { ok: false, text: '' };
    }
    this.version++;
    return { ok: true, text };
  }

  /** 9：自動檢查（照順序按，等 APU、引擎轉起來再按下一個） */
  startAuto() {
    this._auto = { wait: 0 };
    return '自動檢查：照順序幫你打開…';
  }

  get autoRunning() {
    return Boolean(this._auto);
  }

  /** 每格：APU、引擎轉速；回傳這一格自動檢查按了什麼（給提示） */
  update(dt) {
    let changed = false;
    if (this.apuOn && this.apu < 1) {
      this.apu = Math.min(1, this.apu + dt / APU_TIME);
      if (this.apu >= 1) changed = true;
    }
    for (let i = 0; i < 2; i++) {
      const fed = this.pump && (this.engOn[i] && (this.eng[i] > 0.3 || this.apu >= 1));
      const want = this.engOn[i] && fed ? 1 : 0;
      const before = this.eng[i];
      if (want > before) this.eng[i] = Math.min(1, before + dt / SPOOL_TIME);
      else if (want < before) this.eng[i] = Math.max(0, before - dt / 4);
      if ((before < 1) !== (this.eng[i] < 1)) changed = true;
      if (this.engOn[i] && !this.pump && this.eng[i] <= 0) {
        this.engOn[i] = false;
        changed = true;
      }
    }
    if (changed) this.version++;
    return this._stepAuto(dt);
  }

  _stepAuto(dt) {
    const a = this._auto;
    if (!a) return null;
    a.wait -= dt;
    if (a.wait > 0) return null;
    const order = ['bat', 'apu', 'pump', 'lights', 'eng0', 'eng1', 'flaps'];
    for (const id of order) {
      const st = this.status(id);
      if (st === 'on') continue;
      if (st === 'busy' || st === 'blocked') return null; // 等前面的好
      a.wait = 0.7;
      return this.toggle(id).text;
    }
    if (this.status('eng0') !== 'on' || this.status('eng1') !== 'on') return null;
    this._auto = null;
    return '檢查完成：引擎慢車運轉。按 8 放開停留煞車，W 加油門滑行';
  }

  /** 給多人連線、儀表用的簡短資料 */
  snapshot() {
    return [this.bat ? 1 : 0, Math.round(this.apu * 100) / 100, this.pump ? 1 : 0, Math.round(this.eng[0] * 100) / 100, Math.round(this.eng[1] * 100) / 100, this.lights ? 1 : 0, this.flaps ? 1 : 0, this.park ? 1 : 0, this.engOn[0] ? 1 : 0, this.engOn[1] ? 1 : 0];
  }

  /** 從 snapshot() 還原（副駕駛的儀表） */
  load(a) {
    if (!Array.isArray(a)) return;
    const key = a.join(',');
    if (key === this._loaded) return; // 沒變：不用重畫開關
    this._loaded = key;
    this.bat = Boolean(a[0]);
    this.apu = +a[1] || 0;
    this.apuOn = this.apu > 0;
    this.pump = Boolean(a[2]);
    this.eng = [+a[3] || 0, +a[4] || 0];
    this.lights = Boolean(a[5]);
    this.flaps = Boolean(a[6]);
    this.park = Boolean(a[7]);
    this.engOn = [Boolean(a[8]), Boolean(a[9])];
    this.version++;
  }
}
