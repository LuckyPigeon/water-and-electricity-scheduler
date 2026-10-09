-- =====================================================================
-- 005：假金流（MVP）— 下單後預授權 $300
-- 對齊《MVP實作計劃》金流介面：authorize / capture / void / charge
--   MVP 只模擬，不呼叫任何金流 API；封測換成 TapPay（Edge Function），前端介面不變。
--   前端不能直接改 payment_status（002 沒有開放這個欄位的 UPDATE），
--   所以用 security definer 函式，只允許「案主本人、待派單、尚未授權」的訂單。
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- =====================================================================

create or replace function public.mock_authorize(p_order_id uuid)
returns text            -- 回傳 payment_ref（假交易編號）
language plpgsql security definer set search_path = public as $$
declare
  c_amount constant int := 300;     -- 預授權金額
  v_ref    text;
begin
  update orders
     set payment_status = 'authorized',
         payment_ref    = 'mock_' || replace(gen_random_uuid()::text, '-', '')
   where id = p_order_id
     and customer_id = auth.uid()
     and status = 'pending_dispatch'
     and payment_status = 'unauthorized'
  returning payment_ref into v_ref;

  if v_ref is null then
    -- 重複呼叫（例如網路重送）：已授權就回傳原本的編號
    select payment_ref into v_ref
      from orders
     where id = p_order_id and customer_id = auth.uid() and payment_status = 'authorized';
    if v_ref is null then
      raise exception '找不到可以授權的訂單' using errcode = 'P0002';
    end if;
    return v_ref;
  end if;

  insert into payment_events (order_id, action, amount, ref, is_mock)
  values (p_order_id, 'authorize', c_amount, v_ref, true);
  return v_ref;
end $$;

revoke execute on function public.mock_authorize(uuid) from public, anon;
grant  execute on function public.mock_authorize(uuid) to authenticated;
