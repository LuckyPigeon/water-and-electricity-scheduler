-- =====================================================================
-- 010：拒絕分兩種、改時段頁只顯示這張單真的派得出去的時段、沒有師傅能接時先通知管理者
-- （2026/10/15 決定，計劃第六章「派單條件 5」「沒有師傅能接」）
--
-- 原因：只有兩位師傅且都拒絕時，系統不會再派給他們，但 LINE 仍請案主改時段，改時段頁也照樣顯示有空檔，
--       案主怎麼改都不會有人接，會誤導。
-- 改動：
--   1. 師傅拒絕時選原因：
--        這個時段不行（decline_scope = 'slot'）→ 案主改時段後可以再派給他
--        不接這張單（decline_scope = 'order'）→ 這張單不再派給他
--      試排排不進（unschedulable）、21:00 截止撤回（withdrawn）也只算「這個時段」；逾時照舊整張單不再派。
--      dispatch_offers 記下派出當時的時段（slot_start），用來判斷「同一個時段」。
--   2. 改時段頁（slot_availability 加 p_order_id）：拒絕或逾時過這張單的師傅不算空檔。
--   3. 派不出去時先算「預授權期限內還有沒有任何時段派得出去」：
--        有 → 照舊推播案主改時段
--        沒有 → orders.no_master_until 設為自動取消時間（預設 12 小時後，最晚原時段開始前），
--               推播管理者與案主（平台協助安排中、到期自動取消不收費）
--      tick 每 5 分鐘重新檢查：原時段有人能接 → 直接重新派單；有其他時段可選 → 推播案主改時段；
--      到期仍沒有 → 自動取消、解除預授權。
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 已併入 007：只有「10/15 前已跑過 007」的資料庫需要跑本檔，全新專案跳過。
-- 需要先跑過 007（以及 009，如果當初有跑）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 欄位
-- ---------------------------------------------------------------------
alter table public.dispatch_offers add column if not exists slot_start    timestamptz;  -- 派出當時訂單的時段開始時間
alter table public.dispatch_offers add column if not exists decline_scope text;         -- 拒絕原因：slot 這個時段不行／order 不接這張單
alter table public.dispatch_offers drop constraint if exists dispatch_offers_decline_scope_check;
alter table public.dispatch_offers add constraint dispatch_offers_decline_scope_check
  check (decline_scope in ('slot', 'order'));

alter table public.orders add column if not exists no_master_until timestamptz;  -- 沒有師傅能接：到這個時間還沒安排好就自動取消

alter table public.dispatch_settings add column if not exists no_master_grace_min int not null default 720;  -- 平台協助安排的時間

-- 舊資料：撤回以外的派單紀錄補上當時時段（撤回的時段已不可考，留空＝改時段後可以再派，與 009 相同）；
-- 舊的拒絕都當作「不接這張單」
update public.dispatch_offers d set slot_start = o.slot_start
  from public.orders o
 where d.order_id = o.id and d.slot_start is null and d.response::text <> 'withdrawn';
update public.dispatch_offers set decline_scope = 'order'
 where response::text = 'declined' and decline_scope is null;

-- 回傳型別或參數改了，要先刪掉舊版
drop function if exists public.slot_availability(text, text, double precision, double precision, date);
drop function if exists public.offer_release(uuid, uuid, text, text, timestamptz);
drop function if exists public.dispatch_cutoff_sweep(timestamptz);
drop function if exists public.auto_cancel_unanswered(timestamptz);

-- =====================================================================
-- 派單條件 5：這位師傅還能不能收到這張單的這個時段
--   不能：正在等他回覆或已接、逾時、拒絕「不接這張單」
--   同一個時段不能、換時段可以：拒絕「這個時段不行」、試排排不進、21:00 截止撤回
-- =====================================================================
create or replace function public.offer_blocks(p_order_id uuid, p_master uuid, p_slot_start timestamptz)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from dispatch_offers d
    where d.order_id = p_order_id and d.master_id = p_master
      and (d.response::text in ('pending', 'accepted', 'timeout')
           or (d.response::text = 'declined' and coalesce(d.decline_scope, 'order') = 'order')
           or d.slot_start = p_slot_start));
$$;

-- 某個時段有沒有任何師傅能接（條件 1～4；帶 p_order_id 時再加條件 5）
create or replace function public.slot_has_master(
  p_district text, p_category text, p_lat double precision, p_lng double precision, p_duration int,
  p_slot_start timestamptz, p_slot_end timestamptz, p_order_id uuid default null
) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from master_profiles mp
    where master_basic_ok(mp.user_id, p_district, p_category, p_slot_start)
      and (p_order_id is null or not offer_blocks(p_order_id, mp.user_id, p_slot_start))
      and (master_slot_estimate(mp.user_id, p_slot_start, p_slot_end, p_lat, p_lng, p_duration, p_order_id)
           ->> 'ok')::boolean);
