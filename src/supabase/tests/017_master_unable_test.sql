-- 017：本人／RLS、原授權保留、重新授權、期限與跨日、排程、重送與重複部署。
-- 僅在本機測試庫執行；整份 rollback，不留下測試替身或資料。
\set ON_ERROR_STOP 1
\pset pager off
begin;
set local timezone = 'UTC';
set local client_min_messages = notice;
alter table orders disable trigger trg_orders_validate_booking;

create function pg_temp.check( label text, got text, want text ) returns void language plpgsql as $$
begin
  if got is distinct from want then
    raise exception E'✗ %\n  預期：%\n  實際：%', label, want, got;
  end if;
  raise notice '✓ %', label;
end $$;
create function pg_temp.reject( label text, command text, expected text default '23514' )
returns void language plpgsql as $$
declare
  caught text;
begin
  begin
    execute command;
  exception when others then
    caught := sqlstate;
  end;
  perform pg_temp.check( label, caught, expected );
end $$;
create function pg_temp.ts( days int, t time default '09:00' ) returns timestamptz
language sql stable security definer set search_path = public as $$
  select taipei_ts(( statement_timestamp() at time zone 'Asia/Taipei' )::date + days, t );
$$;

insert into auth.users ( id ) values
  ( '00000000-0000-0000-0000-0000000017c1' ), ( '00000000-0000-0000-0000-0000000017c2' ),
  ( '00000000-0000-0000-0000-0000000017b1' ), ( '00000000-0000-0000-0000-0000000017b2' ),
  ( '00000000-0000-0000-0000-0000000017ad' );
insert into users ( id, line_user_id, role, name ) values
  ( '00000000-0000-0000-0000-0000000017c1', 'U17c1', 'customer', '案主17' ),
  ( '00000000-0000-0000-0000-0000000017c2', 'U17c2', 'customer', '其他案主17' ),
  ( '00000000-0000-0000-0000-0000000017b1', 'U17b1', 'master', '原師傅17' ),
  ( '00000000-0000-0000-0000-0000000017b2', 'U17b2', 'master', '新師傅17' ),
  ( '00000000-0000-0000-0000-0000000017ad', 'U17ad', 'admin', '管理者17' );
insert into master_profiles ( user_id, skills, service_districts, start_lat, start_lng, business_address ) values
  ( '00000000-0000-0000-0000-0000000017b1', '{drain}', '{西屯區}', 24.17, 120.64, '地址' ),
  ( '00000000-0000-0000-0000-0000000017b2', '{drain}', '{西屯區}', 24.17, 120.64, '地址' );
insert into master_weekly_slots ( master_id, weekday, slot_code )
  select u.id, d, s.code from users u cross join generate_series( 0, 6 ) d cross join time_slots s
  where u.id in ( '00000000-0000-0000-0000-0000000017b1', '00000000-0000-0000-0000-0000000017b2' );
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000017c1';
create temp table t17 ( k text primary key, id uuid );
grant select on t17 to authenticated;
create function pg_temp.make( label text, days int default 5 ) returns uuid language plpgsql as $$
declare
  v_id uuid;
begin
  insert into orders ( customer_id, category, district, address, lat, lng, slot_start, slot_end,
    status, assigned_master_id, payment_status, payment_ref, accepted_at ) values (
    '00000000-0000-0000-0000-0000000017c1', 'drain', '西屯區', label, 24.17, 120.64,
    pg_temp.ts( days ), pg_temp.ts( days, '12:00' ), 'accepted',
    '00000000-0000-0000-0000-0000000017b1', 'authorized', 'mock_old_' || label, pg_temp.ts( -1 )
  ) returning id into v_id;
  insert into payment_events ( order_id, action, amount, ref, is_mock, created_at )
    values ( v_id, 'authorize', 300, 'mock_old_' || label, true, pg_temp.ts( -4 ));
  insert into t17 values ( label, v_id );
  return v_id;
end $$;
create function pg_temp.id( label text ) returns uuid language sql stable as $$
  select id from t17 where k = label;
$$;
create function pg_temp.trigger_unable( label text ) returns jsonb language sql as $$
  select master_unable( pg_temp.id( label ), '00000000-0000-0000-0000-0000000017b1', '車壞了', pg_temp.ts( 0 ));
