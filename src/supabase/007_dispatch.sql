-- =====================================================================
-- 007：派單資料層（W3）
-- 對齊《MVP實作計劃》第六章「派單與排程總覽」（2026/10/11 版）：
--   - 師傅每週可接時段（星期 × 上午／下午／晚上）
--   - 派單條件 1～5 全部在資料庫計算（估算，不呼叫 ORS）；時段頁「已排滿」共用同一個函式
--   - 一張單同一時間只派給一位師傅；30 分鐘未回應自動改派（只在 08:00～21:00 計時）
--   - 接單時 ORS 試排（由 Edge Function dispatch 呼叫 ORS），每次試排寫入 dispatch_trials
--   - 所有候選師傅都排不進、或隔天單到 21:00 還沒人接 → 推播案主改時段或撤單
--   - 案主一直沒回應 → 原時段開始前自動撤單、解除預授權
--   - 師傅拒絕分兩種：這個時段不行（改時段後可以再派）／不接這張單（10/15 決定，原 010 已併入）
--   - 改時段也沒有任何師傅能接 → 先通知管理者，到期仍沒安排好才自動撤單（10/15 決定）
--
-- 分工：
--   資料庫（本檔）：所有狀態流轉與判斷，函式只開放給 service_role（Edge Function）呼叫；
--                    案主改時段／撤單、時段頁「已排滿」開放給登入者（函式內檢查身分）。
--   Edge Function dispatch：呼叫 ORS、發 LINE 推播，再呼叫本檔函式寫入結果。
--   pg_cron（008）：每 5 分鐘呼叫 dispatch 的 tick（逾時改派、21:00 截止、自動撤單）。
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 需要先跑過 002、003、005（006 已併入 003）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Enum 新增值
--    ADD VALUE 在同一個交易裡不能馬上使用，所以下面只在 plpgsql 函式內使用（執行時才解析）
-- ---------------------------------------------------------------------
alter type public.offer_response add value if not exists 'timeout';        -- 30 分鐘未回應
alter type public.offer_response add value if not exists 'unschedulable';  -- 接單試排排不進（系統估錯，不算拒絕）
alter type public.offer_response add value if not exists 'withdrawn';      -- 派單撤回（21:00 截止、案主撤單等）
alter type public.payment_status add value if not exists 'voided';         -- 已取消授權、未收任何費用（撤單）

