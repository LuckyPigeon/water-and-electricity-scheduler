-- =====================================================================
-- 007 派單資料層的自動測試（含已併入的 009、010；「沒有師傅能接」照 012 立即取消）
-- 執行方式：bash src/supabase/tests/run_tests.sh（會建一個全新的測試資料庫，跑完 002～010 再跑本檔）
-- 不要在 Supabase 執行：會建假帳號、假訂單，還會關掉下單時段檢查。
--
-- 每個 check() 比對「實際」與「預期」，不一致就中止並顯示是哪一項；全部通過最後會印「全部通過」。
-- 時間一律用參數 p_at 傳入（例：'2026-10-13 10:00+08'），不受執行當下時間影響。
-- 日期固定用 2026/10/13～10/15，所以先關掉下單時段檢查 trigger（那是 003 的規則，不是本檔要測的）。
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
-- 測試資料：案主 c、師傅 a1～a3、管理者 ad
--   a1：西屯、南屯｜水龍頭、燈具｜出發地在訂單附近
--   a2：西屯｜水龍頭｜出發地較遠
--   a3：西屯｜水龍頭｜沒填真實聯絡地址 → 不會被派
--   三位都開放週三、週四的上午與下午
-- ---------------------------------------------------------------------
insert into auth.users ( id ) values
  ( '00000000-0000-0000-0000-00000000000c' ), ( '00000000-0000-0000-0000-0000000000a1' ),
  ( '00000000-0000-0000-0000-0000000000a2' ), ( '00000000-0000-0000-0000-0000000000a3' ),
  ( '00000000-0000-0000-0000-0000000000ad' );
insert into users ( id, line_user_id, role, name ) values
  ( '00000000-0000-0000-0000-00000000000c', 'Ucust', 'customer', '案主' ),
  ( '00000000-0000-0000-0000-0000000000a1', 'Um1', 'master', '師傅1' ),
  ( '00000000-0000-0000-0000-0000000000a2', 'Um2', 'master', '師傅2' ),
  ( '00000000-0000-0000-0000-0000000000a3', 'Um3', 'master', '師傅3' ),
  ( '00000000-0000-0000-0000-0000000000ad', 'Uadmin', 'admin', '管理者' );
insert into master_profiles ( user_id, service_districts, skills, start_lat, start_lng, business_address ) values
  ( '00000000-0000-0000-0000-0000000000a1', '{西屯區,南屯區}', '{faucet,light}', 24.163, 120.640, '地址1' ),
  ( '00000000-0000-0000-0000-0000000000a2', '{西屯區}', '{faucet}', 24.150, 120.700, '地址2' ),
  ( '00000000-0000-0000-0000-0000000000a3', '{西屯區}', '{faucet}', 24.165, 120.645, null );
insert into master_weekly_slots
  select m, d, s
  from unnest( array[ '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2',
                      '00000000-0000-0000-0000-0000000000a3' ]::uuid[]) m,
       unnest( array[ 3, 4 ]) d,
       unnest( array[ 'morning', 'afternoon' ]) s;

create temp table t ( k text primary key, id uuid );
grant all on t to authenticated;

-- =====================================================================
\echo '--- 案主下單、預授權、時段頁已排滿'
-- =====================================================================
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
with ins as (
  insert into orders ( category, district, address, lat, lng, slot_start, slot_end )
  values ( 'faucet', '西屯區', 'x', 24.165, 120.645, '2026-10-14 13:00+08', '2026-10-14 17:00+08' )
  returning id
)
insert into t select 'o1', id from ins;
select pg_temp.check( '案主可以預授權', ( mock_authorize(( select id from t where k = 'o1' )) is not null )::text, 'true' );
select pg_temp.check( '10/14 已排滿判斷（上午有空、下午有空、晚上沒人開放）',
  ( select string_agg( slot_code || '=' || available, ',' order by slot_code )
    from slot_availability( '西屯區', 'faucet', 24.165, 120.645, '2026-10-14' )),
  'afternoon=true,evening=false,morning=true' );
commit;

\echo '--- 權限：案主不能呼叫派單函式'
do $$
begin
  set local role authenticated;
  perform dispatch_next(( select id from t where k = 'o1' ));
  raise exception '✗ 案主竟然可以呼叫 dispatch_next';
