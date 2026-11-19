# CLAUDE.md — 水電預約小幫手

給在這個 repo 工作的 Claude 對話看的規則。專案背景見 `README.md`，規劃見 `MVP實作計劃.md`（派單與排程的名詞與流程在第六章「派單與排程總覽」）。

## 分支與部署（最重要）

- **Claude 的改動一律提交、推送到 `dev` 分支，不要直接推 `master`。**
- **與 Codex 協作的分支（11/3 起）**：每包從 `dev` 開一條包分支（連字號命名，例 `l2-p4`）；Codex 每個子任務從包分支開子任務分支（例 `l2-p4-1`），做完開 PR 回包分支；包做完開 PR 回 `dev`，在 `dev` 統一驗收；階段完成再合併 `master`。**PR 一律由使用者 review 後合併**，Claude 與 Codex 都不 merge。
- Claude 的文件、handoff prompt 仍直接推 `dev`，並在開包分支**之前**推好；包進行中改了規格，推到 `dev` 後在下一個子任務 prompt 請 Codex 先把 `dev` 合併進包分支。
- `master` 是正式站。Netlify 免費方案每月 300 點，每次正式部署（`master` 有動到 `src/liff-app`）扣 15 點，點數用完整個網站會被暫停、也不能再部署。`dev` 的分支部署不扣點數。
- 只有使用者明確要求（例如要給同學測試）才把 `dev` 合併進 `master`。合併後 `dev` 保留，不要刪除。
- 使用者若直接改了 `master`，先把 `master` 合併回 `dev` 再繼續開發。
- 分支部署設定狀態見 `README.md`「開發與部署流程」；尚未完成前，避免把動到 `src/liff-app` 的改動推到 `master`。

## 決策（由使用者決定）

- 文件（計劃、User Stories）還沒具體定案的內容，例如題目、清單、字數、設定表欄位、畫面文字，**先提出方案問使用者，不要自己決定**。
- 文件沒寫、但實作方式會決定的行為（例如資料被覆蓋、時間判斷的邊界、重跑或重試時的結果），也算還沒定案：在當次回報中另外列一段「實作推出來的規則」，**請使用者確認後才算定案**，確認後再寫回計劃第六章與 User Stories。不要只改在程式或 README 裡、等使用者自己看 commit 才發現。
- 回報時，跟文件不一樣或自己做的取捨（例如改了畫面呈現方式、省略或合併某個提示）要明確寫出來，不要只寫在 commit 訊息裡。

## 與 Codex 分工（11/3 起）

這個對話（Claude）負責想清楚、定案；Codex 負責照規格實作。

**Claude 做：**
- 系統架構、決定要做什麼、跟使用者討論規則，定案後寫回文件（計劃、User Stories、理想階段計劃）
- **核心邏輯**（錯了會收錯錢、派錯單、排錯時間的部分），自己寫或先寫好規格再交給 Codex：
  - 訂單與金流的狀態轉移（預授權、解除、請款、取消費的順序與條件）
  - 派單條件、時段容量估算、ORS 試排與前一晚排程
  - 時間邊界（21:00 截止、後天起、回覆期限、tick 檢查），一律台北時間
  - 資料表與欄位設計、新編號 SQL 的結構、權限（RLS、`security definer`、grant）
- 每包產出給 Codex 的 prompt：範圍、定案規則與畫面文字、要接的現有程式、已知陷阱、**測試案例清單**（邊界條件由 Claude 列）、回報格式
- **Prompt 格式**（使用者每個子問題各開一個 Codex session）：放在 `handoff/YYYY-MM-DD_階段_主題.md`，開頭寫規格正本、用法、子問題順序、哪些是使用者手動；接著是〈共用前言〉（每次都貼：repo 與分支、先讀 `AGENTS.md`、階段背景、現在的狀態、已拍板的決策 D1、D2…、已知陷阱、「規格沒寫到列待決定、只做指定子問題」），再來是每個子問題的〈任務〉（編號步驟、驗收、不要做）。子問題依「資料層 → Edge Function → 前端 → 後台 → 收尾」拆，每個能單獨驗收。每個子問題標建議模型與推理強度：協調者、讀檔、小修用輕度；UI、測試、文件用中度；核心邏輯（狀態轉移、金流、時間邊界、權限、演算法）用高或超高（2026/11 為 GPT-6.1 Sol）。使用者也可能把整份 prompt 交給 Codex 當協調者，一次開一個子 session（規則寫在 `AGENTS.md`）
- `AGENTS.md` 是給 Codex 的規則（分支、決策、程式風格、回報格式）；改了本檔的分支、決策、程式風格段落，要同步改 `AGENTS.md`

