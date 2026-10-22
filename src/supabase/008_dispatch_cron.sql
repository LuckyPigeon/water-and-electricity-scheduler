-- =====================================================================
-- 008：每 5 分鐘呼叫 Edge Function dispatch 的 tick（W3）
--   tick 會做三件事（見 functions/dispatch/index.ts）：
--     1. 21:00 派單截止：隔天還沒人接的單 → 推播案主改時段或撤單
--     2. 派出 30 分鐘未回應（只在 08:00～21:00 計時）→ 自動改派下一位；待派單的單補派
--     3. 等待案主改時段、時段快開始仍未回覆 → 自動撤單、解除預授權
--
-- 使用方式（先部署 dispatch，並在 Edge Function Secrets 設好 CRON_SECRET）：
--   1. Dashboard → Database → Extensions：開啟 pg_cron、pg_net（或直接跑下面兩行）
--   2. 專案網址已填好的是正式環境（wbyniwciaahfxkyfovfi）；在開發環境執行時，貼上後換成開發專案的網址（repo 裡不要改）；
--      <CRON_SECRET> 換成與 Edge Function Secrets 相同的字串
--   3. SQL Editor 貼上整份 → Run（可重複執行：會先刪掉同名排程再建立）
--
-- 密鑰放在 Vault，不直接寫在排程指令裡（cron.job 表任何能查資料庫的人都看得到）。
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 密鑰（重跑時更新既有的）
do $$
declare
  v_url    constant text := 'https://wbyniwciaahfxkyfovfi.supabase.co/functions/v1/dispatch';
  v_secret constant text := '<CRON_SECRET>';
  v_id     uuid;
begin
  select id into v_id from vault.secrets where name = 'dispatch_url';
  if v_id is null then perform vault.create_secret(v_url, 'dispatch_url');
  else perform vault.update_secret(v_id, v_url); end if;

  select id into v_id from vault.secrets where name = 'dispatch_cron_secret';
  if v_id is null then perform vault.create_secret(v_secret, 'dispatch_cron_secret');
  else perform vault.update_secret(v_id, v_secret); end if;
end $$;

-- 排程（pg_cron 用 UTC，但每 5 分鐘一次與時區無關；21:00 截止由函式內以台北時間判斷）
select cron.unschedule(jobid) from cron.job where jobname = 'dispatch-tick';
select cron.schedule(
  'dispatch-tick',
  '*/5 * * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_url'),
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_cron_secret')),
    body    := '{"action":"tick"}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- =====================================================================
-- 檢查
--   select jobname, schedule, active from cron.job;                                   -- 1 筆 dispatch-tick
--   select status, return_message, start_time from cron.job_run_details
--     order by start_time desc limit 5;                                               -- 每 5 分鐘一筆 succeeded
--   select status_code, content::text, created from net._http_response
--     order by created desc limit 5;                                                  -- 200 與 tick 回傳內容
-- 暫停：select cron.unschedule('dispatch-tick');
-- =====================================================================
