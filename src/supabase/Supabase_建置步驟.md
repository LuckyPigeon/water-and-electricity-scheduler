# Supabase 建置步驟

> 涵蓋 W1 起所有資料庫與 Edge Function 的建置；每週新增的部分在各「Wx 新增」段落。
>
> 最後更新：2026/10/22（開發與正式環境分開：現有專案當正式、新開專案當開發；第 1 節建議改成一致，新增「開發環境」一節的建置步驟；`008` 的專案網址說明改為依環境替換）。2026/10/15（新增 `010_decline_scope_no_master.sql`：師傅拒絕分兩種、改時段頁看派單條件 5、沒有師傅能接先通知管理者）。2026/10/14（新增 `009_redispatch_withdrawn.sql`）。2026/10/13（檔名由 `W1_Supabase_建置步驟.md` 改為 `Supabase_建置步驟.md`）。2026/10/13（W3 新增 `007_dispatch.sql` 派單資料層、`008_dispatch_cron.sql` 每 5 分鐘排程、Edge Function `dispatch`）。2026/10/11（新增 `006_booking_cutoff_19.sql`：隔天時段改為只開放到 19:00）。2026/10/11（W2 新增：`004`（僅舊資料庫需要）、`005_mock_payment.sql` 假金流、Edge Function `geocode`；權限設計改寫假金流的實作方式）。2026/10/07（新增 `003_service_areas_and_time_slots.sql`：台中服務區域設定表、上午／下午／晚上時段設定表、下單時段檢查）。2026/10/06（改用 `002_init_schema_v2.sql`；補上建立專案時的安全設定、整份一次執行的注意事項與檢查查詢）

## 1. 建立 Organization 與專案
1. 到 https://supabase.com/dashboard 登入 → 建立 Organization（例如「水電預約」）
   - 一個 Organization 底下可以放多個 Project。免費方案 active 的免費 Project 上限為 2 個（算的是名下所有免費 Organization 的總數）
   - 現有的專案（`wbyniwciaahfxkyfovfi`，Tokyo）是**正式環境**：同學測試與之後的封測都用它，不搬資料、不重建
   - **開發環境**另開第二個專案（封測前、外來案主進場前完成），測試資料與真實個資分開；步驟見「開發環境」一節
2. Organization 的 **Data privacy（Supabase Assistant Opt-in Level）**：選 **Schema Only**（或 Disabled）
   - 不選 Schema & Logs 以上：Logs 與資料可能含案主電話、地址等個資
   - 這是 organization-wide 設定，會套用到之後的正式 Project
   - 不論設定為何，不要把含真實個資的查詢結果貼進 AI 助手
3. **New project**
   - Name：`shuidian-mvp`（隨意）
   - Database Password：按 Generate，**存到密碼管理器**
   - Region：**Northeast Asia (Tokyo)**（離台灣最近；LINE 伺服器也在日本；建立後不能改）
   - Plan：Free
4. **Security** 設定
   | 選項 | 設定 | 原因 |
   |---|---|---|
   | Enable Data API | ✅ | LIFF 前端用 `supabase-js` 讀寫 |
   | Automatically expose new tables | ✅（可） | SQL 開頭會先收回預設權限再逐一開放，勾不勾都可以 |
   | **Enable automatic RLS** | ✅ **一定要勾** | 新表一建立就開 RLS，沒寫 policy 前預設全部拒絕 |
5. 等 1～2 分鐘建立完成

> 免費版專案 **7 天沒有任何請求會自動暫停**。開發空檔若超過一週，記得進 Dashboard 按 Restore，資料不會不見。

## 2. 建立資料表
1. 左側 **SQL Editor** → New query
2. 把 `002_init_schema_v2.sql` **整份一次貼上** → **Run**
3. 再開一個 New query，把 `003_service_areas_and_time_slots.sql` **整份一次貼上** → **Run**（003 可重複執行）
4. 再開一個 New query，把 `005_mock_payment.sql` **整份一次貼上** → **Run**（假金流，W2 確認送出頁會用到；可重複執行）
   - `004_orders_place_id.sql` 已併入 002：**全新專案跳過**；只有 10/08 前就跑過 002 的資料庫才需要補跑 004
   - `006_booking_cutoff_19.sql` 已併入 003：**全新專案跳過**；只有 10/11 前就跑過 003 的資料庫才需要補跑 006
5. 再開一個 New query，把 `007_dispatch.sql` **整份一次貼上** → **Run**（W3 派單；可重複執行）
   - `009_redispatch_withdrawn.sql` 已併入 007：**全新專案跳過**；只有 10/14 前就跑過 007 的資料庫才需要補跑 009
   - `010_decline_scope_no_master.sql` 已併入 007：**全新專案跳過**；只有 10/15 前就跑過 007 的資料庫才需要補跑 010（009 之後）
6. 部署 Edge Function `dispatch` 後，把 `008_dispatch_cron.sql` 的 `<CRON_SECRET>` 換掉再執行（見 `functions/dispatch/README.md`）

