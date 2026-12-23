import { Object3D, SpotLight, Vector3 } from 'three';
import './camera.css';

/**
 * [相機] GO Phone 的「相機」「相簿」「手電筒」。
 *
 * 相機：拍照（存成 JPG）、錄影（畫面＋遊戲聲音，存成 MP4 或 WebM，看瀏覽器支援哪一種）。
 * 拍的時候畫面上的按鈕、小地圖都不會拍進去（只拍 3D 畫面）。
 * 照片、影片存在這台裝置的瀏覽器裡（IndexedDB），在「相簿」看，按「存到手機」才會下載或分享出去。
 * 手電筒：從玩家眼睛的位置往看的方向照（只在外面的世界；走路時也可以按 L）。
 */

const DB_NAME = 'gocity-gallery';
const STORE = 'items';
const MAX_ITEMS = 40;
const MAX_RECORD = 180; // 錄影最長 3 分鐘

// ---------- 相簿資料（IndexedDB） ----------

function openDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('no indexedDB'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function tx(db, mode, run) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = run(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  });
}

export class Gallery {
  constructor() {
    this.items = []; // { id, kind: 'photo'|'video', blob, time, url }
    this._db = null;
    this.ready = this._load();
  }

  async _load() {
    try {
      this._db = await openDb();
      const all = await new Promise((resolve, reject) => {
        const request = this._db.transaction(STORE).objectStore(STORE).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      this.items = all.sort((a, b) => b.time - a.time);
    } catch {
      this._db = null; // 無痕模式等存不了：只留在這次遊戲裡
    }
  }

  url(item) {
    if (!item.url) item.url = URL.createObjectURL(item.blob);
    return item.url;
  }

  async add(kind, blob) {
    await this.ready;
    const item = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, kind, blob, time: Date.now() };
    this.items.unshift(item);
    while (this.items.length > MAX_ITEMS) this._drop(this.items.pop());
    if (this._db) {
      try {
        await tx(this._db, 'readwrite', (store) => store.put({ id: item.id, kind, blob, time: item.time }));
      } catch {
        // 空間不夠：只留在這次遊戲裡
      }
    }
    return item;
  }

  async remove(item) {
    this.items = this.items.filter((i) => i !== item);
    this._drop(item);
  }

  _drop(item) {
    if (item.url) URL.revokeObjectURL(item.url);
    if (this._db) tx(this._db, 'readwrite', (store) => store.delete(item.id)).catch(() => {});
  }
}

function fileName(item) {
  const d = new Date(item.time);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const ext = item.kind === 'photo' ? 'jpg' : item.blob.type.includes('mp4') ? 'mp4' : 'webm';
  return `GOCITY-${stamp}.${ext}`;
}

/** 存到手機：手機用「分享」（可以選存到相簿），電腦直接下載 */
export async function saveToDevice(item) {
  const name = fileName(item);
  const file = new File([item.blob], name, { type: item.blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'GO CITY' });
      return 'shared';
    } catch (error) {
      if (error?.name === 'AbortError') return 'cancel';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(item.blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return 'downloaded';
}

/** 這個瀏覽器能錄成什麼格式（MP4 優先：手機相簿比較好開） */
function pickVideoType() {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
  const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return types.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? null;
}

// ---------- 相機畫面 ----------

export class CameraMode {
  constructor(game) {
    this.game = game;
    this.gallery = new Gallery();
    this.active = false;
    this.mode = 'photo'; // 'photo' | 'video'
    this._shot = false;
    this._recorder = null;
    this._recordStart = 0;
    this.videoType = pickVideoType();
    this._build();
  }

  _build() {
    const el = document.createElement('div');
    el.className = 'gocam';
    el.hidden = true;
    el.innerHTML = `
      <div class="gocam-frame"><i></i><i></i><i></i><i></i></div>
      <div class="gocam-flash"></div>
      <div class="gocam-rec" hidden><span class="gocam-rec-dot"></span><span class="gocam-rec-time">00:00</span></div>
      <button type="button" class="gocam-close" aria-label="關閉相機">✕</button>
      <div class="gocam-bar">
        <div class="gocam-modes">
          <button type="button" data-mode="photo" class="is-active">拍照</button>
          <button type="button" data-mode="video">錄影</button>
        </div>
        <button type="button" class="gocam-shutter" aria-label="拍照"><span></span></button>
        <button type="button" class="gocam-view" aria-label="換視角">視角</button>
      </div>
      <div class="gocam-hint"></div>`;
    (document.getElementById('app') ?? document.body).append(el);
    this.el = el;
    this.flashEl = el.querySelector('.gocam-flash');
    this.recEl = el.querySelector('.gocam-rec');
    this.recTimeEl = el.querySelector('.gocam-rec-time');
    this.shutterEl = el.querySelector('.gocam-shutter');
    this.hintEl = el.querySelector('.gocam-hint');
    const stop = (e) => {
      e.stopPropagation();
      e.preventDefault();
    };
    el.querySelector('.gocam-close').addEventListener('pointerdown', (e) => {
      stop(e);
      this.close();
    });
    this.shutterEl.addEventListener('pointerdown', (e) => {
      stop(e);
      this.trigger();
    });
    el.querySelector('.gocam-view').addEventListener('pointerdown', (e) => {
      stop(e);
      this.game.input.tap('KeyV');
    });
    el.querySelector('.gocam-modes').addEventListener('pointerdown', (e) => {
      const mode = e.target.closest('[data-mode]')?.dataset.mode;
      if (!mode) return;
      stop(e);
      this.setMode(mode);
    });
  }

  open() {
    if (this.active) return true;
    this.active = true;
    this.el.hidden = false;
    document.getElementById('app')?.classList.add('is-camera-mode');
    this.setMode(this.mode);
    const touch = document.getElementById('app')?.classList.contains('is-touch');
    this.hintEl.textContent = touch
      ? '滑動畫面轉視角・左下角搖桿走路・按白色按鈕拍照'
      : '滑鼠轉視角・WASD 走路・左鍵 拍照／錄影・右鍵 換拍照／錄影・V 換視角・K 關閉相機';
    this.game.touch?.releaseAll();
    return true;
  }

  close() {
    if (!this.active) return;
    if (this._recorder) this._stopRecording();
    this.active = false;
    this.el.hidden = true;
    document.getElementById('app')?.classList.remove('is-camera-mode');
  }

  setMode(mode) {
    if (this._recorder) return; // 錄影中不能換
    if (mode === 'video' && !this.videoType) {
      this.game.hud.showToast('這個瀏覽器不支援錄影（可以拍照）', 2400);
      mode = 'photo';
    }
    this.mode = mode;
    for (const b of this.el.querySelectorAll('[data-mode]')) b.classList.toggle('is-active', b.dataset.mode === mode);
    this.shutterEl.classList.toggle('is-video', mode === 'video');
    this.shutterEl.setAttribute('aria-label', mode === 'video' ? '開始錄影' : '拍照');
  }

  /** 按快門：拍照，或開始／停止錄影 */
  trigger() {
    if (this.mode === 'photo') {
      this._shot = true; // 下一次畫完畫面時拍（見 afterRender）
      return;
    }
    if (this._recorder) this._stopRecording();
    else this._startRecording();
  }

  /** 每格（在武器之前）：鍵盤、滑鼠的快門；攔下左鍵，拿著槍時不會開槍 */
  update(dt) {
    if (!this.active) return;
    const input = this.game.input;
    if (input.wasPressed('KeyK')) {
      input.pressed.delete('KeyK'); // 不要接著打開手機
      this.close();
      return;
    }
    if (input.wasPressed('Mouse0') || input.wasPressed('Enter')) this.trigger();
    if (input.wasPressed('Mouse2')) this.setMode(this.mode === 'photo' ? 'video' : 'photo');
    for (const code of ['Mouse0', 'Mouse2']) {
      input.pressed.delete(code);
      input.keys.delete(code);
    }
    if (this._recorder) {
      const seconds = (performance.now() - this._recordStart) / 1000;
      const s = Math.floor(seconds);
      this.recTimeEl.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      if (seconds >= MAX_RECORD) {
        this.game.hud.showToast('錄影最長 3 分鐘，已經自動停止', 2400);
        this._stopRecording();
      }
    }
  }

  /** 畫完這一格之後呼叫：要拍照就在這時候把畫面存下來（畫面還沒被清掉） */
  afterRender() {
    if (!this._shot) return;
    this._shot = false;
    const canvas = this.game.renderer.domElement;
    canvas.toBlob((blob) => {
      if (!blob) {
        this.game.hud.showToast('拍照失敗', 1800);
        return;
      }
      this.gallery.add('photo', blob).then(() => this.game.hud.showToast('📷 已拍照，在手機「相簿」可以看、存到手機', 2200));
    }, 'image/jpeg', 0.92);
    this._flash();
    this._shutterSound();
  }

  _flash() {
    this.flashEl.classList.remove('is-on');
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add('is-on');
  }

  _shutterSound() {
    const audio = this.game.audio;
    if (!audio?.ready || audio.muted) return;
    const t = audio.ctx.currentTime;
    audio._noiseBurst({ time: t, duration: 0.05, volume: 0.35, type: 'highpass', frequency: 3000 });
    audio._noiseBurst({ time: t + 0.07, duration: 0.06, volume: 0.25, type: 'bandpass', frequency: 1800 });
  }

  _startRecording() {
    const game = this.game;
    try {
      const stream = game.renderer.domElement.captureStream(30);
      // 遊戲聲音也錄進去
      const audio = game.audio;
      if (audio?.ready && audio.ctx && audio.master) {
        if (!this._audioDest) {
          this._audioDest = audio.ctx.createMediaStreamDestination();
          audio.master.connect(this._audioDest);
        }
        for (const track of this._audioDest.stream.getAudioTracks()) stream.addTrack(track);
      }
      const chunks = [];
      const recorder = new MediaRecorder(stream, { mimeType: this.videoType, videoBitsPerSecond: 6_000_000 });
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        for (const track of stream.getVideoTracks()) track.stop();
        const blob = new Blob(chunks, { type: this.videoType.split(';')[0] });
        if (blob.size < 1000) {
          game.hud.showToast('錄影太短，沒有存', 1800);
          return;
        }
        this.gallery.add('video', blob).then(() => game.hud.showToast('🎬 已存好影片，在手機「相簿」可以看、存到手機', 2600));
      };
      recorder.start(1000);
      this._recorder = recorder;
      this._recordStart = performance.now();
      this.recEl.hidden = false;
      this.shutterEl.classList.add('is-recording');
      this.shutterEl.setAttribute('aria-label', '停止錄影');
      game.audio?.chime('toggle');
    } catch {
      game.hud.showToast('錄影沒有成功（這個瀏覽器可能不支援）', 2400);
    }
  }

  _stopRecording() {
    const recorder = this._recorder;
    this._recorder = null;
    this.recEl.hidden = true;
    this.shutterEl.classList.remove('is-recording');
    this.shutterEl.setAttribute('aria-label', '開始錄影');
    try {
      if (recorder?.state !== 'inactive') recorder.stop();
    } catch {
      // 已經停了
    }
  }
}

// ---------- 手電筒 ----------

export class Flashlight {
  constructor(game) {
    this.game = game;
    this.on = false;
    this.light = null;
    this._dir = new Vector3();
  }

