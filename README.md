# 水電預約小幫手

用 LINE 預約家庭水電師傅的媒合平台。系統依師傅隔天的路線自動派單、排出順路行程，讓案主更快等到師傅，也讓師傅把小單排在順路上、跑得更有效率。

## 為什麼做這個

- 民眾平均要 3～7 天才找得到水電師傅，距離與車馬費是師傅拒接的主因
- 小型、快速的案件，多數師傅只要在附近或順路就願意接
- 本平台的切入點：**順路排程**，把零散的家庭小單串成一條路線

## 怎麼運作

**案主**
1. 在 LINE 裡選修繕分類、填地址與房屋資訊，上傳照片或影片
2. 選預約日期與時段（上午／下午／晚上），保證師傅在時段內抵達
3. 前一晚收到確切抵達時間；師傅完工後評價

**師傅**
1. 收到派單，看完照片與房屋資訊再決定接不接
2. 前一晚收到排好的隔天路線，一鍵導航
3. 施工費現場向案主收取，平台不經手

**系統**
- 派單時先在資料庫篩選服務區域、技能、時段與容量；師傅接單時再用路線試排，確認排得進案主的時段
- 每晚 21:00 截止後，為每位師傅排出隔天最順的路線並推播

## 收費方式

| 項目 | 說明 |
|---|---|
| 預授權 $300 | 下單時暫時鎖定，正常完工不扣款 |
| 取消費 $300 | 前一晚 21:00 後取消、或到場聯絡不到案主時收取 |
| 媒合完成費 | 每單固定金額，向案主收取（封測期間免費） |
| 施工費 | 師傅與案主自行結算，平台不代收 |

## 目前進度

| 階段 | 內容 | 狀態 |
|---|---|---|
| MVP | 水電班同學測試，假金流、模擬下單 | 開發中（2026/11 前） |
| 封測 | 約 3 個月，真實金流、外來案主 | 規劃中 |
| 正式上線 | 完整評價、即時單、地圖 UI | 規劃中 |

服務範圍先從台中市區開始。

## 技術架構

| 項目 | 選擇 |
|---|---|
| 前端 | LINE LIFF（Vite + React + TypeScript），Netlify 自動部署 |
| 後端／資料庫 | Supabase（Postgres、Storage、Edge Functions） |
| 推播 | LINE Messaging API |
| 路線排程 | OpenRouteService `/optimization` |
| 金流 | MVP 假金流 → 封測綠界個人賣家（11/9 起，原 TapPay，暫不做） |

## 開發與部署流程

| 分支 | 用途 | Netlify | 測試用 LIFF |
|---|---|---|---|
| `dev` | 日常開發，所有改動先推這裡 | 分支部署 `https://dev--water-and-electricity-demo.netlify.app`（不扣點數） | 開發用 LIFF App |
| `master` | 正式站，只在里程碑（例如給同學測試）由 `dev` 合併進來 | 正式部署 `https://water-and-electricity-demo.netlify.app`（每次扣 15 點） | 正式 LIFF App |

- **為什麼這樣分：** Netlify 免費方案每月 300 點，每次正式部署扣 15 點，約 20 次；點數用完整個網站會被暫停、也不能再部署。分支部署不扣點數，所以開發都在 `dev`。計費週期每月 5 日～下月 4 日。
- `dev` 是長期分支，合併進 `master` 後**不要刪除**（GitHub PR 合併後不要按 Delete branch），繼續在 `dev` 開發。
- 若直接改了 `master`（緊急修正），之後要把 `master` 合併回 `dev`。
- **`dev` 與 `master` 是兩套獨立環境**（2026/10/22 拆分，《MVP 實作計劃》第二層「開發與正式環境分開」）：各自的 LINE Login channel、官方帳號、LIFF App、Supabase 專案與 Edge Function Secrets。開發時下的單只進開發資料庫、推播走開發用官方帳號的額度、按鈕開到 dev 站。對照表見 `src/supabase/Supabase_建置步驟.md`「開發環境」。新的 SQL 先在開發環境跑、測過再到正式環境跑。
- 只改文件、沒動 `src/liff-app` 或 `netlify.toml` 的推送，`netlify.toml` 的 `ignore` 規則會略過建置。

**設定狀態（2026/10/22）：** Netlify 已開啟 `dev` 分支部署；`netlify.toml` 的 `[context.branch-deploy.environment]` 讓分支部署改接開發環境：開發用 LIFF `2012154959-3KivETBo`（Endpoint 為 dev 網址）與開發用 Supabase `tsfrihtqvioaiyeyxulz`（Netlify 把 `dev` 當保留字，所以不能寫 `[context.dev]`）。開發用 LINE Login channel 保持 Developing，只有加進 Roles 的帳號能登入。開發時用 `https://liff.line.me/2012154959-3KivETBo` 在 LINE 開啟。

## 專案結構

```
├── MVP實作計劃.md          # MVP 與封測的範圍、邏輯與時程
├── MVP_User_Stories.md     # User Story 與驗收清單
├── 理想階段計劃.md          # 正式上線後的功能藍圖與商業模式
├── 封測問題整理.md          # 封測訪談題、觀察項目、要向外部確認的事
├── netlify.toml            # Netlify 自動部署設定
├── CLAUDE.md               # 給 Claude Code 對話的工作規則（分支、部署、文件同步）
└── src/
    ├── liff-app/           # LIFF 前端（React，W2 起）
    ├── ORS/                # W1 OpenRouteService spike 的結論（測試頁已刪除，現在用後台的 ORS 自我測試、排程壓力測試）
    └── supabase/           # 資料表 SQL、Edge Functions、建置步驟
```

## 文件

- [MVP 實作計劃](MVP實作計劃.md)
- [MVP User Stories](MVP_User_Stories.md)
- [理想階段計劃](理想階段計劃.md)
- [封測問題整理](封測問題整理.md)
- [Supabase 建置步驟](src/supabase/Supabase_建置步驟.md)