exception when insufficient_privilege then
  raise notice '✓ 案主呼叫 dispatch_next 被拒絕';
end $$;
reset role;

-- =====================================================================
\echo '--- 候選師傅與回應期限'
-- =====================================================================
select pg_temp.check( '候選師傅依距離排序（a1、a2；a3 沒填真實地址被排除）',
  ( select string_agg( right( master_id::text, 2 ), ',' order by distance_km )
    from dispatch_candidates(( select id from t where k = 'o1' ))),
  'a1,a2' );
select pg_temp.check( '10:00 派出 → 10:30 期限', offer_deadline( '2026-10-13 10:00+08' )::text, '2026-10-13 10:30:00+08' );
select pg_temp.check( '20:50 派出 → 隔天 08:20（21:00 後暫停計時）',
  offer_deadline( '2026-10-13 20:50+08' )::text, '2026-10-14 08:20:00+08' );
select pg_temp.check( '07:00 派出 → 08:30', offer_deadline( '2026-10-13 07:00+08' )::text, '2026-10-13 08:30:00+08' );
select pg_temp.check( '22:00 派出 → 隔天 08:30', offer_deadline( '2026-10-13 22:00+08' )::text, '2026-10-14 08:30:00+08' );

-- =====================================================================
\echo '--- 拒絕 → 改派 → 逾時 → 沒有師傅'
-- =====================================================================
select pg_temp.check( '派給最近的 a1',
  dispatch_next(( select id from t where k = 'o1' ), '2026-10-13 10:00+08' ) ->> 'master_line_user_id', 'Um1' );
select pg_temp.check( '沒派給 a2 的單，a2 看到 not_offered',
  offer_state(( select id from t where k = 'o1' ), '00000000-0000-0000-0000-0000000000a2', '2026-10-13 10:05+08' ),
  'not_offered' );
select pg_temp.check( 'a1 拒絕',
  offer_release(( select id from t where k = 'o1' ), '00000000-0000-0000-0000-0000000000a1', 'declined', null,
                '2026-10-13 10:05+08' ) ->> 'outcome', 'declined' );
select pg_temp.check( 'a1 拒絕後再按接單 → declined',
  offer_accept(( select id from t where k = 'o1' ), '00000000-0000-0000-0000-0000000000a1', 30, null,
               '2026-10-13 10:06+08' ) ->> 'outcome', 'declined' );
select pg_temp.check( '改派給 a2',
  dispatch_next(( select id from t where k = 'o1' ), '2026-10-13 10:06+08' ) ->> 'master_line_user_id', 'Um2' );
select pg_temp.check( '10:40 逾時，回傳要重新派的單',
  ( select count(*) from dispatch_expire( '2026-10-13 10:40+08' ))::text, '1' );
select pg_temp.check( 'a2 狀態變成 timeout',
  offer_state(( select id from t where k = 'o1' ), '00000000-0000-0000-0000-0000000000a2', '2026-10-13 10:41+08' ),
  'timeout' );
create temp table rr ( k text primary key, v jsonb );
insert into rr select 'o1', dispatch_next(( select id from t where k = 'o1' ), '2026-10-13 10:41+08' );
select pg_temp.check( '沒有其他候選師傅 → no_candidate', ( select v ->> 'outcome' from rr where k = 'o1' ), 'no_candidate' );
select pg_temp.check( 'a1 拒絕（不接這張單）、a2 逾時 → 改時段也沒人能接，立即取消並通知管理者（012）',
  ( select ( v ->> 'options' ) || ',' || ( v ->> 'cancelled' ) || ',' || ( v ->> 'customer_line_user_id' ) || ','
           || ( v -> 'admin_line_user_ids' ) from rr where k = 'o1' ),
  '0,true,Ucust,["Uadmin"]' );
select pg_temp.check( 'o1 已取消、預授權已解除、不再等平台協助',
  ( select status || ',' || payment_status || ',' || cancel_reason || ',' || cancel_fee || ',' || cancelled_by || ','
           || ( needs_reschedule_at is null ) || ',' || ( no_master_until is null )
    from orders where id = ( select id from t where k = 'o1' )),
  'cancelled,voided,沒有師傅能接（系統自動取消）,0,system,true,true' );

