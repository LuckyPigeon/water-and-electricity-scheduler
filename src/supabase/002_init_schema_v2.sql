-- =====================================================================
-- 水電預約小幫手 MVP — 初版資料表 v2（對齊 2026/10/05 版《MVP實作計劃》；10/06 加分類 domain）
-- 10/08 已併入 004（orders.place_id 欄位與 insert 權限）；全新專案跑本檔即可，不必再跑 004。
-- 使用方式：Supabase Dashboard → SQL Editor → 貼上整份 → Run
-- 適用於「全新、還沒跑過任何 schema」的專案。若已跑過 001，先執行檔尾的 DROP 區塊。
-- =====================================================================
--
-- 設計原則
-- 1. users.id 直接對應 auth.users.id，RLS 一律用 auth.uid() 判斷身分。
--    LIFF 登入 → Edge Function 驗證 LINE ID token → 建立／找到 auth user → 回傳 session。
-- 2. 前端（LIFF）只能「讀」、「新增訂單」、「改自己的設定／時段／私人行程／案主補充資訊」。
--    派單、接單、出發、抵達、開工、完工、取消、假金流 → 一律走 Edge Function（service_role），
--    使用者無法自己改 status / payment_status / assigned_master_id。
-- 3. 平常案主與師傅「看不到彼此電話」（計畫：不交換聯絡方式）；
--    只提供 counterpart_name() 取得對方姓名。交換聯絡方式留給第二層 contact_exchanges。
-- 4. 狀態值用英文 enum，中文顯示交給前端對照表（見檔尾）。
-- 5. 時間一律 timestamptz；查「隔天行程」用 at time zone 'Asia/Taipei'。
-- =====================================================================

create extension if not exists btree_gist;   -- 防止師傅時段重疊用

-- ---------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------
create type public.user_role as enum ('customer', 'master', 'admin');

create type public.order_status as enum (
  'pending_dispatch',  -- 待派單
  'dispatched',        -- 已派出
  'accepted',          -- 已接單
  'scheduled',         -- 已排程
  'departed',          -- 已出發
  'arrived',           -- 已抵達
  'in_progress',       -- 施工中
  'completed',         -- 已完工
  'cancelled'          -- 已取消
);

create type public.payment_status as enum (
  'unauthorized',      -- 未授權
  'authorized',        -- 已授權 $300
  'captured',          -- 已請款 $300（取消／失聯）
  'settled'            -- 已取消授權＋收取媒合完成費（封測 $0）
);

create type public.cancel_type as enum (
  'legit',                 -- 正當
  'suspicious',            -- 可疑（疑似跳單）
  'customer_unreachable',  -- 案主失聯
  'master_cancelled'       -- 師傅取消（無法前往後案主撤單）
);

-- 服務領域：媒合分數依領域計算（正式版），封測期間先用來累積各領域完成量
create type public.service_domain as enum (
  'water',     -- 水
  'electric',  -- 電
  'both'       -- 皆可（媒合分數取水、電平均；完成量同時計入水與電）
);

create type public.offer_response as enum ('pending', 'accepted', 'declined');

create type public.payment_action as enum ('authorize', 'capture', 'void', 'charge');

-- ---------------------------------------------------------------------
-- 共用：updated_at 自動更新
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- =====================================================================
-- 1. category_defaults：服務分類＋預設施工時間（之後依實際時間校正）
-- =====================================================================
create table public.category_defaults (
  code                 text primary key,
  name                 text not null,
  default_duration_min int  not null check (default_duration_min > 0),
  domain               public.service_domain not null,
  sort_order           int  not null default 0,
  is_active            boolean not null default true,
  updated_at           timestamptz not null default now()
);
create trigger trg_category_defaults_updated before update on public.category_defaults
  for each row execute function public.set_updated_at();

