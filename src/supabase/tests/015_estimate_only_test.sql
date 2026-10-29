-- =====================================================================
-- 015 完工「只估價，未施工」的自動測試
-- 執行方式：bash src/supabase/tests/run_tests.sh（跑完 002～015 再跑本檔）。不要在 Supabase 執行。
-- 日期：預約日 2026/11/04（三）。時間一律用參數 p_at 傳入。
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

insert into auth.users ( id ) values
  ( '00000000-0000-0000-0000-0000000015c1' ), ( '00000000-0000-0000-0000-0000000015b1' );
insert into users ( id, line_user_id, role, name ) values
  ( '00000000-0000-0000-0000-0000000015c1', 'U15c1', 'customer', '估價案主' ),
  ( '00000000-0000-0000-0000-0000000015b1', 'U15b1', 'master', '估價師傅' );
insert into master_profiles ( user_id, service_districts, skills, start_lat, start_lng, business_address ) values
  ( '00000000-0000-0000-0000-0000000015b1', '{西屯區}', '{faucet,toilet}', 24.163, 120.640, '地址' );

create temp table t15 ( k text primary key, id uuid );

-- 三張已接的單：E1 只估價、E2 一般完工、E3 只估價但還沒開始施工
with ins as (
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end,
                       status, assigned_master_id, payment_status, payment_ref, accepted_at )
  values
    ( '00000000-0000-0000-0000-0000000015c1', 'toilet', '西屯區', 'E1', 24.17, 120.64,
      '2026-11-04 09:00+08', '2026-11-04 12:00+08', 'scheduled', '00000000-0000-0000-0000-0000000015b1',
      'authorized', 'mock_e1', '2026-11-02 10:00+08' ),
    ( '00000000-0000-0000-0000-0000000015c1', 'toilet', '西屯區', 'E2', 24.17, 120.64,
      '2026-11-04 13:00+08', '2026-11-04 17:00+08', 'scheduled', '00000000-0000-0000-0000-0000000015b1',
      'authorized', 'mock_e2', '2026-11-02 10:00+08' ),
    ( '00000000-0000-0000-0000-0000000015c1', 'faucet', '西屯區', 'E3', 24.17, 120.64,
      '2026-11-04 13:00+08', '2026-11-04 17:00+08', 'scheduled', '00000000-0000-0000-0000-0000000015b1',
      'authorized', 'mock_e3', '2026-11-02 10:00+08' )
  returning id, address
)
insert into t15 select lower( address ), id from ins;

-- =====================================================================
\echo '--- 只估價：一樣要先開始施工'
-- =====================================================================
select pg_temp.check( '沒開始施工不能勾只估價完工', order_complete(( select id from t15 where k = 'e3' ),
  '00000000-0000-0000-0000-0000000015b1', null, '2026-11-04 13:20+08', true ) ->> 'outcome', 'not_started' );
select pg_temp.check( '沒開始的單沒有被標記', ( select estimate_only from orders where id = ( select id from t15 where k = 'e3' ))::text,
  'false' );

-- =====================================================================
\echo '--- 只估價完工：金流與一般完工相同、標記 estimate_only'
-- =====================================================================
select order_start(( select id from t15 where k = 'e1' ), '00000000-0000-0000-0000-0000000015b1', false,
                   '2026-11-04 09:30+08' );
select pg_temp.check( '只估價完工（出車費 500）→ completed、回傳 estimate_only',
  ( select r ->> 'outcome' || ' ' || ( r ->> 'estimate_only' ) || ' ' || ( r ->> 'customer_line_user_id' )
    from order_complete(( select id from t15 where k = 'e1' ), '00000000-0000-0000-0000-0000000015b1', 500,
                        '2026-11-04 09:45+08', true ) r ), 'completed true U15c1' );
select pg_temp.check( '只估價：狀態、實收（出車費）、標記、媒合完成費 0、金流已結清',
  ( select status || ' ' || recorded_amount || ' ' || estimate_only || ' ' || platform_fee || ' ' || payment_status
    from orders where id = ( select id from t15 where k = 'e1' )), 'completed 500 true 0 settled' );
select pg_temp.check( '只估價：金流紀錄 void 後 charge $0，沒有請款 $300',
  ( select string_agg( action || ':' || amount, ',' order by id ) from payment_events
    where order_id = ( select id from t15 where k = 'e1' )), 'void:0,charge:0' );
select pg_temp.check( '只估價按兩次 → already', order_complete(( select id from t15 where k = 'e1' ),
  '00000000-0000-0000-0000-0000000015b1', null, '2026-11-04 09:46+08', true ) ->> 'outcome', 'already' );

-- =====================================================================
\echo '--- 一般完工：不傳新參數也照舊（依位置傳 p_at）'
-- =====================================================================
select order_start(( select id from t15 where k = 'e2' ), '00000000-0000-0000-0000-0000000015b1', false,
                   '2026-11-04 13:10+08' );
select pg_temp.check( '一般完工 → estimate_only false', order_complete(( select id from t15 where k = 'e2' ),
  '00000000-0000-0000-0000-0000000015b1', 1500, '2026-11-04 14:00+08' ) ->> 'estimate_only', 'false' );
select pg_temp.check( '一般完工沒有被標記',
  ( select estimate_only from orders where id = ( select id from t15 where k = 'e2' ))::text, 'false' );
select pg_temp.check( '舊訂單與一般完工都是 false，不會是 null', ( select count(*) from orders
  where estimate_only is null )::text, '0' );

-- =====================================================================
\echo '--- 依分類算只估價比例（第八章指標）'
-- =====================================================================
select pg_temp.check( '馬桶：完工 2、只估價 1、50%',
  ( select finished || ' ' || estimate_only || ' ' || estimate_only_pct from estimate_only_by_category
    where category = 'toilet' ), '2 1 50.0' );
select pg_temp.check( '統計排除只估價：馬桶的施工完工只剩 1 筆',
  ( select count(*) from orders where category = 'toilet' and status = 'completed' and not estimate_only
      and assigned_master_id = '00000000-0000-0000-0000-0000000015b1' )::text, '1' );

-- =====================================================================
\echo '--- 權限'
-- =====================================================================
select pg_temp.check( 'order_complete 舊簽名已刪除',
  ( select count(*) from pg_proc where proname = 'order_complete' )::text, '1' );
select pg_temp.check( '案主、師傅不能直接呼叫 order_complete',
  has_function_privilege( 'authenticated', 'public.order_complete(uuid,uuid,int,timestamptz,boolean)', 'execute' )::text,
  'false' );
select pg_temp.check( 'service_role（dispatch）可以呼叫',
  has_function_privilege( 'service_role', 'public.order_complete(uuid,uuid,int,timestamptz,boolean)', 'execute' )::text,
  'true' );
select pg_temp.check( '前端看不到比例檢視',
  ( has_table_privilege( 'authenticated', 'public.estimate_only_by_category', 'select' )
    or has_table_privilege( 'anon', 'public.estimate_only_by_category', 'select' ))::text, 'false' );
select pg_temp.check( '師傅與案主讀得到 estimate_only 欄位（路線頁、預約內容頁用）',
  has_column_privilege( 'authenticated', 'public.orders', 'estimate_only', 'select' )::text, 'true' );
select pg_temp.check( '前端不能自己改 estimate_only',
  has_column_privilege( 'authenticated', 'public.orders', 'estimate_only', 'update' )::text, 'false' );

\echo '=== 015 只估價：全部通過 ==='
