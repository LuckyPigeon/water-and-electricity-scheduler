-- =====================================================================
-- 011 前一晚排程、開始施工／完工、案主取消、後台取消標記的自動測試
-- 執行方式：bash src/supabase/tests/run_tests.sh（跑完 002～011 再跑本檔；與 007 的測試各用自己的資料）
-- 不要在 Supabase 執行。
-- 日期：預約日 2026/10/21（三），前一晚 10/20 21:00 截止。時間一律用參數 p_at 傳入。
-- =====================================================================
\set ON_ERROR_STOP 1
\pset pager off
set client_min_messages = notice;
alter table orders disable trigger trg_orders_validate_booking;

create function pg_temp.check( label text, got text, want text ) returns void language plpgsql as $$
begin
  if got is distinct from want then
    raise exception E'✗ %\n  預期：%\n  實際：%', label, want, got;
  end if;
  raise notice '✓ %', label;
end $$;

-- ---------------------------------------------------------------------
-- 測試資料：案主 c1、c2、師傅 r1、r2、管理者 rad
-- ---------------------------------------------------------------------
insert into auth.users ( id ) values
  ( '00000000-0000-0000-0000-0000000000c1' ), ( '00000000-0000-0000-0000-0000000000c2' ),
  ( '00000000-0000-0000-0000-0000000000b1' ), ( '00000000-0000-0000-0000-0000000000b2' ),
  ( '00000000-0000-0000-0000-0000000000bd' );
insert into users ( id, line_user_id, role, name ) values
  ( '00000000-0000-0000-0000-0000000000c1', 'Uc1', 'customer', '案主1' ),
  ( '00000000-0000-0000-0000-0000000000c2', 'Uc2', 'customer', '案主2' ),
  ( '00000000-0000-0000-0000-0000000000b1', 'Ur1', 'master', '路線師傅1' ),
  ( '00000000-0000-0000-0000-0000000000b2', 'Ur2', 'master', '路線師傅2' ),
  ( '00000000-0000-0000-0000-0000000000bd', 'Urad', 'admin', '管理者R' );
insert into master_profiles ( user_id, service_districts, skills, start_lat, start_lng, business_address ) values
  ( '00000000-0000-0000-0000-0000000000b1', '{西屯區}', '{faucet}', 24.163, 120.640, '地址' ),
  ( '00000000-0000-0000-0000-0000000000b2', '{西屯區}', '{faucet}', 24.150, 120.700, '地址' );
insert into master_personal_jobs ( master_id, job_start, job_end, note ) values
  ( '00000000-0000-0000-0000-0000000000b1', '2026-10-21 12:00+08', '2026-10-21 13:00+08', '午休' );

create temp table t ( k text primary key, id uuid );
grant all on t to authenticated;

-- r1 隔天三張已接的單（上午、下午、下午；第三張回報過無法前往），一張已派出等回覆；r2 一張已接
with ins as (
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end,
                       status, assigned_master_id, payment_status, payment_ref, accepted_at, master_cancelled_at )
  values
    ( '00000000-0000-0000-0000-0000000000c1', 'faucet', '西屯區', 'A', 24.17, 120.64,
      '2026-10-21 09:00+08', '2026-10-21 12:00+08', 'accepted', '00000000-0000-0000-0000-0000000000b1',
      'authorized', 'mock_a', '2026-10-19 10:00+08', null ),
    ( '00000000-0000-0000-0000-0000000000c1', 'faucet', '西屯區', 'B', 24.16, 120.65,
      '2026-10-21 13:00+08', '2026-10-21 17:00+08', 'accepted', '00000000-0000-0000-0000-0000000000b1',
      'authorized', 'mock_b', '2026-10-19 10:00+08', null ),
    ( '00000000-0000-0000-0000-0000000000c2', 'faucet', '西屯區', 'C', 24.15, 120.66,
      '2026-10-21 13:00+08', '2026-10-21 17:00+08', 'accepted', '00000000-0000-0000-0000-0000000000b1',
      'authorized', 'mock_c', '2026-10-19 10:00+08', '2026-10-20 08:00+08' ),
    ( '00000000-0000-0000-0000-0000000000c2', 'faucet', '西屯區', 'D', 24.15, 120.66,
      '2026-10-21 13:00+08', '2026-10-21 17:00+08', 'dispatched', '00000000-0000-0000-0000-0000000000b1',
      'authorized', 'mock_d', null, null ),
    ( '00000000-0000-0000-0000-0000000000c2', 'faucet', '西屯區', 'E', 24.15, 120.70,
      '2026-10-21 09:00+08', '2026-10-21 12:00+08', 'accepted', '00000000-0000-0000-0000-0000000000b2',
      'authorized', 'mock_e', '2026-10-19 11:00+08', null )
  returning id, address
)
insert into t select 'o' || lower( address ), id from ins;
insert into dispatch_offers ( order_id, master_id, offered_at, deadline_at, slot_start, response )
  select id, '00000000-0000-0000-0000-0000000000b1', '2026-10-20 20:50+08', '2026-10-21 08:20+08',
         '2026-10-21 13:00+08', 'pending'
  from t where k = 'od';

