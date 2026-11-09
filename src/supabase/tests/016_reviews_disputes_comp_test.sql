-- =====================================================================
-- 016 評價、回報問題、取消補償的自動測試
-- 執行方式：bash src/supabase/tests/run_tests.sh（跑完 002～016 再跑本檔）。不要在 Supabase 執行。
-- 評價期限用 now() 判斷（前端直接呼叫，不能讓前端傳時間），所以完工時間用 now() 往前推；
-- 回報與補償的時間用參數或固定日期。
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

\set c1 '''00000000-0000-0000-0000-0000000016c1'''
\set c2 '''00000000-0000-0000-0000-0000000016c2'''
\set m1 '''00000000-0000-0000-0000-0000000016b1'''
\set m2 '''00000000-0000-0000-0000-0000000016b2'''
\set a1 '''00000000-0000-0000-0000-0000000016a1'''

insert into auth.users ( id ) values ( :c1 ), ( :c2 ), ( :m1 ), ( :m2 ), ( :a1 );
insert into users ( id, line_user_id, role, name ) values
  ( :c1, 'U16c1', 'customer', '評價案主' ), ( :c2, 'U16c2', 'customer', '別的案主' ),
  ( :m1, 'U16b1', 'master', '甲師傅' ), ( :m2, 'U16b2', 'master', '乙師傅' ),
  ( :a1, 'U16a1', 'admin', '管理者' );

-- 訂單：編號最後兩碼 r1～r4 評價用、x1～x6 取消用
--   r1 一般完工（1 天前）、r2 只估價完工（2 天前）、r3 完工 15 天前（過期）、r4 施工中
--   x1 被收 $300（10/20，正當 $220，甲）、x2 免費取消（甲）、x3 被收 $300 可疑 $0（甲）
--   x4 被收 $300 案主失聯 $220（10/31 23:30，台北仍是 10 月，乙）、x5 被收 $300 未標記（10 月）
--   x6 被收 $300 正當 $220（11/01 00:10 台北，算 11 月，甲）
insert into orders ( id, customer_id, category, district, address, lat, lng, slot_start, slot_end,
                     status, assigned_master_id, payment_status, accepted_at, started_at, completed_at, estimate_only,
                     cancelled_at, cancel_fee, cancelled_by, cancel_type, cancel_comp_due ) values
  ( '00000000-0000-0000-0000-0000000016e1', :c1, 'toilet', '西屯區', 'r1', 24.17, 120.64,
    '2026-11-04 09:00+08', '2026-11-04 12:00+08', 'completed', :m1, 'settled', now() - interval '3 days',
    now() - interval '1 day 1 hour', now() - interval '1 day', false, null, null, null, null, null ),
  ( '00000000-0000-0000-0000-0000000016e2', :c1, 'toilet', '西屯區', 'r2', 24.17, 120.64,
    '2026-11-04 09:00+08', '2026-11-04 12:00+08', 'completed', :m1, 'settled', now() - interval '3 days',
    now() - interval '2 days 1 hour', now() - interval '2 days', true, null, null, null, null, null ),
  ( '00000000-0000-0000-0000-0000000016e3', :c1, 'toilet', '西屯區', 'r3', 24.17, 120.64,
    '2026-11-04 09:00+08', '2026-11-04 12:00+08', 'completed', :m1, 'settled', now() - interval '20 days',
    now() - interval '15 days 1 hour', now() - interval '15 days', false, null, null, null, null, null ),
  ( '00000000-0000-0000-0000-0000000016e4', :c1, 'toilet', '西屯區', 'r4', 24.17, 120.64,
    '2026-11-04 09:00+08', '2026-11-04 12:00+08', 'in_progress', :m1, 'authorized', now() - interval '3 days',
    now() - interval '1 hour', null, false, null, null, null, null, null ),
  ( '00000000-0000-0000-0000-0000000016e5', :c1, 'toilet', '西屯區', 'r5', 24.17, 120.64,
    '2026-11-04 09:00+08', '2026-11-04 12:00+08', 'completed', :m1, 'settled', now() - interval '3 days',
    now() - interval '1 day 1 hour', now() - interval '1 day', false, null, null, null, null, null ),
  ( '00000000-0000-0000-0000-0000000016f1', :c1, 'faucet', '西屯區', 'x1', 24.17, 120.64,
    '2026-10-21 09:00+08', '2026-10-21 12:00+08', 'cancelled', :m1, 'captured', '2026-10-18 10:00+08',
    null, null, false, '2026-10-20 22:00+08', 300, 'customer', 'legit', 220 ),
  ( '00000000-0000-0000-0000-0000000016f2', :c1, 'faucet', '西屯區', 'x2', 24.17, 120.64,
    '2026-10-21 09:00+08', '2026-10-21 12:00+08', 'cancelled', :m1, 'unauthorized', '2026-10-18 10:00+08',
    null, null, false, '2026-10-19 10:00+08', 0, 'customer', 'legit', 0 ),
  ( '00000000-0000-0000-0000-0000000016f3', :c2, 'faucet', '西屯區', 'x3', 24.17, 120.64,
    '2026-10-22 09:00+08', '2026-10-22 12:00+08', 'cancelled', :m1, 'captured', '2026-10-18 10:00+08',
    null, null, false, '2026-10-21 22:00+08', 300, 'customer', 'suspicious', 0 ),
  ( '00000000-0000-0000-0000-0000000016f4', :c2, 'faucet', '西屯區', 'x4', 24.17, 120.64,
    '2026-11-01 09:00+08', '2026-11-01 12:00+08', 'cancelled', :m2, 'captured', '2026-10-28 10:00+08',
    null, null, false, '2026-10-31 23:30+08', 300, 'customer', 'customer_unreachable', 220 ),
  ( '00000000-0000-0000-0000-0000000016f5', :c2, 'faucet', '西屯區', 'x5', 24.17, 120.64,
    '2026-10-23 09:00+08', '2026-10-23 12:00+08', 'cancelled', :m2, 'captured', '2026-10-18 10:00+08',
    null, null, false, '2026-10-22 22:00+08', 300, 'customer', null, null ),
  ( '00000000-0000-0000-0000-0000000016f6', :c2, 'faucet', '西屯區', 'x6', 24.17, 120.64,
    '2026-11-02 09:00+08', '2026-11-02 12:00+08', 'cancelled', :m1, 'captured', '2026-10-28 10:00+08',
    null, null, false, '2026-11-01 00:10+08', 300, 'customer', 'legit', 220 );

