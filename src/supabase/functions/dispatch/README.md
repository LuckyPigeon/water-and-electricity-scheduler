# dispatch｜派單、接單試排、前一晚排程、完工、取消、推播（W3、W4）

> 2026/10/30：L2 第二包「只估價，未施工」（要先跑 `015`，見下方「L2 第二包部署」）。2026/10/13 建立。2026/10/19：「沒有師傅能接」改為立即取消、不收費，不再等平台協助安排（要跑 `012`）。2026/10/16：W4 前一晚排程、開始施工／完工、案主取消、排程壓力測試（要先跑 `011`，見下方「W4 部署」）。2026/10/15：拒絕分兩種、沒有師傅能接時先通知管理者（要先跑 `010`，或全新專案的 `007`）。狀態流轉都在資料庫函式（`007_dispatch.sql`）；這支函式負責呼叫 ORS、發 LINE 推播。
> 名詞與流程見《MVP實作計劃》第六章「派單與排程總覽」。

## 做什麼

| action | 誰呼叫 | 做什麼 |
|---|---|---|
| `kick` | 案主送出預約、改時段後（前端） | `dispatch_next` 挑一位師傅 → 推播 Flex「新派單」；沒有候選師傅 → 改時段還有空檔：推播案主「改時段或取消」；改時段也沒人能接：資料庫已立即取消並解除預授權 → 推播案主「已為您取消，不收任何費用」、推播管理者「沒有師傅能接，已自動取消」（只是告知） |
| `respond` accept | 師傅按接單（`/offers/:id`） | ORS 試排（帶 `time_windows`）→ 排得進才接單成功並推播案主；調長才排不進 → 請師傅縮短或拒絕；沒調長也排不進 → 系統估錯，自動改派、不算拒絕。每次試排寫 `dispatch_trials` |
| `respond` decline | 師傅按拒絕，選原因（`scope`：`slot` 這個時段不行／`order` 不接這張單） | 記錄拒絕與原因 → 改派下一位。`slot`：案主改時段後可以再派給他 |
| `unable` | 師傅按「無法前往」 | 記錄原因與時間 → 推播所有管理者橘色卡片「師傅無法前往」（L1 提示型，按鈕「查看派單狀態」） |
| `tick` | pg_cron 每 5 分鐘（`008`） | ① 21:00 截止：隔天還沒人接 → 推播案主改時段（改時段也沒人能接 → 同 kick，立即取消） ② 30 分鐘未回應（08:00～21:00 計時）→ 改派；待派單補派 ③ 請案主改時段後一直沒回應、時段快開始 → 自動撤單、解除預授權並通知 |
| `tick` 第 4 步（W4） | 同上 | 21:00 派單截止後：隔天（或今天還沒排到的）已接單的師傅 → ORS 排程 → 寫 `daily_routes`、訂單改已排程並記 `eta` → 推播師傅「明日路線已排好」、推播案主「師傅預計明天 XX:XX 左右抵達（保證在時段內）」；排不進的單推播管理者。ORS 失敗下一輪自動重試 |
| `schedule` | 管理者（後台「排程」頁「重跑排程」） | 指定日期有單的師傅全部重排；只有抵達時間有變的案主才再收到推播 |
| `start` | 師傅（路線頁「開始施工」） | 只能預約當天；**管理者帳號可提前**（測試用） |
| `complete` | 師傅（路線頁「完工」，選填實收金額；可勾「只估價，未施工」→ `estimate_only: true`） | 完工 → 解除預授權、收媒合完成費 $0 → 推播案主「師傅已完工，預授權已取消」；只估價時推播「師傅已到場估價／這次未施工」 |
| `cancel` | 案主（`/orders/:id/cancel`） | 取消原因必填；師傅已接單且過了前一晚 21:00 收 $300，其他免費；送出金額和頁面顯示不同就不取消（`fee_changed`）；師傅已接單的推播師傅「案主已取消」 |
| `ors_stress` | 管理者（後台「排程」頁「排程壓力測試」） | 產生模擬師傅與訂單排程並檢查，不寫資料庫、不推播；每位模擬師傅用 1 次 ORS |
| `ors_selftest` | 管理者（後台「派單狀態」頁最下方） | 用台中兩個地址測 ORS 接不接受 `speed_factor` 與自訂矩陣 |

## 部署

1. 先在 SQL Editor 跑 `007_dispatch.sql`（見 `Supabase_建置步驟.md`）
2. **Edge Functions → Secrets** 新增：

   | 名稱 | 值 |
   |---|---|
   | `LINE_CHANNEL_ACCESS_TOKEN` | LINE Developers → **Messaging API channel** → Messaging API 分頁 → Channel access token（long-lived）→ Issue |
   | `ORS_API_KEY` | OpenRouteService Dashboard 的 key（與 W1 spike 相同） |
   | `LIFF_URL` | 兩套環境各設各的：正式專案 `https://liff.line.me/2011777498-Au7FcuOy`；開發專案 `https://liff.line.me/2012154959-3KivETBo`（見 `Supabase_建置步驟.md`「開發環境」） |
   | `CRON_SECRET` | 自己產生的隨機字串（例：密碼管理器產生 32 碼），`008` 要填同一個 |
   | `ORS_TRAVEL_MODE` | 先不設（預設 `speed_factor`）；跑完自我測試再依結果決定 |

3. **Deploy a new function → Via Editor**，名稱 `dispatch`，貼上 `index.ts` → Deploy
4. **Verify JWT 關閉**（pg_cron 呼叫 tick 時沒有使用者 JWT；其他動作在函式內驗證登入者）
5. SQL Editor 跑 `008_dispatch_cron.sql`（先把 `<CRON_SECRET>` 換掉）