-- =====================================================================
\echo '--- 改時段還有空檔 → 等案主改時段（不取消）、案主改時段、撤單'
-- =====================================================================
-- o1r：a1、a2 都拒絕「這個時段不行」→ 其他時段還有空檔
with ins as (
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end, payment_status, created_at )
  values ( '00000000-0000-0000-0000-00000000000c', 'faucet', '西屯區', 'x', 24.165, 120.645,
           '2026-10-14 13:00+08', '2026-10-14 17:00+08', 'authorized', '2026-10-13 10:45+08' )
  returning id
)
insert into t select 'o1r', id from ins;
select pg_temp.check( 'o1r 派給 a1',
  dispatch_next(( select id from t where k = 'o1r' ), '2026-10-13 10:45+08' ) ->> 'master_line_user_id', 'Um1' );
select offer_release(( select id from t where k = 'o1r' ), '00000000-0000-0000-0000-0000000000a1', 'declined',
                     '師傅拒絕：這個時段不行', '2026-10-13 10:46+08', 'slot' );
select pg_temp.check( 'o1r 改派 a2',
  dispatch_next(( select id from t where k = 'o1r' ), '2026-10-13 10:47+08' ) ->> 'master_line_user_id', 'Um2' );
select offer_release(( select id from t where k = 'o1r' ), '00000000-0000-0000-0000-0000000000a2', 'declined',
                     '師傅拒絕：這個時段不行', '2026-10-13 10:48+08', 'slot' );
insert into rr select 'o1r', dispatch_next(( select id from t where k = 'o1r' ), '2026-10-13 10:49+08' );
select pg_temp.check( '都說這個時段不行 → 請案主改時段，不取消、不通知管理者',
  ( select ( v ->> 'outcome' ) || ',' || ( v ->> 'cancelled' ) || ',' || (( v ->> 'options' )::int > 0 ) || ','
           || ( v -> 'admin_line_user_ids' ) from rr where k = 'o1r' ),
  'no_candidate,false,true,[]' );
select pg_temp.check( 'o1r 等待案主改時段',
  ( select status || ',' || ( needs_reschedule_at is not null ) || ',' || ( no_master_until is null )
    from orders where id = ( select id from t where k = 'o1r' )),
  'pending_dispatch,true,true' );

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
do $$
begin
  perform customer_reschedule(( select id from t where k = 'o1r' ), '2026-12-25 13:00+08', '2026-12-25 17:00+08' );
  raise exception '✗ 超過預授權期限竟然可以改';
exception when check_violation then
  raise notice '✓ 超過預授權期限不能改時段';
end $$;
select customer_reschedule(( select id from t where k = 'o1r' ), '2026-10-15 13:00+08', '2026-10-15 17:00+08' );
commit;
select pg_temp.check( '改到 10/15 下午，回到待派單',
  ( select status || ',' || ( needs_reschedule_at is null ) || ',' || reschedule_count
    from orders where id = ( select id from t where k = 'o1r' )),
  'pending_dispatch,true,1' );
select pg_temp.check( '改時段後再派給 a1（上次只是那個時段不行）',
  dispatch_next(( select id from t where k = 'o1r' ), '2026-10-13 11:00+08' ) ->> 'master_line_user_id', 'Um1' );
select offer_release(( select id from t where k = 'o1r' ), '00000000-0000-0000-0000-0000000000a1', 'declined',
                     '師傅拒絕：不接這張單', '2026-10-13 11:01+08', 'order' );
select pg_temp.check( 'a1 不接這張單 → 改派 a2',
  dispatch_next(( select id from t where k = 'o1r' ), '2026-10-13 11:02+08' ) ->> 'master_line_user_id', 'Um2' );
select offer_release(( select id from t where k = 'o1r' ), '00000000-0000-0000-0000-0000000000a2', 'declined',
                     '師傅拒絕：這個時段不行', '2026-10-13 11:03+08', 'slot' );
select pg_temp.check( 'a2 其他時段還有空 → 再請案主改時段（不取消）',
  dispatch_next(( select id from t where k = 'o1r' ), '2026-10-13 11:04+08' ) ->> 'cancelled', 'false' );

-- o1r 等待中，案主自己撤單
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select customer_withdraw(( select id from t where k = 'o1r' ));
commit;
select pg_temp.check( '案主撤單：不收費、預授權解除',
  ( select status || ',' || payment_status from orders where id = ( select id from t where k = 'o1r' )),
  'cancelled,voided' );

