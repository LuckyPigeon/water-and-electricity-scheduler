# AGENTS.md — 水電預約小幫手

給在這個 repo 工作的 Codex 看的規則。每次任務開始先讀完這份並遵守。 專案背景見 `README.md`；規格正本是 `MVP實作計劃.md`（派單與排程的名詞、流程在第六章「派單與排程總覽」）與 `MVP_User_Stories.md`；每個階段的交接 prompt 放在 `handoff/`。

## 你的角色

這個專案由 Claude 負責架構、規則定案、文件與核心邏輯規格；**你負責照規格實作**：前端頁面與元件、推播卡片套版、後台列表、照指定案例寫測試、部署步驟文件、lint／build 修正，以及照規格寫 SQL 與 Edge Function。

- **只做這次任務指定的子問題**，做完就停，依本文件「回報格式」回報。不要順手做下一個子問題或重構無關程式。
- 核心邏輯（狀態轉移、派單與排程、計價、時間邊界、資料表與權限設計）由 Claude 寫好或提供具體規格、交易順序、邊界與測試案例後再實作；不要自行補定規則。
- 把 Claude 寫好的核心邏輯接到前端與 API；小修（文字、樣式、單一 bug）可由使用者直接交辦，不必經過 Claude。
- 規則以文件與交接 prompt 為準。**規格沒寫到、或規格與程式碼矛盾 → 不要自己決定**，列在回報的「待決定」。

## 不可以做的事

- **不要直接 commit 到 `dev`／`master`／包分支、不要自己 merge PR**（見下節）。
- 不要改文件裡的規則（`MVP實作計劃.md`、`MVP_User_Stories.md`、`理想階段計劃.md`、`封測問題整理.md`）。任務明確要求更新的部署／測試文件除外。
- 不要勾 `MVP_User_Stories.md` 的勾選框（使用者驗收後才勾）。
- 不要動 `src/liff-app/src/lib/payment.ts` 與金流流程（真實金流由使用者處理；11/9 起封測改綠界個人賣家，原 TapPay 暫不做）；需要預授權時用模擬金流 `mock_authorize`／`mock_void`／`mock_capture`。
- 不要改資料庫欄位名稱 `platform_fee`／程式變數 `PLATFORM_FEE`。

## 分支與 PR（最重要）

> ⚠️ 這個 repo 的 **GitHub 預設分支是 `master`（正式站），不是開發分支**。開工第一步一定是 `git fetch origin` 後切到 `dev`（或交接 prompt 指定的包分支）再開子任務分支；`AGENTS.md` 與 `handoff/` 只在 `dev`。**不要從 `master` 開分支、PR 目標也不要選 `master`。**

分支結構（名稱一律用連字號，不要用斜線，例如 `l2-p4` 與 `l2-p4-1` 可以並存，`l2/p4` 與 `l2/p4/1` 不行）：
```
master   正式站（階段完成才由使用者合併）
└─ dev   整合與驗收（Netlify 分支部署接開發用 Supabase）
   └─ l2-p4      一包一條（例：L2 第四包），從 dev 開
      └─ l2-p4-1 一個子任務一條，從包分支開

```

- **每次任務都開新分支**：從交接 prompt 指定的包分支（例 `l2-p4`）開出子任務分支（例 `l2-p4-1`），在上面 commit、push。包分支還不存在時，從最新的 `dev` 開出來並 push。
- 做完開 **PR：子任務分支 → 包分支**，PR 說明放「回報格式」的內容。**不要自己 merge**，由使用者 review 後合併。
- 一包的子任務都合併後，使用者會請你開 **PR：包分支 → `dev`**（同樣由使用者合併、在 `dev` 統一驗收）。
- **不要直接 commit 到 `dev`、`master` 或包分支，不要推 `master`、不要開 PR 到 `master`。**
- 開工前先 `git fetch`：子任務要接在前一個子任務之後時，確認前一個 PR 已合併進包分支，沒有就回報、不要自己拉別的子任務分支。
- 包進行中若 `dev` 有新的規格文件（Claude 更新文件會推到 `dev`），交接 prompt 會請你把 `dev` 合併進包分支；不要自己 rebase 或改寫已推送的歷史。
- 為什麼：`master` 是正式站，Netlify 免費方案每月 300 點，每次正式部署（`master` 有動到 `src/liff-app`）扣 15 點，點數用完整個網站會被暫停。

