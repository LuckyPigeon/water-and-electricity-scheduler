# line-login｜LIFF 登入 ↔ Supabase 綁定

> 2026/10/06 建立。W1 最後一項：LIFF 登入 → Edge Function 驗證 ID token → 對應 Supabase 使用者 → RLS 生效。

## 流程

```
手機 LINE 開 liff.line.me/{LIFF ID}
  └─ liff.init() → liff.getIDToken()
       └─ POST /functions/v1/line-login { id_token }
            ├─ 向 LINE 驗證 ID token（api.line.me/oauth2/v2.1/verify）→ 取得 LINE userId（sub）
            ├─ 依 line_user_id 找 public.users
            │    └─ 沒有 → 建立 auth user（{userId小寫}@line.local，不寄信）＋ public.users（role = customer）
            └─ 產生一次性 token_hash（magic link，不寄信）回傳
       └─ supabase.auth.verifyOtp({ token_hash, type: 'email' }) → 取得 session
            └─ 之後所有查詢都帶著這個身分，RLS 用 auth.uid() 判斷
```

- `@line.local` 只是內部識別用的假 email，不會寄出任何信。
- session 由 supabase-js 存在 LIFF 瀏覽器裡，下次打開直接沿用；換了 LINE 帳號會自動登出重來。

## 部署步驟（用 Dashboard，不需要裝 CLI）

### 1. 設定 Secrets
Supabase Dashboard → **Edge Functions** → **Secrets** → 新增：

| Name | Value |
|---|---|
| `LINE_LOGIN_CHANNEL_ID` | LINE Developers → 你的 **LINE Login channel** → Basic settings → **Channel ID**（純數字，不是 LIFF ID） |
| `ALLOWED_ORIGINS` | `https://celebrated-starburst-47a0e0.netlify.app`（你的 Netlify 網址，結尾不要 `/`；多個用逗號分隔） |

`SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` 由 Supabase 自動提供，不用設定。

### 2. 建立函式
1. **Edge Functions** → **Deploy a new function** → **Via Editor**
2. 函式名稱填 `line-login`
3. 把 `index.ts` 整份貼上 → **Deploy**
4. 進入函式的設定（Details / Settings），**關閉「Verify JWT」（Enforce JWT Verification）** → 存檔
   - 呼叫這支函式時使用者還沒登入、沒有 JWT；不關閉會一直回 401

### 3. Auth 設定（建議）
**Authentication** → **Sign In / Providers**：
- **Email** provider 保持啟用（magic link 需要）
- 關閉 **Allow new users to sign up**：一般人無法自行用 email 註冊，帳號只能由 `line-login` 建立（Admin API 不受此設定影響）。若之後 `create_user_failed`，先把這項打開確認是不是它造成的

### 4. 前端設定
前端是 `src/liff-app`（W1 的測試頁 `liff-web/` 已於 2026/10/21 刪除）。三個值設定在 `netlify.toml` 的 `[build.environment]`（本機開發放 `src/liff-app/.env.local`，見 `liff-app/README.md`）：
- `VITE_LIFF_ID`：LIFF ID（例如 `2001234567-AbCdEfGh`）；`dev` 分支部署用開發用 LIFF，設定在 `[context.branch-deploy.environment]`
- `VITE_SUPABASE_URL`：Project Settings → Data API（或 API Keys 頁）上方的 Project URL
- `VITE_SUPABASE_PUBLISHABLE_KEY`：Project Settings → API Keys → **Publishable key**（舊名 anon key）
- ⚠️ 絕對不要填 Secret key（service_role）

## 測試

1. 手機 LINE 打開 `https://liff.line.me/{LIFF ID}`
2. 預期畫面（首頁）：
   - `{LINE 名稱}，您好（第一次登入，已建立帳號）`（第二次開就沒有括號）
   - `身分：案主　·　看得到 0 筆訂單`
   - 網址加 `?debug` 會顯示自己的 `id`、`line_user_id`、`role`
3. SQL Editor 確認：
   ```sql
   select id, line_user_id, role, name, created_at from public.users;
   select id, email, created_at from auth.users;
   ```
4. 把自己設成管理者，再重開 LIFF，身分會變成「管理者」、首頁多出「後台」按鈕：
   ```sql
   update public.users set role = 'admin' where line_user_id = '你的 LINE userId';
   ```

## 常見錯誤

| 畫面訊息 | 原因 | 處理 |
|---|---|---|
| `line-login 失敗：401`（沒有 error 欄位） | 函式的 Verify JWT 沒關 | 步驟 2-4 |
| `invalid_id_token ... Invalid IdToken audience` | `LINE_LOGIN_CHANNEL_ID` 填錯（填成 LIFF ID 或 Messaging API channel） | 改成 LINE Login channel 的 Channel ID |
| `invalid_id_token ... IdToken expired` | ID token 過期 | 頁面會自動 `liff.logout()` 再登入；不會自動恢復就關掉重開 |
| `server_not_configured` | Secrets 沒設 | 步驟 1 |
| 瀏覽器 console 出現 CORS 錯誤 | `ALLOWED_ORIGINS` 跟 Netlify 網址不一致 | 檢查 https、網址拼字、結尾不要 `/` |
| `create_user_failed` | Auth 設定擋住，或 Email provider 被關閉 | 步驟 3 |
| `verifyOtp 失敗` | token_hash 已用過或過期（預設約 1 小時） | 重新整理頁面再跑一次 |
| 認證頁 `400 Bad Request — This channel is now developing status. User need to have developer role.` | LINE Login channel 還沒 Publish，只有開發者角色的人能登入 | LINE Developers Console → LINE Login channel → **Publish**（見《Supabase 建置步驟》「LIFF 前端」） |
| `讀取 users 失敗` | 002 SQL 沒完整執行（RLS／GRANT 不完整） | 依《W1 Supabase 建置步驟》檢查 9 張表、7 個 enum |
