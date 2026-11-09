-- =====================================================================
-- 011：前一晚排程、開始施工／完工、案主取消、後台取消標記（W4）
-- 對齊《MVP實作計劃》第六章「前一晚排程」「完工流程」「現場要求取消（跳單）流程」「收費規則」「金流介面」
--   - 前一晚 21:00 派單截止後，Edge Function dispatch 的 tick 依 route_targets 找出要排程的師傅，
--     用 route_payload 組 ORS 請求（與接單試排同一套組法），排完以 route_save 寫回
--   - 排進去的單 → 已排程（scheduled），記確切（預計）抵達時間 eta；排不進的單記 route_failed_at，留在已接單，
--     推播管理者手動處理（L1；L2 起觸發師傅無法前往流程）
--   - 過了 21:00 截止，師傅點舊通知也不能再接隔天的單（避免排程後又多一張沒排進路線的單）
--   - 開始施工只能在預約當天按（管理者測試帳號可以提前）；完工立即解除預授權、收媒合完成費（MVP／封測 $0）
--   - 案主取消：原因必填；只有「師傅已接單」且已過前一晚 21:00 才收 $300，其他一律免費（10/16 決定）
--   - 後台：取消列表與異常旗標、標記取消類型與應補償師傅金額
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 需要先跑過 007（以及舊資料庫的 009、010）。要跟新版 Edge Function dispatch 與前端一起上。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 欄位
-- ---------------------------------------------------------------------
alter table public.orders add column if not exists eta              timestamptz;  -- 前一晚排程的預計抵達時間（一定在時段內）
alter table public.orders add column if not exists scheduled_at     timestamptz;  -- 最近一次排進路線的時間
alter table public.orders add column if not exists eta_notified_at  timestamptz;  -- 最近一次推播案主抵達時間
alter table public.orders add column if not exists route_failed_at  timestamptz;  -- 前一晚排程排不進（留在已接單，後台人工處理）
alter table public.orders add column if not exists route_failed_note text;
alter table public.orders add column if not exists cancel_fee       int check (cancel_fee >= 0);  -- 取消時實際收取的金額
alter table public.orders add column if not exists cancelled_by     text;         -- customer / system / master_unable（017）
create index if not exists orders_cancelled_idx on public.orders (cancelled_at) where cancelled_at is not null;

alter table public.daily_routes add column if not exists depart_at        timestamptz;  -- 建議出發時間（ORS 會延後出發，避免早到空等）
alter table public.daily_routes add column if not exists failed_order_ids uuid[] not null default '{}';
alter table public.daily_routes add column if not exists notified_at      timestamptz;  -- 推播師傅的時間

alter table public.dispatch_settings add column if not exists cancel_free_until time not null default '21:00';  -- 前一晚幾點前取消免費
alter table public.dispatch_settings add column if not exists cancel_fee        int  not null default 300;      -- 取消費（＝預授權）
alter table public.dispatch_settings add column if not exists platform_fee      int  not null default 0;        -- 媒合完成費（MVP／封測 $0）

-- =====================================================================
-- 2. 假金流：請款（取消費）、收媒合完成費
-- =====================================================================
create or replace function public.mock_capture(p_order_id uuid, p_amount int)
returns void language plpgsql security definer set search_path = public as $$
begin
  update orders set payment_status = 'captured'
   where id = p_order_id and payment_status = 'authorized';
  if found then
    insert into payment_events (order_id, action, amount, ref, is_mock)
    values (p_order_id, 'capture', p_amount, (select payment_ref from orders where id = p_order_id), true);
  end if;
end $$;

-- 完工：先 void 預授權，再收媒合完成費（金額 0 也留一筆紀錄，狀態與正式版相同）
create or replace function public.mock_charge(p_order_id uuid, p_fee int)
returns void language plpgsql security definer set search_path = public as $$
begin
  update orders set payment_status = 'settled', platform_fee = p_fee
   where id = p_order_id and payment_status = 'voided';
  if found then
    insert into payment_events (order_id, action, amount, ref, is_mock)
    values (p_order_id, 'charge', p_fee, (select payment_ref from orders where id = p_order_id), true);
  end if;
end $$;