-- ---------------------------------------------------------------------
-- 1. dispatch_settings：派單估算係數（單列設定表）
--    係數都是初始值，之後依 dispatch_trials 的「估算 vs ORS」結果校正，改這張表即可，不用改程式。
-- ---------------------------------------------------------------------
create table if not exists public.dispatch_settings (
  id                     int primary key default 1 check (id = 1),
  detour_factor          numeric not null default 1.4,   -- 直線距離 × 繞路係數 ≈ 道路距離
  avg_speed_kmh          numeric not null default 30,    -- 市區平均車速
  stop_buffer_min        int     not null default 10,    -- 每站停車、上樓
  capacity_ratio         numeric not null default 0.8,   -- 時段長度的 80% 以內才算還有容量
  no_location_buffer_min int     not null default 30,    -- 沒有地點的私人行程，前後各加的交通緩衝
  offer_timeout_min      int     not null default 30,    -- 派單回應時限
  clock_start            time    not null default '08:00',  -- 回應時限只在這段時間計時
  clock_end              time    not null default '21:00',
  dispatch_cutoff        time    not null default '21:00',  -- 隔天單的派單截止（之後只排已接單的）
  no_master_grace_min    int     not null default 720,      -- 沒有師傅能接時，平台協助安排的時間（最晚到原時段開始前）
  updated_at             timestamptz not null default now()
);
alter table public.dispatch_settings add column if not exists no_master_grace_min int not null default 720;  -- 已建表的資料庫補欄位
insert into public.dispatch_settings (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 2. master_weekly_slots：師傅每週可接時段（M-01）
--    例：週二下午、週六上午。沒勾的時段不會收到派單。
--    （002 的 master_availability 是「指定日期」的時段，MVP 改用每週固定時段，師傅不用每週重填；
--      臨時不能接的時間用私人行程佔掉即可。master_availability 保留不用。）
-- ---------------------------------------------------------------------
create table if not exists public.master_weekly_slots (
  master_id  uuid not null references public.users (id) on delete cascade,
  weekday    smallint not null check (weekday between 0 and 6),   -- 0 = 週日（與 extract(dow) 相同）
  slot_code  text not null references public.time_slots (code),
  primary key (master_id, weekday, slot_code)
);

-- ---------------------------------------------------------------------
-- 3. dispatch_offers：回應期限與結束原因
-- ---------------------------------------------------------------------
alter table public.dispatch_offers add column if not exists deadline_at timestamptz;  -- 只在 08:00～21:00 計時滿 30 分鐘
alter table public.dispatch_offers add column if not exists close_note  text;         -- 例：拒絕、逾時、試排排不進、21:00 截止
alter table public.dispatch_offers add column if not exists slot_start    timestamptz;  -- 派出當時訂單的時段開始時間（條件 5 判斷同一時段）
alter table public.dispatch_offers add column if not exists decline_scope text;         -- 拒絕原因：slot 這個時段不行／order 不接這張單
alter table public.dispatch_offers drop constraint if exists dispatch_offers_decline_scope_check;
alter table public.dispatch_offers add constraint dispatch_offers_decline_scope_check
  check (decline_scope in ('slot', 'order'));

-- ---------------------------------------------------------------------
-- 4. dispatch_trials：每次接單試排一筆（第八章「估算準確度」指標）
-- ---------------------------------------------------------------------
create table if not exists public.dispatch_trials (
  id            bigint generated always as identity primary key,
  order_id      uuid not null references public.orders (id) on delete cascade,
  master_id     uuid not null references public.users (id) on delete cascade,
  estimated_ok  boolean,            -- Supabase 估算結果（接單當下重新估一次）
  ors_ok        boolean,            -- ORS 試排結果
  duration_used int,                -- 試排用的施工時間（分鐘）
  lengthened    boolean not null default false,   -- 師傅把施工時間調得比分類預設長
  outcome       text not null,      -- accepted / need_shorten / unschedulable / ors_error
  detail        jsonb not null default '{}',      -- ORS 回傳的未排入原因、暫定抵達時間等
  created_at    timestamptz not null default now()
);
create index if not exists dispatch_trials_order_idx on public.dispatch_trials (order_id, created_at);

-- ---------------------------------------------------------------------
-- 5. orders：等待案主改時段
-- ---------------------------------------------------------------------
alter table public.orders add column if not exists needs_reschedule_at timestamptz;  -- 已推播案主改時段或撤單
alter table public.orders add column if not exists reschedule_count    int not null default 0;
alter table public.orders add column if not exists accepted_at         timestamptz;
alter table public.orders add column if not exists no_master_until     timestamptz;  -- 沒有師傅能接：到這個時間還沒安排好就自動撤單
create index if not exists orders_needs_reschedule_idx on public.orders (needs_reschedule_at)
  where needs_reschedule_at is not null;

-- 回傳型別或參數在 10/15 改過：重複執行本檔時先刪掉舊版（避免留下兩個同名函式）
drop function if exists public.slot_availability(text, text, double precision, double precision, date);
drop function if exists public.offer_release(uuid, uuid, text, text, timestamptz);
drop function if exists public.dispatch_cutoff_sweep(timestamptz);
drop function if exists public.auto_cancel_unanswered(timestamptz);

-- =====================================================================
-- 共用小函式
-- =====================================================================

-- 兩點直線距離（公里）
create or replace function public.km_between(lat1 double precision, lng1 double precision,
                                              lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 6371 * 2 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

-- 施工邊界時間：max(預估 × 1.2, 預估 + 15 分)
create or replace function public.boundary_min(p_duration int)
returns int language sql immutable as $$
  select greatest(ceil(p_duration * 1.2)::int, p_duration + 15);
$$;

-- 台北日期＋時間 → timestamptz
create or replace function public.taipei_ts(p_date date, p_time time)
returns timestamptz language sql immutable as $$
  select (p_date + p_time) at time zone 'Asia/Taipei';
$$;

-- 派單回應期限：從 p_from 起，只在 clock_start～clock_end 計時，累積滿 offer_timeout_min 分鐘
create or replace function public.offer_deadline(p_from timestamptz)
returns timestamptz language plpgsql stable set search_path = public as $$
declare
  s        dispatch_settings;
  v_left   interval;
  v_t      timestamptz := p_from;
  v_day    date;
  v_time   time;
  v_avail  interval;
begin
  select * into s from dispatch_settings where id = 1;
  v_left := make_interval(mins => s.offer_timeout_min);
  loop
    v_day  := (v_t at time zone 'Asia/Taipei')::date;
    v_time := (v_t at time zone 'Asia/Taipei')::time;
    if v_time < s.clock_start then
      v_t := taipei_ts(v_day, s.clock_start);
    elsif v_time >= s.clock_end then
      v_t := taipei_ts(v_day + 1, s.clock_start);
      continue;
    end if;
    v_avail := taipei_ts(v_day, s.clock_end) - v_t;
    if v_left <= v_avail then
      return v_t + v_left;
    end if;
    v_left := v_left - v_avail;
    v_t := taipei_ts(v_day + 1, s.clock_start);
  end loop;
end $$;

-- 估算交通時間（分鐘）：直線距離 × 繞路係數 ÷ 平均車速
create or replace function public.est_drive_min(p_km double precision)
returns int language sql stable set search_path = public as $$
  select ceil(coalesce(p_km, 0) * s.detour_factor / s.avg_speed_kmh * 60)::int
  from dispatch_settings s where s.id = 1;
$$;

-- =====================================================================
-- 派單條件 4：時段容量估算（不呼叫 ORS）
--   師傅在這個時段已接、與已派出未回覆的訂單，每單算
--     施工邊界時間 ＋ 每站緩衝 ＋ 估算交通時間（到當天最近一個點：出發地或其他訂單）
--   加上私人行程佔用（無地點者前後各加緩衝）與新單，不超過時段長度 × capacity_ratio 才算有容量
--   p_exclude_order：重新估算某張已派給他的單時，不重複計算這張
-- =====================================================================
-- 師傅當天所有的點：出發地＋已派出／已接的訂單（排除 p_exclude_order），估交通「到最近一個點」用
create or replace function public.master_day_points(p_master uuid, p_day date, p_exclude_order uuid)
returns table (k text, lat double precision, lng double precision)
language sql stable security definer set search_path = public as $$
  select 'start', mp.start_lat, mp.start_lng from master_profiles mp
  where mp.user_id = p_master and mp.start_lat is not null
  union all
  select o.id::text, o.lat, o.lng from orders o
  where o.assigned_master_id = p_master
    and o.status in ('dispatched', 'accepted', 'scheduled')
    and (o.slot_start at time zone 'Asia/Taipei')::date = p_day
    and o.id is distinct from p_exclude_order
    and o.lat is not null;
$$;

create or replace function public.master_slot_estimate(
  p_master        uuid,
  p_slot_start    timestamptz,
  p_slot_end      timestamptz,
  p_lat           double precision,
  p_lng           double precision,
  p_duration      int,
  p_exclude_order uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s          dispatch_settings;
  v_day      date := (p_slot_start at time zone 'Asia/Taipei')::date;
  v_used     int;
  v_n        int;
  v_personal int;
  v_new      int;
  v_limit    int;
begin
  select * into s from dispatch_settings where id = 1;

  -- 這個時段已佔用的訂單：施工邊界＋每站緩衝＋到當天最近一個點（含新單）的估算車程
  select coalesce(sum(boundary_min(coalesce(o.estimated_duration, o.default_duration, 60))
                      + s.stop_buffer_min
                      + est_drive_min(least(
                          (select min(km_between(o.lat, o.lng, p.lat, p.lng))
                           from master_day_points(p_master, v_day, p_exclude_order) p where p.k <> o.id::text),
                          km_between(o.lat, o.lng, p_lat, p_lng)))), 0),
         count(*)
    into v_used, v_n
  from orders o
  where o.assigned_master_id = p_master
    and o.status in ('dispatched', 'accepted', 'scheduled')
    and o.slot_start = p_slot_start
    and o.id is distinct from p_exclude_order;

  -- 私人行程佔用：與時段重疊的分鐘數（沒有地點的前後各加緩衝）
  select coalesce(sum(greatest(0, extract(epoch from
           least(p_slot_end, j.job_end + b.buf) - greatest(p_slot_start, j.job_start - b.buf)) / 60)), 0)::int
    into v_personal
  from master_personal_jobs j
  cross join lateral (select case when j.lat is null then make_interval(mins => s.no_location_buffer_min)
                                  else interval '0' end as buf) b
  where j.master_id = p_master
    and j.job_start - b.buf < p_slot_end
    and j.job_end + b.buf > p_slot_start;

  -- 新單
  v_new := boundary_min(p_duration) + s.stop_buffer_min
           + est_drive_min((select min(km_between(p_lat, p_lng, p.lat, p.lng))
                            from master_day_points(p_master, v_day, p_exclude_order) p));
  v_limit := floor(extract(epoch from (p_slot_end - p_slot_start)) / 60 * s.capacity_ratio)::int;

  return jsonb_build_object(
    'ok', v_used + v_personal + v_new <= v_limit,
    'used_min', v_used, 'personal_min', v_personal, 'new_min', v_new,
    'limit_min', v_limit, 'orders_in_slot', v_n);
end $$;

-- =====================================================================
-- 派單條件 1～3（＋師傅資料完整、接單中）
-- =====================================================================
create or replace function public.master_basic_ok(
  p_master uuid, p_district text, p_category text, p_slot_start timestamptz
) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from master_profiles mp
    join master_weekly_slots w on w.master_id = mp.user_id
    join time_slots ts on ts.code = w.slot_code
    where mp.user_id = p_master
      and mp.is_accepting
      and mp.start_lat is not null and mp.start_lng is not null
      and coalesce(mp.business_address, '') <> ''                       -- 真實聯絡地址必填
      and p_district = any (mp.service_districts)                        -- 條件 1：服務區域
      and p_category = any (mp.skills)                                   -- 條件 3：技能
      and w.weekday = extract(dow from (p_slot_start at time zone 'Asia/Taipei'))::int
      and ts.start_time = (p_slot_start at time zone 'Asia/Taipei')::time  -- 條件 2：該時段有開放
  );
$$;

-- =====================================================================
-- 派單條件 5：這位師傅還能不能收到這張單的這個時段
--   不能：正在等他回覆或已接、逾時、拒絕「不接這張單」
--   同一個時段不能、換時段可以：拒絕「這個時段不行」、試排排不進、21:00 截止撤回（10/13、10/15 決定）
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
-- 假金流：解除預授權（撤單，不收任何費用）
-- =====================================================================
create or replace function public.mock_void(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update orders set payment_status = 'voided'
   where id = p_order_id and payment_status = 'authorized';
  if found then
    insert into payment_events (order_id, action, amount, ref, is_mock)
    values (p_order_id, 'void', 0, (select payment_ref from orders where id = p_order_id), true);
  end if;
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
--   no_master_until = 自動取消時間（預設 12 小時後，最晚原時段開始前），Edge Function 推播管理者與案主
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
--                   no_master_until 有值 = 改時段也沒有師傅能接 → Edge Function 推播管理者與案主
--                   否則 → Edge Function 推播案主改時段或撤單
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
-- 師傅開啟接單頁／按接單前：這張單現在對他來說是什麼狀態（防止重複接單，M-03）
--   ok / already_accepted / timeout / declined / unschedulable / cancelled / not_offered
-- =====================================================================
create or replace function public.offer_state(p_order_id uuid, p_master uuid, p_at timestamptz default now())
returns text
language plpgsql stable security definer set search_path = public as $$
declare
  o orders;
  d dispatch_offers;
begin
  select * into o from orders where id = p_order_id;
  select * into d from dispatch_offers where order_id = p_order_id and master_id = p_master;
  if o.id is null or d.id is null then return 'not_offered'; end if;
  if o.assigned_master_id = p_master and o.status not in ('pending_dispatch', 'dispatched', 'cancelled') then
    return 'already_accepted';
  end if;
  if o.status = 'cancelled' then return 'cancelled'; end if;
  if d.response::text = 'pending' then
    if d.deadline_at is not null and d.deadline_at <= p_at then return 'timeout'; end if;
    return 'ok';
  end if;
  if d.response::text = 'withdrawn' then return 'cancelled'; end if;
  return d.response::text;   -- timeout / declined / unschedulable / accepted（已被改派後才會到這裡）
end $$;

-- 師傅本人查自己的狀態（接單頁顯示用）
create or replace function public.my_offer_state(p_order_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select public.offer_state(p_order_id, auth.uid());
$$;

-- =====================================================================
-- 接單試排的資料（Edge Function 組 ORS 請求用；W4 前一晚排程共用同一套組法）
--   回傳：師傅出發地、當天已接的訂單（不含這張）、當天私人行程、這張單，以及當下的估算結果
-- =====================================================================
create or replace function public.trial_payload(p_order_id uuid, p_master uuid, p_duration int)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s     dispatch_settings;
  o     orders;
  mp    master_profiles;
  v_day date;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id;
  select * into mp from master_profiles where user_id = p_master;
  v_day := (o.slot_start at time zone 'Asia/Taipei')::date;

  return jsonb_build_object(
    'date', v_day,
    'start', jsonb_build_object('lat', mp.start_lat, 'lng', mp.start_lng),
    'stop_buffer_min', s.stop_buffer_min,
    'no_location_buffer_min', s.no_location_buffer_min,
    'order', jsonb_build_object('id', o.id, 'lat', o.lat, 'lng', o.lng, 'duration', p_duration,
                                'slot_start', o.slot_start, 'slot_end', o.slot_end),
    'others', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'lat', x.lat, 'lng', x.lng,
                                          'duration', coalesce(x.estimated_duration, x.default_duration, 60),
                                          'slot_start', x.slot_start, 'slot_end', x.slot_end) order by x.slot_start)
      from orders x
      where x.assigned_master_id = p_master and x.id <> o.id
        and x.status in ('accepted', 'scheduled')
        and (x.slot_start at time zone 'Asia/Taipei')::date = v_day), '[]'),
    'personal', coalesce((
      select jsonb_agg(jsonb_build_object('id', j.id, 'start', j.job_start, 'end', j.job_end,
                                          'has_location', j.lat is not null) order by j.job_start)
      from master_personal_jobs j
      where j.master_id = p_master
        and (j.job_start at time zone 'Asia/Taipei')::date <= v_day
        and (j.job_end   at time zone 'Asia/Taipei')::date >= v_day), '[]'),
    'estimate', master_slot_estimate(p_master, o.slot_start, o.slot_end, o.lat, o.lng, p_duration, o.id),
    'default_duration', o.default_duration);