## W4 部署

> 今晚 21:00 前 `dev` 還在做 W3 截止測試，**W4 合併進 `dev` 之後**再照這段部署（三個要一起上：資料庫、Edge Function、前端）。

1. **SQL Editor** 跑 `011_route_and_finish.sql`（整份貼上 → Run，可重複執行）
2. **Edge Functions → dispatch → Code**：整份換成新版 `index.ts` → Deploy（Secrets 不用改；**Verify JWT 維持關閉**）
3. **緊接著** SQL Editor 跑 `012_no_master_cancel.sql`。最後的查詢結果列出部署當下還在「平台協助安排中」、一併取消的訂單（通常 0 筆）；**這些案主不會自動收到推播**，有的話請手動通知。再跑 `Supabase_建置步驟.md` 的「W4 檢查」
4. 前端：`w4` 合併進 `dev`、推上 GitHub，Netlify 自動部署 `dev` 分支（不扣點數）
5. 不用重跑 `008`：排程由原本的 tick 執行
6. 部署後先到後台「排程」頁跑一次**排程壓力測試**（模擬師傅 3、每位 6 張），應顯示「✓ 通過」

> **順序注意：** `011` → Edge Function → `012` 連著做。
> - 新版 Edge Function 沒有 `011`：tick 在最後一步（排程）失敗，派單、逾時改派不受影響。
> - 舊版 Edge Function 已有 `012`：tick 會在呼叫 `no_master_recheck` 時失敗（已刪除），整輪派單停住，所以 `012` 要在新版 Edge Function 之後跑。
> - 新版 Edge Function 還沒有 `012` 的幾分鐘內，如果剛好有單沒有師傅能接，案主會收到舊規則的「請改選時段」，跑 `012` 時這張單會被一併取消（不推播）。

## W4 測試步驟（對照 User Stories E1、E4、E6、E16）

準備：管理者帳號（同時是師傅）＋第二個師傅帳號，同 W3。開發用 LIFF：`https://liff.line.me/2012154959-3KivETBo`（開發環境）。

**A. 當天就能測完的部分（管理者帳號當師傅）**

1. 用案主帳號下一張**明天**的單（19:00 前）→ 管理者帳號（師傅）接單 → 案主收到的「已有師傅接下您的預約」最後一行有取消規則
2. 後台 →「排程」→ 選明天 →「重跑排程」（21:00 前也可以按，畫面會提醒截止後可能再變）
   - 師傅收到「明日路線已排好」：站數、每站預計抵達時間、建議出發時間；按「查看路線」打開路線頁
   - 案主收到「明日抵達時間」：**師傅預計明天 X/X（X）HH:MM 左右抵達（保證在…內）**，時間在所選時段內
   - 再按一次「重跑排程」→ 時間沒變，案主**不會**再收到推播；師傅會再收到路線
3. 路線頁（師傅專區 →「明日路線」）：順序、時間、地址、照片、案主補充資訊、房屋資訊；按「Google 地圖導航」在 iOS／Android 都能開
4. 管理者帳號按「開始施工」（提前可以按）→ 狀態變「施工中」；按「完工」→ 填實收金額（可空白）→ 確定
   - 案主收到「師傅已完工」；案主預約內容頁顯示預授權「已解除（完工）」
   - 用**一般師傅帳號**接另一張明天的單，按「開始施工」→ 顯示「只能在預約當天按」
5. 取消（E4）：
   - 下一張明天的單、師傅接單，21:00 **前**到預約內容頁 →「取消預約」→ 顯示免費 → 選原因 → 確定 → 不收費；師傅收到「案主已取消」
   - 下一張單但**不要接**（或讓它進入「請改選時段」）→ 取消一律免費
6. 後台「取消紀錄」：看得到上面的取消、誰取消、原因、收費；標記類型、填補償金額 → 儲存 → 重新整理後還在
7. 後台「排程」→「排程壓力測試」：3 位 × 6 張、5 位 × 10 張各跑一次，都要「✓ 通過」（有排不進的單是正常的）

**B. 要等到晚上 21:00 以後（自動排程）**

1. 白天先下 2～3 張明天的單、讓同一位師傅接（E6：同一位師傅 3～4 單）
2. 21:00 後 5 分鐘內：師傅收到路線、每位案主收到預計抵達時間（不用按重跑）；後台「排程」頁顯示「已排程」與推播時間
3. 21:00 後案主取消已接的單 → 取消頁顯示「取消將收取 $300，正常完工只需支付媒合完成費 $0」→ 確定 → 預約內容頁顯示已收取 $300；師傅收到取消推播（註明已收取取消費）
4. 停在取消頁：20:58 打開、21:01 才按確定 → 提示「剛剛已過免費取消時間…請重新確認」，不會直接收費
5. 21:00 後點一則 20:30 之後才收到、還沒回覆的隔天派單 → 顯示「這張單已取消或暫停派單」，接不成
6. 排不進（E16）：師傅接單後，在私人行程加一段蓋住那張單整個時段的行程 → 21:00 後管理者收到橘色卡片「前一晚排程排不進」（日期與張數、每張一行，按鈕「查看排程」），那位案主沒收到抵達時間；後台「排程」頁列在「排不進路線的單」→ 刪掉私人行程 → 按「重跑排程」→ 那張單排進去、只有那位案主收到推播
7. **隔天**：一般師傅帳號在預約當天按「開始施工」→「完工」，完整跑一次 E1

## W4 檢查

