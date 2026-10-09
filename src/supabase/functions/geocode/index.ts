// =====================================================================
// Edge Function: geocode
// 地址 ↔ 經緯度（Google Geocoding API）。Google key 只放在這裡，前端拿不到。
//
// 請求（POST，需登入：前端用 supabase.functions.invoke 會自動帶 JWT）
//   { "address": "台中市西屯區台灣大道三段99號" }   → 地址轉座標
//   { "lat": 24.16, "lng": 120.64 }                 → 座標轉地址（手機定位用）
//
// 回應 200
//   { lat, lng, formatted_address, street, city, district, place_id, precise }
//   - city / district：「臺」統一成「台」，例：台中市、西屯區
//   - formatted_address：縣市＋行政區＋street，例：台中市西屯區台灣大道三段99號
//   - street：去掉郵遞區號、國家、縣市、行政區、村里後的部分，「号」統一成「號」
//   - precise：Google 對到門牌（ROOFTOP / RANGE_INTERPOLATED）為 true；
//              只對到路段或區域中心為 false，前端要提示案主確認
// 回應 404 { error: "not_found" }：查無結果
//
// 需要的 Secrets（Dashboard → Edge Functions → Secrets，整個專案共用）：
//   GOOGLE_MAPS_API_KEY  只開放 Geocoding API 的 key
//   ALLOWED_ORIGINS      與 line-login 共用
//
// 部署時「Verify JWT」保持開啟（預設），未登入的人不能呼叫。
//
// Google 條款：Geocoding 取得的經緯度最多快取 30 天（place_id 可永久保存），
// 訂單結束後要清除 orders.lat/lng（見《MVP實作計劃》技術選型）。
// =====================================================================

const GOOGLE_KEY = Deno.env.get("GOOGLE_MAPS_API_KEY") ?? "";
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map((s) => s.trim().replace(/\/$/, ""))
  .filter(Boolean);

function corsHeaders(origin: string | null): Record<string, string> {
  let allow = "*";
  if (ALLOWED_ORIGINS.length > 0) {
    allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  }
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

type Component = { long_name: string; short_name: string; types: string[] };
type GoogleResult = {
  formatted_address: string;
  place_id: string;
  address_components: Component[];
  geometry: { location: { lat: number; lng: number }; location_type: string };
};

// 「臺」統一成「台」；Google 的中文門牌有時回簡體「号」或「号號」重複
const tw = (s: string) =>
  s.replaceAll("臺", "台").replaceAll("号號", "號").replaceAll("号", "號");

function pick(r: GoogleResult) {
  const comps = r.address_components;
  const find = (type: string) => comps.find((c) => c.types.includes(type))?.long_name;
  const city = tw(find("administrative_area_level_1") ?? "");
  // 台灣的「區」多半是 level_3，少數回在 level_2
  const district = tw(
    comps.find((c) =>
      (c.types.includes("administrative_area_level_3") ||
        c.types.includes("administrative_area_level_2")) && /[區鄉鎮市]$/.test(c.long_name)
    )?.long_name ?? "",
  );
  // 村里（例：惠來里）：從元件取名稱，不用正規表示式猜，避免誤刪「大里路」這類路名
  const villages = comps
    .filter((c) =>
      c.types.some((t) =>
        ["administrative_area_level_4", "neighborhood", "sublocality", "sublocality_level_1"]
          .includes(t)
      ) && /[里村]$/.test(c.long_name)
    )
    .map((c) => tw(c.long_name));

  // 例：407台灣台中市西屯區惠來里台灣大道三段99号號 → 台灣大道三段99號
  let street = tw(r.formatted_address).replace(/^\d{3,6}/, "").replace(/^台灣/, "");
  if (city && street.startsWith(city)) street = street.slice(city.length);
  if (district && street.startsWith(district)) street = street.slice(district.length);
  for (const v of villages) {
    if (street.startsWith(v)) street = street.slice(v.length);
  }
  // 備用：Google 沒把村里放進元件時，用格式判斷。
  // 村里名幾乎都是 2～3 字＋里／村，後面直接接路名；後面若緊接「路街巷段橋道」代表是路名的一部分
  // （例：「大里路」只有 1 字＋里，不會被刪；「惠來里台灣大道」會刪掉「惠來里」）
  street = street.replace(/^[\u4e00-\u9fff]{2,3}[里村](?![路街巷段橋道])/, "");
  street = street.trim();
  // → 台中市西屯區台灣大道三段99號（不含郵遞區號、國家、村里）
  const formatted = `${city}${district}${street}`;

  return {
    lat: r.geometry.location.lat,
    lng: r.geometry.location.lng,
    formatted_address: formatted,
    street: street.trim(),
    city,
    district,
    place_id: r.place_id,
    precise: ["ROOFTOP", "RANGE_INTERPOLATED"].includes(r.geometry.location_type),
  };
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req.headers.get("origin"));
  try {
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);
    if (!GOOGLE_KEY) return json({ error: "server_not_configured" }, 500, cors);

    const body = await req.json().catch(() => ({}));
    const params = new URLSearchParams({ language: "zh-TW", region: "tw", key: GOOGLE_KEY });

    if (typeof body?.address === "string" && body.address.trim()) {
      const address = body.address.trim().slice(0, 200);
      params.set("address", address);
      params.set("components", "country:TW");
    } else if (Number.isFinite(body?.lat) && Number.isFinite(body?.lng)) {
      params.set("latlng", `${body.lat},${body.lng}`);
    } else {
      return json({ error: "missing_address_or_latlng" }, 400, cors);
    }

    const res = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`);
    const data = await res.json();

    if (data.status === "ZERO_RESULTS") return json({ error: "not_found" }, 404, cors);
    if (data.status !== "OK" || !data.results?.length) {
      // OVER_QUERY_LIMIT：超過每日上限；REQUEST_DENIED：key 設定有誤
      return json({ error: "google_error", detail: data.status, message: data.error_message }, 502, cors);
    }

    // 反查時第一筆可能是 plus code 或路段，優先取有門牌的結果
    const results = data.results as GoogleResult[];
    const best = results.find((r) =>
      r.address_components.some((c) => c.types.includes("street_number"))
    ) ?? results[0];

    return json(pick(best), 200, cors);
  } catch (e) {
    return json({ error: "unexpected", detail: String(e) }, 500, cors);
  }
});
