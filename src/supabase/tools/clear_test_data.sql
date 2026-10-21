-- =====================================================================
-- 清除測試資料（同學測試、封測開始前用；不是編號 SQL，不會改資料表結構）
--
-- 會刪除：所有訂單，以及跟著訂單一起刪的派單紀錄 dispatch_offers、試排紀錄 dispatch_trials、金流紀錄 payment_events；
--         前一晚排程 daily_routes；師傅私人行程 master_personal_jobs
-- 會保留：帳號 users（含角色）、師傅設定 master_profiles、每週可接時段 master_weekly_slots、
--         分類、服務區域、時段、派單係數 dispatch_settings、pg_cron 排程
-- 照片／影片：SQL 刪不掉實體檔案，要到 Dashboard → Storage → order-media 手動刪（見步驟 3）
--
-- 用法（Supabase SQL Editor，分三步，每一步分開貼上執行）：
--   步驟 1：只貼「步驟 1」那段 → Run，看會刪掉多少筆
--   步驟 2：確認無誤後，只貼「步驟 2」那段 → Run（同一個交易，最後顯示刪除後的筆數，應該都是 0）
--   步驟 3：Storage 手動刪照片
-- 刪了就救不回來；Supabase 免費方案沒有時間點還原。
-- =====================================================================


-- ---------------------------------------------------------------------
-- 步驟 1：預覽（不會改任何東西）
-- ---------------------------------------------------------------------
select 'orders 訂單' as 資料, count(*) as 筆數 from public.orders
union all select 'dispatch_offers 派單紀錄（跟訂單一起刪）', count(*) from public.dispatch_offers
union all select 'dispatch_trials 試排紀錄（跟訂單一起刪）', count(*) from public.dispatch_trials
union all select 'payment_events 金流紀錄（跟訂單一起刪）', count(*) from public.payment_events
union all select 'daily_routes 前一晚排程', count(*) from public.daily_routes
union all select 'master_personal_jobs 私人行程', count(*) from public.master_personal_jobs
union all select '（保留）users 帳號', count(*) from public.users
union all select '（保留）master_profiles 師傅設定', count(*) from public.master_profiles
union all select '（保留）master_weekly_slots 每週可接時段', count(*) from public.master_weekly_slots
union all select '（手動刪）Storage order-media 照片／影片', count(*) from storage.objects where bucket_id = 'order-media';


-- ---------------------------------------------------------------------
-- 步驟 2：刪除（確認步驟 1 的數字後才執行）
-- ---------------------------------------------------------------------
begin;
delete from public.orders;                -- 派單、試排、金流紀錄會跟著刪（on delete cascade）
delete from public.daily_routes;
delete from public.master_personal_jobs;
commit;

select 'orders' as 資料, count(*) as 剩下 from public.orders
union all select 'dispatch_offers', count(*) from public.dispatch_offers
union all select 'dispatch_trials', count(*) from public.dispatch_trials
union all select 'payment_events', count(*) from public.payment_events
union all select 'daily_routes', count(*) from public.daily_routes
union all select 'master_personal_jobs', count(*) from public.master_personal_jobs;


-- ---------------------------------------------------------------------
-- 步驟 3：照片／影片（Dashboard 手動）
--   Storage → order-media → 每個使用者一個資料夾（名稱是使用者 id）→ 全選 → Delete
--   不要用 SQL 刪 storage.objects：只會刪掉紀錄，實體檔案還在
-- ---------------------------------------------------------------------