-- =====================================================================
\echo '--- 評價：標籤'
-- =====================================================================
select pg_temp.check( '施工標籤（11/1 定案）', array_to_string( review_tags( false ), ',' ),
  '準時抵達,細心,好溝通,衣著整潔,優良服務,遲到,不溝通,有異味,粗心隨便,態度惡劣' );
select pg_temp.check( '只估價標籤：換掉跟施工有關的', array_to_string( review_tags( true ), ',' ),
  '準時抵達,說明清楚,報價透明,好溝通,衣著整潔,遲到,說明不清楚,報價不清楚,不溝通,態度惡劣' );

-- =====================================================================
\echo '--- 評價：送出'
-- =====================================================================
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
select pg_temp.check( '頁面狀態：可以評價、帶施工標籤',
  ( select ( s ->> 'review' ) || ' ' || ( s -> 'tags' ->> 1 )
    from order_feedback_state( '00000000-0000-0000-0000-0000000016e1' ) s ), 'open 細心' );
select pg_temp.check( '只估價的單帶估價標籤',
  order_feedback_state( '00000000-0000-0000-0000-0000000016e2' ) -> 'tags' ->> 1, '說明清楚' );
select pg_temp.check( '施工中不能評價',
  review_submit( '00000000-0000-0000-0000-0000000016e4', 5 ) ->> 'outcome', 'not_completed' );
select pg_temp.check( '完工 15 天前 → 已過期',
  review_submit( '00000000-0000-0000-0000-0000000016e3', 5 ) ->> 'outcome', 'expired' );
select pg_temp.check( '過期的單頁面顯示 expired',
  order_feedback_state( '00000000-0000-0000-0000-0000000016e3' ) ->> 'review', 'expired' );
commit;

