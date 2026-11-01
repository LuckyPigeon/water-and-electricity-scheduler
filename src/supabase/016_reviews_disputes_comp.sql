-- =====================================================================
-- 016：評價、回報問題、取消補償（第二層第三包；C-12、C-13、M-07、M-11、A-02、A-05）
--
-- 規則（11/1 定案）：
--   評價（C-12）
--     - 案主在完工後 14 天內評價（設定 review_window_days），一張單一則，送出後不能修改
--     - 1～5 星必填；標籤可複選、可不選；文字、私下回饋各最多 200 字；照片最多 3 張、不收影片
--     - 一般完工用施工標籤，只估價（estimate_only）用估價標籤（review_tags()）
--     - 標籤依星數分組（11/1 方案 B）：5 星只能選好的（前 5 個），1～4 星只能選壞的（後 5 個）
--     - 封測星數只收集，不顯示給任何一方：案主只看得到自己的評價，師傅看不到
--     - 照片只有上傳者看得到（沿用 order-media 的路徑規則 {使用者 id}/{檔名}）
--     - 完工到留評價的時間：檢視 review_stats 的 minutes_to_review（第八章、正式版評價窗口依據）
--   回報問題（C-13、M-11、A-05）
--     - 案主：完工的單從 completed_at 起算 14 天；取消且被收 $300 的單從 cancelled_at 起算 14 天
--       （取消的單只能選：師傅沒來或遲到、對 $300 有異議、私下要求改付現、被騷擾、其他）
--     - 師傅：自己完工的單、或接過後被取消的單，一樣 14 天（設定 dispute_window_days）
--     - 文字必填、最多 500 字；照片最多 6 張（含引用自己的評價照片）；同一張單可以回報多次
--     - 經 dispatch（dispute_create，service_role）送出，推播管理者；不通知對方（回應頁屬 Patch 2）
--     - 管理者在 Supabase 資料表 disputes（或檢視 dispute_list）查看與更新 status、admin_note
--   取消補償（A-02）
--     - 後台標記正當／案主失聯時預設帶 cancel_comp_default（$220），可疑帶 $0（前端預填，仍可改）
--     - 每月彙總：已請款（payment_status = captured）、類型為正當或案主失聯、cancel_comp_due > 0，
--       依取消時間（台北）的月份歸屬；每月 comp_payout_day（15 日）匯上個月的補償
--     - 師傅轉帳資料 master_payout_accounts：只有本人與管理者看得到
--     - 管理者轉帳後標記「已匯款」（comp_payouts，記下當時的金額）
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）。需要先跑過 011～015。
-- 部署順序：先跑本檔，再部署 dispatch（新版 dispatch 的「回報問題」會呼叫 dispute_create）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 設定值（dispatch_settings 單列設定表）
-- ---------------------------------------------------------------------
alter table public.dispatch_settings add column if not exists review_window_days  int not null default 14;
alter table public.dispatch_settings add column if not exists dispute_window_days int not null default 14;
alter table public.dispatch_settings add column if not exists cancel_comp_default int not null default 220;
alter table public.dispatch_settings add column if not exists comp_payout_day     int not null default 15;
do $$ begin
  alter table public.dispatch_settings add constraint dispatch_settings_payout_day_chk
    check (comp_payout_day between 1 and 28);   -- 28 以內，每個月都有這一天
exception when duplicate_object then null; end $$;
comment on column public.dispatch_settings.review_window_days  is '完工後幾天內可以評價（C-12）';
comment on column public.dispatch_settings.dispute_window_days is '完工或取消後幾天內可以回報問題（C-13、M-11）';
comment on column public.dispatch_settings.cancel_comp_default is '標記正當／案主失聯時預設帶入的應補償師傅金額（A-02）';
comment on column public.dispatch_settings.comp_payout_day     is '每月幾號匯上個月的出車補償（1～28）';

