-- =====================================================================
-- 003：服務區域設定表、預約時段設定表、下單時段檢查
-- 對齊 2026/10/07 版《MVP實作計劃》：
--   - 服務區域改為台中部分行政區，改用設定表，之後增減區域不用改程式
--   - 預約時段改為上午／下午／晚上三段（保證在時段內抵達）
--   - 每晚 19:00 後不開放隔天時段（10/11 由 21:00 改為 19:00，留時間派單；見 006）；只開放預授權有效天數內（目前 7 天）
--
-- 使用方式：已執行過 002 的資料庫，在 SQL Editor 把本檔「整份一次」貼上 → Run
-- 本檔可重複執行（有 if not exists / on conflict / or replace）
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. service_areas：服務區域設定表
--    要開放／關閉區域：Table Editor → service_areas → 改 is_active
-- ---------------------------------------------------------------------
create table if not exists public.service_areas (
  district   text primary key,                 -- 行政區名稱，例：西屯區
  city       text not null default '台中市',
  is_active  boolean not null default false,   -- true 才能下單
  sort_order int not null default 0
);

-- 台中市 29 區全部建好；預設先開放市區 8 區，其餘關閉（依實際師傅服務範圍調整）
insert into public.service_areas (district, is_active, sort_order) values
  ('中區', true, 10), ('東區', true, 20), ('南區', true, 30), ('西區', true, 40),
  ('北區', true, 50), ('西屯區', true, 60), ('南屯區', true, 70), ('北屯區', true, 80),
  ('豐原區', false, 110), ('東勢區', false, 120), ('大甲區', false, 130), ('清水區', false, 140),
  ('沙鹿區', false, 150), ('梧棲區', false, 160), ('后里區', false, 170), ('神岡區', false, 180),
  ('潭子區', false, 190), ('大雅區', false, 200), ('新社區', false, 210), ('石岡區', false, 220),
  ('外埔區', false, 230), ('大安區', false, 240), ('烏日區', false, 250), ('大肚區', false, 260),
  ('龍井區', false, 270), ('霧峰區', false, 280), ('太平區', false, 290), ('大里區', false, 300),
  ('和平區', false, 310)
on conflict (district) do nothing;

-- ---------------------------------------------------------------------
-- 2. time_slots：預約時段設定表（台灣 21:00 後基本不能施工）
-- ---------------------------------------------------------------------
create table if not exists public.time_slots (
  code       text primary key,          -- morning / afternoon / evening
  name       text not null,
  start_time time not null,             -- 台北時間
  end_time   time not null,
  sort_order int not null default 0,
  is_active  boolean not null default true,
  check (end_time > start_time)
);

insert into public.time_slots (code, name, start_time, end_time, sort_order) values
  ('morning',   '上午', '09:00', '12:00', 10),
  ('afternoon', '下午', '13:00', '17:00', 20),
  ('evening',   '晚上', '18:00', '21:00', 30)
on conflict (code) do nothing;

-- ---------------------------------------------------------------------
-- 3. orders.district：拿掉 002 寫死的「文山區／新店區」，改由 service_areas 決定
-- ---------------------------------------------------------------------
alter table public.orders drop constraint if exists orders_district_check;

-- ---------------------------------------------------------------------
-- 4. 下單規則檢查（集中在一個函式，前端也可以呼叫來預先檢查）
--    回傳 null 代表可以下單；否則回傳錯誤原因（中文，可直接顯示）
-- ---------------------------------------------------------------------
create or replace function public.check_booking(
  p_district   text,
  p_slot_start timestamptz,
  p_slot_end   timestamptz,
  p_at         timestamptz default now()          -- 測試時可指定「現在」
) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  c_max_days   constant int  := 7;                  -- 預授權有效天數（待 TapPay 確認）
  c_cutoff     constant time := '19:00';            -- 每晚 19:00 後不開放隔天（留 2 小時派單）
  v_today      date := (p_at at time zone 'Asia/Taipei')::date;
  v_now_time   time := (p_at at time zone 'Asia/Taipei')::time;
  v_slot_date  date := (p_slot_start at time zone 'Asia/Taipei')::date;
  v_start_time time := (p_slot_start at time zone 'Asia/Taipei')::time;
  v_end_time   time := (p_slot_end   at time zone 'Asia/Taipei')::time;
begin
  if not exists (select 1 from service_areas where district = p_district and is_active) then
    return '此行政區目前不在服務範圍';
  end if;

  if (p_slot_end at time zone 'Asia/Taipei')::date <> v_slot_date
     or not exists (select 1 from time_slots
                    where is_active and start_time = v_start_time and end_time = v_end_time) then
    return '預約時段必須是上午、下午或晚上其中一段';
  end if;

  if v_slot_date <= v_today then
    return '最早只能預約明天';                       -- 當天插單屬即時單，MVP 不支援
  end if;

  if v_slot_date = v_today + 1 and v_now_time >= c_cutoff then
    return '每晚 19:00 後不開放隔天時段，請改選後天以後';
  end if;

  if v_slot_date > v_today + c_max_days then
    return format('只能預約 %s 天內的時段', c_max_days);
  end if;

  return null;
end $$;

revoke execute on function public.check_booking(text, timestamptz, timestamptz, timestamptz) from public, anon;
grant  execute on function public.check_booking(text, timestamptz, timestamptz, timestamptz) to authenticated;

-- 新增訂單、或改期（改了行政區或時段）時自動檢查
create or replace function public.orders_validate_booking()
returns trigger language plpgsql as $$
declare v_err text;
begin
  if tg_op = 'INSERT'
     or new.district   is distinct from old.district
     or new.slot_start is distinct from old.slot_start
     or new.slot_end   is distinct from old.slot_end then
    v_err := public.check_booking(new.district, new.slot_start, new.slot_end);
    if v_err is not null then
      raise exception '%', v_err using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_orders_validate_booking on public.orders;
create trigger trg_orders_validate_booking
  before insert or update of district, slot_start, slot_end on public.orders
  for each row execute function public.orders_validate_booking();

-- ---------------------------------------------------------------------
-- 5. 權限：登入者可讀（下單頁要列出區域與時段）；修改只能從 Dashboard
-- ---------------------------------------------------------------------
revoke all on public.service_areas, public.time_slots from anon, authenticated;
grant select on public.service_areas, public.time_slots to authenticated;

alter table public.service_areas enable row level security;
alter table public.time_slots    enable row level security;

drop policy if exists service_areas_read on public.service_areas;
create policy service_areas_read on public.service_areas
  for select to authenticated using (true);

drop policy if exists time_slots_read on public.time_slots;
create policy time_slots_read on public.time_slots
  for select to authenticated using (true);

-- =====================================================================
-- 前端用法（參考）
--   列出可選區域：supabase.from('service_areas').select('district').eq('is_active', true).order('sort_order')
--   列出時段：    supabase.from('time_slots').select('*').eq('is_active', true).order('sort_order')
--   送出前預檢：  supabase.rpc('check_booking', { p_district, p_slot_start, p_slot_end })
--                 → data 為 null 表示可下單，否則是錯誤訊息
--   slot_start／slot_end 用台北時間組字串，例：'2026-10-09T13:00:00+08:00'
-- =====================================================================
