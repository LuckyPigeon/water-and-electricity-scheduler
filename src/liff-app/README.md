# liff-app

LIFF 前端（Vite + React + TypeScript）。W2 起取代 W1 的登入測試頁 `liff-web/`（2026/10/21 已刪除）。

## 本機開發

```bash
cd src/liff-app
npm install
cp .env.example .env.local   # 填入 LIFF ID、Supabase URL、publishable key（值見根目錄 netlify.toml）
npm run dev
```

- LIFF 登入需要在 LINE 裡開（`https://liff.line.me/{LIFF_ID}`），本機 `localhost` 只能確認畫面與建置是否正常。
- 網址加上 `?debug` 會在首頁顯示登入資訊。
- `npm run lint`：ESLint（`eslint.config.js`，檢查整個 repo 的 `src/`：前端、Edge Functions、HTML 裡的 `<script>`）＋ oxlint（React）；`npm run lint:fix` 自動修風格（補大括號、括號內空格、分號、縮排），每行長度要自己斷行。

## 部署

push 到 GitHub `master` → Netlify 依 repo 根目錄的 `netlify.toml` 自動建置（base = `src/liff-app`，publish = `dist`）。
只改文件、沒動到 `src/liff-app/` 的 commit 不會觸發建置。

## 頁面與路由

| 路徑 | 頁面 | User Story |
|---|---|---|
| `/` | 首頁（登入資訊、「我要預約水電」） | — |
| `/order/new` | 下單步驟 1：修繕項目、地址＋定位、房屋資訊 | C-01、C-02 |
| `/order/new/media` | 步驟 2：照片／影片上傳 | C-03 |
| `/order/new/slot` | 步驟 3：預約日期與時段 | C-04 |
| `/order/new/confirm` | 步驟 4：確認規則、預授權 $300（假金流）、建立訂單 | C-05 |
| `/orders/:id` | 預約完成頁／預約內容（依狀態顯示：媒合中、已接單、預計抵達時間、需改時段、已完工、已取消與原因；取消入口） | C-05、C-07、C-09 |
| `/orders/:id/cancel` | 案主取消：選原因、費用比較（師傅已接單且過了前一晚 21:00 收 $300） | C-08 |
| `/orders/:id/reschedule` | 案主改時段或撤單（所有師傅都排不進時推播的連結） | C-17 |
| `/master` | 師傅專區：待回覆的派單、已接的單 | M-03 |
| `/master/settings` | 師傅設定：服務區域、技能、每週可接時段、出發地點、真實聯絡地址、手機、暫停接單 | M-01 |
| `/master/jobs` | 私人行程 | M-02 |
| `/master/route?date=` | 當日路線：順序、預計抵達時間、照片、補充說明、導航、開始施工、完工 | M-06、M-07 |
| `/offers/:id` | 接單頁（Flex 推播按鈕開這頁）：接單／拒絕、調整施工時間、補充說明；已接下後可按「無法前往」 | M-03、M-04、M-08 |
| `/admin` | 後台首頁：各後台頁面入口與需要處理的數量（首頁只有一顆「後台」按鈕） | — |
| `/admin/dispatch` | 後台：派單狀態（只供查看）、ORS 自我測試 | A-01、A-03 |
| `/admin/routes` | 後台：排程（各師傅路線、排不進的單、重跑排程、排程壓力測試） | A-04、S-03 |
| `/admin/cancels` | 後台：取消紀錄（異常旗標、標記取消類型與補償金額） | A-02 |

- 四個步驟共用一份草稿（`order/draft.tsx`），存在手機的 localStorage，關掉 LINE 再回來還在；送出成功後清空
- 前面步驟沒完成就直接開後面的網址，會自動退回對應步驟

## 結構

```
src/
├── App.tsx                 # 路由
├── config.ts               # 讀取 VITE_* 環境變數
├── index.css               # 全站樣式
├── auth/AuthProvider.tsx   # 登入完成才渲染頁面；useAuth() 取得登入者
├── components/
│   ├── Chips.tsx           # 點選式選項（單選，可設定再點一次取消）
│   ├── SlotPicker.tsx      # 日期＋時段（含「已排滿」與推薦），下單步驟 3 與改時段頁共用
│   └── StepHeader.tsx      # 下單步驟標題與進度條
├── lib/
│   ├── supabase.ts         # Supabase client
│   ├── auth.ts             # LIFF 登入 → line-login Edge Function → Supabase session
│   ├── refData.ts          # 設定表：category_defaults、service_areas、time_slots（只讀一次）
│   ├── geocode.ts          # 地址 ↔ 座標（呼叫 Edge Function geocode）、手機 GPS
│   ├── media.ts            # 照片壓縮（最長邊 1920px JPEG）、上傳 order-media（XHR 顯示進度）、簽名網址
│   ├── booking.ts          # 可預約日期（台北時間、7 天內、19:00 截止）與時段格式
│   ├── payment.ts          # 金流介面；MVP 為假金流 mock_authorize（005），封測換 TapPay
│   ├── dispatch.ts         # 派單：Edge Function dispatch（接單、拒絕、無法前往）與 slot_availability
│   └── format.ts           # 台北時間的時段、時間、房屋資訊、狀態文字
├── order/draft.tsx         # 下單草稿（四個步驟共用）
└── pages/
    ├── Home.tsx
    ├── NotFound.tsx
    ├── OrderDone.tsx       # /orders/:id
    ├── Reschedule.tsx      # /orders/:id/reschedule
    ├── master/             # MasterHome、MasterSettings、PersonalJobs、OfferPage
    ├── admin/              # AdminDispatch
    └── order/
        ├── OrderLayout.tsx # 提供草稿給四個步驟
        ├── StepInfo.tsx    # 步驟 1
        ├── StepMedia.tsx   # 步驟 2
        ├── StepSlot.tsx    # 步驟 3
        └── StepConfirm.tsx # 步驟 4
```

## 需要的後端

| 項目 | 檔案 | 說明 |
|---|---|---|
| 資料表與權限 | `src/supabase/002`～`008` | 見 `src/supabase/Supabase_建置步驟.md` |
| Edge Function `line-login` | `src/supabase/functions/line-login` | LIFF 登入，Verify JWT 關閉 |
| Edge Function `geocode` | `src/supabase/functions/geocode` | 地址轉座標，Verify JWT 開啟；需 Google key |
| Edge Function `dispatch` | `src/supabase/functions/dispatch` | 派單、接單試排（ORS）、LINE 推播、每 5 分鐘 tick；Verify JWT 關閉 |