-- ---------------------------------------------------------------------
-- 2. 評價標籤（11/1 定案）：一般完工用施工標籤，只估價換掉跟施工有關的
--    陣列前 5 個是好的（5 星用）、後 5 個是壞的（1～4 星用）
-- ---------------------------------------------------------------------
create or replace function public.review_tags(p_estimate_only boolean)
returns text[] language sql immutable as $$
  select case when p_estimate_only
    then array['準時抵達','說明清楚','報價透明','好溝通','衣著整潔',
               '遲到','說明不清楚','報價不清楚','不溝通','態度惡劣']
    else array['準時抵達','細心','好溝通','衣著整潔','優良服務',
               '遲到','不溝通','有異味','粗心隨便','態度惡劣']
  end
$$;

-- ---------------------------------------------------------------------
-- 3. reviews：評價（案主評師傅；師傅評案主屬 Patch 2，同一張表）
-- ---------------------------------------------------------------------
create table if not exists public.reviews (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references public.orders (id) on delete cascade,
  reviewer_id      uuid not null references public.users (id) on delete cascade,
  reviewee_id      uuid references public.users (id) on delete set null,
  stars            smallint not null check (stars between 1 and 5),
  tags             text[] not null default '{}',
  text             text check (char_length(text) <= 200),
  photo_paths      text[] not null default '{}',               -- Storage 路徑，只有上傳者看得到
  private_feedback text check (char_length(private_feedback) <= 200),   -- 只給平台看
  estimate_only    boolean not null default false,            -- 評的是估價經驗（用估價標籤）
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (order_id, reviewer_id),
  check (cardinality(photo_paths) <= 3)
);
create index if not exists reviews_reviewee_idx on public.reviews (reviewee_id);

alter table public.reviews enable row level security;
revoke all on public.reviews from anon, authenticated;
grant select on public.reviews to authenticated;
drop policy if exists reviews_select_own on public.reviews;
create policy reviews_select_own on public.reviews for select to authenticated
  using (reviewer_id = auth.uid() or public.is_admin());   -- 被評的人看不到（封測不顯示）