end $$;

-- 記錄一次試排
create or replace function public.record_trial(
  p_order_id uuid, p_master uuid, p_estimated_ok boolean, p_ors_ok boolean,
  p_duration int, p_lengthened boolean, p_outcome text, p_detail jsonb
) returns void
language sql security definer set search_path = public as $$
  insert into dispatch_trials (order_id, master_id, estimated_ok, ors_ok, duration_used, lengthened, outcome, detail)
  values (p_order_id, p_master, p_estimated_ok, p_ors_ok, p_duration, p_lengthened, p_outcome, coalesce(p_detail, '{}'));
$$;

-- =====================================================================
-- 接單成功（ORS 試排排得進之後呼叫）
--   只更新「仍派給這位師傅、還在等待回應」的訂單；更新不到就回傳現在的狀態給前端顯示
-- =====================================================================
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
         master_note = nullif(trim(coalesce(p_note, '')), ''), accepted_at = p_at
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
-- 排程器（tick，每 5 分鐘）：逾時改派
--   回傳需要重新派單的訂單 id
-- =====================================================================
create or replace function public.dispatch_expire(p_at timestamptz default now())
returns setof uuid
language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  for r in
    select d.order_id, d.master_id from dispatch_offers d
    where d.response = 'pending' and d.deadline_at <= p_at
    order by d.deadline_at
  loop
    perform offer_release(r.order_id, r.master_id, 'timeout', '30 分鐘未回應', p_at);
  end loop;
  -- 逾時被收回的單，加上還在待派單、沒有派出中的單（例如剛下單時 Edge Function 呼叫失敗），都要（重新）派單
  return query
    select o.id from orders o
    where o.status = 'pending_dispatch' and o.payment_status = 'authorized'
      and o.needs_reschedule_at is null and o.slot_start > p_at;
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
-- 案主：改時段（C-17）
--   只能在「等待案主改時段」時改；新時段照一般下單規則（trigger 呼叫 check_booking），
--   且只能選在原預授權有效期限內（預授權後 7 天內）；沿用原預授權。
--   改完回到待派單（也清掉「沒有師傅能接」），前端再呼叫 Edge Function dispatch（kick）重新派單。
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