insert into public.category_defaults (code, name, default_duration_min, domain, sort_order) values
  ('faucet',  '水龍頭／水管', 30, 'water',    10),
  ('toilet',  '馬桶',         60, 'water',    20),
  ('drain',   '排水堵塞',     45, 'water',    30),
  ('heater',  '熱水器',       60, 'both',     40),   -- 電熱水器／瓦斯熱水器都有，先列皆可
  ('light',   '燈具',         45, 'electric', 50),
  ('outlet',  '插座／開關',   30, 'electric', 60),
  ('breaker', '跳電／配電',   60, 'electric', 70),
  ('other',   '其他',         60, 'both',     99);

-- =====================================================================
-- 2. users
-- =====================================================================
create table public.users (
  id           uuid primary key references auth.users (id) on delete cascade,
  line_user_id text not null unique,
  role         public.user_role not null default 'customer',
  name         text,
  phone        text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger trg_users_updated before update on public.users
  for each row execute function public.set_updated_at();

-- 是否為管理者（security definer，避免 RLS 自我遞迴）
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.users where id = auth.uid() and role = 'admin');
$$;

-- =====================================================================
-- 3. master_profiles：師傅設定
-- =====================================================================
create table public.master_profiles (
  user_id           uuid primary key references public.users (id) on delete cascade,
  service_districts text[] not null default '{}',   -- 例：{文山區,新店區}
  skills            text[] not null default '{}',   -- category_defaults.code
  start_address     text,                           -- 出發地點
  start_lat         double precision,
  start_lng         double precision,
  business_address  text,                           -- 真實聯絡地址（必填於設定頁，僅本人＋平台可見）
  is_accepting      boolean not null default true,  -- 暫停接單開關
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create trigger trg_master_profiles_updated before update on public.master_profiles
  for each row execute function public.set_updated_at();

-- =====================================================================
-- 4. master_availability：師傅開放可接的時段
-- =====================================================================
create table public.master_availability (
  id          bigint generated always as identity primary key,
  master_id   uuid not null references public.users (id) on delete cascade,
  slot_start  timestamptz not null,
  slot_end    timestamptz not null,
  created_at  timestamptz not null default now(),
  check (slot_end > slot_start),
  exclude using gist (master_id with =, tstzrange(slot_start, slot_end) with &&)  -- 不可重疊
);
create index on public.master_availability (master_id, slot_start);

-- =====================================================================
-- 5. master_personal_jobs：師傅私人行程（僅佔用時段，不納入排程）
--    沒有地點時，派單邏輯前後各加 30 分鐘緩衝
-- =====================================================================
create table public.master_personal_jobs (
  id          bigint generated always as identity primary key,
  master_id   uuid not null references public.users (id) on delete cascade,
  job_start   timestamptz not null,
  job_end     timestamptz not null,
  lat         double precision,            -- 選填
  lng         double precision,            -- 選填
  note        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (job_end > job_start)
);
create index on public.master_personal_jobs (master_id, job_start);
create trigger trg_personal_jobs_updated before update on public.master_personal_jobs
  for each row execute function public.set_updated_at();

-- =====================================================================
-- 6. orders
-- =====================================================================
create table public.orders (
  id                 uuid primary key default gen_random_uuid(),
  customer_id        uuid not null default auth.uid() references public.users (id),

  -- 下單內容
  category           text not null references public.category_defaults (code),
  description        text,
  district           text not null check (district in ('文山區', '新店區')),  -- MVP 限定
  address            text not null,
  lat                double precision,
  lng                double precision,
  place_id           text,                           -- Google place_id；lat/lng 最多快取 30 天，place_id 可永久保存
  property_info     jsonb not null default '{}',    -- 房屋資訊標籤：
  -- {"building":"公寓|電梯大樓|透天|鐵皮屋","elevator":true,"floor":5,"age":"10年內|10～30年|30年以上|不確定"}
  media_paths        text[] not null default '{}',   -- Storage 路徑（order-media bucket，私有）
  customer_note      text,                           -- 案主補充資訊（例：請按 5 樓）
  slot_start         timestamptz not null,
  slot_end           timestamptz not null,

  -- 施工時間
  default_duration   int,                            -- 分類預設（分鐘，下單時自動帶入）
  estimated_duration int,                            -- 師傅接單時調整後（分鐘）
  master_note        text,                           -- 師傅補充說明

  -- 狀態與指派
  status             public.order_status not null default 'pending_dispatch',
  assigned_master_id uuid references public.users (id),

  -- 施工當天（Patch 1 才會寫入，欄位先建好）
  departed_at             timestamptz,
  delay_minutes           int check (delay_minutes >= 0),
  arrived_at              timestamptz,
  arrived_lat             double precision,
  arrived_lng             double precision,
  unreachable_reported_at timestamptz,
  customer_notified_at    timestamptz,
  contact_released_at     timestamptz,
  started_at              timestamptz,               -- 開始施工打卡
  completed_at            timestamptz,               -- 完工打卡

  -- 金額與金流
  recorded_amount    int check (recorded_amount >= 0),  -- 師傅選填實收施工費（僅紀錄）
  platform_fee       int not null default 0 check (platform_fee >= 0),  -- MVP／封測 = 0
  payment_status     public.payment_status not null default 'unauthorized',
  payment_ref        text,

  -- 取消
  cancelled_at       timestamptz,
  cancel_reason      text,
  master_cancelled_at  timestamptz,                   -- 師傅按「無法前往」
  master_cancel_reason text,
  cancel_comp_due    int check (cancel_comp_due >= 0),  -- 應補償師傅金額（僅紀錄）
  cancel_type        public.cancel_type,                -- 後台標記

  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (slot_end > slot_start)
  -- 注意：slot_start～slot_end 是「案主可接受的時段」，不是實際施工時間。
  -- 同一位師傅可以在同一個時段內接多張順路單，實際順序與時間由前一晚排程決定，
  -- 所以這裡「不」加時段重疊限制；交通來得及與否交給派單邏輯（計畫第六章條件 4）判斷。
);
create index on public.orders (customer_id, created_at desc);
create index on public.orders (assigned_master_id, slot_start);
create index on public.orders (status);
create trigger trg_orders_updated before update on public.orders
  for each row execute function public.set_updated_at();

-- 新增訂單時帶入分類預設施工時間；estimated_duration 先等於預設值
create or replace function public.orders_fill_duration()
returns trigger language plpgsql as $$
begin
  if new.default_duration is null then
    select default_duration_min into new.default_duration
    from public.category_defaults where code = new.category;
  end if;
  if new.estimated_duration is null then
    new.estimated_duration := new.default_duration;
  end if;
  return new;
end $$;
create trigger trg_orders_fill_duration before insert on public.orders
  for each row execute function public.orders_fill_duration();

-- =====================================================================
-- 7. dispatch_offers：派單紀錄
-- =====================================================================
create table public.dispatch_offers (
  id           bigint generated always as identity primary key,
  order_id     uuid not null references public.orders (id) on delete cascade,
  master_id    uuid not null references public.users (id) on delete cascade,
  offered_at   timestamptz not null default now(),
  response     public.offer_response not null default 'pending',
  responded_at timestamptz,
  unique (order_id, master_id)              -- 同一張單不重複派給同一位師傅（派單條件 5）
);
create index on public.dispatch_offers (master_id, response);
create index on public.dispatch_offers (response, offered_at);   -- 後台「久未回應」列表

-- =====================================================================
-- 8. daily_routes：前一晚排程結果
-- =====================================================================
create table public.daily_routes (
  master_id       uuid not null references public.users (id) on delete cascade,
  route_date      date not null,
  stops           jsonb not null default '[]',
  -- stops 範例：
  -- [{"seq":1,"type":"order","order_id":"<uuid>","eta":"2026-10-20T09:30:00+08:00",
  --   "lat":24.98,"lng":121.54,"service_min":30},
  --  {"type":"personal","job_id":12,"start":"...","end":"..."}]
  total_drive_min int,
  generated_at    timestamptz not null default now(),
  primary key (master_id, route_date)
);

-- ---------------------------------------------------------------------
-- （額外）payment_events：假金流每一步留紀錄，方便測試追查
-- ---------------------------------------------------------------------
create table public.payment_events (
  id         bigint generated always as identity primary key,
  order_id   uuid not null references public.orders (id) on delete cascade,
  action     public.payment_action not null,
  amount     int not null default 0,
  ref        text,
  is_mock    boolean not null default true,
  created_at timestamptz not null default now()
);
create index on public.payment_events (order_id, created_at);

-- ---------------------------------------------------------------------
-- 取得訂單對方的姓名（不含電話）：案主看師傅名、師傅看案主名
-- ---------------------------------------------------------------------
create or replace function public.counterpart_name(p_order_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select u.name
  from public.orders o
  join public.users u
    on u.id = case when o.customer_id = auth.uid() then o.assigned_master_id
                   when o.assigned_master_id = auth.uid() then o.customer_id end
  where o.id = p_order_id;
$$;

-- =====================================================================
-- 權限（GRANT）＋ RLS
-- 未登入的 anon 一律不給；service_role（Edge Function）本來就略過 RLS。
-- 「自動 expose」給的預設權限在這裡全部收回，再逐一開放。
-- =====================================================================
revoke all on all tables in schema public from anon, authenticated;
revoke execute on function public.counterpart_name(uuid) from public, anon;
grant  execute on function public.counterpart_name(uuid) to authenticated;

grant select on public.category_defaults to authenticated;

grant select on public.users to authenticated;
grant update (name, phone) on public.users to authenticated;          -- 不能改 role

grant select, insert, update on public.master_profiles              to authenticated;
grant select, insert, update, delete on public.master_availability  to authenticated;
grant select, insert, update, delete on public.master_personal_jobs to authenticated;

grant select on public.orders to authenticated;
grant insert (category, description, district, address, lat, lng, place_id, property_info, media_paths,
              customer_note, slot_start, slot_end) on public.orders to authenticated;
grant update (customer_note) on public.orders to authenticated;      -- 案主補充資訊

grant select on public.dispatch_offers to authenticated;
grant select on public.daily_routes    to authenticated;
grant select on public.payment_events  to authenticated;

alter table public.category_defaults    enable row level security;
alter table public.users                enable row level security;
alter table public.master_profiles      enable row level security;
alter table public.master_availability  enable row level security;
alter table public.master_personal_jobs enable row level security;
alter table public.orders               enable row level security;
alter table public.dispatch_offers      enable row level security;
alter table public.daily_routes         enable row level security;
alter table public.payment_events       enable row level security;

-- category_defaults：登入者皆可讀
create policy categories_read on public.category_defaults
  for select to authenticated using (true);

-- users：只看得到自己；管理者全部（平常不交換聯絡方式）
create policy users_select on public.users for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy users_update_self on public.users for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- master_profiles：師傅本人可讀寫；管理者可讀
create policy mp_select on public.master_profiles for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy mp_insert on public.master_profiles for insert to authenticated
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.users where id = auth.uid() and role = 'master')
  );
