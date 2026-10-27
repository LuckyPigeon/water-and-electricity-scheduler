-- =====================================================================
-- 014：下單引導選擇題、行情價、政府辦公日曆、提示紀錄（第二層，10/24～10/27 同學回饋；C-01、C-04、C-11、M-04）
--
-- 改動：
--   1. orders.intake_answers：下單引導選擇題的答案（jsonb，例：{"toilet_issue":"堵塞"}；題目定義在前端 lib/intake.ts）
--   2. category_defaults 加行情價欄位（改數字只要改這張表，不用改程式）：
--        price_ranges  jsonb：[{label, min, max, answers}]，answers 列出這一行適用的選擇題答案（沒有就一律顯示）
--        price_onsite  text ：需要到場評估的項目
--        price_note    text ：補充說明（例：馬桶堵塞請選「馬桶」）
--        price_as_of   text ：資料整理時間（顯示「參考行情，2026/10 整理」）
--      數字來源：《封測問題整理》附錄「行情價調查」
--   3. gov_calendar：政府行政機關辦公日曆（每年匯入一次）；gov_calendar_raw：匯入 CSV 用的暫存表；
--      gov_calendar_import()：把暫存表轉進 gov_calendar（流程見 Supabase_建置步驟.md「政府辦公日曆匯入」）
--   4. hint_events：聯絡方式提示、關鍵字提示的紀錄（送出時，對「曾經跳出過」的提示各寫一筆，
--      still_present 表示送出時觸發提示的內容還在不在），供第八章「提示跳出次數、提示後仍送出比例」分析
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行；行情價會以本檔的數字覆蓋）
-- 需要先跑過 013。前端下單送出 intake_answers 前要先跑本檔。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 下單引導選擇題的答案
-- ---------------------------------------------------------------------
alter table public.orders add column if not exists intake_answers jsonb not null default '{}';
grant insert (intake_answers) on public.orders to authenticated;

-- ---------------------------------------------------------------------
-- 2. 行情價（參考工資，不含材料）
-- ---------------------------------------------------------------------
alter table public.category_defaults add column if not exists price_ranges jsonb not null default '[]';
alter table public.category_defaults add column if not exists price_onsite text;
alter table public.category_defaults add column if not exists price_note   text;
alter table public.category_defaults add column if not exists price_as_of  text;

update public.category_defaults c set
  price_ranges = v.ranges, price_onsite = v.onsite, price_note = v.note, price_as_of = '2026/10'
from (values
  ('faucet',  '[{"min":500,"max":1200}]'::jsonb, '壁面漏水、管線配管需到場評估', null),
  ('toilet',  '[{"label":"零件、漏水、更換","min":800,"max":2000,"answers":["漏水或水箱零件","整個更換"]},
                {"label":"堵塞","min":2000,"max":3000,"answers":["堵塞"]}]'::jsonb, null, null),
  ('drain',   '[{"min":800,"max":1000}]'::jsonb, '排水溝堵塞需到場評估',
              '馬桶堵塞請選「馬桶」（參考工資約 $2,000～3,000）'),
  ('heater',  '[{"min":1200,"max":1500}]'::jsonb, null, '熱水器本體另計'),
  ('light',   '[{"min":500,"max":800}]'::jsonb, null, '燈具、吊扇本體另計'),
  ('outlet',  '[{"min":500,"max":500}]'::jsonb, '增設專用迴路需到場評估', null),
  ('breaker', '[{"min":1000,"max":1500}]'::jsonb, '全室換電線需到場評估', null),
  ('other',   '[{"label":"衛浴配件","min":300,"max":300},{"label":"抽水／加壓馬達","min":1200,"max":1500},
                {"label":"水塔","min":800,"max":2500},{"label":"壁面鑽洞","min":800,"max":1000}]'::jsonb,
              '多數項目需到場評估', null)
) as v(code, ranges, onsite, note)
where c.code = v.code;

