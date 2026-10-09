# geocode｜地址 ↔ 經緯度（Google Geocoding）

> 2026/10/07 建立。W2 下單表單用：案主手動輸入地址 → 轉成座標；或按「使用目前位置」→ 座標反查地址。
> 座標存進 `orders.lat/lng`，之後交給 ORS 試排與前一晚排程。

## 1. Google Cloud 設定（一次性）

1. 到 [Google Cloud Console](https://console.cloud.google.com/) 建立專案（例：`water-electricity`）
2. **Billing** → 建立帳單帳戶並綁信用卡，連結到這個專案（Geocoding 每月前 10,000 次免費）
3. **APIs & Services → Library** → 搜尋 **Geocoding API** → Enable
4. **APIs & Services → Credentials → Create credentials → API key**，建立後點進去：
   - **API restrictions** → Restrict key → 只勾 **Geocoding API**
   - Application restrictions 選 None（Supabase Edge Function 沒有固定 IP，key 只放在後端所以沒關係）
5. **設每日上限（真正擋住費用的設定）**：
   **APIs & Services → Geocoding API → Quotas & System Limits** → `Requests per day` → 編輯 → 填 **300**
   超過上限 Google 直接拒絕，不會計費；前端會顯示「定位服務暫時無法使用」
6. （選擇性）**Billing → Budgets & alerts** 設 US$1 預算警示。注意：預算只寄信，不會停止扣款

## 2. Supabase 部署

1. **Edge Functions → Secrets** → 新增 `GOOGLE_MAPS_API_KEY` = 上面的 key
   （`ALLOWED_ORIGINS` 已在 line-login 設過，Secrets 是整個專案共用，不用重設）
2. **Edge Functions → Deploy a new function → Via Editor**，名稱 `geocode`，貼上 `index.ts` → Deploy
3. **Verify JWT 保持開啟**（跟 line-login 相反）：只有已登入的使用者能呼叫

## 3. 測試

地址轉座標只在按「下一步」時呼叫（不會每打一個字就花一次額度），而且要先通過必填欄位檢查。

1. LIFF 下單頁選修繕項目、行政區選**西屯區**，地址輸入「台灣大道三段99號」
2. 填完建物類型、電梯、樓層 → 按「下一步：上傳照片」
3. 預期結果（擇一）：
   - **對到門牌** → 直接進到步驟 2。頁面下方草稿 JSON 的 `geo` 有 `lat`、`lng`、`formatted`，`source` 為 `"address"`
   - **只對到附近位置** → 停在步驟 1，出現黃色「⚠ 只對到附近位置：…」提示；確認無誤再按一次「下一步」
   - **紅字錯誤** → 對照下方「錯誤對照」；「定位服務暫時無法使用」通常是函式未部署或 `GOOGLE_MAPS_API_KEY` 未設定
4. 「📍 使用目前位置」：第一次會跳出位置權限詢問，允許後自動帶入行政區與地址，下方顯示綠色「✓ 已定位：…」

也可以在 Dashboard 的函式頁用 **Test** 送 `{"address":"台中市西屯區台灣大道三段99號"}`（要帶登入者的 Authorization）。

## 錯誤對照

| 回應 | 原因 | 處理 |
|---|---|---|
| 401 | 沒登入 / JWT 過期 | 前端重新登入 |
| 404 `not_found` | 查無此地址 | 請案主檢查地址 |
| 502 `google_error` + `OVER_QUERY_LIMIT` | 超過每日上限 | 隔天恢復，或調高上限 |
| 502 `google_error` + `REQUEST_DENIED` | key 錯誤、未開 Geocoding API、未綁帳單 | 檢查第 1 節 |
| 500 `server_not_configured` | 沒設 `GOOGLE_MAPS_API_KEY` | 檢查 Secrets |

## Google 條款注意事項

- 經緯度最多快取 **30 天**；`place_id` 可永久保存。訂單完工或取消後要清掉 `orders.lat/lng`（待做：`pg_cron` 每天清理結束超過 30 天的訂單）
- Google 資料原則上要搭配 Google 地圖使用；座標交給 ORS 排程屬灰色地帶，正式上線前再確認（目前僅標註）
