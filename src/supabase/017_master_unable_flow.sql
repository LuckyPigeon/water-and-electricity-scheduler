-- =====================================================================
-- 017：師傅無法前往 → 案主撤單／重選時段繼續媒合（L2 第四包）
-- 先跑過 016；整份在 SQL Editor 執行，可重複執行。
-- 不改寫既有紀錄、不重排 daily_routes；dispatch 的 tick 在第四包 4-2 接 unable_expire。
-- =====================================================================

create table if not exists public.master_unable_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders ( id ) on delete cascade,
  master_id uuid not null references public.users ( id ),
  source text not null check ( source in ( 'master', 'unschedulable' )),
  reason text not null,
  created_at timestamptz not null default now(),
  deadline timestamptz not null,
  choice text check ( choice in ( 'withdraw', 'rematch', 'expired', 'reauth_failed' )),
  chosen_at timestamptz,
  new_slot_start timestamptz,
  new_slot_end timestamptz,
  check (( choice is null ) = ( chosen_at is null )),
  check (( choice = 'rematch' ) is not true or
    ( new_slot_start is not null and new_slot_end is not null and new_slot_end > new_slot_start ))
);
-- 選擇結果（撤單／繼續媒合／逾期／授權失敗）的管理者推播只發一次；dispatch 推播前先領取。
alter table public.master_unable_events add column if not exists admin_notified_at timestamptz;
comment on column public.master_unable_events.admin_notified_at is
  '選擇結果已推播管理者的時間；有值就不再推播（先記再推，推播失敗不補送）';
create index if not exists master_unable_events_order_idx on public.master_unable_events ( order_id, id desc );
create unique index if not exists master_unable_events_pending_idx
  on public.master_unable_events ( order_id ) where choice is null;
create index if not exists master_unable_events_deadline_idx
  on public.master_unable_events ( deadline ) where choice is null;

alter table public.orders add column if not exists unable_pending_event_id bigint
  references public.master_unable_events ( id );
alter table public.orders add column if not exists priority_rematch_at timestamptz;
comment on column public.orders.cancelled_by is
  'customer 案主 / system 系統 / master_unable 師傅無法前往（不算案主自己取消）';
comment on column public.orders.unable_pending_event_id is '等待案主選擇的無法前往紀錄；完成選擇後清空';
comment on column public.orders.priority_rematch_at is '繼續媒合的後台優先標示；新師傅接單時清空，不改派單排序';

alter table public.master_unable_events enable row level security;
revoke all on public.master_unable_events from public, anon, authenticated, service_role;
revoke all on sequence public.master_unable_events_id_seq from public, anon, authenticated, service_role;
grant select on public.master_unable_events to authenticated, service_role;
drop policy if exists master_unable_events_read on public.master_unable_events;
create policy master_unable_events_read on public.master_unable_events for select to authenticated
  using ( public.is_admin() or exists (
    select 1 from public.orders o where o.id = order_id and o.customer_id = auth.uid()
  ));

-- 前端可傳 p_at 以維持 RPC 簽名，但實際判斷用伺服器時間。
-- SQL Editor／service_role 可注入時間，供排程與本機測試使用。
create or replace function public.unable_clock( p_at timestamptz )
returns timestamptz language sql stable security definer set search_path = public as $$
  select case when current_setting( 'role', true ) in ( 'authenticated', 'anon' )
    then statement_timestamp() else coalesce( p_at, statement_timestamp()) end;
$$;

-- 案主可取得的結果，不帶其他使用者的 LINE ID。
create or replace function public.unable_result( p_event_id bigint, p_at timestamptz )
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'outcome', coalesce( e.choice, 'pending' ), 'event_id', e.id, 'order_id', e.order_id,
    'choice', e.choice, 'source', e.source, 'deadline', e.deadline, 'deadline_passed', p_at >= e.deadline,
    'chosen_at', e.chosen_at, 'slot_start', o.slot_start, 'slot_end', o.slot_end,
    'new_slot_start', e.new_slot_start, 'new_slot_end', e.new_slot_end, 'status', o.status
  ) from master_unable_events e join orders o on o.id = e.order_id where e.id = p_event_id;
$$;