-- 送出評價（案主）。送出後不能修改
create or replace function public.review_submit(p_order_id uuid, p_stars int, p_tags text[] default '{}',
                                                p_text text default null, p_photo_paths text[] default '{}',
                                                p_private text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s   dispatch_settings;
  o   orders;
  me  uuid := auth.uid();
  v_tags  text[];
  v_allowed text[];
  v_text  text := nullif(trim(coalesce(p_text, '')), '');
  v_priv  text := nullif(trim(coalesce(p_private, '')), '');
  v_paths text[] := coalesce(p_photo_paths, '{}');
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id and customer_id = me;
  if not found then return jsonb_build_object('outcome', 'not_allowed'); end if;
  if o.status <> 'completed' then return jsonb_build_object('outcome', 'not_completed'); end if;
  if exists (select 1 from reviews where order_id = p_order_id and reviewer_id = me) then
    return jsonb_build_object('outcome', 'already');
  end if;
  if now() >= o.completed_at + make_interval(days => s.review_window_days) then
    return jsonb_build_object('outcome', 'expired');
  end if;
  if p_stars is null or p_stars not between 1 and 5 then
    raise exception '請選擇星數' using errcode = 'check_violation';
  end if;
  -- 去重，並照標籤清單的順序存（好的、壞的各自的固定順序）
  select coalesce(array_agg(t order by array_position(review_tags(o.estimate_only), t) nulls last, t), '{}')
    into v_tags from (select distinct unnest(coalesce(p_tags, '{}')) t) x;
  -- 5 星只能選好的、1～4 星只能選壞的
  v_allowed := case when p_stars = 5 then (review_tags(o.estimate_only))[1:5]
                    else (review_tags(o.estimate_only))[6:10] end;
  if not v_tags <@ v_allowed then
    raise exception '標籤不正確' using errcode = 'check_violation';
  end if;
  if char_length(v_text) > 200 or char_length(v_priv) > 200 then
    raise exception '文字最多 200 字' using errcode = 'check_violation';
  end if;
  if cardinality(v_paths) > 3 then
    raise exception '照片最多 3 張' using errcode = 'check_violation';
  end if;
  if exists (select 1 from unnest(v_paths) p where split_part(p, '/', 1) <> me::text) then
    raise exception '照片路徑不正確' using errcode = 'check_violation';
  end if;

  insert into reviews (order_id, reviewer_id, reviewee_id, stars, tags, text, photo_paths, private_feedback,
                       estimate_only)
  values (p_order_id, me, o.assigned_master_id, p_stars, v_tags, v_text, v_paths, v_priv, o.estimate_only);
  return jsonb_build_object('outcome', 'submitted');
end $$;

-- 完工到留評價的時間、星數與標籤（第八章；只給 SQL Editor 查）
--   用法：select * from review_stats order by created_at desc;
create or replace view public.review_stats with (security_invoker = true) as
select r.order_id, r.created_at, r.stars, r.tags, r.estimate_only,
       (r.text is not null)                                          as has_text,
       cardinality(r.photo_paths)                                    as photos,
       (r.private_feedback is not null)                              as has_private,
       round(extract(epoch from r.created_at - o.completed_at) / 60)::int as minutes_to_review,
       r.reviewee_id                                                 as master_id,
       mu.name                                                       as master_name
  from public.reviews r
  join public.orders o on o.id = r.order_id
  left join public.users mu on mu.id = r.reviewee_id;
revoke all on public.review_stats from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. disputes：回報問題（欄位照《理想階段計劃》第五章；師傅回應、聯絡方式交換屬 Patch 2）
-- ---------------------------------------------------------------------
create table if not exists public.disputes (
  id              uuid primary key default gen_random_uuid(),
  order_id        uuid not null references public.orders (id) on delete cascade,
  reporter_id     uuid not null references public.users (id) on delete cascade,
  reporter_role   text not null check (reporter_role in ('customer', 'master')),
  type            text not null,
  description     text not null check (char_length(description) between 1 and 500),
  media_paths     text[] not null default '{}' check (cardinality(media_paths) <= 6),  -- 只有上傳者看得到
  want_contact    boolean not null default false,              -- Patch 2：需要直接聯絡對方
  status          text not null default 'open'
                  check (status in ('open', 'responding', 'repairing', 'escalated', 'closed')),
  master_response text,
  response_due_at timestamptz,                                 -- 師傅 48 小時內回應（人工追蹤）
  responded_at    timestamptz,
  resolution      text,
  admin_note      text,
  created_at      timestamptz not null default now(),
  closed_at       timestamptz
);
create index if not exists disputes_order_idx on public.disputes (order_id);
create index if not exists disputes_open_idx on public.disputes (created_at) where status <> 'closed';
comment on column public.disputes.status is
  'open 已提出 / responding 師傅回應中 / repairing 回修中 / escalated 平台介入 / closed 已結案（管理者在資料表改）';

alter table public.disputes enable row level security;
revoke all on public.disputes from anon, authenticated;
grant select on public.disputes to authenticated;
drop policy if exists disputes_select_own on public.disputes;
create policy disputes_select_own on public.disputes for select to authenticated
  using (reporter_id = auth.uid() or public.is_admin());   -- 被回報的一方看不到（回應頁屬 Patch 2）

-- 分類（11/1 定案）。kind：completed 完工的單、cancelled 取消的單（案主：被收 $300；師傅：接過後被取消）
create or replace function public.dispute_types(p_role text, p_kind text)
returns table (code text, label text)
language sql immutable as $$
  select t.code, t.label from (values
    ('customer', 'quality',          '問題復發或施工品質不好',               1, true,  false),
    ('customer', 'price',            '收費跟報價不符／現場加價',             2, true,  false),
    ('customer', 'damage',           '物品損壞或弄髒',                       3, true,  false),
    ('customer', 'no_show',          '師傅沒來、遲到很久或態度不好',         4, true,  true),
    ('customer', 'fee_300',          '對被收 $300 有異議（含失聯認定）',     5, true,  true),
    ('customer', 'bypass',           '師傅私下要我取消、改付現金',           6, true,  true),
    ('customer', 'harassment',       '施工後被師傅私下騷擾',                 7, true,  true),
    ('customer', 'other',            '其他',                                 8, true,  true),
    ('master',   'unpaid',           '案主拒付或少付施工費',                 1, true,  true),
    ('master',   'info_mismatch',    '現場狀況跟下單資訊不符',               2, true,  true),
    ('master',   'safety',           '安全疑慮',                             3, true,  true),
    ('master',   'harassment',       '騷擾',                                 4, true,  true),
    ('master',   'extra_unpaid',     '案主要求加做卻不付錢',                 5, true,  true),
    ('master',   'other',            '其他',                                 6, true,  true)
  ) as t(role, code, label, seq, on_completed, on_cancelled)
  where t.role = p_role
    and ((p_kind = 'completed' and t.on_completed) or (p_kind = 'cancelled' and t.on_cancelled))
  order by t.seq
$$;

-- 這張單現在能不能回報、以誰的身分、到什麼時候（前端與 dispute_create 共用）
--   回傳 null：不能回報（不是自己的單、還沒完工、免費取消、已超過期限）
create or replace function public.dispute_window(p_order_id uuid, p_user uuid, p_at timestamptz default now())
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s  dispatch_settings;
  o  orders;
  v_role text;
  v_kind text;
  v_from timestamptz;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id;
  if not found or p_user is null then return null; end if;
  if o.customer_id = p_user then
    v_role := 'customer';
  elsif o.assigned_master_id = p_user then
    v_role := 'master';
  else
    return null;
  end if;

  if o.status = 'completed' then
    v_kind := 'completed';
    v_from := o.completed_at;
  elsif o.status = 'cancelled' and v_role = 'customer' and o.payment_status = 'captured' then
    v_kind := 'cancelled';                     -- 被收 $300 的取消
    v_from := o.cancelled_at;
  elsif o.status = 'cancelled' and v_role = 'master' then
    v_kind := 'cancelled';                     -- 接過後被取消（assigned_master_id 有保留才會到這裡）
    v_from := o.cancelled_at;
  else
    return null;
  end if;
  if v_from is null or p_at >= v_from + make_interval(days => s.dispute_window_days) then
    return null;
  end if;
  return jsonb_build_object('role', v_role, 'kind', v_kind,
    'until', v_from + make_interval(days => s.dispute_window_days));
end $$;

-- 送出回報（dispatch 以 service_role 呼叫，之後推播管理者）
create or replace function public.dispute_create(p_order_id uuid, p_reporter uuid, p_type text, p_description text,
                                                 p_media_paths text[] default '{}', p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  w  jsonb := dispute_window(p_order_id, p_reporter, p_at);
  o  orders;
  v_desc  text := trim(coalesce(p_description, ''));
  v_paths text[] := coalesce(p_media_paths, '{}');
  v_label text;
  v_id    uuid;
begin
  if w is null then return jsonb_build_object('outcome', 'not_allowed'); end if;
  select label into v_label from dispute_types(w ->> 'role', w ->> 'kind') where code = p_type;
  if v_label is null then
    raise exception '請選擇問題類型' using errcode = 'check_violation';
  end if;
  if v_desc = '' then
    raise exception '請寫下發生了什麼事' using errcode = 'check_violation';
  end if;
  if char_length(v_desc) > 500 then
    raise exception '說明最多 500 字' using errcode = 'check_violation';
  end if;
  if cardinality(v_paths) > 6 then
    raise exception '照片最多 6 張' using errcode = 'check_violation';
  end if;
  if exists (select 1 from unnest(v_paths) p where split_part(p, '/', 1) <> p_reporter::text) then
    raise exception '照片路徑不正確' using errcode = 'check_violation';
  end if;

  select * into o from orders where id = p_order_id;
  insert into disputes (order_id, reporter_id, reporter_role, type, description, media_paths, response_due_at, created_at)
  values (p_order_id, p_reporter, w ->> 'role', p_type, v_desc, v_paths, p_at + interval '48 hours', p_at)
  returning id into v_id;

  return jsonb_build_object('outcome', 'created', 'dispute_id', v_id,
    'role', w ->> 'role', 'type_label', v_label,
    'category', (select name from category_defaults where code = o.category), 'district', o.district,
    'slot_start', o.slot_start, 'slot_end', o.slot_end,
    'admin_line_user_ids', (select coalesce(jsonb_agg(line_user_id), '[]') from users where role = 'admin'));
end $$;

-- 管理者在 SQL Editor／Table Editor 看回報（A-05 L2）
--   用法：select * from dispute_list where status <> 'closed';
create or replace view public.dispute_list with (security_invoker = true) as
select d.id, d.created_at, d.status, d.reporter_role,
       coalesce((select t.label from dispute_types(d.reporter_role, 'completed') t where t.code = d.type),
                (select t.label from dispute_types(d.reporter_role, 'cancelled') t where t.code = d.type),
                d.type)                                             as type_label,
       d.description, cardinality(d.media_paths)                    as photos,
       d.response_due_at, d.admin_note, d.closed_at,
       d.order_id, upper(left(d.order_id::text, 8))                  as order_no,
       o.status                                                     as order_status, o.district,
       ru.name as reporter_name, cu.name as customer_name, mu.name as master_name
  from public.disputes d
  join public.orders o on o.id = d.order_id
  left join public.users ru on ru.id = d.reporter_id
  left join public.users cu on cu.id = o.customer_id
  left join public.users mu on mu.id = o.assigned_master_id;
revoke all on public.dispute_list from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. 預約內容頁：評價與回報的狀態（案主、師傅共用；只看得到自己的評價與回報）
-- ---------------------------------------------------------------------
create or replace function public.order_feedback_state(p_order_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s  dispatch_settings;
  o  orders;
  me uuid := auth.uid();
  r  reviews;
  v_review text;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id and (customer_id = me or assigned_master_id = me);
  if not found then return null; end if;
  select * into r from reviews where order_id = p_order_id and reviewer_id = me;

  v_review := case
    when o.customer_id <> me or o.status <> 'completed' then null       -- 師傅評案主屬 Patch 2
    when r.id is not null then 'done'
    when now() >= o.completed_at + make_interval(days => s.review_window_days) then 'expired'
    else 'open' end;

  return jsonb_build_object(
    'review', v_review,
    'review_until', case when o.status = 'completed'
      then o.completed_at + make_interval(days => s.review_window_days) end,
    'estimate_only', o.estimate_only,
    'tags', to_jsonb(review_tags(o.estimate_only)),
    'my_review', case when r.id is null then null else jsonb_build_object(
      'stars', r.stars, 'tags', r.tags, 'text', r.text, 'photo_paths', r.photo_paths,
      'private_feedback', r.private_feedback, 'created_at', r.created_at) end,
    'dispute', dispute_window(p_order_id, me),
    'dispute_types', (select coalesce(jsonb_agg(jsonb_build_object('code', t.code, 'label', t.label)), '[]')
                        from dispute_types(dispute_window(p_order_id, me) ->> 'role',
                                           dispute_window(p_order_id, me) ->> 'kind') t),
    'my_disputes', (select coalesce(jsonb_agg(jsonb_build_object('created_at', d.created_at, 'type', d.type,
                                     'status', d.status) order by d.created_at), '[]')
                      from disputes d where d.order_id = p_order_id and d.reporter_id = me));
end $$;

-- ---------------------------------------------------------------------
-- 6. 取消補償（A-02 L2）
-- ---------------------------------------------------------------------
-- 師傅轉帳資料：只有本人與管理者看得到
create table if not exists public.master_payout_accounts (
  master_id    uuid primary key references public.users (id) on delete cascade,
  bank_code    text not null check (bank_code ~ '^[0-9]{3}$'),
  account_no   text not null check (account_no ~ '^[0-9]{10,16}$'),
  account_name text not null check (char_length(trim(account_name)) between 1 and 50),
  updated_at   timestamptz not null default now()
);
drop trigger if exists trg_payout_accounts_updated on public.master_payout_accounts;
create trigger trg_payout_accounts_updated before update on public.master_payout_accounts
  for each row execute function public.set_updated_at();
alter table public.master_payout_accounts enable row level security;
revoke all on public.master_payout_accounts from anon, authenticated;
grant select, insert, update on public.master_payout_accounts to authenticated;
drop policy if exists payout_select on public.master_payout_accounts;
create policy payout_select on public.master_payout_accounts for select to authenticated
  using (master_id = auth.uid() or public.is_admin());
drop policy if exists payout_insert on public.master_payout_accounts;
create policy payout_insert on public.master_payout_accounts for insert to authenticated
  with check (master_id = auth.uid());
drop policy if exists payout_update on public.master_payout_accounts;
create policy payout_update on public.master_payout_accounts for update to authenticated
  using (master_id = auth.uid()) with check (master_id = auth.uid());

-- 已匯款紀錄：每位師傅每個月一筆，記下標記當時的金額
create table if not exists public.comp_payouts (
  master_id uuid not null references public.users (id) on delete cascade,
  month     date not null check (extract(day from month) = 1),   -- 補償所屬月份（取消時間的月份）的 1 號
  amount    int  not null check (amount >= 0),
  paid_at   timestamptz not null default now(),
  paid_by   uuid references public.users (id),
  primary key (master_id, month)
);
alter table public.comp_payouts enable row level security;
revoke all on public.comp_payouts from anon, authenticated;
grant select on public.comp_payouts to authenticated;
drop policy if exists comp_payouts_select on public.comp_payouts;
create policy comp_payouts_select on public.comp_payouts for select to authenticated
  using (master_id = auth.uid() or public.is_admin());

-- 月份（台北）的 1 號
create or replace function public.taipei_month(p_at timestamptz)
returns date language sql immutable as $$
  select date_trunc('month', p_at at time zone 'Asia/Taipei')::date
$$;

-- 某月份補償的匯款日：下個月的 comp_payout_day
create or replace function public.comp_payout_date(p_month date)
returns date language sql stable security definer set search_path = public as $$
  select (date_trunc('month', p_month) + interval '1 month')::date
         + ((select comp_payout_day from dispatch_settings where id = 1) - 1)
$$;

-- 列入補償的取消單（已請款確定）
create or replace view public.comp_orders with (security_invoker = true) as
select o.id as order_id, o.assigned_master_id as master_id, taipei_month(o.cancelled_at) as month,
       o.cancelled_at, o.cancel_type, o.cancel_comp_due as amount
  from public.orders o
 where o.status = 'cancelled' and o.payment_status = 'captured'
   and o.cancel_type in ('legit', 'customer_unreachable')
   and o.cancel_comp_due > 0 and o.assigned_master_id is not null;
revoke all on public.comp_orders from public, anon, authenticated;

-- 後台：某月份的補償彙總（每位師傅的金額、轉帳資料、是否已匯款）
create or replace function public.admin_comp_month(p_month date)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
begin
  if not is_admin() then raise exception '只有管理者可以看' using errcode = 'insufficient_privilege'; end if;
  return jsonb_build_object(
    'month', v_month,
    'payout_date', comp_payout_date(v_month),
    'total', (select coalesce(sum(amount), 0) from comp_orders where month = v_month),
    -- 已請款但還沒標記類型的單：標記前不列入
    'unmarked', (select count(*) from orders o where o.status = 'cancelled' and o.payment_status = 'captured'
                   and o.cancel_type is null and taipei_month(o.cancelled_at) = v_month),
    'masters', (select coalesce(jsonb_agg(m order by m ->> 'name'), '[]') from (
      select jsonb_build_object(
        'master_id', c.master_id, 'name', u.name, 'amount', sum(c.amount), 'count', count(*),
        'bank_code', a.bank_code, 'account_no', a.account_no, 'account_name', a.account_name,
        'paid_at', p.paid_at, 'paid_amount', p.amount,
        'orders', jsonb_agg(jsonb_build_object(
          'order_id', c.order_id, 'cancelled_at', c.cancelled_at, 'cancel_type', c.cancel_type, 'amount', c.amount,
          -- 案主對 $300 有異議、還沒結案：提醒管理者先確認
          'fee_disputed', exists (select 1 from disputes d where d.order_id = c.order_id and d.type = 'fee_300'
                                    and d.status <> 'closed'))
          order by c.cancelled_at)) as m
        from comp_orders c
        join users u on u.id = c.master_id
        left join master_payout_accounts a on a.master_id = c.master_id
        left join comp_payouts p on p.master_id = c.master_id and p.month = v_month
       where c.month = v_month
       group by c.master_id, u.name, a.bank_code, a.account_no, a.account_name, p.paid_at, p.amount) x(m)));
end $$;

-- 後台：標記／取消標記「已匯款」（記下當時的金額）
create or replace function public.admin_comp_mark_paid(p_master uuid, p_month date, p_paid boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_amount int;
begin
  if not is_admin() then raise exception '只有管理者可以標記' using errcode = 'insufficient_privilege'; end if;
  if not p_paid then
    delete from comp_payouts where master_id = p_master and month = v_month;
    return jsonb_build_object('outcome', 'unpaid');
  end if;
  select coalesce(sum(amount), 0) into v_amount from comp_orders where master_id = p_master and month = v_month;
  if v_amount = 0 then return jsonb_build_object('outcome', 'nothing'); end if;
  insert into comp_payouts (master_id, month, amount, paid_by) values (p_master, v_month, v_amount, auth.uid())
  on conflict (master_id, month) do update set amount = excluded.amount, paid_at = now(), paid_by = excluded.paid_by;
  return jsonb_build_object('outcome', 'paid', 'amount', v_amount);
end $$;

-- 師傅頁面：上個月（這個月 15 日匯）與這個月目前累計（下個月 15 日匯）
create or replace function public.my_comp_summary()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  v_this date := taipei_month(now());
  v_last date := (v_this - interval '1 month')::date;
begin
  return jsonb_build_object(
    'last_month', v_last,
    'last_amount', (select coalesce(sum(amount), 0) from comp_orders where master_id = me and month = v_last),
    'last_payout_date', comp_payout_date(v_last),
    'last_paid_at', (select paid_at from comp_payouts where master_id = me and month = v_last),
    'this_month', v_this,
    'this_amount', (select coalesce(sum(amount), 0) from comp_orders where master_id = me and month = v_this),
    'this_payout_date', comp_payout_date(v_this),
    'has_account', exists (select 1 from master_payout_accounts where master_id = me));
end $$;

-- 後台取消紀錄預填用的設定值
create or replace function public.admin_comp_settings()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception '只有管理者可以看' using errcode = 'insufficient_privilege'; end if;
  return (select jsonb_build_object('cancel_comp_default', cancel_comp_default, 'comp_payout_day', comp_payout_day)
            from dispatch_settings where id = 1);
end $$;

-- ---------------------------------------------------------------------
-- 7. 權限
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  -- 前端（登入者）呼叫；函式內自己檢查身分
  foreach f in array array[
    'review_submit(uuid,int,text[],text,text[],text)', 'order_feedback_state(uuid)', 'my_comp_summary()',
    'admin_comp_month(date)', 'admin_comp_mark_paid(uuid,date,boolean)', 'admin_comp_settings()']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  -- 只給 dispatch（service_role）：可以指定任何使用者與時間
  foreach f in array array[
    'dispute_create(uuid,uuid,text,text,text[],timestamptz)', 'dispute_window(uuid,uuid,timestamptz)',
    'comp_payout_date(date)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- =====================================================================
-- 前端中文對照（補充）
--   disputes.reporter_role: customer 案主 / master 師傅
--   disputes.status:        open 已提出 / responding 師傅回應中 / repairing 回修中 / escalated 平台介入 / closed 已結案
--   disputes.type:          見 dispute_types()（中文標籤）
-- =====================================================================