do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
  perform review_submit( '00000000-0000-0000-0000-0000000016e1', 0 );
  raise exception '✗ 0 星竟然可以送出';
exception when check_violation then raise notice '✓ 星數必填（0 星被拒絕）';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
  perform review_submit( '00000000-0000-0000-0000-0000000016e2', 4, '{有異味}' );
  raise exception '✗ 只估價的單竟然可以用施工標籤';
exception when check_violation then raise notice '✓ 只估價的單不能用施工標籤';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
  perform review_submit( '00000000-0000-0000-0000-0000000016e1', 5, '{遲到}' );
  raise exception '✗ 5 星竟然可以選壞的標籤';
exception when check_violation then raise notice '✓ 5 星只能選好的標籤';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
  perform review_submit( '00000000-0000-0000-0000-0000000016e1', 4, '{細心}' );
  raise exception '✗ 4 星竟然可以選好的標籤';
exception when check_violation then raise notice '✓ 1～4 星只能選壞的標籤（4 星選細心被拒絕）';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
  perform review_submit( '00000000-0000-0000-0000-0000000016e1', 4, '{}', repeat( '字', 201 ));
  raise exception '✗ 201 字竟然可以送出';
exception when check_violation then raise notice '✓ 文字最多 200 字';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
  perform review_submit( '00000000-0000-0000-0000-0000000016e1', 4, '{}', null,
    array[ '00000000-0000-0000-0000-0000000016c1/a.jpg', '00000000-0000-0000-0000-0000000016c1/b.jpg',
           '00000000-0000-0000-0000-0000000016c1/c.jpg', '00000000-0000-0000-0000-0000000016c1/d.jpg' ]);
  raise exception '✗ 4 張照片竟然可以送出';
exception when check_violation then raise notice '✓ 照片最多 3 張';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
  perform review_submit( '00000000-0000-0000-0000-0000000016e1', 4, '{}', null,
    array[ '00000000-0000-0000-0000-0000000016c2/a.jpg' ]);
  raise exception '✗ 竟然可以引用別人的照片';
exception when check_violation then raise notice '✓ 只能附自己上傳的照片';
end $$;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c2';
select pg_temp.check( '別的案主不能評價這張單',
  review_submit( '00000000-0000-0000-0000-0000000016e1', 1 ) ->> 'outcome', 'not_allowed' );
commit;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
select pg_temp.check( '送出：4 星、重複標籤合併、空白文字存 null',
  review_submit( '00000000-0000-0000-0000-0000000016e1', 4, '{遲到,不溝通,遲到}', '   ',
    array[ '00000000-0000-0000-0000-0000000016c1/r1.jpg' ], '師傅很好但收費偏高' ) ->> 'outcome', 'submitted' );
select pg_temp.check( '5 星選好的標籤可以送出',
  review_submit( '00000000-0000-0000-0000-0000000016e5', 5, '{準時抵達,細心}' ) ->> 'outcome', 'submitted' );
select pg_temp.check( '只估價的單用估價標籤送出（標籤可不選）',
  review_submit( '00000000-0000-0000-0000-0000000016e2', 3, '{報價不清楚}' ) ->> 'outcome', 'submitted' );
select pg_temp.check( '送出後不能修改（再送一次 → already）',
  review_submit( '00000000-0000-0000-0000-0000000016e1', 1 ) ->> 'outcome', 'already' );
select pg_temp.check( '頁面狀態：done、看得到自己的評價',
  ( select ( s ->> 'review' ) || ' ' || ( s -> 'my_review' ->> 'stars' )
    from order_feedback_state( '00000000-0000-0000-0000-0000000016e1' ) s ), 'done 4' );
select pg_temp.check( '案主看得到自己的評價', ( select count(*) from reviews )::text, '3' );
commit;

select pg_temp.check( '存下來的評價：被評的是師傅、標籤去重、文字 null、照片、私下回饋',
  ( select ( reviewee_id = '00000000-0000-0000-0000-0000000016b1' ) || ' ' || array_to_string( tags, ',' ) || ' '
           || coalesce( text, 'null' ) || ' ' || cardinality( photo_paths ) || ' ' || private_feedback
    from reviews where order_id = '00000000-0000-0000-0000-0000000016e1' ),
  'true 遲到,不溝通 null 1 師傅很好但收費偏高' );
