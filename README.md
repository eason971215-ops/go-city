# GO CITY

在瀏覽器裡玩的 3D 開放世界遊戲。地圖是用真實資料做的台北信義區：街道、地形、建築和台北 101 都照實際位置擺放，路上有車流、紅綠燈和行人。時間和天氣一開始就跟著台北現在（晚上去玩就是晚上，台北下雨遊戲裡也下雨）。你可以開車、走進建築、買東西、存提款、回家睡覺，按 M 打開地圖導航到想去的地方。

- **開始玩（信義區）**：https://eason971215-ops.github.io/go-city/?map=xinyi
- 棋盤城市（早期的原型地圖）：把網址最後改成 `?map=grid`

電腦用鍵盤和滑鼠玩；手機、平板會自動換成觸控操作（左下角搖桿、右邊按鈕，建議把手機橫過來）。建議用 Chrome、Edge 或 Safari。進度（錢、生命值、家）存在你自己的瀏覽器裡。

## 操作

| 按鍵 | 走路 | 開車 |
|---|---|---|
| W A S D | 移動 | 油門、煞車／倒車、轉彎 |
| 滑鼠 | 轉動視角（點一下畫面開始） | 同左 |
| Shift | 奔跑 | — |
| Space | 跳躍 | 手煞車甩尾 |
| F | 上車 | 下車 |
| E | 進門、使用櫃台、在家裡睡覺存檔 | — |
| V | 切換第一／第三人稱 | 切換視角 |
| T（按住） | 快轉時間 | 同左 |
| R | 切換天氣 | 同左 |
| Y | 時間和天氣跟著台北現在（開／關；按 T 快轉、R 換天氣或睡覺後，按 Y 換回來） | 同左 |
| H | — | 喇叭 |
| M | 全螢幕地圖：點標誌可以導航 | 同左 |
| N | 聲音開／關 | 同左 |
| Esc | 暫停 | 同左 |

### 手機、平板

| 觸控 | 走路 | 開車 |
|---|---|---|
| 左下角拖曳（搖桿） | 移動，推到最邊邊會跑步 | 油門、煞車／倒車、轉彎 |
| 畫面其他地方滑動 | 轉動視角 | 同左 |
| 右下角按鈕 | 跳、上車、互動（進門、櫃台） | 手煞車、喇叭、下車、發動／熄火 |
| 畫面下方的提示 | 直接點就會執行（例如「E 回家」） | 同左 |
| 右上角按鈕 | 地圖、視角、快轉、天氣、聲音、同步（台北現在的時間和天氣）、暫停 | 同左 |
| 地圖 | 拖曳移動、兩指縮放、點標誌導航 | 同左 |

在電腦上想試觸控版：網址加上 `&touch=1`。

## 資料來源與授權

- 地圖資料 © [OpenStreetMap](https://www.openstreetmap.org/copyright) 貢獻者，以 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 授權。`public/data/xinyi-map.json` 是從 OpenStreetMap 資料轉換出來的資料庫，同樣以 ODbL 1.0 提供。
- 地形高度：[AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)（Mapzen／Tilezen）。
- 即時天氣：[Open-Meteo.com](https://open-meteo.com/) 的天氣資料，以 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授權。遊戲只送出台北 101 附近的固定座標，不會送出任何玩家的資料；沒有網路時改用遊戲自己的天氣。
- 遊戲裡的店名、車子、人物都是原創或虛構的，和真實的商家、品牌沒有關係。
- 所有音效（包括引擎聲）都是程式即時合成的，沒有使用錄音檔。

## 在自己的電腦上執行

需要 [Node.js](https://nodejs.org/)（20.19 以上）。

```sh
npm install
npm run dev      # 開發用伺服器：http://localhost:5173/?map=xinyi
npm run build    # 打包成網站，放在 dist 資料夾
```

把程式推到 GitHub 的 `main` 分支後，GitHub Actions 會自動打包並更新網站（`.github/workflows/deploy.yml`）。