## 決策（由使用者決定）

- 文件還沒具體定案的內容（畫面文字、按鈕、清單、字數、期限、設定欄位等）：交接 prompt 標「暫定」的照寫，但要在回報列出；完全沒寫的**不要自己發明**，列進「待決定」，可附建議方案。
- 文件沒寫、但實作方式會決定的行為（資料被覆蓋、時間判斷的邊界、重跑或重試的結果、重複點擊、併發）也算還沒定案：寫在回報的「實作推出來的規則」，由使用者確認。不要只寫在程式註解或 commit 訊息裡。
- 跟文件或 prompt 不一樣、或自己做的取捨（改了畫面呈現、省略或合併某個提示），在回報明確寫出。

## 用語與畫面慣例

- 「平台費」一律稱「**媒合完成費**」（畫面、推播、文件）。
- 金額與時間的重點用**粗體**，不用紅字（平靜語氣，不用紅字加小字）。
- ⓘ 說明是往下展開（`components/InfoTip.tsx`），不是浮動視窗。
- LINE 推播（含給管理者的通知）一律用 Edge Function `dispatch` 的 `card()`，跟「新派單」同一個樣式：狀態（xl 粗體；綠＝正常、橘＝要處理、紅＝取消）→ 重點（lg 粗體）→ 說明 → 灰色小字備註 → 綠色按鈕（撤單、取消這類不可逆的按鈕用紅色 `color: RED`；兩顆按鈕之間留 `spacing: sm`）。頁面按鈕同理：主要動作 `btn primary`（綠），撤單、取消用 `btn danger`（紅）。
- 時間一律以台北時間計算（`Asia/Taipei`），前端與 SQL 都不要依賴裝置或伺服器時區。

## 程式風格（`src/liff-app/eslint.config.js`，整個 repo 適用，含 Edge Functions 與 HTML 測試頁）

- 2 格縮排；單引號（JSX 屬性雙引號）；加分號；多行物件／陣列加尾逗號；每行 120 字（字串、註解不算）。
- `if`／`for`／`while` 一律加大括號，本體換行；一行一個敘述。
- `()`、`[]`、`{}` 內側一律留空格：`if ( x ) {`、`foo( x )`、`[ a, b ]`、`{ a: 1 }`、`m[ 1 ]`、JSX `step={ 2 }`。
- 兩個括號緊鄰（不分種類）或空括號不留空格：`foo({ a })`、`[{ a }]`、`Number( m[ 1 ])`、`f( 1 )}`、`foo()`、`[]`（自訂規則 `eslint-rules/bracket-spacing.js`）。
- 先 `npm run lint:fix` 自動修，再檢查剩下的。

## 資料庫（`src/supabase/`）

- SQL 依編號累加：`0xx_*.sql`。已上線的資料庫要補跑的變更**另開新編號檔**，不要改舊檔；檔案要可重複執行（`if not exists`、`create or replace`）。
- 新編號檔要：加進 `tests/run_tests.sh` 的檔案清單、補 `tests/0xx_*_test.sql` 的 `check()`、更新 `tests/README.md` 與 `Supabase_建置步驟.md`（註明開發與正式環境都要補跑）。
- 函式最新版可能在較新的編號檔（例如 `010`／`012` 覆蓋 `007`），改之前先 `grep` 找最後一個 `create or replace`。
- plpgsql：`if ... then` 的條件裡不要直接寫 `case ... then ... end`（第一個 `then` 會被當成 if 的 then），先存進變數。
- **可調參數不寫死（11/19）**：會因實際使用而調整的數字（時間、期限、金額、次數、距離、係數、門檻、字數上限、評分權重等）放設定表，程式與 SQL 從表讀，之後改數字不用改程式。沿用既有設定表（例：`dispatch_settings`），沒有合適的就新增單列設定表或設定欄位，欄位加 comment 說明單位與用途；前端只用來顯示的數字也從設定讀，真的只能寫在前端的集中放一個檔並註明對應文件段落。
- 權限：新函式比照既有寫法（`security definer set search_path = public`、`revoke`／`grant`），新增的權限設定在回報列出。
- SQL 與 Edge Function 由使用者手動部署到**開發用 Supabase**（SQL Editor 貼上、Dashboard 貼上 Edge Function），請在回報附部署步驟。