**Codex 做：**
- 前端頁面與元件、推播卡片套版、後台列表與顯示
- 照 Claude 列的測試案例寫 `check()`、`run_tests.sh`、`tests/README.md`
- 部署步驟文件（dispatch README、`Supabase_建置步驟.md`）、lint 與 build 修正
- 把 Claude 寫好的核心 SQL 接到前端與 Edge Function

**流程：**
1. Claude 與使用者定案 → 寫回文件、推到 `dev` → 產出 prompt
2. 使用者交給 Codex，Codex 在子任務分支實作、開 PR 回包分支，回報 commit、測試結果、「實作推出來的規則」、暫定文字、跟文件不一樣的取捨
3. 使用者 review、合併 PR；需要時把 Codex 的回報或 PR 連結帶回這個對話：Claude 只看回報與相關 diff（不重讀整包程式），決定要不要改規則，確認後寫回文件
4. 一包的子任務都合併後，包分支開 PR 回 `dev`，在 `dev` 統一驗收；使用者驗收後才勾 User Stories；合併 `master` 前提醒正式環境補跑 SQL 與部署 `dispatch`

**界線：** Codex 不改文件裡的規則、不動 `lib/payment.ts` 與金流流程、不勾 User Stories；遇到文件沒寫的行為照「決策」一節列出來，不自己決定。小修（文字、樣式、單一 bug）使用者可以直接交給 Codex，不用經過這裡。

## Commit

- 使用者常要求「每個點一筆 commit」或「同主題合成一筆」，照使用者當次指示。
- Commit 訊息用繁體中文或英文皆可，維持既有風格（例：`docs(MVP計劃): …`、`Liff-App: …`、`fix(geocode): …`）。

## 文件同步

- `MVP實作計劃.md`、`MVP_User_Stories.md`、`理想階段計劃.md`、`封測問題整理.md` 在 claude.ai Project 有同步副本（Project 內 User Stories 的路徑是 `claude/MVP User Stories`，封測問題整理是 `claude/封測問題整理.md`）。改了這四份，合併到 `master` 時記得同步到 Project。
- 規則改變時，相關段落要一起改：計劃第六章、第八章指標、第九章風險、User Stories 的驗收條件與端到端劇本、理想階段計劃。

## 程式

- 前端：`src/liff-app`（Vite＋React＋TypeScript）。改完先 `npm run build`、`npm run lint`（在 `src/liff-app` 執行；ESLint 檢查整個 `src/`，含 Edge Functions 與 HTML 裡的 `<script>`，oxlint 管 React）；風格問題可先 `npm run lint:fix` 自動修。
- 程式風格（`src/liff-app/eslint.config.js`）：2 格縮排；單引號（JSX 屬性雙引號）；加分號；多行物件／陣列加尾逗號；每行 120 字（字串、註解不算）；`if`／`for`／`while` 一律加大括號且本體換行；一行一個敘述；`()`、`[]`、`{}` 內側一律留空格 `if ( x ) {`、`foo( x )`、`[ a, b ]`、`{ a: 1 }`、`m[ 1 ]`、JSX `step={ 2 }`；兩個括號緊鄰（不分種類）或空括號不留：`foo({ a })`、`[{ a }]`、`Number( m[ 1 ])`、`f( 1 )}`、`foo()`、`[]`（自訂規則 `eslint-rules/bracket-spacing.js`）。整個 repo 的程式碼（前端、Edge Functions、HTML 測試頁）都用這套風格。
- 資料庫：`src/supabase/0xx_*.sql` 依編號累加；已上線的資料庫要補跑的變更另開新編號檔，並在 `Supabase_建置步驟.md` 註明。使用者在 Supabase SQL Editor 手動執行。改了 SQL 先跑 `bash src/supabase/tests/run_tests.sh`（本機 Postgres 自動測試，見 `tests/README.md`），新增編號檔要加進腳本的檔案清單，新規則要補 `check()`。
- **可調參數不寫死（11/19）**：會因實際使用而調整的數字（時間、期限、金額、次數、係數、門檻、字數上限、評分權重等）放設定表，程式與 SQL 從表讀（例：`dispatch_settings`）。寫規格與 handoff 時列出這包新增的設定值與預設值；`AGENTS.md` 有同一條，改了要同步。
- Edge Functions：`src/supabase/functions/*`，使用者在 Supabase Dashboard 貼上部署。
- LINE 推播（含給管理者的通知）一律用 `dispatch` 的 `card()`，跟「新派單」同一個樣式：狀態（xl 粗體；綠＝正常、橘＝要處理、紅＝取消）→ 重點（lg 粗體）→ 說明 → 灰色小字備註 → 綠色按鈕（撤單、取消這類不可逆的按鈕用紅色 `color: RED`；兩顆按鈕之間留 `spacing: sm`）。頁面按鈕同理：主要動作 `btn primary`（綠），撤單、取消用 `btn danger`（紅）。
- 時間一律以台北時間計算（`Asia/Taipei`），不要依賴裝置時區。
