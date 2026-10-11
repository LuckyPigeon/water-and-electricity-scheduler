# liff-app

LIFF 前端（Vite + React + TypeScript）。W2 起取代 `liff-web/` 的 demo 頁。

## 本機開發

```bash
cd src/liff-app
npm install
cp .env.example .env.local   # 填入 LIFF ID、Supabase URL、publishable key
npm run dev
```

- LIFF 登入需要在 LINE 裡開（`https://liff.line.me/{LIFF_ID}`），本機 `localhost` 只能確認畫面與建置是否正常。
- 網址加上 `?debug` 會在首頁顯示登入資訊。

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
| `/orders/:id` | 預約完成頁 | — |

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
│   └── StepHeader.tsx      # 下單步驟標題與進度條
├── lib/
│   ├── supabase.ts         # Supabase client
│   ├── auth.ts             # LIFF 登入 → line-login Edge Function → Supabase session
│   ├── refData.ts          # 設定表：category_defaults、service_areas、time_slots（只讀一次）
│   ├── geocode.ts          # 地址 ↔ 座標（呼叫 Edge Function geocode）、手機 GPS
│   ├── media.ts            # 照片壓縮（最長邊 1920px JPEG）、上傳 order-media（XHR 顯示進度）、簽名網址
│   ├── booking.ts          # 可預約日期（台北時間、7 天內、21:00 截止）與時段格式
│   └── payment.ts          # 金流介面；MVP 為假金流 mock_authorize（005），封測換 TapPay
├── order/draft.tsx         # 下單草稿（四個步驟共用）
└── pages/
    ├── Home.tsx
    ├── NotFound.tsx
    ├── OrderDone.tsx       # /orders/:id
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
| 資料表與權限 | `src/supabase/002`～`005` | 見 `src/supabase/W1_Supabase_建置步驟.md` |
| Edge Function `line-login` | `src/supabase/functions/line-login` | LIFF 登入，Verify JWT 關閉 |
| Edge Function `geocode` | `src/supabase/functions/geocode` | 地址轉座標，Verify JWT 開啟；需 Google key |
