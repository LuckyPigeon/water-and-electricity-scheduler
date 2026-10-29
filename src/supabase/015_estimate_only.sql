-- =====================================================================
-- 015：完工可勾「只估價，未施工」（第二層，10/22 同學回饋；M-07、C-09）
--
-- 規則（10/30 決定）：
--   - 師傅到場報價、案主不接受時，照一般流程先按「開始施工」（到場就視為開始），再按完工並勾「只估價，未施工」
--   - 金流與一般完工相同：解除 $300 預授權、收媒合完成費（封測 $0）；不收 $300。出車費由師傅現場自己向案主收
--   - 實收金額照舊讓師傅選填（只估價時就是出車費），存在 recorded_amount
--   - 訂單標記 estimate_only = true：不列入完工統計、施工時間校正（第八章「預估 vs 實際」）、
--     各領域完成量（媒合分數）。之後寫這些統計時一律加 `and not estimate_only`
--
-- 改動：
--   1. orders.estimate_only boolean（預設 false）
--   2. order_complete 多一個參數 p_estimate_only（改簽名：先 drop 舊的 (uuid,uuid,int,timestamptz) 再建，並重設權限；
--      新參數放最後，既有依位置傳 p_at 的呼叫不受影響）
--   3. estimate_only_by_category：依分類算「只估價」比例（第八章指標），管理者在 SQL Editor 查
--
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）。需要先跑過 011～014。
-- 部署順序：先跑本檔，再部署 dispatch（新版 dispatch 會傳 p_estimate_only，舊資料庫沒有這個參數會失敗）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 只估價標記
-- ---------------------------------------------------------------------
alter table public.orders add column if not exists estimate_only boolean not null default false;
comment on column public.orders.estimate_only is
  '師傅完工時勾「只估價，未施工」。完工統計、施工時間校正、各領域完成量都要排除（and not estimate_only）';

-- ---------------------------------------------------------------------
-- 2. 完工（M-07）：多一個 p_estimate_only
-- ---------------------------------------------------------------------
drop function if exists public.order_complete(uuid, uuid, int, timestamptz);

create or replace function public.order_complete(p_order_id uuid, p_master uuid, p_amount int default null,
                                                 p_at timestamptz default now(),
                                                 p_estimate_only boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s dispatch_settings;
  o orders;
begin
  select * into s from dispatch_settings where id = 1;
  select * into o from orders where id = p_order_id and assigned_master_id = p_master for update;
  if not found then return jsonb_build_object('outcome', 'not_allowed'); end if;
  if o.status = 'completed' then return jsonb_build_object('outcome', 'already'); end if;
  if o.status <> 'in_progress' then return jsonb_build_object('outcome', 'not_started'); end if;
  if p_amount is not null and (p_amount < 0 or p_amount > 1000000) then
    raise exception '實收金額不正確' using errcode = 'check_violation';
  end if;
  update orders set status = 'completed', completed_at = p_at, recorded_amount = p_amount,
                    estimate_only = coalesce(p_estimate_only, false)
   where id = p_order_id;
  perform mock_void(p_order_id);           -- 立即解除 $300 預授權（只估價也一樣，不收 $300）
  perform mock_charge(p_order_id, s.platform_fee);
  return jsonb_build_object('outcome', 'completed', 'platform_fee', s.platform_fee,
    'estimate_only', coalesce(p_estimate_only, false),
    'customer_line_user_id', (select line_user_id from users where id = o.customer_id));
end $$;

revoke execute on function public.order_complete(uuid, uuid, int, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.order_complete(uuid, uuid, int, timestamptz, boolean) to service_role;

-- ---------------------------------------------------------------------
-- 3. 「只估價，未施工」的比例，依分類分（第八章指標）
--   用法：select * from estimate_only_by_category;
--   只給 SQL Editor（postgres）查；前端與 API 看不到
-- ---------------------------------------------------------------------
create or replace view public.estimate_only_by_category with (security_invoker = true) as
select c.code                                                           as category,
       c.name                                                           as category_name,
       count(o.id)                                                      as finished,
       count(o.id) filter (where o.estimate_only)                       as estimate_only,
       round(100.0 * count(o.id) filter (where o.estimate_only) / nullif(count(o.id), 0), 1) as estimate_only_pct
  from public.category_defaults c
  left join public.orders o on o.category = c.code and o.status = 'completed'
 group by c.code, c.name
 order by c.code;

revoke all on public.estimate_only_by_category from public, anon, authenticated;
