-- =====================================================================
-- 004：orders 加 place_id（Google Geocoding）
-- Google 條款：經緯度最多快取 30 天，place_id 可永久保存。
-- 之後清除 orders.lat/lng 時，仍可用 place_id 重新查回座標。
-- 使用方式：SQL Editor 貼上整份 → Run（可重複執行）
-- 已併入 002：只有「10/08 前已跑過 002」的資料庫需要跑本檔，全新專案跳過。
-- =====================================================================
alter table public.orders add column if not exists place_id text;

-- 案主新增訂單時可以寫入 place_id（欄位層級 GRANT，002 的清單已同步加入）
grant insert (place_id) on public.orders to authenticated;