```sql
select master_id, route_date, jsonb_array_length(stops) stops, depart_at, failed_order_ids, generated_at, notified_at
  from daily_routes order by generated_at desc limit 5;
select id, status, eta, eta_notified_at, route_failed_note, started_at, completed_at, payment_status
  from orders order by updated_at desc limit 10;
select order_id, action, amount, created_at from payment_events order by created_at desc limit 10;  -- 完工：void＋charge 0；收費取消：capture 300
select status_code, content::text from net._http_response order by created desc limit 3;            -- tick 回傳的 routed
```

## L2 第一包部署（文字與提示類）

1. **SQL Editor**（開發用 Supabase）依序跑：`013_slot_note_and_notes.sql` → `014_guidance_price_calendar_hints.sql` → `tools/gov_calendar_2026_2027.sql`（三份都可重複執行；最後一份回傳 2026｜365｜120｜0、2027｜365｜121｜0）
2. **Edge Functions → dispatch → Code**：換成新版 `index.ts` → Deploy（Secrets 不用改，Verify JWT 維持關閉）
3. 前端：`dev` 已推上 GitHub，Netlify 自動部署，不用另外處理
4. 檢查：
   ```sql
   select column_name from information_schema.columns
    where table_name = 'orders' and column_name in ('slot_note','customer_note_at','intake_answers');  -- 3 筆
   select code, price_ranges, price_onsite, price_note, price_as_of from category_defaults order by sort_order;  -- 8 筆都有行情價
   select count(*) from gov_calendar;                                                                   -- 730
   ```

> **順序注意：** 前端已經會讀寫新欄位，沒跑 `013`、`014` 時開發站下單會失敗（「建立訂單失敗」）、接單頁載入失敗。

## L2 第一包測試步驟（對照 User Stories C-01、C-04、C-05、C-07、C-11、M-03、M-04、M-06）

準備：案主帳號、管理者帳號（同時是師傅），同 W4。開發用 LIFF：`https://liff.line.me/2012154959-3KivETBo`。

**A. 案主下單（C-01、C-04、C-05）**

1. 第 1 步選「馬桶」→ 出現「問題是？」四個選項；不選直接按下一步 → 提示要回答。選「堵塞」→ 行情價只剩「堵塞 約 $2,000～3,000」；改選「整個更換」→ 變成另一行；選「不確定」→ 兩行都顯示
2. 換成「熱水器」「跳電／配電」各看一次（兩題）；「燈具」「插座／開關」沒有題目，只有行情價；「排水堵塞」有「馬桶堵塞請選『馬桶』」
3. 描述打「整間浴室水管重拉」→ 描述欄下方出現「這可能需要師傅到場評估…」；刪掉後提示消失；打「水龍頭、馬桶、插座都要修」也會出現。照樣按下一步不會被擋
4. 建物類型選「公寓」，時段頁：
   - 選**平日晚上** → 「部分師傅晚上會加收費用…」＋「請確認社區規定的施工時間」
   - 選**週六** → 「這天是假日（週六）：…12:00～14:00 不能使用電鑽…管委會…」
   - 日期旁標假日名稱：7 天內剛好沒有國定假日時，先在 SQL Editor 暫時改一天，測完改回：
     ```sql
     update gov_calendar set is_holiday = true, name = '測試假日' where day = '2026-11-04';   -- 換成 7 天內的某個平日
     -- 測完：update gov_calendar set is_holiday = false, name = null where day = '2026-11-04';
     ```
     → 那天日期下方顯示「測試假日」，選那天的時段出現「這天是假日（測試假日）」
5. 時段備註打「19:00 後才有空」→ 下方寫「僅供師傅參考…」；再打「0912345678」→ 出現聯絡方式提示，但照樣能按下一步；最多 50 字
6. 確認頁：「出車保障 $300」→ 點「這是什麼？」展開；規則清單有「到場估價不施工」「晚上與假日」；摘要有選擇題答案與時段備註；頁面最下面有 5 題常見問題；按鈕是「同意規則，送出預約（暫時保留 $300）」
7. 送出 → 預約內容頁顯示時段備註（僅供師傅參考），下方有常見問題

**B. 師傅接單（M-03、M-04）**

1. 管理者帳號打開派單 → 看得到選擇題答案、時段備註；點 ⓘ 展開說明（兩種情況）→ 再點或點旁邊收起
2. 補充說明打「請問熱水器型號？」（最多 100 字）；打「加我 line」→ 出現聯絡方式提示，仍可接單
3. 接單 → 案主收到「已有師傅接單」卡片：有師傅的補充說明＋「查看預約、回覆師傅」按鈕（沒寫補充說明的單照舊是純文字）

**C. 案主回覆補充資訊（C-11）**

1. 按推播按鈕進預約內容頁 → 看到「師傅的補充說明」與「補充資訊給師傅」，提示「請在預約日前一晚 21:00 前回覆」
2. 填「型號 XX-123，請按 5 樓」→ 儲存 →「已儲存」；內容沒改時按鈕不能按；最多 100 字；打電話號碼會出現提示，仍可儲存

**D. 排程推播與路線頁（C-07、C-11、M-06）**

1. 後台「排程」→ 選明天 →「重跑排程」
   - 師傅「明日路線已排好」：那一站下面有「案主補充：型號 XX-123…」
   - 案主「明日抵達時間」：多一句「您的備註已提供給師傅參考，抵達時間仍以時段為準。」（沒填時段備註的單沒有這句）
2. 路線頁：那一站預計時間下方有「⚠ 案主備註：19:00 後才有空」與 ⓘ（說明系統排程沒考慮備註）；也看得到選擇題答案、問題描述、案主補充

**E. 提示紀錄**

```sql
select order_id, user_id, kind, field, still_present, created_at from hint_events order by created_at desc;
```
A3（keyword／description）、A5（contact／slot_note）、B2（contact／master_note）、C2（contact／customer_note）各一筆；提示出現過、送出前刪掉的那筆 `still_present` 為 false