-- 預授權有效期限（改時段頁用：只顯示這天以前的日期）
create or replace function public.preauth_last_date(p_order_id uuid)
returns date
language sql stable security definer set search_path = public as $$
  select ((coalesce((select min(created_at) from payment_events
                     where order_id = o.id and action = 'authorize'), o.created_at)
           at time zone 'Asia/Taipei')::date + 7)
  from orders o where o.id = p_order_id and o.customer_id = auth.uid();
$$;

-- =====================================================================
-- 案主：撤單（C-17，不收費，立即解除預授權）
-- =====================================================================
create or replace function public.customer_withdraw(p_order_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update orders set status = 'cancelled', cancelled_at = now(),
                    cancel_reason = '沒有師傅排得進，案主撤單'
   where id = p_order_id and customer_id = auth.uid()
     and status = 'pending_dispatch' and needs_reschedule_at is not null;
  if not found then
    raise exception '這筆訂單目前不能用這個方式撤單' using errcode = 'check_violation';
  end if;
  perform mock_void(p_order_id);
end $$;

-- =====================================================================
-- 師傅：無法前往（M-08 L1 提示型）——只記錄，由 Edge Function 通知管理者
-- =====================================================================
create or replace function public.master_unable(p_order_id uuid, p_master uuid, p_reason text, p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(trim(p_reason), '') = '' then
    raise exception '請填寫原因' using errcode = 'check_violation';
  end if;
  update orders set master_cancelled_at = p_at, master_cancel_reason = trim(p_reason)
   where id = p_order_id and assigned_master_id = p_master
     and status in ('accepted', 'scheduled') and master_cancelled_at is null;
  if not found then
    return jsonb_build_object('outcome', 'not_allowed');
  end if;
  return jsonb_build_object('outcome', 'recorded',
    'admin_line_user_ids', (select coalesce(jsonb_agg(line_user_id), '[]') from users where role = 'admin'));
end $$;

-- =====================================================================
-- 權限
-- =====================================================================
-- 師傅資料：管理者也可以建立自己的師傅設定（一個帳號同時測案主與師傅）
drop policy if exists mp_insert on public.master_profiles;
create policy mp_insert on public.master_profiles for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.users where id = auth.uid() and role in ('master', 'admin'))
  );