> ⚠️ **不要把檔案拆成多段分開執行。** 後面的段落依賴前面建好的表與 enum（例如權限段要用到每一張表）；而且 SQL Editor 每次 Run 是一個交易，中間任一行出錯，整次執行全部復原。拆開跑很容易變成「建到一半」，出現 `relation ... does not exist`。之後要分檔，改用 `supabase/migrations/` 編號檔＋Supabase CLI（`supabase db push`），每個檔案都要能獨立執行成功。

5. 執行檢查查詢：
```sql
select table_name from information_schema.tables
where table_schema = 'public' order by 1;

select typname from pg_type t join pg_namespace n on n.oid = t.typnamespace
where n.nspname = 'public' and t.typtype = 'e' order by 1;
```
   - 資料表 **11 張**：`category_defaults`、`daily_routes`、`dispatch_offers`、`master_availability`、`master_personal_jobs`、`master_profiles`、`orders`、`payment_events`、`service_areas`、`time_slots`、`users`（只跑 002 時是 9 張）
   - enum **7 個**：`cancel_type`、`offer_response`、`order_status`、`payment_action`、`payment_status`、`service_domain`、`user_role`
6. 到 **Storage** 確認有 `order-media` bucket（Private、50MB 上限）
7. 確認服務區域與時段：
```sql
select district from public.service_areas where is_active order by sort_order;   -- 預設市區 8 區
select name, start_time, end_time from public.time_slots order by sort_order;    -- 上午／下午／晚上
```
8. 確認 W2 需要的欄位與函式都在：
```sql
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'orders' and column_name = 'place_id';   -- 1 筆

select proname from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('check_booking', 'mock_authorize') order by 1;                        -- 2 筆
```

### 調整服務區域
**Table Editor → `service_areas`** → 把要開放的行政區 `is_active` 改成 `true`（關閉改 `false`）。不用改程式，下單頁與資料庫檢查會自動跟著變。台中 29 區都已建好，預設只開放中、東、南、西、北、西屯、南屯、北屯。

### 需要重來時
數量不對（例如只有 8 張表、6 個 enum）代表建到一半，修補不如重來：
1. 執行 `002_init_schema_v2.sql` 檔尾「需要重來時才用」區塊（把每行開頭的 `-- ` 拿掉，只執行這段），另外執行 `drop table if exists public.service_areas, public.time_slots cascade; drop function if exists public.check_booking(text, timestamptz, timestamptz, timestamptz), public.orders_validate_booking() cascade;`
2. 依序把 002、003、005 各自整份執行一次
3. 重跑檢查查詢

## 3. 時區（建議）
SQL Editor 執行：
```sql
alter database postgres set timezone to 'Asia/Taipei';
```

## 4. 記下金鑰（Project Settings → API Keys）
| 名稱 | 用途 | 放哪裡 |
|---|---|---|
| Project URL | 所有呼叫 | 前端 `.env` |
| Publishable key（舊名 anon key） | 前端呼叫 | 前端 `.env`，可公開 |
| Secret key（舊名 service_role key） | Edge Function 內部使用，**略過 RLS** | 只放 Edge Function secrets，**絕不能進前端或 Git** |

## 5. 把自己設成管理者
等 LIFF 登入接上 Supabase、自己登入過一次後，在 SQL Editor 執行：
```sql
update public.users set role = 'admin' where line_user_id = '你的 LINE userId';
```
LINE userId 就是 LIFF 測試頁顯示的 `U` 開頭字串。師傅同學同理把 `role` 改成 `master`（MVP 先手動，之後再做邀請碼）。

---

## LIFF 前端（已完成的部分）
- LIFF App 建在 **LINE Login channel** 底下（不是 Messaging API channel）；兩個 channel 放在同一個 Provider，`line_user_id` 才會一致，推播時用得到
- Scope：`openid`、`profile`（`openid` 才拿得到 ID token；不需要 `chat_message.write`）
- Add friend option 建議設 On (Aggressive)，沒加官方帳號好友就收不到推播
- **給別人用之前，LINE Login channel 一定要 Publish**：新建的 channel 是 Developing 狀態，只有在 LINE Developers 有角色的人（自己、加進 Roles 的測試者）能登入；其他人打開 LIFF 會停在認證頁，顯示 `400 Bad Request — This channel is now developing status. User need to have developer role.`。LINE Developers Console → Provider → LINE Login channel → channel 名稱旁的 **Developing** → **Publish**。同一個 channel 底下的 LIFF 一起生效，不用重新部署。10/22 同學測試第一次登入時遇到 400 Bad Request error，目前正式版已發佈
- 前端部署在 Netlify（需 Make public），Endpoint URL 填 Netlify 網址；前端環境變數 `VITE_LIFF_ID` 要填 LIFF ID（不是 Channel ID），設定在 `netlify.toml`（W1 的測試頁 `liff-web/` 已刪除）
- 一律用 `https://liff.line.me/{LIFF ID}` 開啟；直接開 Netlify 網址會走外部瀏覽器登入流程，容易因網址不符失敗。Flex Message 按鈕與圖文選單也放 LIFF URL
- W2 改 React 後，同一個 Netlify 專案連 GitHub 自動部署，網址不變，Endpoint URL 不用改