-- =====================================================================
-- 3. 派單截止後不能再接單
--   21:00 截止時 tick 會撤回還在等回覆的派單，但 tick 每 5 分鐘才跑一次；
--   這段空檔師傅點舊通知接單，訂單就不會進路線。offer_state 直接視為已暫停派單。
-- =====================================================================
create or replace function public.offer_state(p_order_id uuid, p_master uuid, p_at timestamptz default now())
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  s dispatch_settings;
  o orders;
  d dispatch_offers;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id;
  select * into d from dispatch_offers where order_id = p_order_id and master_id = p_master;
  if o.id is null or d.id is null then return 'not_offered'; end if;
  if o.assigned_master_id = p_master and o.status not in ('pending_dispatch', 'dispatched', 'cancelled') then
    return 'already_accepted';
  end if;
  if o.status = 'cancelled' then return 'cancelled'; end if;
  if d.response::text = 'pending' then
    if p_at >= taipei_ts((o.slot_start at time zone 'Asia/Taipei')::date - 1, s.dispatch_cutoff) then
      return 'cancelled';   -- 已過 21:00 派單截止（tick 稍後撤回並請案主改時段）
    end if;
    if d.deadline_at is not null and d.deadline_at <= p_at then return 'timeout'; end if;
    return 'ok';
  end if;
  if d.response::text = 'withdrawn' then return 'cancelled'; end if;
  return d.response::text;
end $$;

-- =====================================================================
-- 4. 前一晚排程
-- =====================================================================

-- 排程資料（Edge Function 組 ORS 請求用；格式與 trial_payload 的訂單相同）
--   當天已接、已排程的單（不含回報無法前往的），以及當天的私人行程
create or replace function public.route_payload(p_master uuid, p_date date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s  dispatch_settings;
  mp master_profiles;
begin
  select * into s from dispatch_settings where id = 1;
  select * into mp from master_profiles where user_id = p_master;
  return jsonb_build_object(
    'date', p_date,
    'master_id', p_master,
    'master_line_user_id', (select line_user_id from users where id = p_master),
    'start', jsonb_build_object('lat', mp.start_lat, 'lng', mp.start_lng),
    'stop_buffer_min', s.stop_buffer_min,
    'no_location_buffer_min', s.no_location_buffer_min,
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'lat', o.lat, 'lng', o.lng,
                                          'duration', coalesce(o.estimated_duration, o.default_duration, 60),
                                          'slot_start', o.slot_start, 'slot_end', o.slot_end,
                                          'category', (select name from category_defaults where code = o.category),
                                          'district', o.district) order by o.slot_start, o.id)
      from orders o
      where o.assigned_master_id = p_master
        and o.status in ('accepted', 'scheduled')
        and o.master_cancelled_at is null
        and (o.slot_start at time zone 'Asia/Taipei')::date = p_date), '[]'),
    'personal', coalesce((
      select jsonb_agg(jsonb_build_object('id', j.id, 'start', j.job_start, 'end', j.job_end,
                                          'has_location', j.lat is not null, 'note', j.note) order by j.job_start)
      from master_personal_jobs j
      where j.master_id = p_master
        and (j.job_start at time zone 'Asia/Taipei')::date <= p_date
        and (j.job_end   at time zone 'Asia/Taipei')::date >= p_date), '[]'));
end $$;

-- 要自動排程的師傅與日期（tick 用）
--   日期 d：今天或之後，且已過 d 前一晚的派單截止（21:00）
--   師傅：d 當天有「已接單、還沒排進路線」的單（排不進過的單不重試，交給管理者；管理者可手動重跑）
create or replace function public.route_targets(p_at timestamptz default now())
returns table (master_id uuid, route_date date)
language sql stable security definer set search_path = public as $$
  select distinct o.assigned_master_id, (o.slot_start at time zone 'Asia/Taipei')::date
  from orders o, dispatch_settings s
  where s.id = 1
    and o.status = 'accepted'
    and o.assigned_master_id is not null
    and o.route_failed_at is null
    and o.master_cancelled_at is null
    and (o.slot_start at time zone 'Asia/Taipei')::date >= (p_at at time zone 'Asia/Taipei')::date
    and p_at >= taipei_ts((o.slot_start at time zone 'Asia/Taipei')::date - 1, s.dispatch_cutoff)
  order by 2, 1;
$$;

-- 某天有單要排的師傅（管理者手動重跑用）
create or replace function public.route_masters(p_date date)
returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct o.assigned_master_id from orders o
  where o.status in ('accepted', 'scheduled') and o.assigned_master_id is not null
    and o.master_cancelled_at is null
    and (o.slot_start at time zone 'Asia/Taipei')::date = p_date;
$$;