$$;

\echo '--- 觸發與免費撤單'
select pg_temp.make( 'withdraw' );
create temp table notice17 as select pg_temp.trigger_unable( 'withdraw' ) as info;
select pg_temp.check( '觸發回傳案主、期限、時段、管理者名單',
  ( select ( info ->> 'outcome' = 'recorded' and info ->> 'customer_line_user_id' = 'U17c1'
    and ( info ->> 'deadline' )::timestamptz = pg_temp.ts( 5 ) and info ->> 'deadline_passed' = 'false'
    and ( info ->> 'slot_end' )::timestamptz = pg_temp.ts( 5, '12:00' )
    and info -> 'admin_line_user_ids' ? 'U17ad' )::text from notice17 ), 'true' );
select pg_temp.check( '師傅重送回傳 already', pg_temp.trigger_unable( 'withdraw' ) ->> 'outcome', 'already' );
select pg_temp.check( '不重寫事件、原因或期限',
  ( select count(*) || '/' || min( reason ) from master_unable_events
    where order_id = pg_temp.id( 'withdraw' )), '1/車壞了' );
select pg_temp.check( '別的師傅不能回報', master_unable( pg_temp.id( 'withdraw' ),
  '00000000-0000-0000-0000-0000000017b2', '錯誤師傅' ) ->> 'outcome', 'not_allowed' );
select pg_temp.check( '撤單不收費', unable_withdraw( pg_temp.id( 'withdraw' )) ->> 'choice', 'withdraw' );
select pg_temp.check( 'cancelled／voided／歸屬／類型／費用與補償 0',
  ( select status || '/' || payment_status || '/' || cancelled_by || '/' || cancel_type || '/'
    || cancel_fee || '/' || cancel_comp_due from orders where id = pg_temp.id( 'withdraw' )),
  'cancelled/voided/master_unable/master_cancelled/0/0' );
select pg_temp.check( '撤單保留原師傅且清掉等待指標',
  ( select ( assigned_master_id = '00000000-0000-0000-0000-0000000017b1'
    and unable_pending_event_id is null )::text from orders where id = pg_temp.id( 'withdraw' )), 'true' );
select unable_withdraw( pg_temp.id( 'withdraw' ));
select pg_temp.check( '撤單重送、改點繼續媒合都回傳既有結果', unable_rematch(
  pg_temp.id( 'withdraw' ), pg_temp.ts( 2 ), pg_temp.ts( 2, '12:00' ), pg_temp.ts( 9 )) ->> 'choice', 'withdraw' );
select pg_temp.check( '只解除一次、沒有 capture',
  ( select string_agg( action::text, ',' order by id ) from payment_events where order_id = pg_temp.id( 'withdraw' )),
  'authorize,void' );

\echo '--- 選項不動原授權；後天起、預授權七天、可派師傅'
select pg_temp.make( 'rematch' );
select pg_temp.trigger_unable( 'rematch' );
create temp table opts17 as select unable_rematch_options( pg_temp.id( 'rematch' ), pg_temp.ts( 0 )) as info;
select pg_temp.check( '時段為台北後天起到第七天（與舊授權日期無關）',
  ( select min(( x ->> 'slot_start' )::timestamptz ) = pg_temp.ts( 2 )
    and max(( x ->> 'slot_end' )::timestamptz ) = pg_temp.ts( 7, '21:00' )
    from opts17, jsonb_array_elements( info -> 'options' ) x )::text, 'true' );
select pg_temp.check( '進頁／重查仍只有舊授權與原時段',
  ( select payment_ref || '/' || payment_status || '/' || ( slot_start = pg_temp.ts( 5 ))
    || '/' || ( select count(*) from payment_events where order_id = o.id )
    from orders o where id = pg_temp.id( 'rematch' )), 'mock_old_rematch/authorized/true/1' );
update master_profiles set is_accepting = false where user_id = '00000000-0000-0000-0000-0000000017b2';
select pg_temp.check( '只有原師傅可接也不列時段（原師傅沒有 offer 紀錄）',
  jsonb_array_length( unable_rematch_options( pg_temp.id( 'rematch' ), pg_temp.ts( 0 )) -> 'options' )::text, '0' );