select pg_temp.check( '完工到留評價的時間約 1 天（1440 分鐘左右）',
  ( select minutes_to_review between 1430 and 1450 from review_stats
    where order_id = '00000000-0000-0000-0000-0000000016e1' )::text, 'true' );
select pg_temp.check( '只估價的評價有標記', ( select estimate_only from reviews
  where order_id = '00000000-0000-0000-0000-0000000016e2' )::text, 'true' );

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b1';
select pg_temp.check( '師傅看不到自己被評的星數（封測不顯示）', ( select count(*) from reviews )::text, '0' );
select pg_temp.check( '師傅的預約內容頁沒有評價入口（師傅評案主屬 Patch 2）',
  coalesce( order_feedback_state( '00000000-0000-0000-0000-0000000016e1' ) ->> 'review', 'null' ), 'null' );
commit;

-- =====================================================================
\echo '--- 回報問題：誰可以回報、到什麼時候'
-- =====================================================================
select pg_temp.check( '案主：完工的單 14 天內可以回報、用完工的分類',
  ( select ( w ->> 'role' ) || ' ' || ( w ->> 'kind' ) from dispute_window(
      '00000000-0000-0000-0000-0000000016e1', :c1 ) w ), 'customer completed' );
select pg_temp.check( '案主：完工 15 天前 → 不能回報',
  coalesce( dispute_window( '00000000-0000-0000-0000-0000000016e3', :c1 )::text, 'null' ), 'null' );
select pg_temp.check( '案主：完工剛好滿 14 天的那一刻 → 不能回報',
  coalesce( dispute_window( '00000000-0000-0000-0000-0000000016e1', :c1,
    ( select completed_at + interval '14 days' from orders where id = '00000000-0000-0000-0000-0000000016e1' ))::text,
    'null' ), 'null' );
select pg_temp.check( '案主：施工中不能回報',
  coalesce( dispute_window( '00000000-0000-0000-0000-0000000016e4', :c1 )::text, 'null' ), 'null' );
select pg_temp.check( '案主：被收 $300 的取消單，從取消時間起算 14 天',
  ( select ( w ->> 'kind' ) || ' ' || (( w ->> 'until' )::timestamptz = '2026-11-03 22:00+08' )
    from dispute_window( '00000000-0000-0000-0000-0000000016f1', :c1, '2026-10-25 10:00+08' ) w ), 'cancelled true' );
select pg_temp.check( '案主：免費取消的單不能回報',
  coalesce( dispute_window( '00000000-0000-0000-0000-0000000016f2', :c1, '2026-10-20 10:00+08' )::text, 'null' ),
  'null' );
select pg_temp.check( '師傅：自己完工的單可以回報',
  dispute_window( '00000000-0000-0000-0000-0000000016e1', :m1 ) ->> 'role', 'master' );
select pg_temp.check( '師傅：接過後被取消的單也可以回報（含免費取消）',
  dispute_window( '00000000-0000-0000-0000-0000000016f2', :m1, '2026-10-20 10:00+08' ) ->> 'kind', 'cancelled' );
select pg_temp.check( '別的師傅不能回報',
  coalesce( dispute_window( '00000000-0000-0000-0000-0000000016e1', :m2 )::text, 'null' ), 'null' );
select pg_temp.check( '取消的單，案主只能選 5 種',
  ( select string_agg( code, ',' ) from dispute_types( 'customer', 'cancelled' )),
  'no_show,fee_300,bypass,harassment,other' );
select pg_temp.check( '完工的單，案主有 8 種', ( select count(*) from dispute_types( 'customer', 'completed' ))::text, '8' );
select pg_temp.check( '師傅有 6 種', ( select count(*) from dispute_types( 'master', 'completed' ))::text, '6' );