-- 寫回排程結果
--   p_stops：[{seq, type:'order', order_id, eta, arrival, service_min, lat, lng} | {type:'personal', job_id, start, end}]
--   p_failed：[{order_id, note}]
--   eta 不在案主時段內（不應發生）也當作排不進
--   回傳：要推播的案主（抵達時間是新的或有變）、排不進的單、管理者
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
    if not found or o.status not in ('accepted', 'scheduled') then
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
        'customer_line_user_id', (select line_user_id from users where id = o.customer_id)));
    end if;
    v_stops := v_stops || jsonb_build_array(st);
  end loop;

  for f in select * from jsonb_array_elements(v_failed) loop
    update orders set status = 'accepted', eta = null, route_failed_at = p_at,
                      route_failed_note = coalesce(f ->> 'note', 'ORS 排不進案主時段')
     where id = (f ->> 'order_id')::uuid and assigned_master_id = p_master and status in ('accepted', 'scheduled');
    if found then
      v_ids := v_ids || (f ->> 'order_id')::uuid;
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
                 'address', x.address, 'category', (select name from category_defaults where code = x.category)))
               from orders x where x.id = any (v_ids)), '[]'),
    'admin_line_user_ids', case when cardinality(v_ids) > 0
      then (select coalesce(jsonb_agg(line_user_id order by line_user_id), '[]') from users where role = 'admin')
      else '[]'::jsonb end);
end $$;

-- 推播師傅後記錄
create or replace function public.route_mark_notified(p_master uuid, p_date date, p_at timestamptz default now())
returns void language sql security definer set search_path = public as $$
  update daily_routes set notified_at = p_at where master_id = p_master and route_date = p_date;
$$;