-- ---------------------------------------------------------------------
-- 3. 政府行政機關辦公日曆
--   is_holiday：放假（週末、國定假日）；補班日的週六 is_holiday = false
--   name：假日名稱（例：國慶日）、補班日為「補班」；一般週末為 null
-- ---------------------------------------------------------------------
create table if not exists public.gov_calendar (
  day        date primary key,
  is_holiday boolean not null,
  name       text,
  updated_at timestamptz not null default now()
);
alter table public.gov_calendar enable row level security;
drop policy if exists gov_calendar_read on public.gov_calendar;
create policy gov_calendar_read on public.gov_calendar for select to authenticated using (true);
grant select on public.gov_calendar to authenticated;

-- 匯入暫存表：欄位名稱跟政府資料開放平台的 CSV 標題一樣，Table Editor 的「Import data from CSV」才對得上
create table if not exists public.gov_calendar_raw (
  "西元日期" text,
  "星期"     text,
  "是否放假" text,
  "備註"     text
);
alter table public.gov_calendar_raw enable row level security;   -- 沒有 policy：前端讀不到，只有 SQL Editor 用

-- 把暫存表轉進 gov_calendar，回傳匯入的天數；轉完清空暫存表
--   西元日期：20261010；是否放假：2 放假、0 上班；備註：國慶日、補行上班…
create or replace function public.gov_calendar_import()
returns table (year int, days int, holidays int, makeup_workdays int)
language plpgsql security definer set search_path = public as $$
begin
  insert into gov_calendar (day, is_holiday, name, updated_at)
  select to_date(trim(r."西元日期"), 'YYYYMMDD'),
         trim(r."是否放假") = '2',
         case
           when trim(r."是否放假") = '0' and extract(isodow from to_date(trim(r."西元日期"), 'YYYYMMDD')) in (6, 7)
             then '補班'
           else nullif(trim(coalesce(r."備註", '')), '')
         end,
         now()
  from gov_calendar_raw r
  where trim(coalesce(r."西元日期", '')) ~ '^\d{8}$'
  on conflict (day) do update
     set is_holiday = excluded.is_holiday, name = excluded.name, updated_at = excluded.updated_at;

  return query
    select extract(year from g.day)::int, count(*)::int,
           count(*) filter (where g.is_holiday)::int,
           count(*) filter (where not g.is_holiday and extract(isodow from g.day) in (6, 7))::int
    from gov_calendar g
    where g.day in (select to_date(trim(r."西元日期"), 'YYYYMMDD') from gov_calendar_raw r
                    where trim(coalesce(r."西元日期", '')) ~ '^\d{8}$')
    group by 1 order by 1;

  delete from gov_calendar_raw;
end $$;
revoke execute on function public.gov_calendar_import() from public, anon, authenticated;
grant  execute on function public.gov_calendar_import() to service_role;

-- ---------------------------------------------------------------------
-- 4. 提示紀錄
--   kind：contact（聯絡方式提示）／keyword（下單描述關鍵字提示）
--   field：slot_note／master_note／customer_note／description
-- ---------------------------------------------------------------------
create table if not exists public.hint_events (
  id            bigint generated always as identity primary key,
  order_id      uuid references public.orders (id) on delete cascade,
  user_id       uuid not null default auth.uid() references public.users (id),
  kind          text not null check (kind in ('contact', 'keyword')),
  field         text not null check (field in ('slot_note', 'master_note', 'customer_note', 'description')),
  still_present boolean not null,
  created_at    timestamptz not null default now()
);
create index if not exists hint_events_order_idx on public.hint_events (order_id);
alter table public.hint_events enable row level security;
drop policy if exists hint_events_insert on public.hint_events;
create policy hint_events_insert on public.hint_events for insert to authenticated
  with check (user_id = auth.uid()
              and (order_id is null or exists (select 1 from public.orders o where o.id = order_id)));  -- 看得到的單
drop policy if exists hint_events_admin on public.hint_events;
create policy hint_events_admin on public.hint_events for select to authenticated using (public.is_admin());
grant insert (order_id, kind, field, still_present) on public.hint_events to authenticated;
grant select on public.hint_events to authenticated;
