-- 007 派單資料層的本機測試（不是給 Supabase 執行的）。
-- 在本機 Postgres 依序跑 002、003、005、007 後執行：psql -d <db> -f 007_dispatch_test.sql
-- 需要模擬 Supabase 的 auth.uid()、角色 anon／authenticated／service_role（見檔案開頭的資料）。
-- 009 已併入 007，本檔也涵蓋 009（截止撤回的師傅改時段後可再派）。
-- 日期固定用 2026/10/13～10/15，所以先關掉下單時段檢查 trigger（那是 003 的規則，不是本檔要測的）。
\set ON_ERROR_STOP 1
\pset pager off
alter table orders disable trigger trg_orders_validate_booking;
-- ids
insert into auth.users (id) values
 ('00000000-0000-0000-0000-00000000000c'),('00000000-0000-0000-0000-0000000000a1'),
 ('00000000-0000-0000-0000-0000000000a2'),('00000000-0000-0000-0000-0000000000a3'),('00000000-0000-0000-0000-0000000000ad');
insert into users (id,line_user_id,role,name) values
 ('00000000-0000-0000-0000-00000000000c','Ucust','customer','案主'),
 ('00000000-0000-0000-0000-0000000000a1','Um1','master','師傅1'),
 ('00000000-0000-0000-0000-0000000000a2','Um2','master','師傅2'),
 ('00000000-0000-0000-0000-0000000000a3','Um3','master','師傅3'),
 ('00000000-0000-0000-0000-0000000000ad','Uadmin','admin','管理者');
insert into master_profiles (user_id,service_districts,skills,start_lat,start_lng,business_address) values
 ('00000000-0000-0000-0000-0000000000a1','{西屯區,南屯區}','{faucet,light}',24.163,120.640,'地址1'),
 ('00000000-0000-0000-0000-0000000000a2','{西屯區}','{faucet}',24.150,120.700,'地址2'),
 ('00000000-0000-0000-0000-0000000000a3','{西屯區}','{faucet}',24.165,120.645,null);
insert into master_weekly_slots select m, d, s from
 unnest(array['00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000a2','00000000-0000-0000-0000-0000000000a3']::uuid[]) m,
 unnest(array[3,4]) d, unnest(array['morning','afternoon']) s;

-- 案主下單（RLS 身分）
create temp table t (k text primary key, id uuid);
grant all on t to authenticated;
begin;
set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
with ins as (insert into orders (category,district,address,lat,lng,slot_start,slot_end)
  values ('faucet','西屯區','x',24.165,120.645,'2026-10-14 13:00+08','2026-10-14 17:00+08') returning id)
insert into t select 'o1', id from ins;
select mock_authorize((select id from t where k='o1')) is not null as authorized;
\echo '--- slot_availability 10/14（預期 上午 t、下午 t、晚上 f）'
select * from slot_availability('西屯區','faucet',24.165,120.645,'2026-10-14');
\echo '--- 案主不能呼叫 dispatch_next（預期 permission denied）'
savepoint a;
\set ON_ERROR_STOP 0
select dispatch_next((select id from t where k='o1'));
\set ON_ERROR_STOP 1
rollback to savepoint a;
commit;

\echo '--- 候選（預期 a1 先、a2 後，沒有 a3）'
select right(master_id::text,2) m, round(distance_km::numeric,2) km, estimate->>'new_min' new_min from dispatch_candidates((select id from t where k='o1'));
\echo '--- offer_deadline'
select offer_deadline('2026-10-13 10:00+08') d1, offer_deadline('2026-10-13 20:50+08') d2, offer_deadline('2026-10-13 07:00+08') d3, offer_deadline('2026-10-13 22:00+08') d4;
\echo '--- dispatch_next → a1'
select dispatch_next((select id from t where k='o1'), '2026-10-13 10:00+08') ->> 'master_line_user_id' as to_m;
select offer_state((select id from t where k='o1'),'00000000-0000-0000-0000-0000000000a2','2026-10-13 10:05+08') a2_state;
select offer_release((select id from t where k='o1'),'00000000-0000-0000-0000-0000000000a1','declined',null,'2026-10-13 10:05+08');
select offer_accept((select id from t where k='o1'),'00000000-0000-0000-0000-0000000000a1',30,null,'2026-10-13 10:06+08') as a1_accept_after_decline;
select dispatch_next((select id from t where k='o1'), '2026-10-13 10:06+08') ->> 'master_line_user_id' as to_m2;
\echo '--- 逾時（10:36 之後）→ 再派 → 沒人'
select * from dispatch_expire('2026-10-13 10:40+08');
select offer_state((select id from t where k='o1'),'00000000-0000-0000-0000-0000000000a2','2026-10-13 10:41+08') a2_state;
select dispatch_next((select id from t where k='o1'), '2026-10-13 10:41+08') - 'slot_start' - 'slot_end' as r;
select status, needs_reschedule_at is not null nr from orders where id=(select id from t where k='o1');
select order_id is not null, response, close_note from dispatch_offers order by id;

\echo '--- 案主改時段：12/25 超過預授權期限（預期錯誤）；改 10/15 成功'
begin;
set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select preauth_last_date((select id from t where k='o1'));
savepoint b;
\set ON_ERROR_STOP 0
select customer_reschedule((select id from t where k='o1'),'2026-12-25 13:00+08','2026-12-25 17:00+08');
rollback to savepoint b;
\set ON_ERROR_STOP 1
select customer_reschedule((select id from t where k='o1'),'2026-10-15 13:00+08','2026-10-15 17:00+08');
commit;
select status, needs_reschedule_at, reschedule_count, slot_start from orders where id=(select id from t where k='o1');
\echo '--- 改時段後重新派：a1、a2 都已在 dispatch_offers → no_candidate'
select dispatch_next((select id from t where k='o1'), '2026-10-13 11:00+08') ->> 'outcome';