-- =====================================================================
\echo '--- 接單、連按兩次、時段容量'
-- =====================================================================
do $$
declare
  i int;
  v uuid;
  r jsonb;
begin
  for i in 2..5 loop
    insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end, payment_status )
    values ( '00000000-0000-0000-0000-00000000000c', 'faucet', '西屯區', 'x', 24.165 + i * 0.002, 120.645,
             '2026-10-14 13:00+08', '2026-10-14 17:00+08', 'authorized' )
    returning id into v;
    insert into t values ( 'o' || i, v );
    r := dispatch_next( v, '2026-10-13 12:00+08' );
    if r ->> 'master_line_user_id' = 'Um1' then
      perform pg_temp.check( 'o' || i || ' a1 接單成功',
        offer_accept( v, '00000000-0000-0000-0000-0000000000a1', 30, 'ok', '2026-10-13 12:01+08' ) ->> 'outcome',
        'accepted' );
      perform pg_temp.check( 'o' || i || ' 連按兩次 → already_accepted',
        offer_accept( v, '00000000-0000-0000-0000-0000000000a1', 30, 'ok', '2026-10-13 12:02+08' ) ->> 'outcome',
        'already_accepted' );
    end if;
  end loop;
end $$;
select pg_temp.check( 'a1 下午接了 3 張後容量已滿，第 4 張改派給 a2',
  ( select right( assigned_master_id::text, 2 ) from orders where id = ( select id from t where k = 'o5' )), 'a2' );
select pg_temp.check( 'a1 下午容量估算：已用 168／上限 192，再一張放不下',
  ( select ( e ->> 'used_min' ) || '/' || ( e ->> 'limit_min' ) || ',' || ( e ->> 'ok' )
    from master_slot_estimate( '00000000-0000-0000-0000-0000000000a1', '2026-10-14 13:00+08', '2026-10-14 17:00+08',
                               24.17, 120.645, 30 ) e ),
  '168/192,false' );

\echo '--- 私人行程佔用容量'
insert into master_personal_jobs ( master_id, job_start, job_end )
values ( '00000000-0000-0000-0000-0000000000a2', '2026-10-14 14:00+08', '2026-10-14 15:00+08' );
select pg_temp.check( '沒填地點的 1 小時私人行程，前後各加 30 分 → 佔 120 分',
  master_slot_estimate( '00000000-0000-0000-0000-0000000000a2', '2026-10-14 13:00+08', '2026-10-14 17:00+08',
                        24.17, 120.645, 30 ) ->> 'personal_min',
  '120' );

\echo '--- 接單試排資料'
select pg_temp.check( 'trial_payload 帶入 a1 當天其他已接的 2 張單',
  jsonb_array_length( trial_payload(( select id from t where k = 'o2' ), '00000000-0000-0000-0000-0000000000a1', 30 )
                      -> 'others' )::text,
  '2' );

-- =====================================================================
\echo '--- 21:00 截止、自動撤單'
-- =====================================================================
select pg_temp.check( '20:59 還沒到截止，不處理',
  ( select count(*) from dispatch_cutoff_sweep( '2026-10-13 20:59+08' ))::text, '0' );
select pg_temp.check( '21:00 截止：o5（派給 a2 還沒回）被撤回並通知案主改時段（其他天還有空檔）',
  ( select string_agg( customer_line_user_id || ',' || ( info ->> 'reason' ) || ',' || ( info ->> 'cancelled' ), ',' )
    from dispatch_cutoff_sweep( '2026-10-13 21:00+08' )),
  'Ucust,cutoff,false' );
select pg_temp.check( '案主沒回應，時段開始前自動撤單',
  ( select count(*) from auto_cancel_unanswered( '2026-10-14 12:56+08' ))::text, '1' );
select pg_temp.check( 'o5 已取消、預授權已解除',
  ( select status || ',' || payment_status from orders where id = ( select id from t where k = 'o5' )),
  'cancelled,voided' );

-- =====================================================================
\echo '--- 無法前往、撤單'
-- =====================================================================
select pg_temp.check( 'a1 對已接的 o2 回報無法前往，通知管理者',
  master_unable(( select id from t where k = 'o2' ), '00000000-0000-0000-0000-0000000000a1', '車壞了' )::text,
  '{"outcome": "recorded", "admin_line_user_ids": ["Uadmin"]}' );
