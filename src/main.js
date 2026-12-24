import './style.css';
import { Game } from './core/Game.js';
import { HUD } from './ui/HUD.js';
import { safeStorage } from './game/SaveGame.js';
import { CloudAccount } from './game/CloudAccount.js';
import { chooseProgress } from './ui/AccountPanel.js';

const hud = new HUD();

async function boot() {
  // [雲端帳號] 已經登入：先看雲端有沒有比較新的進度，再用它建立遊戲
  const storage = safeStorage();
  const account = new CloudAccount(storage);
  if (account.loggedIn) {
    hud.setLoading(0, '讀取雲端帳號的進度…');
    await account.prepare(chooseProgress);
  }
  const game = new Game({ container: document.getElementById('viewport'), hud, storage, account });
  // 開發模式下，可以在瀏覽器主控台輸入 __GO_CITY__ 查看遊戲狀態
  if (import.meta.env.DEV) window.__GO_CITY__ = game;
  await game.start();
}

boot().catch((error) => {
  console.error(error);
  if (error?.code === 'WEBGL_UNAVAILABLE') {
    hud.showError('無法啟動 3D 繪圖（WebGL）。請確認瀏覽器已開啟「硬體加速」，或改用最新版的 Chrome / Edge。');
  } else {
    hud.showError(`載入時發生錯誤：${error?.message ?? error}`);
  }
});