-- =====================================================================
\echo '--- 回報問題：送出'
-- =====================================================================
select pg_temp.check( '案主回報：建立、回傳分類文字、管理者在推播名單',
  ( select ( r ->> 'outcome' ) || ' ' || ( r ->> 'role' ) || ' ' || ( r ->> 'type_label' ) || ' '
           || ( r -> 'admin_line_user_ids' ? 'U16a1' )
    from dispute_create( '00000000-0000-0000-0000-0000000016e1', :c1, 'quality', '  隔天又開始漏水  ',
      array[ '00000000-0000-0000-0000-0000000016c1/r1.jpg', '00000000-0000-0000-0000-0000000016c1/d1.jpg' ]) r ),
  'created customer 問題復發或施工品質不好 true' );
select pg_temp.check( '同一張單可以再回報一次',
  dispute_create( '00000000-0000-0000-0000-0000000016e1', :c1, 'other', '補充' ) ->> 'outcome', 'created' );
select pg_temp.check( '存下來：文字去空白、照片 2 張、48 小時回應期限、狀態 open',
  ( select description || ' ' || cardinality( media_paths ) || ' ' || ( response_due_at - created_at ) || ' ' || status
    from disputes where type = 'quality' ), '隔天又開始漏水 2 2 days open' );
select pg_temp.check( '取消單的案主對 $300 有異議',
  dispute_create( '00000000-0000-0000-0000-0000000016f1', :c1, 'fee_300', '師傅遲到兩小時我才取消',
    '{}', '2026-10-25 10:00+08' ) ->> 'outcome', 'created' );
select pg_temp.check( '師傅回報案主拒付',
  dispute_create( '00000000-0000-0000-0000-0000000016e1', :m1, 'unpaid', '只付一半' ) ->> 'role', 'master' );
select pg_temp.check( '過期不能回報',
  dispute_create( '00000000-0000-0000-0000-0000000016e3', :c1, 'quality', '又漏了' ) ->> 'outcome', 'not_allowed' );

do $$ begin
  perform dispute_create( '00000000-0000-0000-0000-0000000016f1', '00000000-0000-0000-0000-0000000016c1',
    'quality', '取消的單不能選施工品質', '{}', '2026-10-25 10:00+08' );
  raise exception '✗ 取消的單竟然可以選施工品質';
exception when check_violation then raise notice '✓ 取消的單不能選施工品質';
end $$;
do $$ begin
  perform dispute_create( '00000000-0000-0000-0000-0000000016e1', '00000000-0000-0000-0000-0000000016c1',
    'quality', '   ' );
  raise exception '✗ 空白說明竟然可以送出';
exception when check_violation then raise notice '✓ 說明必填';
end $$;
do $$ begin
  perform dispute_create( '00000000-0000-0000-0000-0000000016e1', '00000000-0000-0000-0000-0000000016c1',
    'quality', repeat( '字', 501 ));
  raise exception '✗ 501 字竟然可以送出';
exception when check_violation then raise notice '✓ 說明最多 500 字';
end $$;
do $$ begin
  perform dispute_create( '00000000-0000-0000-0000-0000000016e1', '00000000-0000-0000-0000-0000000016c1',
    'quality', '7 張', array( select '00000000-0000-0000-0000-0000000016c1/' || g || '.jpg'
                              from generate_series( 1, 7 ) g ));
  raise exception '✗ 7 張照片竟然可以送出';
exception when check_violation then raise notice '✓ 照片最多 6 張';
end $$;
do $$ begin
  perform dispute_create( '00000000-0000-0000-0000-0000000016e1', '00000000-0000-0000-0000-0000000016b1',
    'unpaid', '附案主的照片', array[ '00000000-0000-0000-0000-0000000016c1/r1.jpg' ]);
  raise exception '✗ 師傅竟然可以附案主的照片';
exception when check_violation then raise notice '✓ 只能附自己上傳的照片';
end $$;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b1';
select pg_temp.check( '師傅只看得到自己的回報（看不到案主回報他）',
  ( select string_agg( type, ',' ) from disputes ), 'unpaid' );
commit;
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
select pg_temp.check( '頁面狀態：案主看得到自己回報過 2 次（這張單）',
  jsonb_array_length( order_feedback_state( '00000000-0000-0000-0000-0000000016e1' ) -> 'my_disputes' )::text, '2' );
