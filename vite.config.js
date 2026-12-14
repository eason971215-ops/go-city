import { defineConfig } from 'vite';

// GitHub Pages 會把網站放在 https://帳號.github.io/儲存庫名稱/ 這個資料夾底下。
// 打包（npm run build）時用相對路徑「./」，網站放在哪個資料夾底下都能正確載入；
// 開發（npm run dev）時照舊用「/」，網址還是 http://localhost:5173/?map=xinyi。
export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : '/',
}));
