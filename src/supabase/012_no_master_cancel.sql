-- =====================================================================
-- 012：「沒有師傅能接」改為立即取消（2026/10/19 決定，取代 010 的「平台協助安排 12 小時」）
-- 原因：案主要的是「沒人接就快點告訴我」；晚上等待也沒有人處理，只是拖延案主。
--
-- 改動：
--   1. mark_needs_reschedule：預授權期限內改到哪個時段都沒有師傅能接（reschedule_options = 0）
--      → 直接取消訂單、解除預授權（不收費），不再設 no_master_until；
--      改時段還有空檔 → 照舊請案主改時段（不變）
--   2. 停用「平台協助安排」：刪除 no_master_recheck；auto_cancel_unanswered 拿掉 no_master_until 的分支
--      （回傳欄位少了 no_master，要先刪再建）
--   3. 部署當下還在「平台協助安排中」（no_master_until 有值）的訂單，一併取消並解除預授權
--      （列在本檔最後的查詢結果；這些案主不會自動收到推播，有的話請管理者手動通知）
--   dispatch_settings.no_master_grace_min、orders.no_master_until 欄位保留不用（不刪欄位，避免舊資料或舊程式出錯）
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 需要先跑過 007、010（舊資料庫）與 011。要跟新版 Edge Function dispatch 與前端一起上
-- （順序見 functions/dispatch/README.md「W4 部署」）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 派不出去：改時段還有空檔 → 等案主改時段；改時段也沒有師傅能接 → 立即取消
--    回傳 cancelled = true 時，Edge Function 推播案主「已為您取消，不收任何費用」並通知管理者（不用處理）
-- ---------------------------------------------------------------------
create or replace function public.mark_needs_reschedule(p_order_id uuid, p_reason text, p_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o       orders;
  v_opts  int;
  v_cancel boolean;
begin
  select * into o from orders where id = p_order_id;
  v_opts := reschedule_options(p_order_id, p_at);
  v_cancel := v_opts = 0;

  if v_cancel then
    update dispatch_offers set response = 'withdrawn', responded_at = p_at, close_note = '沒有師傅能接，系統自動取消'
     where order_id = p_order_id and response = 'pending';
    update orders set status = 'cancelled', assigned_master_id = null, cancelled_at = p_at,
                      cancel_reason = '沒有師傅能接（系統自動取消）', cancel_fee = 0, cancelled_by = 'system',
                      needs_reschedule_at = null, no_master_until = null
     where id = p_order_id;
    perform mock_void(p_order_id);
  else
    update orders set status = 'pending_dispatch', assigned_master_id = null,
                      needs_reschedule_at = p_at, no_master_until = null
     where id = p_order_id;
  end if;

  return jsonb_build_object(
    'outcome', 'no_candidate', 'reason', p_reason, 'options', v_opts, 'cancelled', v_cancel,
    'customer_line_user_id', (select line_user_id from users where id = o.customer_id),
    'slot_start', o.slot_start, 'slot_end', o.slot_end,
    'category', (select name from category_defaults where code = o.category), 'district', o.district,
    'admin_line_user_ids', case when v_cancel
      then (select coalesce(jsonb_agg(line_user_id order by line_user_id), '[]') from users where role = 'admin')
      else '[]'::jsonb end);
end $$;

-- ---------------------------------------------------------------------
-- 2. 停用平台協助安排
-- ---------------------------------------------------------------------
drop function if exists public.no_master_recheck(timestamptz);

-- 自動撤單：只剩「等案主改時段，案主一直沒回應 → 原時段開始前」這一種
drop function if exists public.auto_cancel_unanswered(timestamptz);
create function public.auto_cancel_unanswered(p_at timestamptz default now())
returns table (order_id uuid, customer_line_user_id text)
language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  for r in
    select o.id, o.customer_id from orders o
    where o.needs_reschedule_at is not null
      and o.status = 'pending_dispatch'
      and o.slot_start <= p_at + interval '5 minutes'
    for update
  loop
    update orders set status = 'cancelled', cancelled_at = p_at, cancel_fee = 0, cancelled_by = 'system',
                      cancel_reason = '沒有師傅排得進，案主未在時段開始前回覆（系統自動撤單）'
     where id = r.id;
    perform mock_void(r.id);
    order_id := r.id;
    customer_line_user_id := (select line_user_id from users where id = r.customer_id);
    return next;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 3. 部署當下還在「平台協助安排中」的訂單：一併取消、解除預授權
-- ---------------------------------------------------------------------
create or replace function public.cancel_no_master_waiting(p_at timestamptz default now())
returns table (order_id uuid, slot_start timestamptz, district text, customer_line_user_id text)
language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  for r in
    select o.id, o.customer_id, o.slot_start, o.district from orders o
    where o.no_master_until is not null and o.status = 'pending_dispatch'
    for update
  loop
    update dispatch_offers set response = 'withdrawn', responded_at = p_at, close_note = '沒有師傅能接，系統自動取消'
     where dispatch_offers.order_id = r.id and response = 'pending';
    update orders set status = 'cancelled', assigned_master_id = null, cancelled_at = p_at,
                      cancel_reason = '沒有師傅能接（系統自動取消）', cancel_fee = 0, cancelled_by = 'system',
                      needs_reschedule_at = null, no_master_until = null
     where id = r.id;
    perform mock_void(r.id);
    order_id := r.id;
    slot_start := r.slot_start;
    district := r.district;
    customer_line_user_id := (select line_user_id from users where id = r.customer_id);
    return next;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 權限：只開放給 service_role
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'mark_needs_reschedule(uuid,text,timestamptz)', 'auto_cancel_unanswered(timestamptz)',
    'cancel_no_master_waiting(timestamptz)']
  loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

comment on column public.dispatch_settings.no_master_grace_min is '012 起不使用（沒有師傅能接改為立即取消）';
comment on column public.orders.no_master_until is '012 起不使用（沒有師傅能接改為立即取消）';

-- 執行：結果列出本次取消的訂單（沒有就是 0 筆）；這些案主不會自動收到推播
select * from public.cancel_no_master_waiting();