select pg_temp.reject( '送出時再驗證師傅可派性', format(
  'select unable_rematch(%L,%L,%L,%L)', pg_temp.id( 'rematch' ), pg_temp.ts( 2 ), pg_temp.ts( 2, '12:00' ),
  pg_temp.ts( 0 )));
update master_profiles set is_accepting = true where user_id = '00000000-0000-0000-0000-0000000017b2';
select pg_temp.reject( '當天不可選', format( 'select unable_rematch(%L,%L,%L,%L)',
  pg_temp.id( 'rematch' ), pg_temp.ts( 0 ), pg_temp.ts( 0, '12:00' ), pg_temp.ts( 0 )));
select pg_temp.reject( '隔天不可選', format( 'select unable_rematch(%L,%L,%L,%L)',
  pg_temp.id( 'rematch' ), pg_temp.ts( 1 ), pg_temp.ts( 1, '12:00' ), pg_temp.ts( 0 )));
select pg_temp.reject( '超過新授權第七天不可選', format( 'select unable_rematch(%L,%L,%L,%L)',
  pg_temp.id( 'rematch' ), pg_temp.ts( 8 ), pg_temp.ts( 8, '12:00' ), pg_temp.ts( 0 )));
select pg_temp.reject( '不完整時段不可選', format( 'select unable_rematch(%L,%L,%L,%L)',
  pg_temp.id( 'rematch' ), pg_temp.ts( 2 ), pg_temp.ts( 2, '11:00' ), pg_temp.ts( 0 )));
select pg_temp.check( '23:59 進頁仍可選當時的後天',
  ( select exists ( select 1 from jsonb_array_elements( unable_rematch_options(
    pg_temp.id( 'rematch' ), pg_temp.ts( 0, '23:59' )) -> 'options' ) x
    where ( x ->> 'slot_start' )::timestamptz = pg_temp.ts( 2 )))::text, 'true' );
select pg_temp.reject( '跨日 00:00 送出原後天已變成隔天，擋下', format( 'select unable_rematch(%L,%L,%L,%L)',
  pg_temp.id( 'rematch' ), pg_temp.ts( 2 ), pg_temp.ts( 2, '12:00' ), pg_temp.ts( 1, '00:00' )));
select pg_temp.check( '拒絕無效時段後仍未動金流',
  ( select count(*) from payment_events where order_id = pg_temp.id( 'rematch' ))::text, '1' );
select pg_temp.check( '後天可送出', unable_rematch( pg_temp.id( 'rematch' ), pg_temp.ts( 2 ),
  pg_temp.ts( 2, '12:00' ), pg_temp.ts( 0 )) ->> 'choice', 'rematch' );
select pg_temp.check( '送出後 void 舊授權，再 authorize $300',
  ( select string_agg( action || ':' || amount, ',' order by id ) from payment_events
    where order_id = pg_temp.id( 'rematch' )), 'authorize:300,void:0,authorize:300' );
select pg_temp.check( '新授權 ref 不同，舊授權 void ref 正確',
  ( select ( payment_ref <> 'mock_old_rematch' and payment_status = 'authorized' and exists (
    select 1 from payment_events where order_id = o.id and action = 'void' and ref = 'mock_old_rematch'
  ))::text from orders o where id = pg_temp.id( 'rematch' )), 'true' );
select pg_temp.check( '待派單、原師傅與無法前往欄位已清，優先處理',
  ( select ( status = 'pending_dispatch' and assigned_master_id is null and master_cancelled_at is null
    and master_cancel_reason is null and unable_pending_event_id is null and priority_rematch_at is not null
    and route_failed_at is null and eta is null )::text from orders where id = pg_temp.id( 'rematch' )), 'true' );
select pg_temp.check( '原師傅補拒絕 order，改時段也不再派',
  ( select response || '/' || decline_scope from dispatch_offers where order_id = pg_temp.id( 'rematch' )),
  'declined/order' );
select pg_temp.check( '事件保留原期限與新時段',
  ( select ( choice = 'rematch' and deadline = pg_temp.ts( 5 ) and new_slot_start = pg_temp.ts( 2 )
    and new_slot_end = pg_temp.ts( 2, '12:00' ))::text from master_unable_events
    where order_id = pg_temp.id( 'rematch' )), 'true' );
