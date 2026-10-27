-- =====================================================================
-- 014 下單引導、行情價、政府辦公日曆、提示紀錄的自動測試
-- 執行方式：bash src/supabase/tests/run_tests.sh（跑完 002～014 再跑本檔）。不要在 Supabase 執行。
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
  ( '00000000-0000-0000-0000-0000000014c1' ), ( '00000000-0000-0000-0000-0000000014c2' );
insert into users ( id, line_user_id, role, name ) values
  ( '00000000-0000-0000-0000-0000000014c1', 'U14c1', 'customer', '引導案主1' ),
  ( '00000000-0000-0000-0000-0000000014c2', 'U14c2', 'customer', '引導案主2' );

-- =====================================================================
\echo '--- 行情價'
-- =====================================================================
select pg_temp.check( '8 個分類都有行情價與整理時間',
  ( select count(*) from category_defaults where jsonb_array_length( price_ranges ) > 0 and price_as_of = '2026/10' )::text,
  '8' );
select pg_temp.check( '馬桶分兩行，堵塞那行對應選擇題答案「堵塞」',
  ( select price_ranges -> 1 ->> 'min' || '/' || ( price_ranges -> 1 -> 'answers' ->> 0 )
    from category_defaults where code = 'toilet' ), '2000/堵塞' );
select pg_temp.check( '排水堵塞提到馬桶堵塞',
  ( select price_note like '馬桶堵塞請選「馬桶」%' from category_defaults where code = 'drain' )::text, 'true' );

-- =====================================================================
\echo '--- 下單引導答案'
-- =====================================================================
create temp table t14 ( k text primary key, id uuid );
grant all on t14 to authenticated;
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000014c1';
  insert into orders ( category, district, address, lat, lng, slot_start, slot_end, intake_answers )
  values ( 'toilet', '西屯區', 'G1', 24.17, 120.64, '2026-11-05 09:00+08', '2026-11-05 12:00+08',
           '{"toilet_issue":"堵塞"}' );
end $$;
reset role;
insert into t14 select 'g1', id from orders where address = 'G1';
select pg_temp.check( '案主下單可以寫入選擇題答案',
  ( select intake_answers ->> 'toilet_issue' from orders where address = 'G1' ), '堵塞' );

-- =====================================================================
\echo '--- 政府辦公日曆匯入'
-- =====================================================================
insert into gov_calendar_raw values
  ( '20261009', '五', '0', '' ),
  ( '20261010', '六', '2', '國慶日' ),
  ( '20261011', '日', '2', '' ),
  ( '20260214', '六', '0', '補行上班' ),
  ( '西元日期', '星期', '是否放假', '備註' );   -- 標題列混進來也不會出錯
select pg_temp.check( '匯入 4 天：2 天放假、1 天補班（標題列略過）',
  ( select string_agg( year || ':' || days || '/' || holidays || '/' || makeup_workdays, ',' )
    from gov_calendar_import()), '2026:4/2/1' );
select pg_temp.check( '國慶日', ( select is_holiday || '/' || name from gov_calendar where day = '2026-10-10' ),
  'true/國慶日' );
select pg_temp.check( '一般週日：放假、沒有名稱',
  ( select is_holiday || '/' || coalesce( name, '-' ) from gov_calendar where day = '2026-10-11' ), 'true/-' );
select pg_temp.check( '補班的週六：上班、名稱「補班」',
  ( select is_holiday || '/' || name from gov_calendar where day = '2026-02-14' ), 'false/補班' );
select pg_temp.check( '匯入後暫存表清空', ( select count(*) from gov_calendar_raw )::text, '0' );
insert into gov_calendar_raw values ( '20261010', '六', '2', '國慶日（更正）' );
select pg_temp.check( '重新匯入同一天會覆蓋',
  ( select days::text from gov_calendar_import()), '1' );
select pg_temp.check( '覆蓋後的名稱', ( select name from gov_calendar where day = '2026-10-10' ), '國慶日（更正）' );
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000014c1';
  if ( select count(*) from gov_calendar ) <> 4 then
    raise exception '✗ 登入者讀不到日曆';
  end if;
  raise notice '✓ 登入者讀得到日曆';
  perform gov_calendar_import();
  raise exception '✗ 登入者竟然可以匯入日曆';
exception when insufficient_privilege then
  raise notice '✓ 登入者不能匯入日曆';
end $$;
reset role;

-- =====================================================================
\echo '--- 提示紀錄'
-- =====================================================================
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000014c1';
  insert into hint_events ( order_id, kind, field, still_present )
  values (( select id from t14 where k = 'g1' ), 'contact', 'slot_note', true );
  raise notice '✓ 案主寫入自己訂單的提示紀錄';
  if ( select count(*) from hint_events ) <> 0 then
    raise exception '✗ 案主竟然讀得到提示紀錄';
  end if;
  raise notice '✓ 案主讀不到提示紀錄（只有管理者看）';
end $$;
reset role;
select pg_temp.check( '紀錄寫入登入者', ( select user_id::text from hint_events ), '00000000-0000-0000-0000-0000000014c1' );
do $$
begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000014c2';
  insert into hint_events ( order_id, kind, field, still_present )
  values (( select id from t14 where k = 'g1' ), 'contact', 'customer_note', true );
  raise exception '✗ 竟然可以替別人的訂單寫紀錄';
exception when insufficient_privilege then
  raise notice '✓ 不能替看不到的訂單寫紀錄';
end $$;
reset role;

\echo '=== 014 下單引導、行情價、日曆、提示紀錄：全部通過 ==='