**F. 要等到晚上 21:00 以後**

1. 21:00 **後**案主改補充資訊 → 管理者「重跑排程」→ 師傅的路線推播**沒有**「案主補充」（只保留最新一則，而最新一則是 21:00 後填的；21:00 前填的舊內容已被蓋掉），路線頁看得到最新內容

## L2 第二包部署（只估價，未施工）

1. **SQL Editor**（開發用 Supabase）跑：`015_estimate_only.sql`（可重複執行；需要先跑過 `011`～`014`）
2. **Edge Functions → dispatch → Code**：換成新版 `index.ts` → Deploy（Secrets 不用改，Verify JWT 維持關閉）
3. 前端：`dev` 已推上 GitHub，Netlify 自動部署，不用另外處理
4. 檢查：
   ```sql
   select column_name from information_schema.columns where table_name = 'orders' and column_name = 'estimate_only';  -- 1 筆
   select pg_get_function_identity_arguments(oid) from pg_proc where proname = 'order_complete';
     -- 只有 1 筆：p_order_id uuid, p_master uuid, p_amount integer, p_at timestamp with time zone, p_estimate_only boolean
   select * from estimate_only_by_category;                                                                        -- 8 筆
   ```

> **順序注意：** 先跑 `015` 再部署 `dispatch`。新版 `dispatch` 會傳 `p_estimate_only`，沒跑 `015` 時師傅按完工會失敗（一般完工也會）；前端也會讀 `estimate_only`，沒跑 `015` 時路線頁、預約內容頁、首頁「我的預約」、後台會載入失敗。
> `015` 之後不要再重跑 `011`（會把舊的 `order_complete` 建回來）；萬一重跑了，再跑一次 `015` 就會刪掉。

## L2 第二包測試步驟（對照 User Stories M-07、C-09）

準備：案主帳號、管理者帳號（同時是師傅），同 W4。先下兩張明天的單（A、B）都由管理者帳號接單，後台「重跑排程」排好。

**A. 只估價（M-07）**

1. 路線頁 A 站 → 沒按「開始施工」前沒有「完工」按鈕（只估價也要先按開始施工，到場就視為開始）
2. 按「開始施工」（管理者帳號可提前）→「完工」→ 出現「只估價，未施工（到場報價，案主不接受）」勾選框
3. 勾選 → 金額欄標題變「實收出車費（選填，只做紀錄）」、範例 500、說明「出車費由你直接向案主收取…$300 一樣解除、不收」；按鈕變「確定完工（只估價）」
4. 填 500 → 確定 →「已完工，預授權已解除，已通知案主。」；A 站狀態標「只估價，未施工」
5. 案主收到綠色卡片：「師傅已到場估價」→「這次未施工」→「出車費請直接支付給師傅，金額以師傅現場說明為準。」「$300 預授權已取消…」→ 灰字「之後想施工，可以再次預約。」→「查看預約」
6. 按「查看預約」→ 標題「已估價，未施工」；說明「師傅已到場估價，這次未施工。出車費請直接支付給師傅；預授權已取消…」；預授權欄「已解除（只估價）」
7. 首頁「我的預約」A 單狀態「只估價」；後台「排程」那天 A 單狀態「只估價」；後台「派單狀態」A 單標籤「只估價」

**B. 一般完工不受影響**

1. B 站開始施工 → 完工，不勾只估價、填 1200 → 案主收到原本的「師傅已完工／施工費請直接支付給師傅」卡片；預約內容頁「已完工」、預授權欄「已解除（完工）」
2. 勾了只估價再取消勾選 → 文字恢復成施工費，送出後是一般完工

**C. 資料**

```sql
select address, status, estimate_only, recorded_amount, platform_fee, payment_status from orders
 where status = 'completed' order by completed_at desc limit 5;
-- A：completed | true | 500 | 0 | settled；B：completed | false | 1200 | 0 | settled
select action, amount from payment_events where order_id = '<A 的 id>' order by id;  -- … void 0、charge 0（沒有 capture 300）
select * from estimate_only_by_category;   -- 第八章「只估價，未施工的比例，依分類分」
```

> 之後寫完工統計、施工時間校正（預估 vs 實際）、各領域完成量時，一律加 `and not estimate_only`。

## L2 第三包部署（評價、回報問題、取消補償）

1. **SQL Editor**（開發用 Supabase）跑：`016_reviews_disputes_comp.sql`（可重複執行；需要先跑過 `011`～`015`）
2. **Edge Functions → dispatch → Code**：換成新版 `index.ts` → Deploy（Secrets 不用改，Verify JWT 維持關閉）
3. 前端：`dev` 已推上 GitHub，Netlify 自動部署，不用另外處理
4. 檢查：
   ```sql
   select review_window_days, dispute_window_days, cancel_comp_default, comp_payout_day from dispatch_settings;  -- 14 | 14 | 220 | 15
   select to_regclass('public.reviews'), to_regclass('public.disputes'),
          to_regclass('public.master_payout_accounts'), to_regclass('public.comp_payouts');                      -- 4 個都不是 null
   select array_to_string(review_tags(true), ',');                                                               -- 估價標籤 10 個
   select * from dispute_types('customer', 'cancelled');                                                         -- 5 筆
   ```

> **順序注意：** 先跑 `016` 再部署 `dispatch`、再讓前端上。沒跑 `016` 時：預約內容頁讀不到評價狀態（只是不顯示評價與回報入口，預約內容照常）、回報問題送出失敗、師傅首頁沒有出車補償區塊、後台「出車補償」頁與取消紀錄的預填會失敗。舊版 `dispatch` 沒有 `report` 動作，回報會顯示錯誤。
> **合併到 `master` 前**：正式環境也要先跑 `016`、部署新版 `dispatch`。