select unable_rematch( pg_temp.id( 'rematch' ), pg_temp.ts( 3 ), pg_temp.ts( 3, '12:00' ), pg_temp.ts( 0 ));
select pg_temp.check( '送出重送不再授權、不覆蓋新時段',
  ( select ( slot_start = pg_temp.ts( 2 )) || '/' || ( select count(*) from payment_events where order_id = o.id )
    from orders o where id = pg_temp.id( 'rematch' )), 'true/3' );
select pg_temp.check( '派單候選不含原師傅',
  ( select string_agg( master_id::text, ',' ) from dispatch_candidates( pg_temp.id( 'rematch' ))),
  '00000000-0000-0000-0000-0000000017b2' );
select dispatch_next( pg_temp.id( 'rematch' ), pg_temp.ts( 0 ));
select pg_temp.check( '派出後優先標示仍在',
  ( select ( priority_rematch_at is not null )::text from orders where id = pg_temp.id( 'rematch' )), 'true' );
select pg_temp.check( '新師傅接單成功', offer_accept( pg_temp.id( 'rematch' ),
  '00000000-0000-0000-0000-0000000017b2', 45, null, pg_temp.ts( 0 ) + interval '1 minute' ) ->> 'outcome', 'accepted' );
select pg_temp.check( '接單後清除優先標示',
  ( select ( priority_rematch_at is null )::text from orders where id = pg_temp.id( 'rematch' )), 'true' );
select pg_temp.check( '改派後能進新師傅排程資料',
  jsonb_array_length( route_payload( '00000000-0000-0000-0000-0000000017b2',
    ( pg_temp.ts( 2 ) at time zone 'Asia/Taipei' )::date ) -> 'orders' )::text, '1' );
select pg_temp.check( '改派後前一晚 tick 也能找到新師傅的排程',
  ( select exists ( select 1 from route_targets( pg_temp.ts( 1, '21:00' ))
    where master_id = '00000000-0000-0000-0000-0000000017b2'
      and route_date = ( pg_temp.ts( 2 ) at time zone 'Asia/Taipei' )::date ))::text, 'true' );
select pg_temp.make( 'accepted-offer' );
select pg_temp.trigger_unable( 'accepted-offer' );
insert into dispatch_offers ( order_id, master_id, response, slot_start ) values (
  pg_temp.id( 'accepted-offer' ), '00000000-0000-0000-0000-0000000017b1', 'accepted', pg_temp.ts( 5 )
);
select unable_rematch( pg_temp.id( 'accepted-offer' ), pg_temp.ts( 4 ), pg_temp.ts( 4, '12:00' ), pg_temp.ts( 0 ));
select pg_temp.check( '已有 accepted offer 時原筆改成拒絕，不新增重複 offer',
  ( select count(*) || '/' || min( response::text ) || '/' || min( decline_scope ) from dispatch_offers
    where order_id = pg_temp.id( 'accepted-offer' )), '1/declined/order' );
select pg_temp.check( '新師傅再次無法前往會建立另一筆事件', master_unable( pg_temp.id( 'rematch' ),
  '00000000-0000-0000-0000-0000000017b2', '新師傅原因', pg_temp.ts( 0 )) ->> 'outcome', 'recorded' );
select pg_temp.check( '前次改派事件與新等待事件並存，期限各自保留',
  ( select string_agg( coalesce( choice, 'pending' ) || ':' ||
    ( deadline = case when choice = 'rematch' then pg_temp.ts( 5 ) else pg_temp.ts( 2 ) end ), ',' order by id )
    from master_unable_events where order_id = pg_temp.id( 'rematch' )), 'rematch:true,pending:true' );

\echo '--- 授權失敗視同撤單（替身只存在於本測試交易）'
select pg_temp.make( 'fail' );
select pg_temp.trigger_unable( 'fail' );
create function pg_temp.fail_authorize() returns trigger language plpgsql as $$
begin
  if new.order_id = pg_temp.id( 'fail' ) and new.action = 'authorize' then
    raise exception '模擬授權失敗';
  end if;
  return new;
end $$;
create trigger test17_fail before insert on payment_events for each row execute function pg_temp.fail_authorize();
select pg_temp.check( '重新授權失敗回傳 reauth_failed', unable_rematch( pg_temp.id( 'fail' ),
  pg_temp.ts( 3 ), pg_temp.ts( 3, '12:00' ), pg_temp.ts( 0 )) ->> 'choice', 'reauth_failed' );