## 下一步：LIFF 登入 ↔ Supabase 綁定

建議流程（Edge Function `line-login`）：
1. 前端 `liff.getIDToken()` → 傳給 Edge Function
2. Edge Function 呼叫 `POST https://api.line.me/oauth2/v2.1/verify`（`id_token`、`client_id` = LINE Login Channel ID）驗證，取得 `sub`（LINE userId）、名稱
3. 依 `line_user_id` 找 `public.users`；沒有就用 Admin API `createUser`（email 用 `{sub}@line.local`、`email_confirm: true`），並寫入 `public.users`（預設 role = customer）
4. 用 Admin API `generateLink({ type: 'magiclink', email })` 取得 `hashed_token` 回傳前端
5. 前端 `supabase.auth.verifyOtp({ token_hash, type: 'magiclink' })` → 拿到 session，之後所有查詢都帶著這個身分，RLS 自動生效

---

## W2 新增：下單流程需要的後端

| 項目 | 做法 | 說明 |
|---|---|---|
| `005_mock_payment.sql` | SQL Editor 整份執行（見第 2 節第 4 步） | 假金流函式 `mock_authorize(訂單id)`：只允許案主本人、待派單、尚未授權的訂單改成「已授權 $300」，並在 `payment_events` 留一筆 `authorize`。沒跑的話，確認送出頁會停在「預授權失敗」 |
| `006_booking_cutoff_19.sql` | 只有 10/11 前跑過 003 的資料庫要補跑 | 隔天時段只開放到 19:00（原 21:00）；沒跑的話，前端已是 19:00，資料庫仍是 21:00：19:00～21:00 之間時段頁不顯示明天，但資料庫仍會接受明天的單，兩邊規則不一致 |
| `004_orders_place_id.sql` | 只有 10/08 前建的資料庫要補跑 | `orders.place_id`；沒有這個欄位時建立訂單會出現 `place_id` 不存在的錯誤 |
| Edge Function `geocode` | 照 `functions/geocode/README.md` 部署 | 地址 ↔ 座標（Google Geocoding）。需要 Secret `GOOGLE_MAPS_API_KEY`；**Verify JWT 保持開啟**（與 line-login 相反）；Google Cloud 要只開 Geocoding API、key 限制只能用 Geocoding、每日上限 300 次 |

**W2 端到端確認：** 在 LINE 從頭下一筆單 → 完成頁顯示「預約已送出」→ Table Editor 的 `orders` 多一筆（`payment_status = authorized`、`media_paths` 有路徑、`place_id` 有值），`payment_events` 多一筆 `authorize`、金額 300。

---

## W3 新增：派單需要的後端

