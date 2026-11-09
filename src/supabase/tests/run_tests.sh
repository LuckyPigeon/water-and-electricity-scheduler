#!/usr/bin/env bash
# =====================================================================
# 資料庫自動測試：建一個全新的本機測試資料庫 → 跑 Supabase 模擬環境與 002～017 → 跑 tests/*_test.sql
#
# 需要：本機 Postgres 15 以上（psql、createdb、dropdb 在 PATH 裡）
#   Windows：Git Bash 或 WSL 執行；Postgres 用官方安裝程式或 WSL 裡 apt install postgresql
# 用法（在 repo 任何位置都可以）：
#   bash src/supabase/tests/run_tests.sh
#   連線設定用 Postgres 標準環境變數，例：PGHOST=localhost PGUSER=postgres PGPASSWORD=… bash …/run_tests.sh
#   測試資料庫名稱預設 shuidian_test，可用 TEST_DB=xxx 改；每次執行都會先刪掉重建。
#
# 不會連到 Supabase，也不會改到正式資料。
# =====================================================================
set -euo pipefail

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
SQL="$( dirname "$DIR" )"
DB="${TEST_DB:-shuidian_test}"
PSQL=( psql -q -X -v ON_ERROR_STOP=1 -d "$DB" )

echo "== 建立測試資料庫 $DB"
dropdb --if-exists "$DB" 2>/dev/null
createdb "$DB"
psql -q -X -d "$DB" -c "alter database \"$DB\" set timezone to 'Asia/Taipei'"

echo "== Supabase 模擬環境與資料表"
"${PSQL[@]}" -f "$DIR/supabase_stub.sql"
# 每個檔案獨立一個交易（跟 Supabase SQL Editor 一樣），依編號執行
# 004、006 已併入 002、003，全新資料庫不用跑；009、010 已併入 007，這裡仍跑一次，確認舊資料庫照順序補跑也正確
for f in 002_init_schema_v2.sql 003_service_areas_and_time_slots.sql 005_mock_payment.sql \
         007_dispatch.sql 009_redispatch_withdrawn.sql 010_decline_scope_no_master.sql \
         011_route_and_finish.sql 012_no_master_cancel.sql 013_slot_note_and_notes.sql \
         014_guidance_price_calendar_hints.sql 015_estimate_only.sql \
         016_reviews_disputes_comp.sql 017_master_unable_flow.sql; do
  echo "   $f"
  "${PSQL[@]}" -1 -f "$SQL/$f" 2>&1 | { grep -v 'NOTICE' || true; }
done

for t in "$DIR"/*_test.sql; do
  echo "== $( basename "$t" )"
  # 查詢結果丟掉（-o /dev/null），只留 \echo 標題與 check() 的 ✓／✗
  "${PSQL[@]}" -o /dev/null -f "$t" 2>&1 | sed -E 's/^psql:[^ ]+ (NOTICE|ERROR):  //'
done

dropdb "$DB"
echo "== 全部測試通過，已刪除測試資料庫 $DB"