drop trigger test17_fail on payment_events;
select pg_temp.check( '失敗仍撤單、解除舊授權、無費用與補償',
  ( select status || '/' || payment_status || '/' || cancelled_by || '/' || cancel_type || '/'
    || cancel_fee || '/' || cancel_comp_due || '/' || ( slot_start = pg_temp.ts( 5 ))
    from orders where id = pg_temp.id( 'fail' )), 'cancelled/voided/master_unable/master_cancelled/0/0/true' );
select pg_temp.check( '失敗授權沒有留下 payment_event，void 仍保留',
  ( select string_agg( action::text, ',' order by id ) from payment_events where order_id = pg_temp.id( 'fail' )),
  'authorize,void' );

\echo '--- 到期精確邊界、進頁放棄、時段開始後才按'
select pg_temp.make( 'expire' );
select pg_temp.trigger_unable( 'expire' );
select unable_rematch_options( pg_temp.id( 'expire' ), pg_temp.ts( 0 ));
select pg_temp.check( '開始前一微秒仍未到期',
  ( select count(*) from unable_expire( pg_temp.ts( 5 ) - interval '1 microsecond' )
    where order_id = pg_temp.id( 'expire' ))::text, '0' );
select pg_temp.reject( '期限當下不可送出', format( 'select unable_rematch(%L,%L,%L,%L)',
  pg_temp.id( 'expire' ), pg_temp.ts( 7 ), pg_temp.ts( 7, '12:00' ), pg_temp.ts( 5 )));
select pg_temp.check( '開始當下，進頁但未送出者撤單並回傳推播對象',
  ( select customer_line_user_id || '/' || ( info ->> 'choice' ) from unable_expire( pg_temp.ts( 5 ))
    where order_id = pg_temp.id( 'expire' )), 'U17c1/expired' );
select pg_temp.check( 'tick 重跑不重複回傳',
  ( select count(*) from unable_expire( pg_temp.ts( 5 )))::text, '0' );
select pg_temp.make( 'late', -1 );
select pg_temp.check( '時段開始後才按，回傳期限已過',
  pg_temp.trigger_unable( 'late' ) ->> 'deadline_passed', 'true' );
select pg_temp.reject( '已過期撤單入口被擋', format( 'select unable_withdraw(%L)', pg_temp.id( 'late' )));
select pg_temp.reject( '已過期選項入口被擋', format( 'select unable_rematch_options(%L,%L)',
  pg_temp.id( 'late' ), pg_temp.ts( 0 )));
select pg_temp.check( '下一次 tick 立即撤單',
  ( select info ->> 'choice' from unable_expire( pg_temp.ts( 0 )) where order_id = pg_temp.id( 'late' )), 'expired' );
select pg_temp.check( '所有逾時撤單均免費與補償 0',
  ( select bool_and( status = 'cancelled' and payment_status = 'voided' and cancelled_by = 'master_unable'
    and cancel_type = 'master_cancelled' and cancel_fee = 0 and cancel_comp_due = 0 )::text
    from orders where id in ( pg_temp.id( 'expire' ), pg_temp.id( 'late' ))), 'true' );

\echo '--- 既有取消入口、排不進來源、已排路線不變'
select pg_temp.make( 'common' );
select pg_temp.trigger_unable( 'common' );
select pg_temp.check( '過前一晚 21:00，既有取消報價也為零',
  cancel_quote( pg_temp.id( 'common' ), pg_temp.ts( 5 ) - interval '1 minute' ) ->> 'fee', '0' );
select pg_temp.check( '既有取消入口走相同流程', order_cancel_by_customer( pg_temp.id( 'common' ),
  '00000000-0000-0000-0000-0000000017c1', '師傅無法前往', 0, pg_temp.ts( 0 )) ->> 'choice', 'withdraw' );
select pg_temp.make( 'unsched' );
create temp table route17 as select route_save( '00000000-0000-0000-0000-0000000017b1',
  ( pg_temp.ts( 5 ) at time zone 'Asia/Taipei' )::date, '[]',
  jsonb_build_array( jsonb_build_object( 'order_id', pg_temp.id( 'unsched' ), 'note', 'ORS 排不進' )),
  null, 0, pg_temp.ts( 4, '21:05' )) as info;