| 項目 | 做法 | 說明 |
|---|---|---|
| `007_dispatch.sql` | SQL Editor 整份執行（可重複執行） | 新表 `master_weekly_slots`（師傅每週可接時段）、`dispatch_settings`（估算係數，改這張表即可校正）、`dispatch_trials`（每次接單試排一筆）；`orders` 加 `needs_reschedule_at`、`reschedule_count`、`accepted_at`；`dispatch_offers` 加 `deadline_at`、`close_note`；`offer_response` 加 `timeout`／`unschedulable`／`withdrawn`，`payment_status` 加 `voided`。派單條件 1～5、容量估算、逾時、21:00 截止、改時段／撤單全部是資料庫函式 |
| Edge Function `dispatch` | 照 `functions/dispatch/README.md` 部署 | 需要 Secrets `LINE_CHANNEL_ACCESS_TOKEN`、`ORS_API_KEY`、`LIFF_URL`、`CRON_SECRET`；**Verify JWT 關閉** |
| `008_dispatch_cron.sql` | 部署 dispatch 後執行 | 開啟 pg_cron、pg_net，每 5 分鐘呼叫 dispatch 的 tick；密鑰放 Vault |
| `009_redispatch_withdrawn.sql` | 只有 10/14 前跑過 007 的資料庫要補跑 | 21:00 截止時被撤回派單的師傅（當時還在等他回覆），案主改時段後可以再派給他；拒絕、逾時、排不進的仍排除。沒跑的話，這些師傅改時段後不會再收到這張單 |
| `010_decline_scope_no_master.sql` | 只有 10/15 前跑過 007 的資料庫要補跑（在 009 之後）；**要跟新版 Edge Function `dispatch` 與前端一起上** | `dispatch_offers` 加 `slot_start`、`decline_scope`（拒絕原因：這個時段不行／不接這張單）；`orders` 加 `no_master_until`；`dispatch_settings` 加 `no_master_grace_min`（預設 720 分）。新函式 `offer_blocks`、`slot_has_master`、`reschedule_options`、`mark_needs_reschedule`、`no_master_recheck`；`slot_availability` 多一個參數 `p_order_id`（改時段頁用），`offer_release` 多 `p_scope`，`dispatch_cutoff_sweep`、`auto_cancel_unanswered` 回傳欄位改了（舊版先刪再建）。舊的拒絕紀錄都當作「不接這張單」 |
| `011_route_and_finish.sql` | 跑過 007（舊資料庫含 009、010）之後執行；**要跟新版 Edge Function `dispatch` 與前端一起上**（W4） | 前一晚排程與完工、取消。`orders` 加 `eta`（預計抵達時間）、`scheduled_at`、`eta_notified_at`、`route_failed_at`／`route_failed_note`、`cancel_fee`、`cancelled_by`；`daily_routes` 加 `depart_at`、`failed_order_ids`、`notified_at`；`dispatch_settings` 加 `cancel_free_until`（21:00）、`cancel_fee`（300）、`platform_fee`（0）。新函式 `route_payload`、`route_targets`、`route_masters`、`route_save`、`route_mark_notified`、`order_start`、`order_complete`、`cancel_quote`、`my_cancel_quote`、`order_cancel_by_customer`、`mock_capture`、`mock_charge`、`admin_cancel_list`、`admin_mark_cancel`；改 `offer_state`（過了 21:00 截止不能再接隔天的單）、`customer_withdraw`（記 `cancel_fee`、`cancelled_by`）。不用重跑 008：排程由原本的 tick 執行 |
| `012_no_master_cancel.sql` | 跑過 011 之後、**新版 Edge Function `dispatch` 部署後緊接著**執行（順序見 `functions/dispatch/README.md`「W4 部署」） | 「沒有師傅能接」改為立即取消（10/19 決定，取代 010 的平台協助安排 12 小時）。改 `mark_needs_reschedule`：改時段也沒有師傅能接 → 直接取消、解除預授權（`cancel_reason`：沒有師傅能接（系統自動取消））；刪除 `no_master_recheck`；`auto_cancel_unanswered` 拿掉 `no_master_until` 分支（回傳欄位改了，先刪再建）；檔案最後的一次性清理：部署當下還在平台協助中的訂單一併取消、解除預授權、撤回派單（不留函式；查詢結果列出取消了哪些單，重跑為 0 筆；案主不會自動收到推播）。`dispatch_settings.no_master_grace_min`、`orders.no_master_until` 欄位保留不用 |
| `013_slot_note_and_notes.sql` | 跑過 012 之後；**先在開發環境**跑，與新版 Edge Function `dispatch`、前端一起上（前端送出時段備註前要先跑本檔） | 第二層：時段備註 `orders.slot_note`（限 50 字）、補充資訊加 `customer_note_at`（觸發器自動記下修改時間）、`customer_note`／`master_note` 限 100 字（舊資料不檢查）；`route_payload` 多帶時段備註與前一晚 21:00 前填的補充資訊（附在明日路線推播）、`route_save` 推播多帶 `has_slot_note`（預計抵達推播加一句備註僅供參考）。可重複執行 |
| `014_guidance_price_calendar_hints.sql` | 跑過 013 之後；**先在開發環境**跑，與前端一起上（前端送出 `intake_answers` 前要先跑本檔） | 第二層：下單引導選擇題答案 `orders.intake_answers`；`category_defaults` 加行情價欄位 `price_ranges`／`price_onsite`／`price_note`／`price_as_of` 並填入《封測問題整理》附錄的數字（重跑會用本檔數字覆蓋，之後改數字直接改資料表即可）；政府辦公日曆 `gov_calendar`、匯入暫存表 `gov_calendar_raw`、`gov_calendar_import()`（匯入流程見下方「政府辦公日曆匯入」）；提示紀錄 `hint_events`（聯絡方式、關鍵字提示，只有管理者讀得到）。可重複執行 |
| `015_estimate_only.sql` | 跑過 014 之後；**先在開發環境**跑，再部署新版 Edge Function `dispatch`，與前端一起上（順序見 `functions/dispatch/README.md`「L2 第二包部署」） | 第二層：完工可勾「只估價，未施工」。`orders.estimate_only`（預設 false）；`order_complete` 多一個參數 `p_estimate_only`（放最後，舊簽名先刪再建、重設權限：只有 service_role 能呼叫）；檢視 `estimate_only_by_category`（依分類算只估價比例，第八章指標；只在 SQL Editor 查，前端讀不到）。**完工統計、施工時間校正、各領域完成量之後一律排除 `estimate_only`**。可重複執行；跑過 015 之後不要再重跑 011（會把舊的 `order_complete` 建回來，萬一重跑了再跑一次 015） |
| `016_reviews_disputes_comp.sql` | 跑過 015 之後；**先在開發環境**跑，再部署新版 Edge Function `dispatch`，與前端一起上（順序見 `functions/dispatch/README.md`「L2 第三包部署」） | 第二層：評價、回報問題、取消補償。`dispatch_settings` 加 `review_window_days`（14）、`dispute_window_days`（14）、`cancel_comp_default`（220）、`comp_payout_day`（15，限 1～28）；新表 `reviews`（案主只看得到自己的，師傅看不到）、`disputes`（回報人只看得到自己的；管理者在 Supabase 改 `status`、`admin_note`）、`master_payout_accounts`（轉帳資料，本人與管理者看得到）、`comp_payouts`（已匯款紀錄）；函式 `review_tags`、`review_submit`、`dispute_types`、`dispute_window`、`dispute_create`（只有 service_role）、`order_feedback_state`、`taipei_month`、`comp_payout_date`、`admin_comp_month`、`admin_comp_mark_paid`、`my_comp_summary`、`admin_comp_settings`；檢視 `review_stats`（完工到留評價的時間）、`dispute_list`（回報中文分類）、`comp_orders`（列入補償的取消單），三個檢視只在 SQL Editor 查。照片沿用 `order-media` bucket 與既有 Storage 權限（路徑 `{使用者 id}/{檔名}`，只有上傳者與管理者看得到）。可重複執行 |