-- =====================================================================
-- 5. 開始施工、完工（M-07、C-09）
-- =====================================================================
-- p_force：管理者測試帳號可以在預約日以前按（正式使用只能當天）
create or replace function public.order_start(p_order_id uuid, p_master uuid, p_force boolean default false,
                                              p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o orders;
begin
  select * into o from orders where id = p_order_id and assigned_master_id = p_master for update;
  if not found then return jsonb_build_object('outcome', 'not_allowed'); end if;
  if o.status = 'in_progress' then return jsonb_build_object('outcome', 'already'); end if;
  if o.status not in ('accepted', 'scheduled', 'departed', 'arrived') or o.master_cancelled_at is not null then
    return jsonb_build_object('outcome', 'not_allowed');
  end if;
  if not p_force and (p_at at time zone 'Asia/Taipei')::date <> (o.slot_start at time zone 'Asia/Taipei')::date then
    return jsonb_build_object('outcome', 'not_today');
  end if;
  update orders set status = 'in_progress', started_at = p_at where id = p_order_id;
  return jsonb_build_object('outcome', 'started');
end $$;

create or replace function public.order_complete(p_order_id uuid, p_master uuid, p_amount int default null,
                                                 p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s dispatch_settings;
  o orders;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id and assigned_master_id = p_master for update;
  if not found then return jsonb_build_object('outcome', 'not_allowed'); end if;
  if o.status = 'completed' then return jsonb_build_object('outcome', 'already'); end if;
  if o.status <> 'in_progress' then return jsonb_build_object('outcome', 'not_started'); end if;
  if p_amount is not null and (p_amount < 0 or p_amount > 1000000) then
    raise exception '實收金額不正確' using errcode = 'check_violation';
  end if;
  update orders set status = 'completed', completed_at = p_at, recorded_amount = p_amount where id = p_order_id;
  perform mock_void(p_order_id);           -- 立即解除 $300 預授權
  perform mock_charge(p_order_id, s.platform_fee);
  return jsonb_build_object('outcome', 'completed', 'platform_fee', s.platform_fee,
    'customer_line_user_id', (select line_user_id from users where id = o.customer_id));
end $$;

-- =====================================================================
-- 6. 案主取消（C-08）
--   收費：師傅已接單（已接單之後的狀態）且已過預約日前一晚 21:00 → $300；其他一律免費
--     （21:00 派單截止後不會再有師傅接單，所以進入收費時段的單不是已接單，就是沒人接、等改時段；後者免費）
-- =====================================================================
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
  if not found then return null; end if;
  v_free := taipei_ts((o.slot_start at time zone 'Asia/Taipei')::date - 1, s.cancel_free_until);
  v_master := o.status in ('accepted', 'scheduled', 'departed', 'arrived', 'in_progress');
  return jsonb_build_object(
    'can_cancel', o.status in ('pending_dispatch', 'dispatched', 'accepted', 'scheduled', 'departed', 'arrived', 'in_progress'),
    'fee', case when v_master and p_at >= v_free and o.payment_status = 'authorized' then s.cancel_fee else 0 end,
    'free_until', v_free,
    'has_master', v_master,
    'platform_fee', s.platform_fee,
    'cancel_fee', s.cancel_fee);
end $$;

-- 案主本人查（取消頁顯示用；時間一律用伺服器現在時間）
create or replace function public.my_cancel_quote(p_order_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from orders where id = p_order_id and customer_id = auth.uid()) then
    raise exception '找不到這筆訂單' using errcode = 'P0002';
  end if;
  return cancel_quote(p_order_id, now());
end $$;

-- 取消（Edge Function 呼叫，之後推播師傅）
--   p_expected_fee：取消頁顯示的金額；跟現在算出來的不同（例如頁面停到過了 21:00）就不取消，請案主重新確認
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
  if not found then return jsonb_build_object('outcome', 'not_found'); end if;
  if o.status = 'cancelled' then return jsonb_build_object('outcome', 'already', 'fee', coalesce(o.cancel_fee, 0)); end if;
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

-- C-17 撤單也記下是案主取消、收費 0（不改既有行為）
create or replace function public.customer_withdraw(p_order_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update orders set status = 'cancelled', cancelled_at = now(), cancel_fee = 0, cancelled_by = 'customer',
                    cancel_reason = '沒有師傅排得進，案主撤單'
   where id = p_order_id and customer_id = auth.uid()
     and status = 'pending_dispatch' and needs_reschedule_at is not null;
  if not found then
    raise exception '這筆訂單目前不能用這個方式撤單' using errcode = 'check_violation';
  end if;
  perform mock_void(p_order_id);
end $$;

-- =====================================================================
-- 7. 後台：取消紀錄與異常旗標（A-02）
--   in_slot      取消時間在預約時段開始之後（現場取消）
--   late         過了前一晚 21:00 才取消（收 $300 的那種）
--   master_rate  這位師傅近 p_days 天接的單裡，被案主取消的比例
--   pair_count   同一組師傅＋案主近 p_days 天被取消的次數
-- =====================================================================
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
  if not is_admin() then raise exception '只有管理者可以看' using errcode = 'insufficient_privilege'; end if;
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
            and x.customer_id = o.customer_id and x.status = 'cancelled' and x.cancelled_at >= v_since)
  from orders o
  left join users mu on mu.id = o.assigned_master_id
  left join users cu on cu.id = o.customer_id
  where o.status = 'cancelled' and o.cancelled_at >= v_since
  order by o.cancelled_at desc;
end $$;

create or replace function public.admin_mark_cancel(p_order_id uuid, p_type public.cancel_type, p_comp_due int)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception '只有管理者可以標記' using errcode = 'insufficient_privilege'; end if;
  if p_comp_due is not null and p_comp_due < 0 then
    raise exception '補償金額不能是負數' using errcode = 'check_violation';
  end if;
  update orders set cancel_type = p_type, cancel_comp_due = p_comp_due
   where id = p_order_id and status = 'cancelled';
  if not found then raise exception '找不到這筆已取消的訂單' using errcode = 'P0002'; end if;
end $$;

-- =====================================================================
-- 8. 權限
-- =====================================================================
do $$
declare f text;
begin
  foreach f in array array[
    'mock_capture(uuid,int)', 'mock_charge(uuid,int)', 'offer_state(uuid,uuid,timestamptz)',
    'route_payload(uuid,date)', 'route_targets(timestamptz)', 'route_masters(date)',
    'route_save(uuid,date,jsonb,jsonb,timestamptz,int,timestamptz)', 'route_mark_notified(uuid,date,timestamptz)',
    'order_start(uuid,uuid,boolean,timestamptz)', 'order_complete(uuid,uuid,int,timestamptz)',
    'cancel_quote(uuid,timestamptz)', 'order_cancel_by_customer(uuid,uuid,text,int,timestamptz)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array[
    'my_cancel_quote(uuid)', 'admin_cancel_list(int)', 'admin_mark_cancel(uuid,public.cancel_type,int)']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

-- =====================================================================
-- 前端中文對照（補充）
--   orders.cancelled_by: customer 案主 / system（或空白）系統自動 / master_unable 師傅無法前往（017，不算案主自己取消）
--   daily_routes.stops：[{seq, type:'order', order_id, eta, arrival, service_min, lat, lng} | {type:'personal', job_id, start, end}]
-- =====================================================================