create policy mp_update on public.master_profiles for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- master_availability / master_personal_jobs：師傅本人完整操作；管理者可讀
create policy ma_select on public.master_availability for select to authenticated
  using (master_id = auth.uid() or public.is_admin());
create policy ma_write on public.master_availability for all to authenticated
  using (master_id = auth.uid()) with check (master_id = auth.uid());

create policy mpj_select on public.master_personal_jobs for select to authenticated
  using (master_id = auth.uid() or public.is_admin());
create policy mpj_write on public.master_personal_jobs for all to authenticated
  using (master_id = auth.uid()) with check (master_id = auth.uid());

-- orders
--   案主：看自己的單、新增自己的單、改尚未結束訂單的補充資訊
--   師傅：看派給自己的單（含被派出、尚未回覆的）
--   管理者：全部
create policy orders_select on public.orders for select to authenticated using (
  customer_id = auth.uid()
  or assigned_master_id = auth.uid()
  or exists (select 1 from public.dispatch_offers d
             where d.order_id = orders.id and d.master_id = auth.uid())
  or public.is_admin()
);
create policy orders_insert on public.orders for insert to authenticated
  with check (customer_id = auth.uid());
create policy orders_update_note on public.orders for update to authenticated
  using (customer_id = auth.uid() and status not in ('completed', 'cancelled'))
  with check (customer_id = auth.uid());

