-- =====================================================================
-- 009：被 21:00 截止撤回派單的師傅，案主改時段後可以再收到這張單
-- 原因：21:00 截止時「還在等回覆」的師傅沒有拒絕也沒有逾時（回應時限只在 08:00～21:00 計時），
--       只是被截止撤回；案主改到別天後，他很可能有空、也可能是最近的師傅。
--       拒絕、逾時、試排排不進的師傅照舊排除（C-17）。封測再看成效。
-- 改動：dispatch_candidates 的條件 5 不把 withdrawn 算進去；dispatch_next 再派到同一位師傅時，
--       沿用同一筆 dispatch_offers（重設為等待回應，close_note 留撤回紀錄）。
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 已併入 007：只有「10/14 前已跑過 007」的資料庫需要跑本檔，全新專案跳過。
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
      -- 條件 5：沒拒絕、逾時、試排排不進過這張單（也排除正在等他回覆或已接的）。
      -- 被 21:00 截止撤回（withdrawn）的不算：案主改時段後可以再派給他（10/13 決定，封測再看成效）
      and not exists (select 1 from dispatch_offers d
                      where d.order_id = o.id and d.master_id = mp.user_id
                        and d.response::text <> 'withdrawn')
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
    update orders set needs_reschedule_at = p_at, assigned_master_id = null where id = p_order_id;
    return jsonb_build_object(
      'outcome', 'no_candidate',
      'reason', case when v_cut then 'cutoff' else 'no_master' end,
      'customer_line_user_id', (select line_user_id from users where id = o.customer_id),
      'slot_start', o.slot_start, 'slot_end', o.slot_end);
  end if;

  v_dl := offer_deadline(p_at);
  -- 曾被 21:00 截止撤回的師傅再次派到：沿用同一筆（unique(order_id, master_id)），重設為等待回應，
  -- close_note 留下撤回紀錄
  insert into dispatch_offers (order_id, master_id, offered_at, deadline_at)
  values (p_order_id, v_master, p_at, v_dl)
  on conflict (order_id, master_id) do update
     set offered_at = excluded.offered_at, deadline_at = excluded.deadline_at,
         response = 'pending', responded_at = null,
         close_note = '曾於 ' || to_char(dispatch_offers.responded_at at time zone 'Asia/Taipei', 'MM/DD HH24:MI')
                      || ' 因 21:00 截止撤回，改時段後重新派出'
   where dispatch_offers.response::text = 'withdrawn'
  returning id into v_offer;

  update orders set status = 'dispatched', assigned_master_id = v_master where id = p_order_id;

  return jsonb_build_object(
    'outcome', 'offered', 'offer_id', v_offer, 'master_id', v_master, 'deadline_at', v_dl,
    'master_line_user_id', (select line_user_id from users where id = v_master),
    'category', (select name from category_defaults where code = o.category),
    'district', o.district, 'slot_start', o.slot_start, 'slot_end', o.slot_end);
end $$;

-- create or replace 不會改變既有權限（007 已只開放給 service_role）