| `017_master_unable_flow.sql` | 跑過 016 之後；**開發與正式環境都要補跑**，先開發驗收，再於合併 master 前補正式環境 | 第二層第四包資料層：`master_unable_events` 事件紀錄與 RLS、`orders.unable_pending_event_id`／`priority_rematch_at`；師傅回報與排不進來源共用流程、案主撤單／繼續媒合、到期撤單、免費取消歸屬與後台統計。沿用 013 的排程寫回與備註；新師傅接單清優先標示。可重複執行；部署後不要重跑 007／011／013，否則要再跑一次 017 恢復最新版函式 |

**W4 檢查：**
```sql
select proname from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('route_payload','route_targets','route_masters','route_save','route_mark_notified','order_start',
                  'order_complete','cancel_quote','my_cancel_quote','order_cancel_by_customer','mock_capture','mock_charge',
                  'admin_cancel_list','admin_mark_cancel') order by 1;   -- 14 筆，不重複
select count(*) from pg_proc where proname = 'no_master_recheck';   -- 0（012 已刪除）
select cancel_free_until, cancel_fee, platform_fee from public.dispatch_settings;   -- 21:00:00、300、0
```

**W3 檢查：**
```sql
select proname from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('dispatch_next','slot_availability','offer_accept','offer_release','dispatch_expire',
                  'dispatch_cutoff_sweep','auto_cancel_unanswered','customer_reschedule','customer_withdraw',
                  'offer_blocks','reschedule_options','mark_needs_reschedule','no_master_recheck') order by 1;  -- 13 筆，不重複（跑過 012 後 12 筆：no_master_recheck 已刪除）
select * from public.dispatch_settings;   -- 1 筆：繞路 1.4、車速 30、每站 10 分、容量 80%、時限 30 分、08:00～21:00、沒人能接 720 分（012 起不使用）
select jobname, schedule from cron.job;   -- dispatch-tick */5 * * * *（跑完 008 後）
```

**資料庫自動測試（部署不需要跑）：** 改 SQL 的人在本機空 Postgres 執行 `bash src/supabase/tests/run_tests.sh`，確認派單邏輯沒改壞；不會連到 Supabase。說明見 `tests/README.md`。

**師傅帳號：** 角色還是手動改（第 5 節）；管理者也可以填師傅設定，方便一個帳號同時測案主與師傅。

---

## L2 第四包：017 資料層部署與 RPC 交接