-- dispatch_offers：師傅看自己的；管理者全部
create policy offers_select on public.dispatch_offers for select to authenticated
  using (master_id = auth.uid() or public.is_admin());

-- daily_routes：師傅看自己的；管理者全部
create policy routes_select on public.daily_routes for select to authenticated
  using (master_id = auth.uid() or public.is_admin());

-- payment_events：案主看自己訂單的；管理者全部
create policy pay_select on public.payment_events for select to authenticated using (
  public.is_admin()
  or exists (select 1 from public.orders o
             where o.id = payment_events.order_id and o.customer_id = auth.uid())
);

-- =====================================================================
-- Storage：訂單照片／影片（W2 上傳會用到）
-- 路徑規則：{customer_id}/{檔名}，例如 3f2a.../1730000000-leak.mp4
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('order-media', 'order-media', false, 52428800,   -- 50MB
        array['image/jpeg','image/png','image/heic','image/webp',
              'video/mp4','video/quicktime'])
on conflict (id) do nothing;

create policy media_insert_own on storage.objects for insert to authenticated
  with check (
    bucket_id = 'order-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy media_select on storage.objects for select to authenticated using (
  bucket_id = 'order-media'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or public.is_admin()
    or exists (
      select 1 from public.orders o
      where storage.objects.name = any (o.media_paths)
        and (o.assigned_master_id = auth.uid()
             or exists (select 1 from public.dispatch_offers d
                        where d.order_id = o.id and d.master_id = auth.uid()))
    )
  )
);