$$;

-- =====================================================================
-- 候選師傅（派單條件 1～5），依距離排序：離師傅當天行程最近者優先；當天無行程以出發地點計算
-- =====================================================================
create or replace function public.dispatch_candidates(p_order_id uuid)
returns table (master_id uuid, distance_km double precision, estimate jsonb)
language plpgsql stable security definer set search_path = public as $$
declare
  o orders;
begin
  select * into o from orders where id = p_order_id;
  if not found then return; end if;

  return query
  with c as (
    select mp.user_id as mid,
           coalesce(
             (select min(km_between(o.lat, o.lng, x.lat, x.lng)) from orders x
              where x.assigned_master_id = mp.user_id and x.id <> o.id
                and x.status in ('dispatched', 'accepted', 'scheduled')
                and (x.slot_start at time zone 'Asia/Taipei')::date = (o.slot_start at time zone 'Asia/Taipei')::date
                and x.lat is not null),
             km_between(o.lat, o.lng, mp.start_lat, mp.start_lng)) as dist
    from master_profiles mp
    where master_basic_ok(mp.user_id, o.district, o.category, o.slot_start)
      and not offer_blocks(o.id, mp.user_id, o.slot_start)                -- 條件 5
  )
  select c.mid, c.dist, e.est
  from c
  cross join lateral (
    select master_slot_estimate(c.mid, o.slot_start, o.slot_end, o.lat, o.lng,
                                coalesce(o.estimated_duration, o.default_duration, 60), o.id) as est
  ) e
  where (e.est ->> 'ok')::boolean                                        -- 條件 4：時段容量
  order by c.dist, c.mid;
end $$;

