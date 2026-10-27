-- =====================================================================
-- 013：時段備註、補充說明與補充資訊（第二層，10/22～10/27 同學回饋；C-04、C-07、C-11、M-03、M-04、M-06）
--
-- 改動：
--   1. orders.slot_note：案主下單時選填的時段備註（例：19:00 後才有空），限 50 字；只供師傅參考，不納入排程
--   2. orders.customer_note 限 100 字，新增 customer_note_at（案主最後一次修改補充資訊的時間，觸發器自動寫入）
--      orders.master_note 限 100 字（接單時填，接單後不能修改；舊資料超過 100 字的不檢查）
--   3. route_payload：每張單多帶 slot_note，以及「前一晚 21:00 前」填的 customer_note（附在師傅的明日路線推播）
--   4. route_save：要推播案主預計抵達時間的單，多帶 has_slot_note（推播加一句「備註僅供參考」）
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 需要先跑過 011、012。要跟新版 Edge Function dispatch 與前端一起上（前端送出 slot_note 前要先跑本檔）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 欄位與字數限制
-- ---------------------------------------------------------------------
alter table public.orders add column if not exists slot_note        text;
alter table public.orders add column if not exists customer_note_at timestamptz;

alter table public.orders drop constraint if exists orders_slot_note_len;
alter table public.orders add  constraint orders_slot_note_len check (char_length(slot_note) <= 50);
alter table public.orders drop constraint if exists orders_customer_note_len;
alter table public.orders add  constraint orders_customer_note_len check (char_length(customer_note) <= 100) not valid;
alter table public.orders drop constraint if exists orders_master_note_len;
alter table public.orders add  constraint orders_master_note_len check (char_length(master_note) <= 100) not valid;

grant insert (slot_note) on public.orders to authenticated;

-- 案主改補充資訊時記下時間（前一晚 21:00 前填的才附在師傅的明日路線推播）
create or replace function public.orders_customer_note_at()
returns trigger language plpgsql as $$
begin
  if new.customer_note is distinct from old.customer_note then
    new.customer_note := nullif(trim(coalesce(new.customer_note, '')), '');
    new.customer_note_at := now();
  end if;
  return new;
end $$;
drop trigger if exists trg_orders_customer_note_at on public.orders;
create trigger trg_orders_customer_note_at before update of customer_note on public.orders
  for each row execute function public.orders_customer_note_at();

-- ---------------------------------------------------------------------
-- 2. 排程資料：多帶時段備註、前一晚 21:00 前的補充資訊
-- ---------------------------------------------------------------------
create or replace function public.route_payload(p_master uuid, p_date date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s  dispatch_settings;
  mp master_profiles;
  v_note_deadline timestamptz := ((p_date - 1) + time '21:00') at time zone 'Asia/Taipei';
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
                                          'district', o.district,
                                          'slot_note', o.slot_note,
                                          'customer_note', case when o.customer_note_at < v_note_deadline
                                                                then o.customer_note end)
                       order by o.slot_start, o.id)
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

-- route_save：與 011 相同，只在 notify 多帶 has_slot_note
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
        'has_slot_note', o.slot_note is not null and trim(o.slot_note) <> '',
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
-- create or replace 會保留 011 設定的權限（只有 service_role 能執行）
