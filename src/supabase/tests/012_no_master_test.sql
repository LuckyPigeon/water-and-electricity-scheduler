-- =====================================================================
-- 012「沒有師傅能接」改為立即取消的自動測試
-- 執行方式：bash src/supabase/tests/run_tests.sh（跑完 002～012；與 007、011 的測試共用同一個資料庫，用自己的資料）
-- 派單流程中的立即取消（拒絕、逾時後）在 007_dispatch_test.sql 測；這裡測其他入口，
-- 以及實際重跑 012 檔案：部署當下的舊訂單一次性清理、重跑安全。
-- 不要在 Supabase 執行。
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

-- 案主 e1；「馬桶」沒有任何師傅會做 → 改到哪個時段都沒人能接
insert into auth.users ( id ) values ( '00000000-0000-0000-0000-0000000000e1' );
insert into users ( id, line_user_id, role, name ) values ( '00000000-0000-0000-0000-0000000000e1', 'Ue1', 'customer', '案主E' );

create temp table t ( k text primary key, id uuid );
with ins as (
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end, payment_status,
                       created_at, needs_reschedule_at, no_master_until, status )
  values
    -- 部署當下還在「平台協助安排中」
    ( '00000000-0000-0000-0000-0000000000e1', 'toilet', '西屯區', 'legacy', 24.16, 120.64,
      '2026-10-22 13:00+08', '2026-10-22 17:00+08', 'authorized', '2026-10-19 08:00+08',
      '2026-10-19 08:30+08', '2026-10-19 20:30+08', 'pending_dispatch' ),
    -- 一般的「等案主改時段」（沒有 no_master_until）
    ( '00000000-0000-0000-0000-0000000000e1', 'toilet', '西屯區', 'waiting', 24.16, 120.64,
      '2026-10-22 09:00+08', '2026-10-22 12:00+08', 'authorized', '2026-10-19 08:00+08',
      '2026-10-19 08:30+08', null, 'pending_dispatch' ),
    -- 隔天的單，21:00 還沒人接
    ( '00000000-0000-0000-0000-0000000000e1', 'toilet', '西屯區', 'cutoff', 24.16, 120.64,
      '2026-10-23 09:00+08', '2026-10-23 12:00+08', 'authorized', '2026-10-19 08:00+08',
      null, null, 'pending_dispatch' )
  returning id, address
)
insert into t select address, id from ins;

-- =====================================================================
\echo '--- 平台協助安排已停用'
-- =====================================================================
select pg_temp.check( 'no_master_recheck 已刪除',
  ( select count(*) from pg_proc where proname = 'no_master_recheck' and pronamespace = 'public'::regnamespace )::text, '0' );
select pg_temp.check( 'auto_cancel_unanswered 只回傳 order_id、customer_line_user_id',
  ( select string_agg( a, ',' order by n ) from pg_proc p,
      unnest( p.proargnames, p.proargmodes ) with ordinality as x( a, m, n )
    where p.proname = 'auto_cancel_unanswered' and x.m = 't' ),
  'order_id,customer_line_user_id' );

-- =====================================================================
\echo '--- 部署當下還在平台協助安排中的訂單：一併取消'
-- =====================================================================
-- 舊訂單還有一筆等待回覆的派單
insert into dispatch_offers ( order_id, master_id, offered_at, deadline_at, slot_start, response )
  select id, '00000000-0000-0000-0000-0000000000a1', '2026-10-19 08:00+08', '2026-10-19 08:30+08', '2026-10-22 13:00+08', 'pending'
  from t where k = 'legacy';

-- 實際重跑一次 012（等同部署當下執行）：檔案最後的一次性清理會處理這張舊訂單
\ir ../012_no_master_cancel.sql
select pg_temp.check( '清理列表：只有 no_master_until 有值的那一張',
  ( select string_agg( o.address, ',' ) from no_master_cleanup c join orders o on o.id = c.id
    where c.id in ( select id from t )),
  'legacy' );
select pg_temp.check( '舊訂單：已取消、預授權解除、原因、清掉等待狀態',
  ( select status || ',' || payment_status || ',' || cancel_reason || ',' || cancel_fee || ',' || cancelled_by || ','
           || ( needs_reschedule_at is null ) || ',' || ( no_master_until is null )
    from orders where id = ( select id from t where k = 'legacy' )),
  'cancelled,voided,沒有師傅能接（系統自動取消）,0,system,true,true' );
select pg_temp.check( '舊訂單：等待回覆的派單已撤回',
  ( select response || ',' || close_note from dispatch_offers where order_id = ( select id from t where k = 'legacy' )),
  'withdrawn,沒有師傅能接，系統自動取消' );
select pg_temp.check( '一般的等改時段不受影響',
  ( select status || ',' || payment_status from orders where id = ( select id from t where k = 'waiting' )),
  'pending_dispatch,authorized' );
select pg_temp.check( '沒有留下清理用的函式',
  ( select count(*) from pg_proc where proname = 'cancel_no_master_waiting' )::text, '0' );

\ir ../012_no_master_cancel.sql
select pg_temp.check( '再跑一次 012：清理 0 筆',
  ( select count(*) from no_master_cleanup where id in ( select id from t ))::text, '0' );

-- =====================================================================
\echo '--- 21:00 派單截止時也沒有任何時段能接 → 立即取消'
-- =====================================================================
create temp table cut as
  select * from dispatch_cutoff_sweep( '2026-10-22 21:00+08' ) where order_id = ( select id from t where k = 'cutoff' );
select pg_temp.check( '截止：回傳 cancelled、通知管理者',
  ( select ( info ->> 'reason' ) || ',' || ( info ->> 'options' ) || ',' || ( info ->> 'cancelled' ) || ','
           || jsonb_array_length( info -> 'admin_line_user_ids' ) from cut ),
  'cutoff,0,true,2' );
select pg_temp.check( '截止：訂單已取消、預授權解除',
  ( select status || ',' || payment_status || ',' || cancel_reason from orders where id = ( select id from t where k = 'cutoff' )),
  'cancelled,voided,沒有師傅能接（系統自動取消）' );

-- =====================================================================
\echo '--- 一般的等改時段：案主沒回應，時段開始前自動撤單（不變）'
-- =====================================================================
select pg_temp.check( '08:50 還沒到',
  ( select count(*) from auto_cancel_unanswered( '2026-10-22 08:50+08' )
    where order_id = ( select id from t where k = 'waiting' ))::text, '0' );
select pg_temp.check( '08:56 自動撤單，回傳案主',
  ( select string_agg( customer_line_user_id, ',' ) from auto_cancel_unanswered( '2026-10-22 08:56+08' )
    where order_id = ( select id from t where k = 'waiting' )),
  'Ue1' );
select pg_temp.check( '撤單原因、不收費',
  ( select status || ',' || payment_status || ',' || cancel_fee || ',' || cancel_reason
    from orders where id = ( select id from t where k = 'waiting' )),
  'cancelled,voided,0,沒有師傅排得進，案主未在時段開始前回覆（系統自動撤單）' );

\echo ''
\echo '=== 012 沒有師傅能接立即取消：全部通過 ==='