-- =====================================================================
\echo '--- 21:00 派單截止後不能再接隔天的單'
-- =====================================================================
select pg_temp.check( '20:55 還可以接', offer_state(( select id from t where k = 'od' ),
  '00000000-0000-0000-0000-0000000000b1', '2026-10-20 20:55+08' ), 'ok' );
select pg_temp.check( '21:00 tick 還沒撤回前點接單 → 已暫停派單',
  offer_state(( select id from t where k = 'od' ), '00000000-0000-0000-0000-0000000000b1', '2026-10-20 21:01+08' ),
  'cancelled' );
select pg_temp.check( 'offer_accept 也擋下',
  offer_accept(( select id from t where k = 'od' ), '00000000-0000-0000-0000-0000000000b1', 30, null,
               '2026-10-20 21:01+08' ) ->> 'outcome', 'cancelled' );

-- =====================================================================
\echo '--- 要排程的師傅與排程資料'
-- =====================================================================
select pg_temp.check( '20:59 還沒有要排程的', ( select count(*) from route_targets( '2026-10-20 20:59+08' ))::text, '0' );
select pg_temp.check( '21:00 後：r1、r2 的 10/21',
  ( select string_agg( right( master_id::text, 2 ) || '@' || route_date, ',' order by master_id )
    from route_targets( '2026-10-20 21:05+08' )), 'b1@2026-10-21,b2@2026-10-21' );
select pg_temp.check( '10/19 晚上：10/21 還沒到截止', ( select count(*) from route_targets( '2026-10-19 22:00+08' ))::text, '0' );
select pg_temp.check( 'r1 排程資料：兩張單（回報無法前往、還在派出中的不排）',
  jsonb_array_length( route_payload( '00000000-0000-0000-0000-0000000000b1', '2026-10-21' ) -> 'orders' )::text, '2' );
select pg_temp.check( 'r1 排程資料：一筆私人行程（沒有地點）',
  ( route_payload( '00000000-0000-0000-0000-0000000000b1', '2026-10-21' ) -> 'personal' -> 0 ->> 'has_location' ), 'false' );
select pg_temp.check( '排程資料帶師傅 LINE id 與每站緩衝',
  ( select p ->> 'master_line_user_id' || '/' || ( p ->> 'stop_buffer_min' )
    from route_payload( '00000000-0000-0000-0000-0000000000b1', '2026-10-21' ) p ), 'Ur1/10' );

-- =====================================================================
\echo '--- 寫回排程結果'
-- =====================================================================
-- oa 排進去（09:40）；ob 的抵達時間在時段外（不應發生）→ 當作排不進
create temp table r ( v jsonb );
insert into r select route_save( '00000000-0000-0000-0000-0000000000b1', '2026-10-21',
  jsonb_build_array(
    jsonb_build_object( 'seq', 1, 'type', 'order', 'order_id', ( select id from t where k = 'oa' ),
                        'eta', '2026-10-21 09:40+08', 'service_min', 45 ),
    jsonb_build_object( 'type', 'personal', 'job_id', 1, 'start', '2026-10-21 11:30+08', 'end', '2026-10-21 13:30+08' ),
    jsonb_build_object( 'seq', 2, 'type', 'order', 'order_id', ( select id from t where k = 'ob' ),
                        'eta', '2026-10-21 17:30+08', 'service_min', 45 )),
  '[]', '2026-10-21 09:05+08', 25, '2026-10-20 21:05+08' );
select pg_temp.check( 'oa 已排程、記抵達時間',
  ( select status || ' ' || to_char( eta, 'HH24:MI' ) from orders where id = ( select id from t where k = 'oa' )),
  'scheduled 09:40' );