select pg_temp.check( '排不進自動觸發、期限仍是原 slot_start',
  ( select source || '/' || ( deadline = pg_temp.ts( 5 )) || '/' || reason from master_unable_events
    where order_id = pg_temp.id( 'unsched' )), 'unschedulable/true/ORS 排不進' );
select pg_temp.check( 'route_save 回傳第四包通知資料',
  ( select info -> 'failed' -> 0 -> 'unable' ->> 'customer_line_user_id' from route17 ), 'U17c1' );
select trigger_unable_unschedulable( pg_temp.id( 'unsched' ));
select pg_temp.check( '排不進重送不再建事件',
  ( select count(*) from master_unable_events where order_id = pg_temp.id( 'unsched' ))::text, '1' );
select pg_temp.make( 'scheduled' );
select route_save( '00000000-0000-0000-0000-0000000017b1',
  ( pg_temp.ts( 5 ) at time zone 'Asia/Taipei' )::date,
  jsonb_build_array( jsonb_build_object( 'type', 'order', 'order_id', pg_temp.id( 'scheduled' ),
    'eta', pg_temp.ts( 5 ) + interval '30 minutes' )), '[]', pg_temp.ts( 5 ), 10, pg_temp.ts( 4, '21:00' ));
create temp table before17 as select * from daily_routes where master_id = '00000000-0000-0000-0000-0000000017b1';
select pg_temp.trigger_unable( 'scheduled' );
select pg_temp.check( 'scheduled 按無法前往保留 ETA、不重寫任何路線欄位',
  ( select ( status = 'scheduled' and eta = pg_temp.ts( 5 ) + interval '30 minutes' and not exists (
    ( select * from before17 except select * from daily_routes ) union all
    ( select * from daily_routes where master_id = '00000000-0000-0000-0000-0000000017b1'
      except select * from before17 )
  ))::text from orders where id = pg_temp.id( 'scheduled' )), 'true' );

\echo '--- 本人、等待中、RLS、執行權限、不可回傳管理者 LINE ID'
select pg_temp.make( 'plain' );
select pg_temp.reject( '非等待中的單不可撤', format( 'select unable_withdraw(%L)', pg_temp.id( 'plain' )));
select pg_temp.reject( '非等待中的單不可列選項', format( 'select unable_rematch_options(%L)', pg_temp.id( 'plain' )));
select pg_temp.reject( '非等待中的單不可繼續媒合', format( 'select unable_rematch(%L,%L,%L)',
  pg_temp.id( 'plain' ), pg_temp.ts( 2 ), pg_temp.ts( 2, '12:00' )));
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000017c2';
select pg_temp.reject( '非本人撤單被擋', format( 'select unable_withdraw(%L)', pg_temp.id( 'scheduled' )), 'P0002' );
select pg_temp.reject( '非本人列選項被擋', format( 'select unable_rematch_options(%L)', pg_temp.id( 'scheduled' )), 'P0002' );
select pg_temp.reject( '非本人送出被擋', format( 'select unable_rematch(%L,%L,%L)',
  pg_temp.id( 'scheduled' ), pg_temp.ts( 2 ), pg_temp.ts( 2, '12:00' )), 'P0002' );
select pg_temp.check( '非本人讀不到事件', ( select count(*) from master_unable_events )::text, '0' );
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000017b1';
select pg_temp.check( '原師傅讀不到事件', ( select count(*) from master_unable_events )::text, '0' );
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000017c1';
select pg_temp.check( '本人能讀到所有自己的事件',
  ( select count(*) from master_unable_events where order_id = pg_temp.id( 'withdraw' ))::text, '1' );
select pg_temp.check( '案主結果不含管理者聯絡資料',
  ( unable_rematch_options( pg_temp.id( 'scheduled' )) ? 'admin_line_user_ids' )::text, 'false' );