## L2 第三包測試步驟（對照 User Stories C-12、C-13、M-07、M-11、A-02、A-05）

準備：案主帳號、管理者帳號（同時是師傅），同 W4。先下三張明天的單（A、B、C）都由管理者帳號接單，後台「重跑排程」排好。

**A. 評價（C-12、M-07）**

1. A 單開始施工 → 完工（一般）→ 案主收到綠色卡片：灰字多一句「評價只給平台參考，不會公開。」、按鈕「評價師傅」
2. 按「評價師傅」→ 預約內容頁最上面是「這次服務還滿意嗎？」表單；下面照常是「已完工」與預約內容
3. 按「先不填」→ 表單收成一個「評價師傅」按鈕；再按打開
4. 沒選星數時看不到標籤、按鈕是「請先選星數」不能按
5. 選 5 星 →「哪些地方做得好？」＋準時抵達、細心、好溝通、衣著整潔、優良服務；點「細心」→ 改選 3 星 →「哪裡可以更好？」＋遲到、不溝通、有異味、粗心隨便、態度惡劣，「細心」已清掉；改 4 星（同一組）→ 已選的保留
6. 選 4 星、點「遲到」、文字和私下回饋各打幾個字（看得到 x/200）、附 1 張照片 →「送出評價」→「確認送出？」＋★★★★☆ 4 星＋「遲到」＋「送出後無法修改。」→「返回修改」回到表單，內容還在 →「確定送出」
7. 表單換成「謝謝您的評價！」「您的評價：★★★★☆ 遲到」＋「送出後無法修改；之後發現問題，請在這頁按『回報問題』（完工後 14 天內）。」；重新整理後一樣（沒有謝謝那行），不能再評
8. B 單完工時勾「只估價」→ 案主卡片按鈕也是「評價師傅」，灰字兩行；表單標題「這次估價經驗如何？」，5 星標籤「準時抵達、說明清楚、報價透明、好溝通、衣著整潔」，1～4 星「遲到、說明不清楚、報價不清楚、不溝通、態度惡劣」
9. 用師傅帳號開 A 單的預約內容頁 → 沒有評價表單，也看不到案主給的星數

**B. 回報問題（C-13、M-11、A-05）**

1. A 單預約內容頁下方「回報問題」，說明寫「施工後發現問題、費用有疑問，M/D 前都可以回報…」
2. 進去：8 種分類單選；沒選分類、沒寫說明時按鈕分別是「請選擇問題類型」「請寫下發生了什麼事」；「引用評價照片」看得到 A 的評價照片可以點選；照片連同引用最多 6 張
3. 選「問題復發或施工品質不好」、寫說明、引用評價照片＋新附 1 張 → 送出 →「已收到您的回報／平台會盡快與您聯繫。」→ 返回，說明多「您已回報 1 次。」
4. 管理者收到**橘色**卡片「有新的回報問題」→ 重點「問題復發或施工品質不好」→ 訂單、分類、區域、時段、「回報人：案主」→ 灰字 → 按鈕「開啟後台」；後台首頁「回報問題　未結案 1」
5. C 單在明天前一晚 21:00 後由案主取消（收 $300）→ 預約內容頁有「回報問題」，說明寫「師傅沒來、遲到很久，或對收取 $300 有疑問…」，分類只有 5 種
6. 師傅專區 →「最近 14 天的單」→ A、B、C 都在，按 A 的「回報問題」→ 師傅分類 6 種 → 送出 → 管理者卡片「回報人：師傅」；案主收不到任何通知
7. 免費取消的單（前一晚 21:00 前取消）案主那邊沒有「回報問題」

**C. 取消補償（A-02）**

1. 後台「取消紀錄」→ C 單類型選「正當」→ 應補償自動帶 220；改選「可疑」→ 0；改回「正當」→ 220 → 儲存
2. 免費取消的單選「正當」→ 帶 0
3. 後台首頁 →「出車補償」→ 預設上個月；按「下個月 ›」切到這個月 → 總額 $220、預計下個月 15 日匯款；管理者那張卡片「還沒填轉帳資料」；C 單那行有「案主對 $300 有異議（未結案）」（B-5 有回報才會出現）
4. 師傅設定最下面「出車補償轉帳資料」：銀行代碼打 2 碼、帳號打 9 碼 → 顯示格式錯誤；填正確（例 812、14 碼、戶名）→「已儲存轉帳資料。」；重新整理還在
5. 師傅專區首頁「出車補償」：「上個月沒有出車補償」「這個月目前累計 $220（M/15 匯入）」；填轉帳資料前有黃色提醒
6. 後台出車補償 → 轉帳資料出現 →「標記已匯款」→ 標籤「已匯款 M/D」；回取消紀錄把 C 的金額改 200 → 出車補償卡片提示「標記已匯款時是 $220，之後金額改成 $200」＋「以目前金額重新標記」
7. 用另一個師傅帳號（或案主帳號）在 SQL 以外看不到別人的帳號

**D. 資料**

```sql
select * from review_stats order by created_at desc limit 5;      -- minutes_to_review＝完工到留評價的分鐘數
select * from dispute_list order by created_at desc limit 5;      -- 中文分類、回報人、訂單編號
update disputes set status = 'closed', admin_note = '已聯繫，師傅回修' where id = '<id>';  -- 處理完自己改狀態
select * from comp_orders where month = date_trunc('month', now() at time zone 'Asia/Taipei')::date;
```