-- =====================================================================
-- 時段頁「已排滿」（C-04）：這一天每個時段是否還有任何師傅能接
--   下單時：用分類預設施工時間估算
--   改時段時（p_order_id）：用這張單的施工時間，且拒絕或逾時過這張單的師傅不算（條件 5）
-- =====================================================================
create or replace function public.slot_availability(
  p_district text, p_category text, p_lat double precision, p_lng double precision, p_date date,
  p_order_id uuid default null
) returns table (slot_code text, available boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  v_dur int;
begin
  if auth.uid() is null then raise exception '請先登入'; end if;
  if p_order_id is not null then
    select coalesce(o.estimated_duration, o.default_duration) into v_dur from orders o
     where o.id = p_order_id and (o.customer_id = auth.uid() or is_admin());
    if not found then raise exception '找不到這筆訂單' using errcode = 'P0002'; end if;
  end if;
  if v_dur is null then
    select default_duration_min into v_dur from category_defaults where code = p_category;
  end if;
  v_dur := coalesce(v_dur, 60);

  return query
  select ts.code,
         slot_has_master(p_district, p_category, p_lat, p_lng, v_dur,
                         taipei_ts(p_date, ts.start_time), taipei_ts(p_date, ts.end_time), p_order_id)
  from time_slots ts
  where ts.is_active
  order by ts.sort_order;
end $$;

-- =====================================================================
-- 改時段還有幾個時段派得出去：下單規則內（check_booking）、預授權期限內、不含原時段
-- =====================================================================
create or replace function public.reschedule_options(p_order_id uuid, p_at timestamptz default now())
returns int
language plpgsql stable security definer set search_path = public as $$
declare
  o       orders;
  v_today date := (p_at at time zone 'Asia/Taipei')::date;
  v_last  date;
  v_n     int;
begin
  select * into o from orders where id = p_order_id;
  if not found then return 0; end if;
  -- 預授權有效期限（與 customer_reschedule 相同：預授權後 7 天內）
  v_last := (coalesce((select min(created_at) from payment_events where order_id = o.id and action = 'authorize'),
                      o.created_at) at time zone 'Asia/Taipei')::date + 7;

  select count(*) into v_n
  from generate_series(1, 7) g(n)                       -- 明天起 7 天內（下單規則），再由 check_booking 把關
  cross join time_slots ts
  cross join lateral (select taipei_ts(v_today + g.n, ts.start_time) as s,
                             taipei_ts(v_today + g.n, ts.end_time)   as e) x
  where ts.is_active
    and v_today + g.n <= v_last
    and x.s <> o.slot_start
    and check_booking(o.district, x.s, x.e, p_at) is null
    and slot_has_master(o.district, o.category, o.lat, o.lng, coalesce(o.estimated_duration, o.default_duration, 60),
                        x.s, x.e, o.id);
  return v_n;
end $$;

-- =====================================================================
-- 派不出去：標記等待案主改時段；預授權期限內完全沒有時段派得出去 → 「沒有師傅能接」
--   回傳給 Edge Function 推播用（outcome = no_candidate）
-- =====================================================================
create or replace function public.mark_needs_reschedule(p_order_id uuid, p_reason text, p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s       dispatch_settings;
  o       orders;
  v_opts  int;
  v_until timestamptz;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id;
  v_opts := reschedule_options(p_order_id, p_at);
  if v_opts = 0 then
    v_until := least(o.slot_start - interval '5 minutes', p_at + make_interval(mins => s.no_master_grace_min));
  end if;
  update orders set status = 'pending_dispatch', assigned_master_id = null,
                    needs_reschedule_at = p_at, no_master_until = v_until
   where id = p_order_id;
  return jsonb_build_object(
    'outcome', 'no_candidate', 'reason', p_reason, 'options', v_opts, 'no_master_until', v_until,
    'customer_line_user_id', (select line_user_id from users where id = o.customer_id),
    'slot_start', o.slot_start, 'slot_end', o.slot_end,
    'category', (select name from category_defaults where code = o.category), 'district', o.district,
    'admin_line_user_ids', case when v_opts = 0
      then (select coalesce(jsonb_agg(line_user_id), '[]') from users where role = 'admin')
      else '[]'::jsonb end);
end $$;

-- =====================================================================
-- 派單：挑一位候選師傅並派出（Edge Function 再發 LINE 推播）
--   回傳 outcome：
--     offered       已派出（master_line_user_id 給推播用）
--     no_candidate  沒有候選師傅了（mark_needs_reschedule 的回傳）：reason = cutoff（已過 21:00 截止）／slot_full；
--                   no_master_until 有值 = 改時段也沒有師傅能接
--     skipped       訂單不在可派單狀態（已派出、已接單、已取消、尚未預授權、等待案主改時段…）
-- =====================================================================
create or replace function public.dispatch_next(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s        dispatch_settings;
  o        orders;
  v_master uuid;
  v_offer  bigint;
  v_dl     timestamptz;
  v_cut    boolean;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id for update;
  if not found
     or o.status <> 'pending_dispatch'
     or o.payment_status <> 'authorized'
     or o.needs_reschedule_at is not null then
    return jsonb_build_object('outcome', 'skipped', 'status', o.status);
  end if;

  -- 已過派單截止（隔天單到前一晚 21:00；或時段已開始）→ 直接請案主改時段
  v_cut := p_at >= taipei_ts((o.slot_start at time zone 'Asia/Taipei')::date - 1, s.dispatch_cutoff);

  if not v_cut then
    select c.master_id into v_master from dispatch_candidates(p_order_id) c limit 1;
  end if;

  if v_master is null then
    return mark_needs_reschedule(p_order_id, case when v_cut then 'cutoff' else 'slot_full' end, p_at);
  end if;

  v_dl := offer_deadline(p_at);
  -- 同一位師傅再次派到（之前是「這個時段不行」、試排排不進、21:00 截止撤回，案主改了時段）：
  -- 沿用同一筆（unique(order_id, master_id)），重設為等待回應，close_note 留前次紀錄
  insert into dispatch_offers (order_id, master_id, offered_at, deadline_at, slot_start)
  values (p_order_id, v_master, p_at, v_dl, o.slot_start)
  on conflict (order_id, master_id) do update
     set offered_at = excluded.offered_at, deadline_at = excluded.deadline_at, slot_start = excluded.slot_start,
         response = 'pending', responded_at = null, decline_scope = null,
         close_note = '前次 ' || coalesce(to_char(dispatch_offers.responded_at at time zone 'Asia/Taipei', 'MM/DD HH24:MI'), '')
                      || '「' || coalesce(dispatch_offers.close_note, dispatch_offers.response::text)
                      || '」，改時段後重新派出'
   where dispatch_offers.response::text in ('withdrawn', 'unschedulable')
      or (dispatch_offers.response::text = 'declined' and dispatch_offers.decline_scope = 'slot')
  returning id into v_offer;

  update orders set status = 'dispatched', assigned_master_id = v_master where id = p_order_id;

  return jsonb_build_object(
    'outcome', 'offered', 'offer_id', v_offer, 'master_id', v_master, 'deadline_at', v_dl,
    'master_line_user_id', (select line_user_id from users where id = v_master),
    'category', (select name from category_defaults where code = o.category),
    'district', o.district, 'slot_start', o.slot_start, 'slot_end', o.slot_end);
end $$;

-- =====================================================================
-- 師傅沒接成：拒絕（declined）、系統估錯排不進（unschedulable）、逾時（timeout）→ 訂單回到待派單
--   p_scope：拒絕原因 slot（這個時段不行）／order（不接這張單，預設）
--   之後由 Edge Function 呼叫 dispatch_next 改派下一位
-- =====================================================================
create or replace function public.offer_release(
  p_order_id uuid, p_master uuid, p_response text, p_note text default null, p_at timestamptz default now(),
  p_scope text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_state text;
begin
  if p_response not in ('declined', 'unschedulable', 'timeout') then
    raise exception 'p_response 只能是 declined / unschedulable / timeout';
  end if;
  if p_scope is not null and p_scope not in ('slot', 'order') then
    raise exception 'p_scope 只能是 slot / order';
  end if;
  v_state := offer_state(p_order_id, p_master, p_at);
  -- 逾時但 tick 還沒處理到：一樣當逾時結束
  if v_state = 'timeout' then
    p_response := 'timeout';
  elsif v_state <> 'ok' then
    return jsonb_build_object('outcome', v_state);
  end if;

  update dispatch_offers
     set response = p_response::offer_response, responded_at = p_at, close_note = p_note,
         decline_scope = case when p_response = 'declined' then coalesce(p_scope, 'order') end,
         slot_start = coalesce(slot_start, (select slot_start from orders where id = p_order_id))
   where order_id = p_order_id and master_id = p_master and response = 'pending';

  update orders set status = 'pending_dispatch', assigned_master_id = null
   where id = p_order_id and status = 'dispatched' and assigned_master_id = p_master;

  return jsonb_build_object('outcome', p_response);
end $$;

-- =====================================================================
-- 排程器：21:00 派單截止
--   隔天（或更早）時段的單在截止時還沒有人接 → 撤回派出中的通知、標記等待案主改時段
--   回傳要推播的訂單（info = mark_needs_reschedule 的回傳）
-- =====================================================================
create or replace function public.dispatch_cutoff_sweep(p_at timestamptz default now())
returns table (order_id uuid, customer_line_user_id text, info jsonb)
language plpgsql security definer set search_path = public as $$
declare
  s dispatch_settings;
  r record;
begin
  select * into s from dispatch_settings where id = 1;
  for r in
    select o.id from orders o
    where o.status in ('pending_dispatch', 'dispatched')
      and o.payment_status = 'authorized'
      and o.needs_reschedule_at is null
      and p_at >= taipei_ts((o.slot_start at time zone 'Asia/Taipei')::date - 1, s.dispatch_cutoff)
    for update
  loop
    update dispatch_offers set response = 'withdrawn', responded_at = p_at, close_note = '21:00 派單截止'
     where dispatch_offers.order_id = r.id and response = 'pending';
    info := mark_needs_reschedule(r.id, 'cutoff', p_at);
    order_id := r.id;
    customer_line_user_id := info ->> 'customer_line_user_id';
    return next;
  end loop;
end $$;

-- =====================================================================
-- 排程器：「沒有師傅能接」的單重新檢查（師傅開放了時段、調整了私人行程、或有新師傅加入）
--   redispatch  原時段現在有人能接 → 清掉等待狀態，同一次 tick 由 dispatch_expire 撿起來重新派單
--   reschedule  原時段還是沒人，但有其他時段可選 → 改回一般「等案主改時段」，推播案主
-- =====================================================================
create or replace function public.no_master_recheck(p_at timestamptz default now())
returns table (order_id uuid, kind text, info jsonb)
language plpgsql security definer set search_path = public as $$
declare
  s      dispatch_settings;
  r      record;
  v_opts int;
begin
  select * into s from dispatch_settings where id = 1;
  for r in
    select o.id, o.customer_id, o.slot_start, o.slot_end from orders o
    where o.no_master_until is not null and o.no_master_until > p_at
      and o.needs_reschedule_at is not null and o.status = 'pending_dispatch'
    for update
  loop
    order_id := r.id;
    if p_at < taipei_ts((r.slot_start at time zone 'Asia/Taipei')::date - 1, s.dispatch_cutoff)
       and exists (select 1 from dispatch_candidates(r.id)) then
      update orders set needs_reschedule_at = null, no_master_until = null where id = r.id;
      kind := 'redispatch';
      info := '{}';
      return next;
    else
      v_opts := reschedule_options(r.id, p_at);
      if v_opts > 0 then
        update orders set no_master_until = null, needs_reschedule_at = p_at where id = r.id;
        kind := 'reschedule';
        info := jsonb_build_object(
          'customer_line_user_id', (select line_user_id from users where id = r.customer_id),
          'slot_start', r.slot_start, 'slot_end', r.slot_end, 'options', v_opts);
        return next;
      end if;
    end if;
  end loop;
end $$;

-- =====================================================================
-- 排程器：自動撤單、解除預授權
--   一般「等案主改時段」：案主一直沒回應 → 原時段開始前（tick 每 5 分鐘，開始前 5 分鐘內處理）
--   「沒有師傅能接」：到 no_master_until 平台仍沒安排好
-- =====================================================================
create or replace function public.auto_cancel_unanswered(p_at timestamptz default now())
returns table (order_id uuid, customer_line_user_id text, no_master boolean)
language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  for r in
    select o.id, o.customer_id, o.no_master_until from orders o
    where o.needs_reschedule_at is not null
      and o.status = 'pending_dispatch'
      and (o.slot_start <= p_at + interval '5 minutes' or o.no_master_until <= p_at)
    for update
  loop
    update orders set status = 'cancelled', cancelled_at = p_at,
                      cancel_reason = case when r.no_master_until is not null
                        then '沒有師傅能接，平台未能在期限內安排（系統自動撤單）'
                        else '沒有師傅排得進，案主未在時段開始前回覆（系統自動撤單）' end
     where id = r.id;
    perform mock_void(r.id);
    order_id := r.id;
    customer_line_user_id := (select line_user_id from users where id = r.customer_id);
    no_master := r.no_master_until is not null;
    return next;
  end loop;
end $$;

-- =====================================================================
-- 案主：改時段（C-17）——改完也清掉「沒有師傅能接」
-- =====================================================================
create or replace function public.customer_reschedule(p_order_id uuid, p_slot_start timestamptz, p_slot_end timestamptz)
returns void
language plpgsql security definer set search_path = public as $$
declare
  o        orders;
  v_auth   timestamptz;
  c_days   constant int := 7;       -- 預授權有效天數（與 check_booking 相同，待 TapPay 確認）
begin
  select * into o from orders where id = p_order_id and customer_id = auth.uid() for update;
  if not found then raise exception '找不到這筆訂單' using errcode = 'P0002'; end if;
  if o.status <> 'pending_dispatch' or o.needs_reschedule_at is null then
    raise exception '這筆訂單目前不需要改時段' using errcode = 'check_violation';
  end if;

  select min(created_at) into v_auth from payment_events where order_id = p_order_id and action = 'authorize';
  if (p_slot_start at time zone 'Asia/Taipei')::date > (coalesce(v_auth, o.created_at) at time zone 'Asia/Taipei')::date + c_days then
    raise exception '新時段要在原預授權有效期限內（% 前）',
      to_char((coalesce(v_auth, o.created_at) at time zone 'Asia/Taipei')::date + c_days, 'MM/DD')
      using errcode = 'check_violation';
  end if;

  update orders
     set slot_start = p_slot_start, slot_end = p_slot_end,      -- trigger 會檢查一般下單規則
         needs_reschedule_at = null, no_master_until = null, reschedule_count = reschedule_count + 1
   where id = p_order_id;
end $$;

-- =====================================================================
-- 權限
-- =====================================================================
do $$
declare f text;
begin
  foreach f in array array[
    'offer_blocks(uuid,uuid,timestamptz)',
    'slot_has_master(text,text,double precision,double precision,int,timestamptz,timestamptz,uuid)',
    'dispatch_candidates(uuid)',
    'slot_availability(text,text,double precision,double precision,date,uuid)',
    'reschedule_options(uuid,timestamptz)', 'mark_needs_reschedule(uuid,text,timestamptz)',
    'dispatch_next(uuid,timestamptz)', 'offer_release(uuid,uuid,text,text,timestamptz,text)',
    'dispatch_cutoff_sweep(timestamptz)', 'no_master_recheck(timestamptz)', 'auto_cancel_unanswered(timestamptz)',
    'customer_reschedule(uuid,timestamptz,timestamptz)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

grant execute on function public.slot_availability(text, text, double precision, double precision, date, uuid)
  to authenticated;
grant execute on function public.customer_reschedule(uuid, timestamptz, timestamptz) to authenticated;