1. 使用者在**開發用 Supabase** SQL Editor 確認已依序跑到 `016`，再整份執行 `017_master_unable_flow.sql`。既有資料不搬移，重跑不重建事件、不更動金流。
2. 4-1 只交付 SQL、測試與本文件，沒有 Edge Function 或前端部署。**完整流程須等 4-2 的 dispatch 與 4-3／4-4 的頁面一起驗收**；目前的 tick 不會自行呼叫新到期掃描。這階段請勿把只部署 SQL 視為完整功能已上線。
3. 4-2 將 dispatch 的 tick 接 `unable_expire()`；每列回傳 `order_id`、`customer_line_user_id`、`info`（含 choice、期限、時段、管理者名單）。到期條件是原 `slot_start <= p_at`，沒有提前五分鐘。已處理的事件不再回傳。
4. `route_save` 在寫入排不進的標記時，已於同一交易呼叫 `trigger_unable_unschedulable(order_id)`；`failed[].unable` 帶完整通知資料。4-2 可直接使用該資料；再次呼叫 trigger 得到 `already`，不新增事件。`master_unable` 新事件回傳 `recorded`、重送回傳 `already`，皆帶 `event_id`、`customer_line_user_id`、`deadline`、`deadline_passed`、時段、來源／原因、師傅與管理者資料。
5. 案主 RPC：`unable_withdraw(p_order_id)`、`unable_rematch_options(p_order_id,p_at)`、`unable_rematch(p_order_id,p_slot_start,p_slot_end,p_at)`。皆檢查本人；選項回傳 JSON 的 `options` 陣列（`date`、`code`、`slot_start`、`slot_end`）與 `first_date`／`last_date`。共同結果含 `outcome`（pending／withdraw／rematch／expired／reauth_failed）、`choice`、`event_id`、`deadline`、`deadline_passed`、`status`、時段與新時段。完成選擇後重送只回傳目前最近事件結果，選項為空陣列；過期尚未被 tick 撤單則拒絕操作。案主回傳不含其他使用者的 LINE ID；4-2 的管理者通知 action 可由 service_role 讀取事件及訂單後組合通知。
6. 權限：事件表 authenticated 只能 SELECT，RLS 限訂單本人與管理者；service_role 也只給 SELECT。寫入透過 definer 入口，私有 helper 連 service_role 都無法直接執行。三個案主 RPC 開給 authenticated／service_role；師傅回報、排不進觸發與逾期掃描只開給 service_role。所有 definer 固定 `search_path = public`，新 orders 欄位沒有開放前端寫入。
7. 時間／重送：前端傳入的 `p_at` 採伺服器 statement_timestamp；SQL Editor／service_role 可傳入測試或排程時間。先鎖訂單，再鎖事件；重送不重複 void／authorize，也不覆蓋先完成的選擇。可選範圍沿用既有七天規則，改以**新授權當日**起算，含第七天；無可派時段時回傳空陣列，原單繼續等待至原期限。
8. **合併 master 前**：使用者在正式用 Supabase 確認 `016` 已補跑，再補跑 `017`；待第四包後續任務完成，部署對應新版 dispatch 與前端。4-1 不代替使用者執行 Supabase SQL 或部署。

檢查（SQL Editor）：

```sql
select column_name from information_schema.columns
where table_schema = 'public' and table_name = 'orders'
  and column_name in ('unable_pending_event_id', 'priority_rematch_at');
select * from public.master_unable_events order by id desc limit 20;
select proname from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('trigger_unable_unschedulable', 'unable_withdraw',
                  'unable_rematch_options', 'unable_rematch', 'unable_expire');
```

## 開發環境（封測前拆分，外來案主進場前完成）

目前 `dev` 與 `master` 只有 LIFF App 分開，LINE Login channel、官方帳號、Supabase 專案都共用：開發時下的單會進正式資料庫、推播用同一份額度，Edge Function 的 `LIFF_URL` 也只能設一個。封測有外來的真實案主，所以拆成兩套。**現有的全部當正式環境、完全不動；新建的當開發環境**（同學正在用現有專案，不用搬資料，正式環境的 cron、Secrets、LINE 設定都不用改）。對應《MVP 實作計劃》第二層「開發與正式環境分開」。

| | 正式環境 | 開發環境 |
|---|---|---|
| Netlify | `master` → `https://water-and-electricity-demo.netlify.app` | `dev` 分支部署 → `https://dev--water-and-electricity-demo.netlify.app` |
| LINE Login channel | `2011777498`（10/22 已 Publish） | `2012154959`，**保持 Developing**，只有加進 Roles 的開發者與測試帳號能登入 |
| LIFF | `2011777498-Au7FcuOy` | `2012154959-3KivETBo`（開發用 channel `2012154959` 底下）；舊的開發用 LIFF `2011777498-RK48dV05`（掛在正式 channel 下）已於 10/23 刪除 |
| 官方帳號（Messaging API） | 現有 | 新建開發用（免費輕用量），開發用 Login channel 連到它 |
| Supabase | `wbyniwciaahfxkyfovfi`（Northeast Asia (Tokyo)） | `tsfrihtqvioaiyeyxulz`（Northeast Asia (Tokyo)，與正式相同；建立頁的區域選單只有大區時，在進階設定可指定 Tokyo） |
| Edge Function Secrets | 各自一套，見下方 | 各自一套 |

**建立步驟（開發環境）**
1. **LINE**（都建在同一個 Provider 底下，同一個人在兩邊的 LINE userId 才一樣）
   - 新建開發用官方帳號與 Messaging API channel，記下 Channel access token
   - 新建開發用 LINE Login channel（不要 Publish），Roles 加入自己的測試 LINE 帳號；Linked LINE Official Account 選開發用官方帳號、Add friend option 設 On (Aggressive)
   - 在開發用 Login channel 新建 LIFF：Scope `openid`、`profile`；Endpoint URL 填 `dev` 分支部署網址
   - 自己和測試帳號加開發用官方帳號為好友（不然收不到開發環境的推播）
2. **Supabase 新專案**：照第 1 節建立，Security 三項設定與正式相同（Enable Data API ✅、Automatically expose new tables ✅、Enable automatic RLS ✅）；Auth 照 `functions/line-login/README.md` 第 3 節
3. **SQL**（全新專案）：`002` → `003` → `005` → `007` →（部署 `dispatch` 後）`008` → `011` → `012` → `013` → `014` → `015` → `016` → `017`
   - `004`、`006` 已併入 `002`、`003`；`009`、`010` 已併入 `007`，不用跑
   - `008` 貼上後，把專案網址換成開發專案的、`<CRON_SECRET>` 換成開發用的值再執行（repo 裡的檔案不要改）
   - `012` 最後的一次性清理在新專案是 0 筆，正常