-- 僅供 dispatch 的通知資料；案主函式不回傳管理者名單。
create or replace function public.unable_notice( p_event_id bigint, p_at timestamptz )
returns jsonb language sql stable security definer set search_path = public as $$
  select unable_result( e.id, p_at ) || jsonb_build_object(
    'customer_line_user_id', ( select line_user_id from users where id = o.customer_id ),
    'master_id', e.master_id, 'master_name', ( select name from users where id = e.master_id ),
    'reason', e.reason, 'category', ( select name from category_defaults where code = o.category ),
    'district', o.district,
    'admin_line_user_ids', ( select coalesce( jsonb_agg( line_user_id order by line_user_id ), '[]' )
      from users where role = 'admin' )
  ) from master_unable_events e join orders o on o.id = e.order_id where e.id = p_event_id;
$$;

-- 呼叫者先鎖 orders，再鎖 event；所有選擇與到期處理遵守同一順序。
create or replace function public.unable_record(
  p_order_id uuid, p_master uuid, p_source text, p_reason text, p_at timestamptz
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o orders;
  v_event bigint;
begin
  select * into o from orders where id = p_order_id for update;
  if not found or o.assigned_master_id is distinct from p_master
    or o.status not in ( 'accepted', 'scheduled' ) then
    return jsonb_build_object( 'outcome', 'not_allowed' );
  end if;
  if o.unable_pending_event_id is not null then
    return unable_notice( o.unable_pending_event_id, p_at ) || jsonb_build_object( 'outcome', 'already' );
  end if;
  if o.master_cancelled_at is not null then
    return jsonb_build_object( 'outcome', 'not_allowed' );
  end if;
  if p_source not in ( 'master', 'unschedulable' ) or coalesce( trim( p_reason ), '' ) = '' then
    raise exception '請填寫有效的來源與原因' using errcode = 'check_violation';
  end if;
  insert into master_unable_events ( order_id, master_id, source, reason, created_at, deadline )
    values ( o.id, p_master, p_source, trim( p_reason ), p_at, o.slot_start ) returning id into v_event;
  update orders set master_cancelled_at = p_at, master_cancel_reason = trim( p_reason ),
    unable_pending_event_id = v_event where id = o.id;
  return unable_notice( v_event, p_at ) || jsonb_build_object( 'outcome', 'recorded' );
end $$;

create or replace function public.master_unable(
  p_order_id uuid, p_master uuid, p_reason text, p_at timestamptz default now()
) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  return unable_record( p_order_id, p_master, 'master', p_reason, p_at );
end $$;

create or replace function public.trigger_unable_unschedulable( p_order_id uuid )
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o orders;
begin
  select * into o from orders where id = p_order_id for update;
  if not found or o.route_failed_at is null then
    return jsonb_build_object( 'outcome', 'not_allowed' );
  end if;
  return unable_record( o.id, o.assigned_master_id, 'unschedulable',
    coalesce( o.route_failed_note, 'ORS 排不進案主時段' ), o.route_failed_at );
end $$;

-- 共用免費撤單：保留原師傅與路線供查核，撤回尚未回應的 offer，立即解除授權。
create or replace function public.unable_cancel( p_event_id bigint, p_choice text, p_at timestamptz )
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  e master_unable_events;
  o orders;
begin
  select o1.* into o from orders o1 join master_unable_events e1 on e1.order_id = o1.id
    where e1.id = p_event_id for update of o1;
  select * into e from master_unable_events where id = p_event_id for update;
  if not found then
    raise exception '找不到無法前往紀錄' using errcode = 'P0002';
  end if;
  if e.choice is not null then
    return unable_result( e.id, p_at );
  end if;
  if o.unable_pending_event_id is distinct from e.id
    or p_choice not in ( 'withdraw', 'expired', 'reauth_failed' ) then
    raise exception '這筆訂單目前不在等待選擇' using errcode = 'check_violation';
  end if;
  update dispatch_offers set response = 'withdrawn', responded_at = p_at, close_note = '師傅無法前往，撤單'
    where order_id = e.order_id and response = 'pending';
  update orders set status = 'cancelled', cancelled_at = p_at, cancelled_by = 'master_unable',
    cancel_type = 'master_cancelled', cancel_fee = 0, cancel_comp_due = 0,
    cancel_reason = case p_choice when 'withdraw' then '師傅無法前往，案主撤單'
      when 'expired' then '師傅無法前往，案主未在期限內選擇（系統自動撤單）'
      else '師傅無法前往，重新預授權失敗（系統自動撤單）' end,
    unable_pending_event_id = null, priority_rematch_at = null, needs_reschedule_at = null, no_master_until = null
    where id = e.order_id;
  perform mock_void( e.order_id );
  update master_unable_events set choice = p_choice, chosen_at = p_at where id = e.id;
  return unable_result( e.id, p_at );
end $$;

-- 驗證本人、鎖定訂單與等待中的紀錄。完成選擇後回傳最近一次結果，重送不重做。
create or replace function public.unable_customer_event( p_order_id uuid, p_at timestamptz )
returns public.master_unable_events language plpgsql security definer set search_path = public as $$
declare
  o orders;
  e master_unable_events;
begin
  select * into o from orders where id = p_order_id and customer_id = auth.uid() for update;
  if not found then
    raise exception '找不到這筆訂單' using errcode = 'P0002';
  end if;
  select * into e from master_unable_events where order_id = o.id
    and ( o.unable_pending_event_id is null or id = o.unable_pending_event_id ) order by id desc limit 1 for update;
  if not found then
    raise exception '這筆訂單目前不在等待選擇' using errcode = 'check_violation';
  end if;
  if e.choice is not null then
    return e;
  end if;
  if o.unable_pending_event_id is distinct from e.id or o.status not in ( 'accepted', 'scheduled' ) then
    raise exception '這筆訂單目前不在等待選擇' using errcode = 'check_violation';
  end if;
  if p_at >= e.deadline then
    raise exception '已超過回覆期限，將自動撤單' using errcode = 'check_violation';
  end if;
  return e;
end $$;

create or replace function public.unable_withdraw( p_order_id uuid )
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  e master_unable_events;
  v_at timestamptz := statement_timestamp();
begin
  e := unable_customer_event( p_order_id, v_at );
  if e.choice is not null then
    return unable_result( e.id, v_at );
  end if;
  return unable_cancel( e.id, 'withdraw', v_at );
end $$;

-- 回傳可直接供 SlotPicker 使用的實際時段，不改動授權、時段或 choice。
create or replace function public.unable_rematch_options( p_order_id uuid, p_at timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  e master_unable_events;
  o orders;
  v_today date;
  v_options jsonb;
begin
  p_at := unable_clock( p_at );
  e := unable_customer_event( p_order_id, p_at );
  if e.choice is not null then
    return unable_result( e.id, p_at ) || jsonb_build_object( 'options', '[]'::jsonb );
  end if;
  select * into o from orders where id = p_order_id;
  v_today := ( p_at at time zone 'Asia/Taipei' )::date;
  select coalesce( jsonb_agg( jsonb_build_object(
    'date', v_today + g.n, 'code', ts.code, 'slot_start', x.s, 'slot_end', x.e
  ) order by x.s ), '[]' ) into v_options
  from generate_series( 2, 7 ) g( n ) cross join time_slots ts
  cross join lateral ( select taipei_ts( v_today + g.n, ts.start_time ) as s,
    taipei_ts( v_today + g.n, ts.end_time ) as e ) x
  where ts.is_active and check_booking( o.district, x.s, x.e, p_at ) is null
    and exists ( select 1 from master_profiles mp
      where mp.user_id <> e.master_id
        and master_basic_ok( mp.user_id, o.district, o.category, x.s )
        and not offer_blocks( o.id, mp.user_id, x.s )
        and ( master_slot_estimate( mp.user_id, x.s, x.e, o.lat, o.lng,
          coalesce( o.estimated_duration, o.default_duration, 60 ), o.id ) ->> 'ok' )::boolean );
  return unable_result( e.id, p_at ) || jsonb_build_object(
    'options', v_options, 'first_date', v_today + 2, 'last_date', v_today + 7 );
end $$;

create or replace function public.unable_rematch(
  p_order_id uuid, p_slot_start timestamptz, p_slot_end timestamptz, p_at timestamptz default now()
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  e master_unable_events;
  o orders;
  v_options jsonb;
  v_ref text;
  v_failed boolean := false;
begin
  p_at := unable_clock( p_at );
  e := unable_customer_event( p_order_id, p_at );
  if e.choice is not null then
    return unable_result( e.id, p_at );
  end if;
  select * into o from orders where id = p_order_id;
  v_options := unable_rematch_options( p_order_id, p_at ) -> 'options';
  if p_slot_start is null or p_slot_end is null or not exists (
    select 1 from jsonb_array_elements( v_options ) x
    where ( x ->> 'slot_start' )::timestamptz = p_slot_start and ( x ->> 'slot_end' )::timestamptz = p_slot_end
  ) then
    raise exception '請重新選擇後天起、預授權有效天數內且有師傅能接的時段' using errcode = 'check_violation';
  end if;
  -- 金流順序：void 舊授權 → authorize $300 → 寫新時段；同一交易，尚未送出前完全不動。
  perform mock_void( o.id );
  update orders set status = 'pending_dispatch', payment_status = 'unauthorized' where id = o.id;
  begin
    v_ref := mock_authorize( o.id );
    v_failed := v_ref is null;
  exception when others then
    -- 僅包住授權步驟，其他 SQL 錯誤仍中止交易。
    v_failed := true;
  end;
  if v_failed then
    -- 舊授權已 void，授權失敗的子交易不會把狀態恢復成 authorized。
    update orders set payment_status = 'voided' where id = o.id and payment_status = 'unauthorized';
    return unable_cancel( e.id, 'reauth_failed', p_at );
  end if;
  update orders set slot_start = p_slot_start, slot_end = p_slot_end,
    assigned_master_id = null, accepted_at = null, master_cancelled_at = null, master_cancel_reason = null,
    unable_pending_event_id = null, priority_rematch_at = p_at,
    needs_reschedule_at = null, no_master_until = null, reschedule_count = reschedule_count + 1,
    eta = null, scheduled_at = null, eta_notified_at = null, route_failed_at = null, route_failed_note = null,
    master_note = null where id = o.id;
  insert into dispatch_offers ( order_id, master_id, offered_at, responded_at, response, decline_scope,
    slot_start, close_note ) values ( o.id, e.master_id, p_at, p_at, 'declined', 'order', o.slot_start, '師傅無法前往' )
    on conflict ( order_id, master_id ) do update set response = 'declined', decline_scope = 'order',
      responded_at = excluded.responded_at, close_note = excluded.close_note;
  update master_unable_events set choice = 'rematch', chosen_at = p_at,
    new_slot_start = p_slot_start, new_slot_end = p_slot_end where id = e.id;
  return unable_result( e.id, p_at );
end $$;

-- tick 用：精確到原時段開始才到期（不套用 C-17 提前 5 分鐘的規則）。
create or replace function public.unable_expire( p_at timestamptz default now())
returns table ( order_id uuid, customer_line_user_id text, info jsonb )
language plpgsql security definer set search_path = public as $$
declare
  r record;
  e master_unable_events;
begin
  for r in select o.id, o.unable_pending_event_id from orders o
    join master_unable_events e1 on e1.id = o.unable_pending_event_id
    where e1.choice is null and e1.deadline <= p_at and o.status in ( 'accepted', 'scheduled' )
    order by o.id for update of o
  loop
    select * into e from master_unable_events where id = r.unable_pending_event_id for update;
    if e.choice is null then
      perform unable_cancel( e.id, 'expired', p_at );
      order_id := r.id;
      info := unable_notice( e.id, p_at );
      customer_line_user_id := info ->> 'customer_line_user_id';
      return next;
    end if;
  end loop;
end $$;

-- dispatch 用：領取「推播管理者選擇結果」的權利。只有已完成選擇、還沒領過的事件回傳 true；
-- 同時呼叫也只有一次成功。先記再推：推播失敗不補送（best effort）。
create or replace function public.unable_claim_admin_notice( p_event_id bigint )
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update master_unable_events set admin_notified_at = statement_timestamp()
    where id = p_event_id and choice is not null and admin_notified_at is null;
  return found;
end $$;

-- 最新版沿用 013 的排程資料（含時段備註）；排不進時同交易建立事件。
create or replace function public.route_save(
  p_master uuid, p_date date, p_stops jsonb, p_failed jsonb, p_depart_at timestamptz,
  p_total_drive_min int, p_at timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  st        jsonb;
  o         orders;
  v_eta     timestamptz;
  v_notify  jsonb := '[]';
  v_failed  jsonb := coalesce(p_failed, '[]');
  v_ids     uuid[] := '{}';
  v_stops   jsonb := '[]';
  f         jsonb;
begin
  for st in select * from jsonb_array_elements(coalesce(p_stops, '[]')) loop
    if st ->> 'type' <> 'order' then
      v_stops := v_stops || jsonb_build_array(st);
      continue;
    end if;
    select * into o from orders where id = (st ->> 'order_id')::uuid and assigned_master_id = p_master for update;
    if not found or o.status not in ('accepted', 'scheduled') or o.master_cancelled_at is not null then
      continue;   -- 排程中途被取消或改派：不寫進路線
    end if;
    v_eta := (st ->> 'eta')::timestamptz;
    if v_eta is null or v_eta < o.slot_start or v_eta > o.slot_end then
      v_failed := v_failed || jsonb_build_array(jsonb_build_object('order_id', o.id, 'note', '抵達時間不在案主時段內'));
      continue;
    end if;
    update orders set status = 'scheduled', eta = v_eta, scheduled_at = p_at,
                      route_failed_at = null, route_failed_note = null,
                      eta_notified_at = case when o.eta is distinct from v_eta then p_at else o.eta_notified_at end
     where id = o.id;
    if o.eta is distinct from v_eta then
      v_notify := v_notify || jsonb_build_array(jsonb_build_object(
        'order_id', o.id, 'eta', v_eta, 'slot_start', o.slot_start, 'slot_end', o.slot_end,
        'changed', o.eta is not null,
        'has_slot_note', o.slot_note is not null and trim(o.slot_note) <> '',
        'customer_line_user_id', (select line_user_id from users where id = o.customer_id)));
    end if;
    v_stops := v_stops || jsonb_build_array(st);
  end loop;

  for f in select * from jsonb_array_elements(v_failed) loop
    update orders set status = 'accepted', eta = null, route_failed_at = p_at,
                      route_failed_note = coalesce(f ->> 'note', 'ORS 排不進案主時段')
     where id = (f ->> 'order_id')::uuid and assigned_master_id = p_master
       and status in ('accepted', 'scheduled') and master_cancelled_at is null;
    if found then
      v_ids := v_ids || (f ->> 'order_id')::uuid;
      perform trigger_unable_unschedulable((f ->> 'order_id')::uuid);
    end if;
  end loop;

  -- 重新編號（跳過的站不留空號）
  select coalesce(jsonb_agg(case when x.v ->> 'type' = 'order' then x.v || jsonb_build_object('seq', x.n) else x.v end
                            order by x.i), '[]')
    into v_stops
  from (select v, i, count(*) filter (where v ->> 'type' = 'order') over (order by i) as n
        from jsonb_array_elements(v_stops) with ordinality as t(v, i)) x;

  insert into daily_routes (master_id, route_date, stops, total_drive_min, generated_at, depart_at, failed_order_ids)
  values (p_master, p_date, v_stops, p_total_drive_min, p_at, p_depart_at, v_ids)
  on conflict (master_id, route_date) do update
     set stops = excluded.stops, total_drive_min = excluded.total_drive_min, generated_at = excluded.generated_at,
         depart_at = excluded.depart_at, failed_order_ids = excluded.failed_order_ids;

  return jsonb_build_object(
    'stops', jsonb_array_length(v_stops), 'notify', v_notify,
    'failed', coalesce((select jsonb_agg(jsonb_build_object(
                 'order_id', x.id, 'note', x.route_failed_note, 'slot_start', x.slot_start, 'slot_end', x.slot_end,
                 'unable', unable_notice(x.unable_pending_event_id, p_at),
                 'address', x.address, 'category', (select name from category_defaults where code = x.category)))
               from orders x where x.id = any (v_ids)), '[]'),
    'admin_line_user_ids', case when cardinality(v_ids) > 0
      then (select coalesce(jsonb_agg(line_user_id order by line_user_id), '[]') from users where role = 'admin')
      else '[]'::jsonb end);
end $$;

-- 接單成功才清除後台優先標示，其他派單排序不變。
create or replace function public.offer_accept(
  p_order_id uuid, p_master uuid, p_duration int, p_note text, p_at timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_state text;
  v_cust  uuid;
begin
  v_state := offer_state(p_order_id, p_master, p_at);
  if v_state <> 'ok' then
    return jsonb_build_object('outcome', v_state);
  end if;

  update orders
     set status = 'accepted', estimated_duration = p_duration,
         master_note = nullif(trim(coalesce(p_note, '')), ''), accepted_at = p_at, priority_rematch_at = null
   where id = p_order_id and status = 'dispatched' and assigned_master_id = p_master
  returning customer_id into v_cust;
  if v_cust is null then
    return jsonb_build_object('outcome', offer_state(p_order_id, p_master, p_at));
  end if;

  update dispatch_offers set response = 'accepted', responded_at = p_at
   where order_id = p_order_id and master_id = p_master;

  return jsonb_build_object('outcome', 'accepted',
    'customer_line_user_id', (select line_user_id from users where id = v_cust));
end $$;

-- 一般取消入口遇到等待選擇的單，也走相同的免費撤單處理。
create or replace function public.cancel_quote(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s        dispatch_settings;
  o        orders;
  v_free   timestamptz;
  v_master boolean;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id;
  if not found then
    return null;
  end if;
  v_free := taipei_ts((o.slot_start at time zone 'Asia/Taipei')::date - 1, s.cancel_free_until);
  v_master := o.status in ('accepted', 'scheduled', 'departed', 'arrived', 'in_progress');
  return jsonb_build_object(
    'can_cancel', o.status in (
      'pending_dispatch', 'dispatched', 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress'
    ),
    'fee', case when o.unable_pending_event_id is null and v_master and p_at >= v_free
      and o.payment_status = 'authorized' then s.cancel_fee else 0 end,
    'free_until', v_free,
    'has_master', v_master,
    'platform_fee', s.platform_fee,
    'cancel_fee', s.cancel_fee);
end $$;

create or replace function public.order_cancel_by_customer(
  p_order_id uuid, p_customer uuid, p_reason text, p_expected_fee int default null, p_at timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o       orders;
  q       jsonb;
  v_fee   int;
  v_had   boolean;
begin
  if coalesce(trim(p_reason), '') = '' then
    raise exception '請選擇取消原因' using errcode = 'check_violation';
  end if;
  select * into o from orders where id = p_order_id and customer_id = p_customer for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if o.status = 'cancelled' then
    return jsonb_build_object('outcome', 'already', 'fee', coalesce(o.cancel_fee, 0));
  end if;
  if o.unable_pending_event_id is not null then
    if p_at >= (select deadline from master_unable_events where id = o.unable_pending_event_id) then
      return jsonb_build_object('outcome', 'not_allowed');
    end if;
    if p_expected_fee is not null and p_expected_fee <> 0 then
      return jsonb_build_object('outcome', 'fee_changed', 'fee', 0);
    end if;
    return unable_cancel(o.unable_pending_event_id, 'withdraw', p_at)
      || jsonb_build_object('outcome', 'cancelled', 'fee', 0);
  end if;
  q := cancel_quote(p_order_id, p_at);
  if not (q ->> 'can_cancel')::boolean then
    return jsonb_build_object('outcome', 'not_allowed');
  end if;
  v_fee := (q ->> 'fee')::int;
  if p_expected_fee is not null and p_expected_fee <> v_fee then
    return jsonb_build_object('outcome', 'fee_changed', 'fee', v_fee);
  end if;
  v_had := (q ->> 'has_master')::boolean;

  update dispatch_offers set response = 'withdrawn', responded_at = p_at, close_note = '案主取消'
   where order_id = p_order_id and response = 'pending';
  update orders
     set status = 'cancelled', cancelled_at = p_at, cancel_reason = trim(p_reason), cancel_fee = v_fee,
         cancelled_by = 'customer',
         assigned_master_id = case when v_had then assigned_master_id end   -- 已接單的保留師傅，供後台看異常
   where id = p_order_id;
  if v_fee > 0 then
    perform mock_capture(p_order_id, v_fee);
  else
    perform mock_void(p_order_id);
  end if;

  return jsonb_build_object('outcome', 'cancelled', 'fee', v_fee,
    'master_line_user_id', case when v_had then (select line_user_id from users where id = o.assigned_master_id) end,
    'slot_start', o.slot_start, 'slot_end', o.slot_end,
    'category', (select name from category_defaults where code = o.category), 'district', o.district);
end $$;

-- 師傅取消不列入案主取消數與同組取消次數。
create or replace function public.admin_cancel_list(p_days int default 30)
returns table (
  order_id uuid, category text, district text, slot_start timestamptz, slot_end timestamptz,
  cancelled_at timestamptz, cancel_reason text, cancel_fee int, cancelled_by text,
  cancel_type public.cancel_type, cancel_comp_due int,
  master_id uuid, master_name text, customer_id uuid, customer_name text,
  in_slot boolean, late boolean, master_cancelled int, master_accepted int, pair_count int
)
language plpgsql stable security definer set search_path = public as $$
declare
  s     dispatch_settings;
  v_since timestamptz := now() - make_interval(days => p_days);
begin
  if not is_admin() then
    raise exception '只有管理者可以看' using errcode = 'insufficient_privilege';
  end if;
  select * into s from dispatch_settings where id = 1;
  return query
  select o.id, (select c.name from category_defaults c where c.code = o.category), o.district, o.slot_start, o.slot_end,
         o.cancelled_at, o.cancel_reason, o.cancel_fee, coalesce(o.cancelled_by, 'system'),
         o.cancel_type, o.cancel_comp_due,
         o.assigned_master_id, mu.name, o.customer_id, cu.name,
         o.cancelled_at >= o.slot_start,
         o.cancelled_at >= taipei_ts((o.slot_start at time zone 'Asia/Taipei')::date - 1, s.cancel_free_until),
         (select count(*)::int from orders x where x.assigned_master_id = o.assigned_master_id
            and x.status = 'cancelled' and x.cancelled_by = 'customer' and x.cancelled_at >= v_since),
         (select count(*)::int from orders x where x.assigned_master_id = o.assigned_master_id
            and x.accepted_at >= v_since),
         (select count(*)::int from orders x where x.assigned_master_id = o.assigned_master_id
            and x.customer_id = o.customer_id and x.status = 'cancelled' and x.cancelled_at >= v_since
            and x.cancelled_by is distinct from 'master_unable')
  from orders o
  left join users mu on mu.id = o.assigned_master_id
  left join users cu on cu.id = o.customer_id
  where o.status = 'cancelled' and o.cancelled_at >= v_since
  order by o.cancelled_at desc;
end $$;

-- =====================================================================
-- 權限：私有共用函式連 service_role 也不能直接呼叫；只由 definer 入口執行。
-- =====================================================================
do $$
declare
  f text;
begin
  foreach f in array array[
    'unable_clock(timestamptz)', 'unable_result(bigint,timestamptz)', 'unable_notice(bigint,timestamptz)',
    'unable_record(uuid,uuid,text,text,timestamptz)', 'unable_cancel(bigint,text,timestamptz)',
    'unable_customer_event(uuid,timestamptz)'
  ] loop
    execute format( 'revoke execute on function public.%s from public, anon, authenticated, service_role', f );
  end loop;
  foreach f in array array[
    'master_unable(uuid,uuid,text,timestamptz)', 'trigger_unable_unschedulable(uuid)', 'unable_expire(timestamptz)',
    'unable_withdraw(uuid)', 'unable_rematch_options(uuid,timestamptz)',
    'unable_rematch(uuid,timestamptz,timestamptz,timestamptz)', 'unable_claim_admin_notice(bigint)'
  ] loop
    execute format( 'revoke execute on function public.%s from public, anon, authenticated', f );
    execute format( 'grant execute on function public.%s to service_role', f );
  end loop;
end $$;
grant execute on function public.unable_withdraw( uuid ) to authenticated;
grant execute on function public.unable_rematch_options( uuid, timestamptz ) to authenticated;
grant execute on function public.unable_rematch( uuid, timestamptz, timestamptz, timestamptz ) to authenticated;
