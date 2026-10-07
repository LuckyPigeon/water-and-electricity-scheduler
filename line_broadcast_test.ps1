# 執行前先設定環境變數：$env:LINE_CHANNEL_ACCESS_TOKEN = "你的 token"（不要把 token 寫進檔案或 commit）
$token = $env:LINE_CHANNEL_ACCESS_TOKEN
if (-not $token) { throw "請先設定 `$env:LINE_CHANNEL_ACCESS_TOKEN" }
$body = @{ to = "U0e0a935f4672a3f84052e226c3908b37"; messages = @(@{ type = "text"; text = "水電預約小幫手：推播測試成功" }) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "https://api.line.me/v2/bot/message/push" -Headers @{ Authorization = "Bearer $token" } -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($body))