## L2 第四包部署／測試步驟（師傅無法前往）

1. **SQL Editor**（開發用 Supabase）：先確認已依序跑過 011～016，再跑最新 `017_master_unable_flow.sql`（含 `bc7c9bd` 的 `admin_notified_at` 與 `unable_claim_admin_notice`，可重複執行；已跑舊版 017 也要重跑）。本次 dispatch 修正不改 SQL。
2. **Edge Functions → dispatch → Code**：貼上新版 `index.ts` → Deploy；Secrets 不用改，Verify JWT 維持關閉。
3. 用接開發用 Supabase 的 LIFF 前端部署驗收，確認已含 4-3 的案主頁面和 4-4 的後台／師傅頁面，並確認 `LIFF_URL` 指向該驗收入口、`008` 的 tick 正常執行。
4. **合併 master 前**：正式環境依序補齊 011～017，再部署同版 dispatch，最後讓正式前端上線；由使用者手動部署。

**4-3 前端串接契約**

- 撤單：先以使用者 JWT 呼叫 RPC `unable_withdraw({ p_order_id })`。回傳 `outcome = withdraw` 後，呼叫 dispatch `{ action: 'unable_choice', order_id, event_id }`，event_id 使用 SQL 回傳的數字。
- 繼續媒合：先以使用者 JWT 呼叫 RPC `unable_rematch({ p_order_id, p_slot_start, p_slot_end })`；回傳 `rematch` 時呼叫同一個 `unable_choice`，再以既有 `kick` 派單；回傳 `reauth_failed` 時也通知，但不 kick。
- `unable_choice` 的 event_id 必須傳數字，字串會回 400。只通知管理者，不做 SQL 選擇、不派單、不通知原師傅。只接受訂單本人與該訂單已完成的 withdraw／rematch／reauth_failed 事件，從資料庫讀取選擇與時段。錯誤：`bad_event_id`（400）、`not_your_order`（403）、`unable_choice_not_completed`（400）。
- 舊 dispatch `cancel` 若 SQL 回傳無法前往事件，也會通知管理者；此路徑不必再呼叫 `unable_choice`。一般取消維持既有通知。
- 選擇結果的管理者通知每個事件只發一次：`unable_choice`、舊 `cancel`、tick 的逾期撤單共用 `notifyUnableResult`，推播前以 service_role 呼叫 `unable_claim_admin_notice({ p_event_id })`，true 才推播，false 略過，仍照常回傳結果。SQL 原子領取，同時呼叫也只有一次成功；不採用舊的 10 分鐘限制。
- 推播 best effort：先記 `admin_notified_at` 再推播，LINE 失敗只記 Logs、不回滾 SQL、不補送、不重試；這個標記代表已領取通知權，不保證送達。SQL 成功後前端關閉或通知請求失敗，仍可能漏發。
- 排不進時 `route_save` 已建立事件，直接用回傳的 `failed[].unable`，不再逐筆呼叫 `trigger_unable_unschedulable`；為 null 時 console.warn 並略過。每張發共用卡片，移除舊管理者彙總卡片。師傅重按 unable 回 already 時不重發。權限沿用 SQL 017：只有 service_role 可領取結果通知；本次 dispatch 不改 grant。
- 事件建立時已過期限以 `created_at >= deadline` 判斷，dispatch 依 event_id 讀取 `master_unable_events.created_at`，不修改 SQL 回傳。與「原本有時間選擇但未回覆」使用不同的撤單文字。

**A. 師傅按下、已過期限**

1. 明天已接單或已排程的 A 單，由原師傅按「無法前往」並填原因。
2. 案主收到橘色「師傅無法前往」：台北日期、時段與原時段開始期限；綠色「撤單」開 `/orders/:id/unable/withdraw`、次要「繼續媒合」開 `/orders/:id/unable/rematch`。其他卡片仍只有原按鈕。
3. 管理者收到綠色「已通知案主選擇」，含師傅姓名、原時段、原因與期限；不再要求人工聯繫。原師傅沒有額外通知、已排路線不重跑。
4. 重按 → SQL 回 already，不重發。時段開始後才按的 B 單（含 created_at 等於 deadline）→ 不推案主選擇卡，當下管理者收綠色「師傅無法前往」、灰字「已過預約時段，系統將自動撤單」；下一輪 tick 撤單。

**B. 案主選擇**

1. A 選撤單 → SQL 回 withdraw，通知 action 後管理者收綠色告知、灰字「不用處理」；原師傅無通知。
2. 另一單選後天起新時段 → SQL 回 rematch，通知 action 後管理者收橘色「優先處理」、新時段與已回待派單說明；kick 照舊派單。
3. 依 017 自動測試的模擬授權失敗案例準備測試資料 → SQL 回 reauth_failed，通知 action 後管理者收綠色授權失敗撤單告知；不 kick、不通知原師傅。
4. 用他人 JWT、其他訂單 event_id、尚未完成事件測通知 action → 403／400，不能發送；已完成結果以資料庫為準。
5. 同一事件重送或同時呼叫 `unable_choice` → 都回目前 outcome，但管理者結果通知只發一次，`admin_notified_at` 已有值；舊 cancel 與 tick 的結果通知也共用此領取機制。模擬 LINE 失敗後重送也不補發。

**C. 到期、排不進**

1. 案主不回覆（或進繼續媒合頁未送出），到原時段開始後等下一輪 tick → 回應 `unable_expired` 增加；案主收紅色「已為您撤單」、原時段、不收費與額度釋放說明，按「重新預約」開 `/order/new`。管理者收綠色逾時撤單告知、灰字「不用處理」。下一輪 tick 不重發。
   B 單（事件建立時已過期限）案主說明改為「師傅臨時無法前往，已為您撤單，不收任何費用。」；管理者狀態改為「已過預約時段，已自動撤單」。一般未回覆的說明仍是「您未在預約時段前選擇，已為您撤單，不收任何費用。」。