create policy media_delete_own on storage.objects for delete to authenticated
  using (
    bucket_id = 'order-media'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- =====================================================================
-- 前端中文對照（參考）
--   order_status:   pending_dispatch 待派單 / dispatched 已派出 / accepted 已接單 /
--                   scheduled 已排程 / departed 已出發 / arrived 已抵達 /
--                   in_progress 施工中 / completed 已完工 / cancelled 已取消
--   payment_status: unauthorized 未授權 / authorized 已授權 $300 /
--                   captured 已請款 $300 / settled 已取消授權＋收取媒合完成費
--   cancel_type:    legit 正當 / suspicious 可疑 / customer_unreachable 案主失聯 /
--                   master_cancelled 師傅取消
--   service_domain: water 水 / electric 電 / both 皆可
-- =====================================================================

-- =====================================================================
-- （需要重來時才用）清除全部，再重新執行本檔
-- =====================================================================
-- drop policy if exists media_insert_own on storage.objects;
-- drop policy if exists media_select     on storage.objects;
-- drop policy if exists media_delete_own on storage.objects;
-- drop table if exists public.payment_events, public.daily_routes, public.dispatch_offers,
--   public.orders, public.master_personal_jobs, public.master_availability,
--   public.master_profiles, public.users, public.category_defaults,
--   public.service_categories cascade;
-- drop function if exists public.counterpart_name(uuid), public.orders_fill_duration(),
--   public.is_admin(), public.set_updated_at() cascade;
-- drop type if exists public.service_domain, public.payment_action, public.offer_response, public.cancel_type,
--   public.payment_status, public.order_status, public.user_role cascade;