revoke all on public.dispatch_settings, public.master_weekly_slots, public.dispatch_trials from anon, authenticated;
grant select on public.dispatch_settings to authenticated;
grant select, insert, delete on public.master_weekly_slots to authenticated;
grant select on public.dispatch_trials to authenticated;

alter table public.dispatch_settings   enable row level security;
alter table public.master_weekly_slots enable row level security;
alter table public.dispatch_trials     enable row level security;

drop policy if exists ds_select on public.dispatch_settings;
create policy ds_select on public.dispatch_settings for select to authenticated using (public.is_admin());

drop policy if exists mws_select on public.master_weekly_slots;
create policy mws_select on public.master_weekly_slots for select to authenticated
  using (master_id = auth.uid() or public.is_admin());
drop policy if exists mws_write on public.master_weekly_slots;
create policy mws_write on public.master_weekly_slots for all to authenticated
  using (master_id = auth.uid()) with check (master_id = auth.uid());

drop policy if exists trials_select on public.dispatch_trials;
create policy trials_select on public.dispatch_trials for select to authenticated using (public.is_admin());

-- 函式：先全部收回，再逐一開放
do $$
declare f text;
begin
  foreach f in array array[
    'km_between(double precision,double precision,double precision,double precision)',
    'boundary_min(int)', 'taipei_ts(date,time)', 'offer_deadline(timestamptz)', 'est_drive_min(double precision)',
    'master_day_points(uuid,date,uuid)',
    'master_slot_estimate(uuid,timestamptz,timestamptz,double precision,double precision,int,uuid)',
    'master_basic_ok(uuid,text,text,timestamptz)', 'offer_blocks(uuid,uuid,timestamptz)',
    'slot_has_master(text,text,double precision,double precision,int,timestamptz,timestamptz,uuid)',
    'dispatch_candidates(uuid)',
    'slot_availability(text,text,double precision,double precision,date,uuid)',
    'reschedule_options(uuid,timestamptz)', 'mark_needs_reschedule(uuid,text,timestamptz)',
    'mock_void(uuid)', 'dispatch_next(uuid,timestamptz)', 'offer_state(uuid,uuid,timestamptz)',
    'my_offer_state(uuid)', 'trial_payload(uuid,uuid,int)',
    'record_trial(uuid,uuid,boolean,boolean,int,boolean,text,jsonb)',
    'offer_accept(uuid,uuid,int,text,timestamptz)', 'offer_release(uuid,uuid,text,text,timestamptz,text)',
    'dispatch_expire(timestamptz)', 'dispatch_cutoff_sweep(timestamptz)', 'no_master_recheck(timestamptz)',
    'auto_cancel_unanswered(timestamptz)',
    'customer_reschedule(uuid,timestamptz,timestamptz)', 'preauth_last_date(uuid)', 'customer_withdraw(uuid)',
    'master_unable(uuid,uuid,text,timestamptz)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- 登入者可以呼叫的（函式內檢查身分）
grant execute on function public.slot_availability(text, text, double precision, double precision, date, uuid)
  to authenticated;
grant execute on function public.customer_reschedule(uuid, timestamptz, timestamptz) to authenticated;
grant execute on function public.customer_withdraw(uuid) to authenticated;
grant execute on function public.preauth_last_date(uuid) to authenticated;
grant execute on function public.my_offer_state(uuid) to authenticated;

-- =====================================================================
-- 前端中文對照（補充 002）
--   offer_response: pending 等待回應 / accepted 接受 / declined 拒絕 / timeout 逾時 /
--                   unschedulable 試排排不進 / withdrawn 撤回
--   decline_scope:  slot 這個時段不行 / order 不接這張單
--   payment_status: voided 已解除預授權（撤單，未收費）
-- =====================================================================