\echo '--- 容量：O2..O5 都在 10/14 下午，依序派給並由 a1 接'
do $$
declare i int; v uuid; r jsonb;
begin
  for i in 2..5 loop
    insert into orders (customer_id,category,district,address,lat,lng,slot_start,slot_end,payment_status)
    values ('00000000-0000-0000-0000-00000000000c','faucet','西屯區','x',24.165+i*0.002,120.645,'2026-10-14 13:00+08','2026-10-14 17:00+08','authorized')
    returning id into v;
    insert into t values ('o'||i, v);
    r := dispatch_next(v, '2026-10-13 12:00+08');
    raise notice 'o% dispatch → % (%)', i, r->>'master_line_user_id', r->>'outcome';
    if r->>'master_line_user_id' = 'Um1' then
      raise notice '  accept: %', offer_accept(v, '00000000-0000-0000-0000-0000000000a1', 30, 'ok', '2026-10-13 12:01+08');
      raise notice '  accept again: %', offer_accept(v, '00000000-0000-0000-0000-0000000000a1', 30, 'ok', '2026-10-13 12:02+08');
    end if;
  end loop;
end $$;
select master_slot_estimate('00000000-0000-0000-0000-0000000000a1','2026-10-14 13:00+08','2026-10-14 17:00+08',24.17,120.645,30);
\echo '--- 私人行程（無地點 14:00-15:00 → 13:30-15:30 佔 120 分）'
insert into master_personal_jobs (master_id, job_start, job_end) values ('00000000-0000-0000-0000-0000000000a2','2026-10-14 14:00+08','2026-10-14 15:00+08');
select master_slot_estimate('00000000-0000-0000-0000-0000000000a2','2026-10-14 13:00+08','2026-10-14 17:00+08',24.17,120.645,30);
\echo '--- trial_payload'
select jsonb_pretty(trial_payload((select id from t where k='o2'),'00000000-0000-0000-0000-0000000000a1',30)) ;
\echo '--- 21:00 截止：o5 若尚未被接'
select status, right(assigned_master_id::text,2) from orders where id=(select id from t where k='o5');
select order_id is not null, customer_line_user_id from dispatch_cutoff_sweep('2026-10-13 20:59+08');
select order_id is not null, customer_line_user_id from dispatch_cutoff_sweep('2026-10-13 21:00+08');
\echo '--- 自動撤單（10/14 12:56）'
select order_id is not null, customer_line_user_id from auto_cancel_unanswered('2026-10-14 12:56+08');
select k, status, payment_status from orders o join t on t.id=o.id order by k;
select action, count(*) from payment_events group by 1;
\echo '--- 無法前往'
select master_unable((select id from t where k='o2'),'00000000-0000-0000-0000-0000000000a1','車壞了');
select master_unable((select id from t where k='o2'),'00000000-0000-0000-0000-0000000000a1','again') ->> 'outcome';
\echo '--- 撤單（o1 是 pending + needs_reschedule）'
begin;
set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select customer_withdraw((select id from t where k='o1'));
commit;
select status, payment_status, cancel_reason from orders where id=(select id from t where k='o1');
\echo '--- RLS：師傅 a2 看得到哪些單'
begin;
set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2';
select count(*) a2_sees from orders;
select my_offer_state((select id from t where k='o1'));
commit;

\echo '--- 009：21:00 截止撤回的師傅，改時段後可以再派給他'
do $$
declare v uuid; r jsonb;
begin
  insert into orders (customer_id,category,district,address,lat,lng,slot_start,slot_end,payment_status)
  values ('00000000-0000-0000-0000-00000000000c','light','南屯區','x',24.15,120.64,'2026-10-14 09:00+08','2026-10-14 12:00+08','authorized')
  returning id into v;
  insert into t values ('o9', v);
  r := dispatch_next(v, '2026-10-13 20:40+08');
  raise notice '20:40 派出 → %（期限 %）', r->>'master_line_user_id', r->>'deadline_at';
end $$;
select order_id is not null as flagged from dispatch_cutoff_sweep('2026-10-13 21:00+08') where order_id = (select id from t where k='o9');
select response, close_note from dispatch_offers where order_id = (select id from t where k='o9');
begin;
set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select customer_reschedule((select id from t where k='o9'),'2026-10-15 09:00+08','2026-10-15 12:00+08');
commit;
\echo '預期：再派給 Um1，同一筆 dispatch_offers 重設為 pending，close_note 留撤回紀錄'
select dispatch_next((select id from t where k='o9'), '2026-10-14 09:00+08') ->> 'master_line_user_id' as redispatch_to;
select response, deadline_at, close_note from dispatch_offers where order_id = (select id from t where k='o9');
\echo '拒絕過 → 不會再派給他（預期 no_candidate）'
select offer_release((select id from t where k='o9'),'00000000-0000-0000-0000-0000000000a1','declined',null,'2026-10-14 09:05+08') ->> 'outcome';
select dispatch_next((select id from t where k='o9'), '2026-10-14 09:06+08') ->> 'outcome';