select pg_temp.check( 'ob 抵達時間不在時段內 → 排不進，留在已接單',
  ( select status || ' ' || route_failed_note from orders where id = ( select id from t where k = 'ob' )),
  'accepted 抵達時間不在案主時段內' );
select pg_temp.check( '要推播 1 位案主（新的抵達時間）', jsonb_array_length(( select v -> 'notify' from r ))::text, '1' );
select pg_temp.check( '排不進的單通知管理者', ( select v -> 'admin_line_user_ids' from r )::text, '["Uadmin", "Urad"]' );
select pg_temp.check( 'daily_routes：一站訂單＋一段私人行程，失敗清單有 ob',
  ( select jsonb_array_length( stops ) || '/' || cardinality( failed_order_ids ) || '/' || to_char( depart_at, 'HH24:MI' )
    from daily_routes where master_id = '00000000-0000-0000-0000-0000000000b1' and route_date = '2026-10-21' ),
  '2/1/09:05' );
select pg_temp.check( '下一輪 tick：排不進的單不自動重試',
  ( select string_agg( right( master_id::text, 2 ), ',' ) from route_targets( '2026-10-20 21:10+08' )), 'b2' );

delete from r;
insert into r select route_save( '00000000-0000-0000-0000-0000000000b1', '2026-10-21',
  jsonb_build_array(
    jsonb_build_object( 'type', 'order', 'order_id', ( select id from t where k = 'oa' ), 'eta', '2026-10-21 09:40+08' ),
    jsonb_build_object( 'type', 'order', 'order_id', ( select id from t where k = 'ob' ), 'eta', '2026-10-21 14:20+08' )),
  '[]', '2026-10-21 09:05+08', 30, '2026-10-20 21:30+08' );
select pg_temp.check( 'L2：管理者重跑不再把等待案主選擇的 ob 排回去',
  ( select string_agg( n ->> 'changed', ',' ) from r, jsonb_array_elements( v -> 'notify' ) n ), null );
select pg_temp.check( 'L2：ob 仍保留排不進標記，等待案主選擇',
  ( select status || ' ' || coalesce( route_failed_note, '-' ) from orders where id = ( select id from t where k = 'ob' )),
  'accepted 抵達時間不在案主時段內' );
select pg_temp.check( 'L2：略過等待案主選擇的站，重新編號 seq 1',
  ( select string_agg( s ->> 'seq', ',' ) from daily_routes, jsonb_array_elements( stops ) s
    where master_id = '00000000-0000-0000-0000-0000000000b1' and route_date = '2026-10-21' ), '1' );

delete from r;
insert into r select route_save( '00000000-0000-0000-0000-0000000000b1', '2026-10-21',
  jsonb_build_array(
    jsonb_build_object( 'type', 'order', 'order_id', ( select id from t where k = 'oa' ), 'eta', '2026-10-21 10:10+08' )),
  jsonb_build_array( jsonb_build_object( 'order_id', ( select id from t where k = 'ob' ), 'note', 'ORS 排不進' )),
  '2026-10-21 09:30+08', 20, '2026-10-20 22:00+08' );
select pg_temp.check( '時間有變 → 推播標記 changed',
  ( select string_agg( n ->> 'changed', ',' ) from r, jsonb_array_elements( v -> 'notify' ) n ), 'true' );
select pg_temp.check( '重跑後排不進 → 回到已接單、清掉抵達時間',
  ( select status || ' ' || coalesce( eta::text, '-' ) from orders where id = ( select id from t where k = 'ob' )),
  'accepted -' );

-- =====================================================================
\echo '--- 開始施工、完工'
-- =====================================================================
select pg_temp.check( '別的師傅不能按', order_start(( select id from t where k = 'oa' ),
  '00000000-0000-0000-0000-0000000000b2', false, '2026-10-21 09:40+08' ) ->> 'outcome', 'not_allowed' );
select pg_temp.check( '預約前一天不能開始', order_start(( select id from t where k = 'oa' ),
  '00000000-0000-0000-0000-0000000000b1', false, '2026-10-20 22:00+08' ) ->> 'outcome', 'not_today' );
select pg_temp.check( '還沒開始不能完工', order_complete(( select id from t where k = 'oa' ),
  '00000000-0000-0000-0000-0000000000b1', null, '2026-10-21 09:40+08' ) ->> 'outcome', 'not_started' );