  toggle(force) {
    const on = force ?? !this.on;
    if (on === this.on) return this.on;
    this.on = on;
    if (on && !this.light) {
      // 第一次打開才加燈（加燈之後保留，只調亮度：開關時不用重新編譯畫面）
      const light = new SpotLight('#fff4dc', 0, 70, 0.42, 0.55, 1.2);
      light.castShadow = false;
      this.target = new Object3D();
      light.target = this.target;
      this.game.scene.add(light, this.target);
      this.light = light;
    }
    this.game.hud.showToast(on ? '🔦 手電筒打開' : '手電筒關掉', 1400);
    this.game.audio?.chime('toggle');
    return on;
  }

  update() {
    const game = this.game;
    // 走路時按 L（開車時 L 是車燈）
    if (game.playing && game.mode === 'onFoot' && !game.phone?.isOpen && game.input.wasPressed('KeyL')) this.toggle();
    const inside = game.interiors?.active;
    // 手機拿在手上往前照（走路時看得到；拿出手機看畫面時改成看手機的姿勢）
    if (game.character) game.character.holdingTorch = this.on && game.mode === 'onFoot' && !inside;
    const light = this.light;
    if (!light) return;
    light.intensity = this.on && !inside ? 110 : 0;
    if (!this.on) return;
    const camera = game.camera;
    camera.getWorldPosition(light.position);
    camera.getWorldDirection(this._dir);
    // 第三人稱：燈從角色胸前出去（不是從鏡頭）
    const led = game.character?._phoneMesh?.userData.led;
    if (game.mode === 'onFoot' && game.view === 'third' && led?.visible && game.character.visible) {
      led.getWorldPosition(light.position); // 光從手上手機的閃光燈出去
      light.position.addScaledVector(this._dir, 0.15);
    } else {
      light.position.addScaledVector(this._dir, 0.4);
    }
    this.target.position.copy(light.position).addScaledVector(this._dir, 10);
    this.target.updateMatrixWorld();
  }
}

// ---------- 手機「相簿」App ----------

export class GalleryApp {
  constructor(phone) {
    this.phone = phone;
    this.game = phone.game;
    this.current = null;
  }