4. **Edge Function**：`line-login`、`geocode`、`dispatch` 照各自 README 部署（`line-login`、`dispatch` 的 Verify JWT 關閉）。Secrets：

   | Secret | 開發環境的值 |
   |---|---|
   | `LINE_LOGIN_CHANNEL_ID` | 開發用 LINE Login channel 的 Channel ID |
   | `LINE_CHANNEL_ACCESS_TOKEN` | 開發用 Messaging API channel 的 token |
   | `LIFF_URL` | 開發用 LIFF 的 `https://liff.line.me/…` |
   | `CRON_SECRET` | 新產生的隨機字串，與開發用 `008` 的 Vault 相同 |
   | `ALLOWED_ORIGINS` | `https://dev--water-and-electricity-demo.netlify.app` |
   | `ORS_API_KEY`、`GOOGLE_MAPS_API_KEY` | 可沿用正式的（額度兩邊共用，量不大） |

5. **Netlify**：`netlify.toml` 的 `[context.branch-deploy.environment]` 改成開發用的 `VITE_LIFF_ID`、`VITE_SUPABASE_URL`、`VITE_SUPABASE_PUBLISHABLE_KEY`（只影響 `dev` 站；之後合併到 `master` 會因為 `netlify.toml` 有變動觸發一次正式建置、扣 15 點）
6. **驗證**：開發用 LIFF 登入 → 第 5 節把自己設成 admin → 填師傅設定、下一張單，收到開發用官方帳號的推播、按鈕開到 `dev` 站 → 後台 ORS 自我測試、排程壓力測試通過 → 確認正式環境沒有新的測試單

**拆完之後的規則**
- 新的 SQL 先在開發環境跑、測過，再到正式環境跑
- 開發用專案 7 天沒有請求會自動暫停，開發空檔後先到 Dashboard 按 Restore

## 清除測試資料（同學測試、封測開始前）

開發與正式拆成兩個 Supabase 專案後，開發時下的單只會進開發專案；正式專案裡同學測試留下的資料，在封測案主進場前照 `tools/clear_test_data.sql` 清掉（開發專案需要時也可以照同樣步驟清）。**執行前先確認 SQL Editor 上方選的是哪一個專案**：

1. SQL Editor 只貼「步驟 1」→ Run，看會刪幾筆（訂單、派單、試排、金流、排程、私人行程）
2. 確認後只貼「步驟 2」→ Run，最後顯示的筆數都應該是 0
3. Dashboard → Storage → `order-media` 手動刪照片與影片（用 SQL 只會刪紀錄，實體檔案還在）

帳號與角色、師傅設定、每週可接時段、分類、服務區域、時段、派單係數、pg_cron 排程都會保留。刪了就救不回來。

## 資料表設計重點（與實作計畫的差異）
- **時間欄位一律 `timestamptz`**（`slot_start`／`slot_end`），取代原本的 `date`＋時間；查隔天行程用 `at time zone 'Asia/Taipei'`
- **`category_defaults`**：分類＋預設施工時間（水龍頭 30 分、燈具 45 分、馬桶 60 分…）＋ **`domain`（水／電／皆可）**；下單時自動帶入 `default_duration` 與 `estimated_duration`。`domain` 封測期間用來累積各領域完成量，正式版計算媒合分數
- **`payment_events`**（額外）：假金流每一步（authorize／capture／void／charge）都留紀錄，方便測試追查
- `media_urls` 改名 **`media_paths`**：存 Storage 路徑而非網址（bucket 是私有的，要看時再產生 signed URL）
- **服務區域**改用設定表 `service_areas`（台中），取代 002 原本寫死的文山區、新店區
- **預約時段**用設定表 `time_slots`：上午 09:00–12:00、下午 13:00–17:00、晚上 18:00–21:00（台灣 21:00 後基本不能施工）
- **下單檢查**（`check_booking()` ＋ trigger，新增訂單或改期時自動執行）：行政區要開放中；時段必須剛好是三段之一；最早只能訂明天；每晚 19:00 後不開放隔天（10/11 由 21:00 改為 19:00，見 006）；只能訂 7 天內（預授權有效天數，待 TapPay 確認）。前端也可 `supabase.rpc('check_booking', …)` 先預檢，回傳 null 代表可下單，否則是可直接顯示的中文錯誤訊息
- **不做「師傅時段重疊」限制**：`slot_start`～`slot_end` 是案主可接受的時段，不是實際施工時間；同一師傅可在同時段接多張順路單，交通來不來得及交給派單邏輯判斷
- `orders` 已含計畫第三章所有欄位：房屋資訊 `property_info`、當天進度（出發／晚到／抵達／失聯）、開工完工打卡、師傅無法前往（`master_cancelled_at`、`master_cancel_reason`）、取消標記（`cancel_type`：正當／可疑／案主失聯／師傅取消）
- **`orders.estimate_only`**（015）：完工時勾「只估價，未施工」。狀態一樣是 `completed`、金流相同；完工統計、施工時間校正（第八章「預估 vs 實際」）、各領域完成量（`category_defaults.domain`）**一律加 `and not estimate_only`**；`recorded_amount` 在只估價的單是出車費
- **`reviews`、`disputes`、`master_payout_accounts`、`comp_payouts`**（016）：評價與回報只能透過函式寫入（`review_submit`、dispatch 的 `dispute_create`），前端只能讀自己的；轉帳資料前端可以新增、修改自己的。管理者常用查詢：`select * from dispute_list where status <> 'closed';`、`select * from review_stats order by created_at desc;`