2. 製造 ORS 排不進的 C 單，透過後台重跑排程（或等 21:00 後 tick）→ 同一筆 unschedulable 事件；案主收相同雙按鈕卡片，首句「原定師傅無法在您的時段前往，」。管理者只收到每張單的共用告知，沒有舊彙總卡片。
3. SQL Editor 檢查：

```sql
select id, order_id, source, created_at, deadline, choice, chosen_at, admin_notified_at, new_slot_start, new_slot_end
  from master_unable_events order by id desc limit 10;
select id, status, cancelled_by, cancel_type, cancel_fee, cancel_comp_due,
       unable_pending_event_id, priority_rematch_at, master_cancelled_at
  from orders order by created_at desc limit 10;
-- 撤單：cancelled / master_unable / master_cancelled / 0 / 0；重新媒合：新時段且 master_cancelled_at 為 null。
```

**已定案文字與通知限制（11/4）**

排不進案主首句、自動撤單與管理者卡片依 dev 的「L2 第四包 4-2 確認」定案。撤單告知狀態為「案主已選擇撤單」「案主未回覆，已自動撤單」「重新預授權失敗，已撤單」；建立時已過期限的逾期撤單改用「已過預約時段，已自動撤單」。共同說明「師傅無法前往，已撤單並解除預授權，不收任何費用。」，灰字「不用處理」。

MVP 與封測不做通知佇列、送達保證與補送；只有管理者選擇結果以 SQL 017 的標記防止重複嘗試，觸發通知與案主撤單通知維持既有 best effort。

**E17 手動驗收清單**

在開發環境使用可收 LINE 推播的案主、管理者與兩位合資格師傅帳號。每項使用獨立的測試單，記下訂單 ID，時間以台北時間為準。除已過期限與排不進兩項外，先由原師傅在原時段開始前回報。確認案主收到「撤單」「繼續媒合」兩個入口，期限為原時段開始，管理者收到告知，原師傅沒有額外通知。

- [ ] **撤單**。從推播進撤單頁確認。案主看見撤單結果，後台取消紀錄顯示「師傅無法前往」，管理者收到「案主已選擇撤單」。比對 `orders` 為 `cancelled / master_unable / master_cancelled`，取消費與應補償皆為 0，`payment_events` 有解除原預授權紀錄。
- [ ] **繼續媒合**。先開頁確認只能選台北日期後天起、在新預授權效期內的可用時段。送出前核對原時段與原預授權。送出後確認舊預授權解除並重新預授權 **$300**，訂單回待派單、使用新時段，原師傅及無法前往時間／原因已清除。讓原師傅也符合新時段的派單條件，確認 `dispatch_offers` 為他留下 `decline_scope = 'order'` 的拒絕紀錄、新派單只送給其他合資格師傅。管理者收到含新時段的「優先處理」，該單在後台待處理列置頂，直到新師傅接單後移除標示。
- [ ] **完全不回覆**。等到原時段開始後的下一輪 tick，確認事件為 `expired`、訂單自動撤單且費用與應補償皆為 0，解除原預授權。案主收到「已為您撤單」及未在期限內選擇的說明，管理者收到逾時撤單告知。再等一輪 tick，確認沒有重複撤單或推播。
- [ ] **開了繼續媒合頁但沒送出**。選一個新時段後離開頁面。期限前確認原時段與預授權仍在，期限到後確認同樣自動免費撤單，且沒有新的預授權或派單。再開舊連結，確認不能送出。
- [ ] **原時段開始後師傅才回報**。準備一張仍可回報的已接單或已排程訂單，在時段開始後按「無法前往」。管理者先收到已過時段、將自動撤單的告知。案主在下一輪 tick 收到臨時無法前往的撤單通知，訂單免費取消並解除預授權；不會收到雙按鈕選擇卡。
- [ ] **已有路線**。準備原師傅路線上有多站的已排程單，記錄原路線順序與其他站 ETA。回報後確認該站顯示「無法前往」且不能開始施工，其他站順序及 ETA 相同，師傅沒有收到新的路線通知。案主撤單或改派後重開原師傅路線，確認該站仍可辨識為無法前往。
- [ ] **前一晚排程排不進**。用已接單但隔天 ORS 無法排入的訂單，等台北時間 **21:00** 後的排程 tick。核對 `route_failed_at`、`master_unable_events.source = 'unschedulable'`，案主收到同一組選擇按鈕，管理者收到逐單告知。再走一次撤單或繼續媒合，確認結果與師傅回報觸發的流程相同。

## ORS 自我測試（W3 第一件事）

> **10/15 已測：** `speed_factor` 與 `matrix` 都成功，排出相同結果，代表 `speed_factor` 確實生效 → 不用設 `ORS_TRAVEL_MODE`。之後換 ORS key 或 ORS 改版時可再跑一次確認。

LIFF 首頁 →「後台」→「派單狀態」→ 最下方「ORS 自我測試」→ 執行。看回傳：

| 結果 | 設定 |
|---|---|
| `speed_factor.ok = true`，`result.ok = true` | 不用設 `ORS_TRAVEL_MODE`（預設就是 speed_factor） |
| `speed_factor` 失敗、`matrix` 成功 | Secrets 設 `ORS_TRAVEL_MODE = matrix`（每次試排多呼叫一次 `/v2/matrix`，用量 ×2） |
| 兩個都失敗 | 看錯誤內容：401/403 是 key 問題；兩個都不接受就回報，改用「事後檢查 ×1.3」的備案 |

