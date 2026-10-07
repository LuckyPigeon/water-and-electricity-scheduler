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

## 結構

```
src/
├── config.ts             # 讀取 VITE_* 環境變數
├── lib/supabase.ts       # Supabase client
├── lib/auth.ts           # LIFF 登入 → line-login Edge Function → Supabase session
├── auth/AuthProvider.tsx # 登入完成才渲染頁面；useAuth() 取得登入者
└── pages/                # 各頁面（路由在 App.tsx）
```
