# 雲端帳號：Firebase 設定步驟

免費方案（Spark）就夠，不用綁信用卡。全部在網頁上做，不用安裝東西。

1. 打開 https://console.firebase.google.com ，用 Google 帳號登入（密碼只在 Google 的頁面輸入）。
2. 按「建立專案」，名字打 `go-city`。問要不要 Google Analytics 時選「不要」。
3. 左邊選單「建構」→「Realtime Database」→「建立資料庫」。
   - 位置選新加坡（asia-southeast1），離台灣最近。
   - 規則選「鎖定模式」。
4. 上面切到「規則」分頁，把裡面的字全部刪掉，貼上 `tools/cloud/database.rules.json` 的全部內容，按「發布」。
5. 切回「資料」分頁，複製上面那一串 `https://…firebasedatabase.app` 網址，貼給 Claude。
   這個網址是公開的，不是密碼。**不要**給任何密碼、金鑰或驗證碼。

之後網址會寫進 `src/game/cloudConfig.js`，遊戲就會出現「帳號登入」按鈕。