## 權限設計
- 前端只能**讀資料**、**新增訂單**（只能填分類、地址、房屋資訊、時段、照片等欄位）、改自己的設定／時段／私人行程、改自己訂單的**案主補充資訊**
- 派單、接單、出發、抵達、開工、完工、取消全部走 Edge Function（service_role），使用者無法自行修改 `status`、`payment_status`、`assigned_master_id`
- 假金流（MVP）用資料庫函式 `mock_authorize`（`security definer`，函式內檢查必須是案主本人、待派單、尚未授權）；封測換 TapPay 時改走 Edge Function，前端呼叫的介面（`lib/payment.ts`）不變
- **平常不交換聯絡方式**：每個人只看得到自己的 `users` 資料（含電話）；要顯示對方姓名時呼叫 `counterpart_name(訂單id)`，只回傳姓名。交換聯絡方式留給第二層 `contact_exchanges`
- 派單階段師傅只看得到訂單內容與照片（看不到案主電話）
- 照片影片路徑規則：`{使用者 id}/{檔名}`，只能上傳到自己的資料夾
- 已在本機 Postgres 模擬 Supabase 環境驗證：腳本可完整執行，權限與限制 12 項測試皆符合預期

---

## 政府辦公日曆匯入（每年一次，014 起）

時段頁用 `gov_calendar` 判斷假日（國定假日、補班日）並在日期旁標出假日名稱；沒有那天的資料時退回「週六、週日算假日」，後台首頁會顯示「政府辦公日曆缺少未來 7 天的資料」。行政院人事行政總處約每年 6 月底公布隔年的日曆，**每年公布後匯入隔年**，正式與開發環境各匯一次。

**做法 A（建議）：貼現成的 SQL**
- 2026、2027 已產生好：SQL Editor 貼上 `tools/gov_calendar_2026_2027.sql` 整份 → Run。回傳 `年份｜天數｜放假天數｜補班天數`（2026：365｜120｜0；2027：365｜121｜0。兩年都沒有補班日）
- 之後的年份：在 repo 根目錄執行 `node src/supabase/tools/gov_calendar_sql.mjs 2028 > gov_calendar.sql`，再把產生的檔案貼到 SQL Editor
  - 資料取自 [880831ian/taiwan-calendar](https://github.com/880831ian/taiwan-calendar) 的 `data/{年}.json`：作者把政府資料開放平臺的官方檔案原樣放上 GitHub，欄位跟官方 CSV 一樣（`西元日期`、`星期`、`是否放假` 2＝放假 0＝上班、`備註`），通常 6 月底後更新
  - 那個 repo 還沒更新時，到政府資料開放平臺（<https://data.gov.tw/dataset/14718>）下載官方 CSV 或 JSON，改成 `node src/supabase/tools/gov_calendar_sql.mjs ./下載的檔案.csv > gov_calendar.sql`

**做法 B：用 Table Editor 匯入官方 CSV**
1. 下載官方 CSV（標題列 `西元日期,星期,是否放假,備註`）
2. Table Editor → `gov_calendar_raw` → Insert → Import data from CSV。欄位對不上時多半是 BOM 或編碼：用記事本另存為「UTF-8」再匯入
3. SQL Editor 執行 `select * from public.gov_calendar_import();`

兩種做法最後都是「寫進暫存表 `gov_calendar_raw` → `gov_calendar_import()` 轉進 `gov_calendar`」，轉完自動清空暫存表，重複匯入同一年會覆蓋。檢查：
```sql
select * from public.gov_calendar where name is not null order by day;   -- 國定假日、補假、補班日
```

**日後自動化：** 寫一支 Edge Function 下載 `data/{隔年}.json`（或官方檔案）→ 寫進 `gov_calendar_raw` → 呼叫 `gov_calendar_import()`，用 `pg_cron` 每月執行一次：隔年資料還沒公布就什麼都不做，公布後自動匯入。不建議前端或派單直接打 taiwan-calendar 的公開 API（作者不保證穩定、每秒限 2 次），資料留在自己的資料庫比較可靠。颱風假無法事先知道，由天災停班停課的後台標記處理。