select pg_temp.check( '當天可以開始', order_start(( select id from t where k = 'oa' ),
  '00000000-0000-0000-0000-0000000000b1', false, '2026-10-21 09:42+08' ) ->> 'outcome', 'started' );
select pg_temp.check( '再按一次 → already', order_start(( select id from t where k = 'oa' ),
  '00000000-0000-0000-0000-0000000000b1', false, '2026-10-21 09:43+08' ) ->> 'outcome', 'already' );
select pg_temp.check( '完工（實收 1200）', order_complete(( select id from t where k = 'oa' ),
  '00000000-0000-0000-0000-0000000000b1', 1200, '2026-10-21 10:30+08' ) ->> 'outcome', 'completed' );
select pg_temp.check( '完工：狀態、時間、實收、媒合完成費 0、金流已結清',
  ( select status || ' ' || to_char( started_at, 'HH24:MI' ) || '-' || to_char( completed_at, 'HH24:MI' ) || ' '
           || recorded_amount || ' ' || platform_fee || ' ' || payment_status
    from orders where id = ( select id from t where k = 'oa' )), 'completed 09:42-10:30 1200 0 settled' );
select pg_temp.check( '金流紀錄：void 後 charge $0',
  ( select string_agg( action || ':' || amount, ',' order by id ) from payment_events
    where order_id = ( select id from t where k = 'oa' )), 'void:0,charge:0' );
select pg_temp.check( '完工按兩次 → already', order_complete(( select id from t where k = 'oa' ),
  '00000000-0000-0000-0000-0000000000b1', null, '2026-10-21 10:31+08' ) ->> 'outcome', 'already' );
select pg_temp.check( '管理者測試帳號可以提前開始（p_force）', order_start(( select id from t where k = 'oe' ),
  '00000000-0000-0000-0000-0000000000b2', true, '2026-10-20 15:00+08' ) ->> 'outcome', 'started' );
update orders set status = 'accepted', started_at = null where id = ( select id from t where k = 'oe' );

-- =====================================================================
\echo '--- 案主取消：只有師傅已接單、且過了前一晚 21:00 才收 $300'
-- =====================================================================
select pg_temp.check( '已接單、20:59 取消 → 免費',
  cancel_quote(( select id from t where k = 'oe' ), '2026-10-20 20:59+08' ) ->> 'fee', '0' );
select pg_temp.check( '已接單、21:00 取消 → $300',
  cancel_quote(( select id from t where k = 'oe' ), '2026-10-20 21:00+08' ) ->> 'fee', '300' );
select pg_temp.check( '已派出（沒人接）、21:00 後 → 免費',
  cancel_quote(( select id from t where k = 'od' ), '2026-10-20 21:30+08' ) ->> 'fee', '0' );
select pg_temp.check( '已完工不能取消',
  cancel_quote(( select id from t where k = 'oa' ), '2026-10-21 11:00+08' ) ->> 'can_cancel', 'false' );
do $$
begin
  perform order_cancel_by_customer(( select id from t where k = 'oe' ), '00000000-0000-0000-0000-0000000000c2', ' ',
                                   0, '2026-10-20 21:30+08' );
  raise exception '✗ 沒選原因竟然可以取消';
exception when check_violation then
  raise notice '✓ 沒選原因 → 錯誤';
end $$;
select pg_temp.check( '別人的單 → not_found',
  order_cancel_by_customer(( select id from t where k = 'oe' ), '00000000-0000-0000-0000-0000000000c1', '時間不方便',
                           0, '2026-10-20 21:30+08' ) ->> 'outcome', 'not_found' );
select pg_temp.check( '取消頁顯示免費、送出時已過 21:00 → fee_changed，不取消',
  order_cancel_by_customer(( select id from t where k = 'oe' ), '00000000-0000-0000-0000-0000000000c2', '時間不方便',
                           0, '2026-10-20 21:30+08' ) ->> 'fee', '300' );
select pg_temp.check( '還沒取消', ( select status::text from orders where id = ( select id from t where k = 'oe' )), 'accepted' );
select pg_temp.check( '確認 $300 後取消',
  order_cancel_by_customer(( select id from t where k = 'oe' ), '00000000-0000-0000-0000-0000000000c2', '時間不方便',
                           300, '2026-10-20 21:30+08' ) ->> 'master_line_user_id', 'Ur2' );