  get gallery() {
    return this.game.cameraMode?.gallery;
  }

  build() {
    const el = document.createElement('section');
    el.className = 'gophone-page gophone-gallery';
    el.innerHTML = `${this.phone._header('相簿')}
      <p class="gophone-sub gallery-sub"></p>
      <div class="gallery-grid"></div>
      <div class="gallery-viewer" hidden>
        <div class="gallery-viewer-media"></div>
        <div class="gallery-viewer-actions">
          <button type="button" class="gophone-btn" data-act="back">‹ 全部</button>
          <button type="button" class="gophone-btn is-primary" data-act="save">存到手機</button>
          <button type="button" class="gophone-btn" data-act="delete">刪除</button>
        </div>
      </div>`;
    this.phone._wireBack(el);
    this.subEl = el.querySelector('.gallery-sub');
    this.gridEl = el.querySelector('.gallery-grid');
    this.viewerEl = el.querySelector('.gallery-viewer');
    this.mediaEl = el.querySelector('.gallery-viewer-media');
    this.gridEl.addEventListener('click', (event) => {
      const thumb = event.target.closest('.gallery-thumb');
      const item = thumb && this.gallery?.items.find((i) => i.id === thumb.dataset.id);
      if (item) this._open(item);
    });
    this.viewerEl.addEventListener('click', async (event) => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      const item = this.current;
      if (!act) return;
      if (act === 'back' || !item) {
        this._closeViewer();
        return;
      }
      if (act === 'save') {
        const result = await saveToDevice(item);
        if (result === 'downloaded') this.game.hud.showToast('已下載到這台裝置', 1800);
      } else if (act === 'delete') {
        await this.gallery.remove(item);
        this.fill(); // 馬上從清單拿掉
      }
    });
    return el;
  }