commit;
select pg_temp.check( '管理者檢視 dispute_list 有中文分類', ( select type_label from dispute_list
  where description = '只付一半' ), '案主拒付或少付施工費' );

-- =====================================================================
\echo '--- 取消補償：月彙總'
-- =====================================================================
select pg_temp.check( '月份依台北時間：10/31 23:30 算 10 月、11/01 00:10 算 11 月',
  ( select string_agg( right( order_id::text, 2 ) || '=' || to_char( month, 'MM' ), ',' order by order_id )
    from comp_orders ), 'f1=10,f4=10,f6=11' );
select pg_temp.check( '10 月補償的匯款日是 11/15', comp_payout_date( '2026-10-01' )::text, '2026-11-15' );
select pg_temp.check( '12 月補償的匯款日是隔年 1/15', comp_payout_date( '2026-12-01' )::text, '2027-01-15' );

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016a1';
select pg_temp.check( '後台 10 月：總額 440、待標記 1、甲 220、乙 220',
  ( select ( m ->> 'total' ) || ' ' || ( m ->> 'unmarked' ) || ' ' || ( m ->> 'payout_date' ) || ' '
           || ( select string_agg(( x ->> 'name' ) || ( x ->> 'amount' ), ',' order by x ->> 'amount', x ->> 'master_id' ) from jsonb_array_elements( m -> 'masters' ) x )
    from admin_comp_month( '2026-10-15' ) m ), '440 1 2026-11-15 甲師傅220,乙師傅220' );
select pg_temp.check( '有未結的 $300 異議 → 標旗標',
  ( select string_agg( right( o ->> 'order_id', 2 ) || '=' || ( o ->> 'fee_disputed' ), ',' order by o ->> 'order_id' )
    from jsonb_array_elements( admin_comp_month( '2026-10-01' ) -> 'masters' ) x,
         jsonb_array_elements( x -> 'orders' ) o ), 'f1=true,f4=false' );
select pg_temp.check( '標記甲 10 月已匯款，記下金額 220',
  admin_comp_mark_paid( '00000000-0000-0000-0000-0000000016b1', '2026-10-01', true ) ->> 'amount', '220' );
select pg_temp.check( '沒有補償的月份不能標已匯款',
  admin_comp_mark_paid( '00000000-0000-0000-0000-0000000016b1', '2026-09-01', true ) ->> 'outcome', 'nothing' );
select pg_temp.check( '後台看得到已匯款',
  ( select x ->> 'paid_amount' from jsonb_array_elements( admin_comp_month( '2026-10-01' ) -> 'masters' ) x
    where x ->> 'name' = '甲師傅' ), '220' );
select pg_temp.check( '取消已匯款標記',
  admin_comp_mark_paid( '00000000-0000-0000-0000-0000000016b1', '2026-10-01', false ) ->> 'outcome', 'unpaid' );
select pg_temp.check( '再標一次已匯款',
  admin_comp_mark_paid( '00000000-0000-0000-0000-0000000016b1', '2026-10-01', true ) ->> 'outcome', 'paid' );
select pg_temp.check( '後台設定值：預設補償 220、15 日匯款',
  admin_comp_settings()::text, '{"comp_payout_day": 15, "cancel_comp_default": 220}' );
commit;

do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b1';
  perform admin_comp_month( '2026-10-01' );
  raise exception '✗ 師傅竟然可以看全部補償';
exception when insufficient_privilege then raise notice '✓ 只有管理者可以看月彙總';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b1';
  perform admin_comp_mark_paid( '00000000-0000-0000-0000-0000000016b1', '2026-10-01', true );
  raise exception '✗ 師傅竟然可以標記已匯款';
exception when insufficient_privilege then raise notice '✓ 只有管理者可以標記已匯款';
end $$;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b1';
select pg_temp.check( '師傅頁面：回傳上個月、這個月與匯款日，還沒填轉帳資料',
  ( select ( s ? 'last_amount' ) || ' ' || ( s ? 'this_amount' ) || ' ' || ( s ->> 'has_account' )
           || ' ' || ( extract( day from ( s ->> 'this_payout_date' )::date ))
    from my_comp_summary() s ), 'true true false 15' );
