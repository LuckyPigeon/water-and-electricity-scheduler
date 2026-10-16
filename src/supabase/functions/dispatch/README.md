# dispatch｜派單、接單試排、推播（W3）

> 2026/10/13 建立。2026/10/15：拒絕分兩種、沒有師傅能接時先通知管理者（要先跑 `010`，或全新專案的 `007`）。狀態流轉都在資料庫函式（`007_dispatch.sql`）；這支函式負責呼叫 ORS、發 LINE 推播。
> 名詞與流程見《MVP實作計劃》第六章「派單與排程總覽」。

## 做什麼

| action | 誰呼叫 | 做什麼 |
|---|---|---|
| `kick` | 案主送出預約、改時段後（前端） | `dispatch_next` 挑一位師傅 → 推播 Flex「新派單」；沒有候選師傅 → 改時段還有空檔：推播案主「改時段或取消」；改時段也沒人能接：推播管理者「沒有師傅能接」、推播案主「平台正在協助安排」 |
| `respond` accept | 師傅按接單（`/offers/:id`） | ORS 試排（帶 `time_windows`）→ 排得進才接單成功並推播案主；調長才排不進 → 請師傅縮短或拒絕；沒調長也排不進 → 系統估錯，自動改派、不算拒絕。每次試排寫 `dispatch_trials` |
| `respond` decline | 師傅按拒絕，選原因（`scope`：`slot` 這個時段不行／`order` 不接這張單） | 記錄拒絕與原因 → 改派下一位。`slot`：案主改時段後可以再派給他 |
| `unable` | 師傅按「無法前往」 | 記錄原因與時間 → 推播所有管理者（L1 提示型） |
| `tick` | pg_cron 每 5 分鐘（`008`） | ① 21:00 截止：隔天還沒人接 → 推播案主改時段（改時段也沒人能接 → 同 kick） ② 「沒有師傅能接」的單重新檢查：原時段有人能接 → 重新派單；其他時段有空 → 推播案主「有新的時段可以選了」 ③ 30 分鐘未回應（08:00～21:00 計時）→ 改派；待派單補派 ④ 案主沒回應、時段快開始，或「沒有師傅能接」到期 → 自動撤單、解除預授權並通知 |
| `ors_selftest` | 管理者（後台「派單狀態」頁最下方） | 用台中兩個地址測 ORS 接不接受 `speed_factor` 與自訂矩陣 |

## 部署

1. 先在 SQL Editor 跑 `007_dispatch.sql`（見 `Supabase_建置步驟.md`）
2. **Edge Functions → Secrets** 新增：

   | 名稱 | 值 |
   |---|---|
   | `LINE_CHANNEL_ACCESS_TOKEN` | LINE Developers → **Messaging API channel** → Messaging API 分頁 → Channel access token（long-lived）→ Issue |
   | `ORS_API_KEY` | OpenRouteService Dashboard 的 key（與 W1 spike 相同） |
   | `LIFF_URL` | `https://liff.line.me/2011777498-RK48dV05`（開發用 LIFF；給同學測試、合併 master 時改成正式 LIFF `https://liff.line.me/2011777498-Au7FcuOy`） |
   | `CRON_SECRET` | 自己產生的隨機字串（例：密碼管理器產生 32 碼），`008` 要填同一個 |
   | `ORS_TRAVEL_MODE` | 先不設（預設 `speed_factor`）；跑完自我測試再依結果決定 |

3. **Deploy a new function → Via Editor**，名稱 `dispatch`，貼上 `index.ts` → Deploy
4. **Verify JWT 關閉**（pg_cron 呼叫 tick 時沒有使用者 JWT；其他動作在函式內驗證登入者）
5. SQL Editor 跑 `008_dispatch_cron.sql`（先把 `<CRON_SECRET>` 換掉）

## ORS 自我測試（W3 第一件事）

> **10/15 已測：** `speed_factor` 與 `matrix` 都成功，排出相同結果，代表 `speed_factor` 確實生效 → 不用設 `ORS_TRAVEL_MODE`。之後換 ORS key 或 ORS 改版時可再跑一次確認。

LIFF 首頁 →「後台：派單狀態」→ 最下方「ORS 自我測試」→ 執行。看回傳：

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
   - 兩位都選「不接這張單」→ 管理者收到「【沒有師傅能接】」、案主收到「平台正在協助安排」；改時段頁每天都是「已排滿」，可以取消。（選「不接這張單」的師傅之後開放再多時段也不會再派到這張單，要有新師傅加入才救得回來）
   - 平台協助後有空檔（只有兩個帳號時這樣測）：師傅 B 的設定**只開一個時段**，案主就下那個時段的單 → A 選「不接這張單」、B 選「這個時段不行」→ 管理者收到「【沒有師傅能接】」（B 下週同一時段已超過 7 天，所以沒有其他時段）→ **登入 B 的帳號**到師傅設定多開一個時段 → 5 分鐘內案主收到「有新的時段可以選了」→ 改時段頁只有那個時段可選 → 改完再派給 B
   - 原時段又有人能接時直接重新派單（`redispatch`）需要第三位師傅，由資料庫自動測試涵蓋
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
| `dispatch_cutoff_sweep` 或 `no_master_recheck` 不存在 | 還沒跑 `010` |
| 下單後師傅沒收到推播 | 師傅沒加官方帳號好友；`LINE_CHANNEL_ACCESS_TOKEN` 沒設（Logs 會有 `push skipped`）；或沒有符合條件的師傅（後台顯示「等案主改時段」） |
| 推播按鈕打開是正式站 | `LIFF_URL` 設成正式 LIFF |
| 接單一直顯示「路線服務暫時無法使用」 | `ORS_API_KEY` 沒設或額度用完；`dispatch_trials.detail.error` 有 ORS 回傳的錯誤 |
| tick 沒有跑 | `008` 沒跑、`CRON_SECRET` 兩邊不一致（`net._http_response` 會看到 401） |