  async fill() {
    this._closeViewer();
    const gallery = this.gallery;
    if (!gallery) return;
    await gallery.ready;
    const items = gallery.items;
    const photos = items.filter((i) => i.kind === 'photo').length;
    this.subEl.textContent = items.length
      ? `${photos} 張照片、${items.length - photos} 部影片（存在這台裝置的瀏覽器裡，最多 ${MAX_ITEMS} 個；按「存到手機」才會存進手機相簿）`
      : '';
    this.gridEl.innerHTML = items.length
      ? items.map((i) => `<button type="button" class="gallery-thumb" data-id="${i.id}">${i.kind === 'photo' ? `<img src="${gallery.url(i)}" alt="照片">` : `<video src="${gallery.url(i)}#t=0.5" muted playsinline preload="metadata"></video><b>▶</b>`}</button>`).join('')
      : '<p class="gallery-empty">還沒有照片或影片。打開手機的「相機」App 拍拍看！</p>';
  }

  _open(item) {
    this.current = item;
    const url = this.gallery.url(item);
    this.mediaEl.innerHTML = item.kind === 'photo' ? `<img src="${url}" alt="照片">` : `<video src="${url}" controls playsinline autoplay></video>`;
    this.gridEl.hidden = true;
    this.subEl.hidden = true;
    this.viewerEl.hidden = false;
  }

  _closeViewer() {
    this.current = null;
    if (this.mediaEl) this.mediaEl.innerHTML = '';
    if (this.viewerEl) this.viewerEl.hidden = true;
    if (this.gridEl) this.gridEl.hidden = false;
    if (this.subEl) this.subEl.hidden = false;
  }
}