`result.tentative` 是兩張測試單的暫定抵達時間，可以順便看合不合理（逢甲上午、台中車站下午，中午有 1 小時沒地點的私人行程）。

## 測試步驟（對照 User Stories E2、E3、E7、E11～E14）

準備：自己的帳號在 SQL Editor 設成 `admin`（管理者也可以填師傅設定，一個帳號同時測案主與師傅）；第二個 LINE 帳號設成 `master`。

```sql
update public.users set role = 'master' where line_user_id = 'U…';
```

1. 兩個帳號都到「師傅專區 → 師傅設定」填好服務區域、技能、出發地點（填地址即可，儲存時自動確認位置）、真實聯絡地址、可接時段
2. 用任一帳號下一張單 → 離訂單最近的師傅收到「新派單」Flex → 點「查看並回覆」
3. 接單 → 案主收到「已有師傅接下您的預約」；接單後重新打開同一則通知 → 直接顯示已接的單，不會再出現「接單」按鈕
   （連按兩次／網路重送擋不擋得住，手機上重現不了：按下後按鈕就鎖住。這部分由資料庫自動測試 `007_dispatch_test.sql` 涵蓋）
4. 拒絕（選「這個時段不行」）→ 另一位師傅收到派單；拒絕的師傅再點舊通知 → 顯示已拒絕、沒有接單按鈕；後台派單紀錄看得到拒絕原因
   - 兩位都選「這個時段不行」→ 案主收到「請改選時段」→ 改時段頁原時段標「原時段」、其他時段可選 → 改時段後再派給其中一位（後台備註「前次…這個時段不行」）
   - 兩位都選「不接這張單」（E15，`012`）→ 訂單**立即取消**：案主收到「預約已取消：目前這一區暫時沒有師傅能接這類工作，已為您取消，不收任何費用，預授權已解除」，按「查看預約」→ 顯示已取消、取消原因「沒有師傅能接（系統自動取消）」、預授權「已解除，未收任何費用」；管理者收到紅色卡片「沒有師傅能接，已自動取消」（時段、訂單、分類、區域、原因，灰字「已取消並解除預授權，也已通知案主（不收費）」，按鈕「查看派單狀態」；不用處理）；後台「派單狀態」→「全部」顯示已取消與原因；舊的「改時段或取消」連結打開顯示「這筆預約已取消：沒有師傅能接（系統自動取消）」
   - 只有一個時段也一樣（只有兩個帳號時可這樣測 21:00 截止的情況）：師傅 B 的設定**只開一個時段**，案主下那個時段的單、B 不回覆 → 21:00 截止後 5 分鐘內同上立即取消（B 下週同一時段已超過 7 天，所以沒有其他時段）
5. 逾時：派出後不回應，30 分鐘後（08:00～21:00 之間）tick 自動改派；後台看得到「逾時（30 分鐘未回應）」；逾時的師傅再點舊通知 → 顯示已超過回應時間
6. 調長施工時間到排不進（例如上午時段填 300 分鐘）→ 顯示「請縮短時間或拒絕」
7. 後台「派單狀態」看每張單的派出時間、等待時長、改派紀錄與試排結果

## 檢查

```sql
select * from dispatch_offers order by offered_at desc limit 10;
select order_id, outcome, estimated_ok, ors_ok, duration_used, detail from dispatch_trials order by created_at desc limit 10;
select id, status, needs_reschedule_at, reschedule_count from orders order by created_at desc limit 10;
```

## 錯誤對照

| 狀況 | 原因 |
|---|---|
| 拒絕時顯示「請選擇拒絕原因」 | 前端還是舊版（沒帶 `scope`），重新部署前端 |
| `dispatch_cutoff_sweep` 不存在 | 還沒跑 `010` |
| tick 回傳 `no_master_recheck` 不存在 | 跑了 `012` 但 Edge Function 還是舊版：立刻部署新版 `index.ts` |
| 沒有師傅能接時案主收到「請改選時段」、改時段頁每天都已排滿 | 還沒跑 `012`（或 Edge Function 是新版、資料庫還沒跑 `012`） |
| 下單後師傅沒收到推播 | 師傅沒加官方帳號好友；`LINE_CHANNEL_ACCESS_TOKEN` 沒設（Logs 會有 `push skipped`）；或沒有符合條件的師傅（後台顯示「等案主改時段」） |
| 推播按鈕打開是正式站 | `LIFF_URL` 設成正式 LIFF |
| 接單一直顯示「路線服務暫時無法使用」 | `ORS_API_KEY` 沒設或額度用完；`dispatch_trials.detail.error` 有 ORS 回傳的錯誤 |
| tick 沒有跑 | `008` 沒跑、`CRON_SECRET` 兩邊不一致（`net._http_response` 會看到 401） |
| tick 回傳 `route_targets` 不存在 | 部署了新版 Edge Function 但還沒跑 `011` |
| 21:00 後師傅、案主都沒收到排程推播 | `net._http_response` 看 tick 的 `routed`：`error` 是 ORS 問題（下一輪會重試）；空陣列代表沒有「已接單」的隔天單（排不進過的單不自動重試，要到後台重跑） |
| 案主沒收到抵達時間、師傅有收到路線 | 那張單排不進（後台「排程」頁「排不進路線的單」），或案主沒加官方帳號好友 |
| 按「開始施工」顯示只能當天 | 一般師傅帳號只能預約當天按；要提前測用管理者帳號 |
| 取消頁一直顯示「這筆預約目前不能取消」 | 已完工或已取消；或還沒跑 `011`（`my_cancel_quote` 不存在時會顯示讀取失敗） |
