-- =====================================================================
-- 006：隔天時段改為開放到 19:00（原本 21:00）
-- 原因：21:00 前要留時間派單。派單回應時限 30 分鐘、只在 08:00～21:00 計時，
--       19:00 截止可留 2 小時、約輪 4 位師傅；21:00 時還沒人接的隔天單，
--       系統推播案主改時段或撤單（見《MVP實作計劃》第六章）。
-- 免費取消的界線仍是前一晚 21:00，與本檔無關。
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 已併入 003：只有「10/11 前已跑過 003」的資料庫需要跑本檔，全新專案跳過。
-- =====================================================================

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
