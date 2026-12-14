import './style.css';
import { Game } from './core/Game.js';
import { HUD } from './ui/HUD.js';

const hud = new HUD();
const game = new Game({ container: document.getElementById('viewport'), hud });

game.start().catch((error) => {
  console.error(error);
  if (error?.code === 'WEBGL_UNAVAILABLE') {
    hud.showError('無法啟動 3D 繪圖（WebGL）。請確認瀏覽器已開啟「硬體加速」，或改用最新版的 Chrome / Edge。');
  } else {
    hud.showError(`載入時發生錯誤：${error?.message ?? error}`);
  }
});

// 開發模式下，可以在瀏覽器主控台輸入 __GO_CITY__ 查看遊戲狀態
if (import.meta.env.DEV) window.__GO_CITY__ = game;
