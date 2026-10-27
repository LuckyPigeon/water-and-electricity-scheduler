-- =====================================================================
-- 013 時段備註、補充說明與補充資訊的自動測試
-- 執行方式：bash src/supabase/tests/run_tests.sh（跑完 002～013 再跑本檔）。不要在 Supabase 執行。
-- 日期：預約日 2026/11/04（三），前一晚 11/03 21:00 為補充資訊附在明日路線推播的截止。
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
  ( '00000000-0000-0000-0000-0000000013c1' ), ( '00000000-0000-0000-0000-0000000013c2' ),
  ( '00000000-0000-0000-0000-0000000013b1' );
insert into users ( id, line_user_id, role, name ) values
  ( '00000000-0000-0000-0000-0000000013c1', 'U13c1', 'customer', '備註案主1' ),
  ( '00000000-0000-0000-0000-0000000013c2', 'U13c2', 'customer', '備註案主2' ),
  ( '00000000-0000-0000-0000-0000000013b1', 'U13b1', 'master', '備註師傅' );
insert into master_profiles ( user_id, service_districts, skills, start_lat, start_lng, business_address ) values
  ( '00000000-0000-0000-0000-0000000013b1', '{西屯區}', '{faucet}', 24.163, 120.640, '地址' );

create temp table t13 ( k text primary key, id uuid );
grant all on t13 to authenticated;
with ins as (
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end, slot_note,
                       status, assigned_master_id, payment_status, payment_ref, accepted_at )
  values
    ( '00000000-0000-0000-0000-0000000013c1', 'faucet', '西屯區', 'N1', 24.17, 120.64,
      '2026-11-04 18:00+08', '2026-11-04 21:00+08', '19:00 後才有空', 'accepted',
      '00000000-0000-0000-0000-0000000013b1', 'authorized', 'mock_n1', '2026-11-02 10:00+08' ),
    ( '00000000-0000-0000-0000-0000000013c2', 'faucet', '西屯區', 'N2', 24.16, 120.65,
      '2026-11-04 13:00+08', '2026-11-04 17:00+08', null, 'accepted',
      '00000000-0000-0000-0000-0000000013b1', 'authorized', 'mock_n2', '2026-11-02 10:00+08' )
  returning id, address
)
insert into t13 select lower( address ), id from ins;

-- =====================================================================
\echo '--- 字數限制'
-- =====================================================================
do $$
begin
  update orders set slot_note = repeat( '字', 51 ) where id = ( select id from t13 where k = 'n1' );
  raise exception '✗ 時段備註 51 字竟然存得進去';
exception when check_violation then
  raise notice '✓ 時段備註限 50 字';
end $$;
do $$
begin
  update orders set customer_note = repeat( '字', 101 ) where id = ( select id from t13 where k = 'n1' );
  raise exception '✗ 補充資訊 101 字竟然存得進去';
exception when check_violation then
  raise notice '✓ 補充資訊限 100 字';
end $$;
do $$
begin
  update orders set master_note = repeat( '字', 101 ) where id = ( select id from t13 where k = 'n1' );
  raise exception '✗ 補充說明 101 字竟然存得進去';
exception when check_violation then
  raise notice '✓ 補充說明限 100 字';
end $$;

-- =====================================================================
\echo '--- 案主改補充資訊（權限、記下時間）'
-- =====================================================================
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000013c1';
  update orders set customer_note = '  請按 5 樓  ' where id = ( select id from t13 where k = 'n1' );
end $$;
reset role;
select pg_temp.check( '案主改自己的補充資訊：去掉前後空白、記下時間',
  ( select customer_note || '/' || ( customer_note_at is not null ) from orders
    where id = ( select id from t13 where k = 'n1' )), '請按 5 樓/true' );
do $$
declare n int;
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000013c2';
  update orders set customer_note = '亂改' where id = ( select id from t13 where k = 'n1' );
  get diagnostics n = row_count;
  if n <> 0 then
    raise exception '✗ 竟然改得到別人的補充資訊';
  end if;
  raise notice '✓ 改不到別人的補充資訊';
end $$;
reset role;
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000013c1';
  update orders set slot_note = '改備註' where id = ( select id from t13 where k = 'n1' );
  raise exception '✗ 案主竟然可以在下單後改時段備註';
exception when insufficient_privilege then
  raise notice '✓ 下單後不能改時段備註';
end $$;
reset role;

-- =====================================================================
\echo '--- 排程資料：時段備註、前一晚 21:00 前的補充資訊'
-- =====================================================================
update orders set customer_note_at = '2026-11-03 20:30+08' where id = ( select id from t13 where k = 'n1' );
select pg_temp.check( '20:30 填的補充資訊附在排程資料（明日路線推播）',
  ( select o ->> 'customer_note' from jsonb_array_elements(
      route_payload( '00000000-0000-0000-0000-0000000013b1', '2026-11-04' ) -> 'orders' ) o
    where o ->> 'id' = ( select id::text from t13 where k = 'n1' )), '請按 5 樓' );
select pg_temp.check( '時段備註也帶上',
  ( select o ->> 'slot_note' from jsonb_array_elements(
      route_payload( '00000000-0000-0000-0000-0000000013b1', '2026-11-04' ) -> 'orders' ) o
    where o ->> 'id' = ( select id::text from t13 where k = 'n1' )), '19:00 後才有空' );
update orders set customer_note_at = '2026-11-03 21:10+08' where id = ( select id from t13 where k = 'n1' );
select pg_temp.check( '21:10 才填的不附在推播（只顯示在路線頁）',
  ( select coalesce( o ->> 'customer_note', '(無)' ) from jsonb_array_elements(
      route_payload( '00000000-0000-0000-0000-0000000013b1', '2026-11-04' ) -> 'orders' ) o
    where o ->> 'id' = ( select id::text from t13 where k = 'n1' )), '(無)' );

-- =====================================================================
\echo '--- 寫回排程：有時段備註的單，推播帶 has_slot_note'
-- =====================================================================
select pg_temp.check( 'n1 有備註、n2 沒有',
  ( select string_agg( n ->> 'has_slot_note', ',' order by n ->> 'eta' )
    from jsonb_array_elements( route_save( '00000000-0000-0000-0000-0000000013b1', '2026-11-04',
      jsonb_build_array(
        jsonb_build_object( 'seq', 1, 'type', 'order', 'order_id', ( select id from t13 where k = 'n2' ),
                            'eta', '2026-11-04 14:00+08', 'service_min', 45 ),
        jsonb_build_object( 'seq', 2, 'type', 'order', 'order_id', ( select id from t13 where k = 'n1' ),
                            'eta', '2026-11-04 18:20+08', 'service_min', 45 )),
      '[]', '2026-11-04 13:30+08', 20, '2026-11-03 21:05+08' ) -> 'notify' ) n ), 'false,true' );

\echo '=== 013 時段備註與補充資訊：全部通過 ==='