select pg_temp.check( '師傅看得到自己的已匯款紀錄', ( select count(*) from comp_payouts )::text, '1' );
commit;

-- =====================================================================
\echo '--- 師傅轉帳資料'
-- =====================================================================
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b1';
insert into master_payout_accounts ( master_id, bank_code, account_no, account_name )
values ( '00000000-0000-0000-0000-0000000016b1', '812', '12345678901234', '甲師傅' );
select pg_temp.check( '師傅填好轉帳資料', ( my_comp_summary() ->> 'has_account' ), 'true' );
update master_payout_accounts set account_no = '99999999990000';
select pg_temp.check( '師傅可以改自己的轉帳資料',
  ( select account_no from master_payout_accounts ), '99999999990000' );
commit;

do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b2';
  insert into master_payout_accounts ( master_id, bank_code, account_no, account_name )
  values ( '00000000-0000-0000-0000-0000000016b2', '81', '12345678901234', '乙' );
  raise exception '✗ 銀行代碼 2 碼竟然可以存';
exception when check_violation then raise notice '✓ 銀行代碼要 3 碼數字';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b2';
  insert into master_payout_accounts ( master_id, bank_code, account_no, account_name )
  values ( '00000000-0000-0000-0000-0000000016b2', '812', '123456789', '乙' );
  raise exception '✗ 帳號 9 碼竟然可以存';
exception when check_violation then raise notice '✓ 帳號要 10～16 碼數字';
end $$;
do $$ begin
  set local role authenticated;
  set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b2';
  insert into master_payout_accounts ( master_id, bank_code, account_no, account_name )
  values ( '00000000-0000-0000-0000-0000000016b1', '812', '12345678901234', '冒名' );
  raise exception '✗ 竟然可以替別人填轉帳資料';
exception when insufficient_privilege then raise notice '✓ 不能替別人填轉帳資料';
end $$;

begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016b2';
select pg_temp.check( '別的師傅看不到帳號', ( select count(*) from master_payout_accounts )::text, '0' );
commit;
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016c1';
select pg_temp.check( '案主看不到帳號', ( select count(*) from master_payout_accounts )::text, '0' );
commit;
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000016a1';
select pg_temp.check( '管理者看得到帳號（月彙總帶出轉帳資料）',
  ( select x ->> 'account_no' from jsonb_array_elements( admin_comp_month( '2026-10-01' ) -> 'masters' ) x
    where x ->> 'name' = '甲師傅' ), '99999999990000' );
commit;

-- =====================================================================
\echo '--- 權限'
-- =====================================================================
select pg_temp.check( '前端不能直接新增評價（只能透過 review_submit）',
  has_table_privilege( 'authenticated', 'public.reviews', 'insert' )::text, 'false' );
select pg_temp.check( '前端不能直接新增或修改回報',
  ( has_table_privilege( 'authenticated', 'public.disputes', 'insert' )
    or has_table_privilege( 'authenticated', 'public.disputes', 'update' ))::text, 'false' );
select pg_temp.check( '前端不能直接寫已匯款紀錄',
  has_table_privilege( 'authenticated', 'public.comp_payouts', 'insert' )::text, 'false' );
select pg_temp.check( '前端不能呼叫 dispute_create（要經 dispatch 推播管理者）',
  has_function_privilege( 'authenticated', 'public.dispute_create(uuid,uuid,text,text,text[],timestamptz)',
    'execute' )::text, 'false' );
select pg_temp.check( 'dispatch（service_role）可以呼叫 dispute_create',
  has_function_privilege( 'service_role', 'public.dispute_create(uuid,uuid,text,text,text[],timestamptz)',
    'execute' )::text, 'true' );
select pg_temp.check( '前端看不到 review_stats、dispute_list、comp_orders 檢視',
  ( has_table_privilege( 'authenticated', 'public.review_stats', 'select' )
    or has_table_privilege( 'authenticated', 'public.dispute_list', 'select' )
    or has_table_privilege( 'authenticated', 'public.comp_orders', 'select' ))::text, 'false' );

\echo '=== 016 評價、回報問題、取消補償：全部通過 ==='