select pg_temp.check( '同一張單不能重複回報',
  master_unable(( select id from t where k = 'o2' ), '00000000-0000-0000-0000-0000000000a1', 'again' ) ->> 'outcome',
  'not_allowed' );


-- =====================================================================
\echo '--- 權限：師傅只看得到派給自己的單'
-- =====================================================================
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a2';
select pg_temp.check( 'a2 只看得到派過給他的 3 張（o1、o1r、o5）', ( select count(*) from orders )::text, '3' );
select pg_temp.check( 'o1 已取消，a2 看到 cancelled', my_offer_state(( select id from t where k = 'o1' )), 'cancelled' );
commit;

-- =====================================================================
\echo '--- 009：21:00 截止撤回的師傅，改時段後可以再派給他'
-- =====================================================================
do $$
declare
  v uuid;
begin
  -- 南屯區＋燈具只有 a1 符合，結果好判斷
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end, payment_status )
  values ( '00000000-0000-0000-0000-00000000000c', 'light', '南屯區', 'x', 24.15, 120.64,
           '2026-10-14 09:00+08', '2026-10-14 12:00+08', 'authorized' )
  returning id into v;
  insert into t values ( 'o9', v );
  perform pg_temp.check( '20:40 派給 a1，期限隔天 08:10',
    ( select ( r ->> 'master_line_user_id' ) || ',' || ( r ->> 'deadline_at' )
      from dispatch_next( v, '2026-10-13 20:40+08' ) r ),
    'Um1,2026-10-14T08:10:00+08:00' );
end $$;
select pg_temp.check( '21:00 截止撤回並請案主改時段',
  ( select count(*) from dispatch_cutoff_sweep( '2026-10-13 21:00+08' )
    where order_id = ( select id from t where k = 'o9' ))::text,
  '1' );
select pg_temp.check( '派單紀錄為撤回',
  ( select response || ',' || close_note from dispatch_offers where order_id = ( select id from t where k = 'o9' )),
  'withdrawn,21:00 派單截止' );
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select customer_reschedule(( select id from t where k = 'o9' ), '2026-10-15 09:00+08', '2026-10-15 12:00+08' );
commit;
select pg_temp.check( '改時段後再派給 a1',
  dispatch_next(( select id from t where k = 'o9' ), '2026-10-14 09:00+08' ) ->> 'master_line_user_id', 'Um1' );
select pg_temp.check( '同一筆派單紀錄重設為等待回應，備註留撤回紀錄',
  ( select response || ',' || deadline_at || ',' || close_note
    from dispatch_offers where order_id = ( select id from t where k = 'o9' )),
  'pending,2026-10-14 09:30:00+08,前次 10/13 21:00「21:00 派單截止」，改時段後重新派出' );
select pg_temp.check( 'a1 這次拒絕',
  offer_release(( select id from t where k = 'o9' ), '00000000-0000-0000-0000-0000000000a1', 'declined', null,
                '2026-10-14 09:05+08' ) ->> 'outcome',
  'declined' );
select pg_temp.check( '拒絕過的不會再派 → no_candidate',
  dispatch_next(( select id from t where k = 'o9' ), '2026-10-14 09:06+08' ) ->> 'outcome', 'no_candidate' );

-- =====================================================================
\echo '--- 012：沒有師傅能接 → 立即取消（不再等平台協助）'
-- =====================================================================
select pg_temp.check( 'o9 只有 a1 符合且 a1 不接這張單 → 立即取消、解除預授權',
  ( select status || ',' || payment_status || ',' || cancel_reason || ',' || ( no_master_until is null )
    from orders where id = ( select id from t where k = 'o9' )),
  'cancelled,voided,沒有師傅能接（系統自動取消）,true' );
select pg_temp.check( '金流紀錄：void $0',
  ( select string_agg( action || ':' || amount, ',' ) from payment_events where order_id = ( select id from t where k = 'o9' )),
  'void:0' );
select pg_temp.check( '已取消的單不會再被自動撤單',
  ( select count(*) from auto_cancel_unanswered( '2026-10-14 21:06+08' )
    where order_id = ( select id from t where k = 'o9' ))::text, '0' );

-- =====================================================================
\echo '--- 010：拒絕分兩種'
-- =====================================================================
do $$
declare
  v uuid;