select pg_temp.reject( '前端不能直接寫事件', 'update master_unable_events set reason = ''任意修改''', '42501' );
select pg_temp.reject( '前端不能直接改優先標示', 'update orders set priority_rematch_at = now()', '42501' );
reset role;
select pg_temp.make( 'spoof', -1 );
select pg_temp.trigger_unable( 'spoof' );
set local role authenticated;
select pg_temp.reject( '前端偽造 p_at 無法繞過期限', format( 'select unable_rematch_options(%L,%L)',
  pg_temp.id( 'spoof' ), pg_temp.ts( -2 )));
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000017ad';
select pg_temp.check( '管理者能讀全部事件',
  ( select count(*) > 0 from master_unable_events where order_id = pg_temp.id( 'withdraw' ))::text, 'true' );
select pg_temp.check( '取消統計不含師傅無法前往（案主取消數與同組次數）',
  ( select master_cancelled || '/' || pair_count from admin_cancel_list()
    where order_id = pg_temp.id( 'withdraw' )), '0/0' );
reset role;
select pg_temp.check( '前端只能執行三個案主入口，不能觸發或逾期掃描',
  ( has_function_privilege( 'authenticated', 'unable_withdraw(uuid)', 'execute' )
    and has_function_privilege( 'authenticated', 'unable_rematch_options(uuid,timestamptz)', 'execute' )
    and has_function_privilege( 'authenticated', 'unable_rematch(uuid,timestamptz,timestamptz,timestamptz)', 'execute' )
    and not has_function_privilege( 'authenticated', 'trigger_unable_unschedulable(uuid)', 'execute' )
    and not has_function_privilege( 'authenticated', 'unable_expire(timestamptz)', 'execute' )
    and not has_function_privilege( 'anon', 'unable_withdraw(uuid)', 'execute' )
    and not has_function_privilege( 'service_role', 'unable_cancel(bigint,text,timestamptz)', 'execute' )
    and not has_table_privilege( 'service_role', 'master_unable_events', 'insert' ))::text, 'true' );

\echo '--- 選擇結果的管理者推播只領一次'
select pg_temp.check( '已選擇的事件第一次領取成功',
  unable_claim_admin_notice(( select id from master_unable_events
    where order_id = pg_temp.id( 'withdraw' ) order by id desc limit 1 ))::text, 'true' );
select pg_temp.check( '第二次領取失敗（不重發）',
  unable_claim_admin_notice(( select id from master_unable_events
    where order_id = pg_temp.id( 'withdraw' ) order by id desc limit 1 ))::text, 'false' );
select pg_temp.check( '領取後記下時間',
  ( select admin_notified_at is not null from master_unable_events
    where order_id = pg_temp.id( 'withdraw' ) order by id desc limit 1 )::text, 'true' );
insert into master_unable_events ( order_id, master_id, source, reason, deadline )
  select order_id, master_id, 'master', '測試等待中', now() + interval '1 day' from master_unable_events
  where order_id = pg_temp.id( 'withdraw' ) order by id desc limit 1;
select pg_temp.check( '還沒選擇的事件不能領取',
  unable_claim_admin_notice(( select id from master_unable_events
    where order_id = pg_temp.id( 'withdraw' ) and choice is null ))::text, 'false' );
select pg_temp.check( '不存在的事件回傳 false', unable_claim_admin_notice( -1 )::text, 'false' );
select pg_temp.check( '只有 service_role 能領取',
  ( has_function_privilege( 'service_role', 'unable_claim_admin_notice(bigint)', 'execute' )
    and not has_function_privilege( 'authenticated', 'unable_claim_admin_notice(bigint)', 'execute' )
    and not has_function_privilege( 'anon', 'unable_claim_admin_notice(bigint)', 'execute' ))::text, 'true' );

\echo '--- 重複部署保留事件與授權，不擴大權限'
create temp table counts17 as select ( select count(*) from master_unable_events ) as events,
  ( select count(*) from payment_events ) as payments;
\ir ../017_master_unable_flow.sql
select pg_temp.check( '重跑 017 不動事件與金流',
  ( select ( events = ( select count(*) from master_unable_events )
    and payments = ( select count(*) from payment_events ))::text from counts17 ), 'true' );
select pg_temp.check( '重跑後私有函式仍不可呼叫',
  has_function_privilege( 'authenticated', 'unable_customer_event(uuid,timestamptz)', 'execute' )::text, 'false' );
rollback;
\echo '=== 017 師傅無法前往：全部通過 ==='