select pg_temp.check( '已請款 $300、保留師傅、記取消資訊',
  ( select payment_status || ' ' || cancel_fee || ' ' || right( assigned_master_id::text, 2 ) || ' ' || cancelled_by
    from orders where id = ( select id from t where k = 'oe' )), 'captured 300 b2 customer' );
select pg_temp.check( '金流紀錄：capture 300',
  ( select string_agg( action || ':' || amount, ',' ) from payment_events
    where order_id = ( select id from t where k = 'oe' )), 'capture:300' );
select pg_temp.check( '取消兩次 → already', order_cancel_by_customer(( select id from t where k = 'oe' ),
  '00000000-0000-0000-0000-0000000000c2', '時間不方便', 300, '2026-10-20 21:31+08' ) ->> 'outcome', 'already' );

select pg_temp.check( '派出中的單取消：免費、撤回派單、不通知師傅',
  coalesce( order_cancel_by_customer(( select id from t where k = 'od' ), '00000000-0000-0000-0000-0000000000c2',
                                     '問題已自行解決', 0, '2026-10-20 21:40+08' ) ->> 'master_line_user_id', '-' ), '-' );
select pg_temp.check( '派出中的單：解除預授權、派單撤回、不留師傅',
  ( select o.payment_status || ' ' || d.response || ' ' || coalesce( o.assigned_master_id::text, '-' )
    from orders o join dispatch_offers d on d.order_id = o.id where o.id = ( select id from t where k = 'od' )),
  'voided withdrawn -' );

-- =====================================================================
\echo '--- 權限與後台'
-- =====================================================================
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c2';
  perform order_cancel_by_customer(( select id from t where k = 'ob' ), '00000000-0000-0000-0000-0000000000c1', 'x');
  raise exception '✗ 登入者竟然可以直接呼叫 order_cancel_by_customer';
exception when insufficient_privilege then
  raise notice '✓ 登入者不能直接取消（要走 Edge Function）';
end $$;
reset role;
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c2';
  perform my_cancel_quote(( select id from t where k = 'ob' ));
  raise exception '✗ 竟然查得到別人的取消費';
exception when sqlstate 'P0002' then
  raise notice '✓ 查不到別人的取消費';
end $$;
reset role;
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c1';
  if ( my_cancel_quote(( select id from t where k = 'ob' )) ->> 'can_cancel' ) <> 'true' then
    raise exception '✗ 自己的單查不到取消費';
  end if;
  raise notice '✓ 案主查自己的取消費';
  perform admin_cancel_list();
  raise exception '✗ 案主竟然可以看取消列表';
exception when insufficient_privilege then
  raise notice '✓ 案主不能看取消列表';
end $$;
reset role;

-- admin_cancel_list 用 now() 算「近 30 天」，把測試的取消時間移到現在附近
update orders set cancelled_at = now() - interval '1 hour', slot_start = now() - interval '2 hours',
                  slot_end = now() + interval '2 hours', accepted_at = now() - interval '1 day'
 where id = ( select id from t where k = 'oe' );
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000bd';
select pg_temp.check( '後台：取消列表有這兩筆',
  ( select count(*) from admin_cancel_list() where order_id in ( select id from t ))::text, '2' );
select pg_temp.check( '後台：現場取消、收費、師傅取消數／接單數、同組次數',
  ( select in_slot || ' ' || late || ' ' || master_cancelled || '/' || master_accepted || ' ' || pair_count
           || ' ' || master_name
    from admin_cancel_list() where order_id = ( select id from t where k = 'oe' )), 'true true 1/1 1 路線師傅2' );
select admin_mark_cancel(( select id from t where k = 'oe' ), 'suspicious', 0 );
select pg_temp.check( '標記為可疑、補償 0',
  ( select cancel_type || ' ' || cancel_comp_due from admin_cancel_list()
    where order_id = ( select id from t where k = 'oe' )), 'suspicious 0' );
commit;
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000c1';
  perform admin_mark_cancel(( select id from t where k = 'oe' ), 'legit', 200 );
  raise exception '✗ 案主竟然可以標記';
exception when insufficient_privilege then
  raise notice '✓ 案主不能標記取消類型';
end $$;
reset role;

\echo ''
\echo '=== 011 排程、完工、取消：全部通過 ==='