begin
  -- 南屯區＋燈具只有 a1 符合
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end, payment_status )
  values ( '00000000-0000-0000-0000-00000000000c', 'light', '南屯區', 'x', 24.15, 120.64,
           '2026-10-15 09:00+08', '2026-10-15 12:00+08', 'authorized' )
  returning id into v;
  insert into t values ( 'o10', v );
  perform pg_temp.check( '派給 a1', dispatch_next( v, '2026-10-14 10:00+08' ) ->> 'master_line_user_id', 'Um1' );
end $$;
select pg_temp.check( 'a1 拒絕：這個時段不行',
  offer_release(( select id from t where k = 'o10' ), '00000000-0000-0000-0000-0000000000a1', 'declined',
                '師傅拒絕：這個時段不行', '2026-10-14 10:05+08', 'slot' ) ->> 'outcome',
  'declined' );
select pg_temp.check( '記下拒絕原因與當時時段',
  ( select decline_scope || ',' || slot_start from dispatch_offers where order_id = ( select id from t where k = 'o10' )),
  'slot,2026-10-15 09:00:00+08' );
select pg_temp.check( '同一個時段不會再派給 a1；其他時段 a1 有空 → 請案主改時段，不通知管理者',
  ( select ( r ->> 'outcome' ) || ',' || ( r ->> 'reason' ) || ',' || ( r ->> 'cancelled' )
           || ',' || ( r -> 'admin_line_user_ids' )
    from dispatch_next(( select id from t where k = 'o10' ), '2026-10-14 10:06+08' ) r ),
  'no_candidate,slot_full,false,[]' );

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000c';
select pg_temp.check( '下單時段頁（不帶訂單）：10/15 上午有空',
  ( select available::text from slot_availability( '南屯區', 'light', 24.15, 120.64, '2026-10-15' )
    where slot_code = 'morning' ),
  'true' );
select pg_temp.check( '改時段頁（帶訂單）：a1 說上午不行，上午沒空、下午有空',
  ( select string_agg( slot_code || '=' || available, ',' order by slot_code )
    from slot_availability( '南屯區', 'light', 24.15, 120.64, '2026-10-15', ( select id from t where k = 'o10' ))),
  'afternoon=true,evening=false,morning=false' );
select customer_reschedule(( select id from t where k = 'o10' ), '2026-10-15 13:00+08', '2026-10-15 17:00+08' );
commit;

do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000a1';
  perform slot_availability( '南屯區', 'light', 24.15, 120.64, '2026-10-15', ( select id from t where k = 'o10' ));
  raise exception '✗ 師傅竟然可以查別人訂單的改時段空檔';
exception when no_data_found then
  raise notice '✓ 只有案主本人（或管理者）能查這張單的改時段空檔';
end $$;
reset role;

select pg_temp.check( '改到下午後再派給 a1',
  dispatch_next(( select id from t where k = 'o10' ), '2026-10-14 10:10+08' ) ->> 'master_line_user_id', 'Um1' );
select pg_temp.check( '同一筆派單紀錄重設，備註留前次拒絕',
  ( select response || ',' || ( decline_scope is null ) || ',' || close_note
    from dispatch_offers where order_id = ( select id from t where k = 'o10' )),
  'pending,true,前次 10/14 10:05「師傅拒絕：這個時段不行」，改時段後重新派出' );
select pg_temp.check( 'a1 這次拒絕：不接這張單',
  offer_release(( select id from t where k = 'o10' ), '00000000-0000-0000-0000-0000000000a1', 'declined',
                '師傅拒絕：不接這張單', '2026-10-14 10:15+08', 'order' ) ->> 'outcome',
  'declined' );
select pg_temp.check( '改時段也沒人能接 → 立即取消、通知管理者（012）',
  ( select ( r ->> 'options' ) || ',' || ( r ->> 'cancelled' ) || ',' || ( r -> 'admin_line_user_ids' )
    from dispatch_next(( select id from t where k = 'o10' ), '2026-10-14 10:16+08' ) r ),
  '0,true,["Uadmin"]' );
select pg_temp.check( 'o10 已取消、預授權已解除',
  ( select status || ',' || payment_status from orders where id = ( select id from t where k = 'o10' )),
  'cancelled,voided' );

\echo ''
\echo '=== 007 派單資料層：全部通過 ==='
