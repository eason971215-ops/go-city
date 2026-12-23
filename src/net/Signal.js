/**
 * [多人連線] 連線介紹人：用 PeerJS 的免費公開伺服器（0.peerjs.com）幫兩台瀏覽器交換「怎麼連到我」的資料。
 *
 * 伺服器只轉送開頭的幾則訊息（OFFER／ANSWER），遊戲的資料之後走瀏覽器之間直接的連線（WebRTC），不經過伺服器。
 * 送出去的只有隨機產生的代號，沒有玩家的任何個人資料。
 * 沒有用 PeerJS 的套件：自己照它的伺服器格式寫（{ type, dst, payload }）。
 * 注意：公開伺服器只肯轉送 CANDIDATE 這種訊息（送 OFFER、ANSWER 會被斷線），所以邀請和回覆都包在 CANDIDATE 裡（payload 要長得像 PeerJS 的：candidate、type、connectionId，再加上 kind、sdp）。
 */
const HOST = 'wss://0.peerjs.com/peerjs';
const KEY = 'peerjs';

export class Signal {
  /** id：自己的代號；onMessage({ type, src, payload }) */
  constructor(id, onMessage) {
    this.id = id;
    this.onMessage = onMessage;
    this.ws = null;
    this._beat = 0;
  }

  /** 連上介紹人。成功 resolve；代號被別人用了、連不上就 reject（Error 的 code：'taken'、'offline'） */
  open() {
    return new Promise((resolve, reject) => {
      const token = Math.random().toString(36).slice(2, 12);
      let done = false;
      const fail = (code, message) => {
        if (done) return;
        done = true;
        this.close();
        reject(Object.assign(new Error(message), { code }));
      };
      let ws;
      try {
        ws = new WebSocket(`${HOST}?key=${KEY}&id=${encodeURIComponent(this.id)}&token=${token}&version=1.5.4`);
      } catch {
        fail('offline', '連不上連線伺服器');
        return;
      }
      this.ws = ws;
      const timer = setTimeout(() => fail('offline', '連線伺服器沒有回應'), 10000);
      ws.onmessage = (event) => {
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (data.type === 'OPEN') {
          clearTimeout(timer);
          done = true;
          this._beat = setInterval(() => this.send({ type: 'HEARTBEAT' }), 5000);
          resolve();
        } else if (data.type === 'ID-TAKEN') {
          clearTimeout(timer);
          fail('taken', '這個代號已經有人用了');
        } else if (data.type === 'ERROR' && !done) {
          clearTimeout(timer);
          fail('offline', data.payload?.msg ?? '連線伺服器錯誤');
        } else {
          this.onMessage?.(data);
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        fail('offline', '連不上連線伺服器');
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (!done) fail('offline', '連線伺服器斷線了');
      };
    });
  }

  send(message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  close() {
    clearInterval(this._beat);
    this._beat = 0;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      try {
        ws.close();
      } catch {
        // 已經關了
      }
    }
  }
}