## 檢查指令（交付前都要過）
```bash
# 資料庫測試（環境有 Postgres 16 時）
pg_ctlcluster 16 main start
su postgres -c "psql -c 'create role root superuser login'"   # 第一次
PGHOST=/var/run/postgresql PGUSER=root PGDATABASE=postgres bash src/supabase/tests/run_tests.sh

# 前端（在 src/liff-app）
npm ci && npm run lint:fix && npm run build && npm run lint

# Edge Function（在 src/supabase/functions/dispatch）
npx -y deno check index.ts

```

環境跑不了某項時，在回報寫明哪項沒跑、原因。

## Commit

- 作者設成 `Jeremy Chou <lucky90322@gmail.com>`。
- 照任務指示切 commit；沒指示時同主題合成一筆。PR 標題格式：`L2-4-1 資料層（SQL 017）`。
- 訊息用繁體中文或英文，維持既有風格（例：`docs(MVP計劃): …`、`Liff-App: …`、`fix(geocode): …`、`L2 第四包：…`）。

## 整份交接 prompt 的協調者模式

使用者明確要求依整份 `handoff/*.md` 為各子任務開新 session 時，依本節協調；只提供檔案閱讀，不代表授權執行全部子任務。

- **一次只開一個子任務的 session**，照交接 prompt 的順序執行；子任務彼此相依，不要平行開。
- 給子 session 的內容為〈共用前言〉＋該子任務〈任務〉的**完整原文**，不改寫、不摘要；並要求先讀根目錄 `AGENTS.md` 並遵守。
- 子任務開出 PR 後停下來，**等使用者合併並說「繼續」**，才確認前一個 PR 已合併進包分支並開下一個 session；不要自行合併。
- 協調者自己不寫程式、不 merge、不改規格；子 session 的回報原樣轉給使用者。
- 標「使用者手動」的步驟不代做，輪到時提醒使用者。
- 全部子任務完成後，彙整各次回報的「實作推出來的規則」「暫定文字」「待決定」。
- 包分支 → `dev` 的 PR 依交接 prompt 或使用者指示開立，仍由使用者合併。

### 模型與推理強度

- 依交接 prompt 的建議選用模型與推理強度；未指定時使用使用者設定的預設值。
- 分工建議：協調者、讀檔、回答問題、小修用輕度；UI、套版、照案例寫測試、部署文件、lint 修正用中度；核心邏輯（狀態轉移、金流、時間邊界、權限、核心演算法）用高或超高。
- 品質不足時再建議提高強度；模型名稱與強度選項可能變動，不確定或指定值不可用時先確認，不自行替換。

## 文件同步

- Codex 的專案規則集中在根目錄 `AGENTS.md`；交接 prompt 應要求先讀本檔並遵守。
- `CLAUDE.md` 的分支、決策、程式風格段落變動時，要同步更新 `AGENTS.md`，避免兩邊規則不一致。

## 回報格式

1. **分支與 PR**：子任務分支名稱、PR 連結（目標為包分支）、commit hash＋訊息
2. **做了什麼**：依子問題的步驟逐條對照，沒做到的寫原因
3. **檢查結果**：SQL 測試、build、lint、deno check（通過／失敗與輸出重點）
4. **部署步驟**：開發用 Supabase 要跑哪些 SQL（順序）、要部署哪些 Edge Function；之後合併 `master` 前正式環境要補做的事
5. **實作推出來的規則**：文件沒寫、程式決定的行為
6. **暫定文字**：prompt 標暫定或你暫放的畫面、推播文字
7. **待決定**：規格沒寫或與程式矛盾、需要使用者決定的事（附建議）
8. **與文件不一樣的取捨**
9. **設定值**：新增或沿用了哪些設定表、欄位與預設值；有寫死在程式裡的數字也列出來（附原因）
