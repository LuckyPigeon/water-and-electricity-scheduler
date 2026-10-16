# 資料庫自動測試

> **部署不需要跑這裡的東西。** 部署只要照 `../Supabase_建置步驟.md` 在 Supabase SQL Editor 執行各編號 SQL。
> 這裡是**修改資料庫邏輯（`0xx_*.sql`）的人**用來確認沒改壞的開發用測試，在本機的空 Postgres 跑，不會連到 Supabase。

## 什麼時候跑

- 改了任何 `src/supabase/0xx_*.sql`（尤其是派單、改時段、截止這類函式）之後、推上去之前
- 新增編號檔時，記得加進 `run_tests.sh` 的檔案清單

## 怎麼跑

需要本機 Postgres 15 以上（`psql`、`createdb`、`dropdb` 在 PATH 裡）。Windows 用 Git Bash 或 WSL。

```bash
bash src/supabase/tests/run_tests.sh
```

- 連線設定用 Postgres 標準環境變數，例：`PGHOST=localhost PGUSER=postgres PGPASSWORD=… bash src/supabase/tests/run_tests.sh`
- 會建一個全新的測試資料庫 `shuidian_test`（可用 `TEST_DB=…` 改名），跑完自動刪掉；中途失敗會留著方便查，下次執行會先刪掉重建

## 會做什麼

1. 建測試資料庫，跑 `supabase_stub.sql`：模擬 Supabase 的角色（`anon`、`authenticated`、`service_role`）、`auth.uid()`、`storage` 表
2. 依序跑 `002`、`003`、`005`、`007`、`009`、`010`、`011`（每個檔案一個交易，跟 SQL Editor 一樣）。`004`、`006` 已併入 `002`、`003`，全新資料庫不用跑；`009`、`010` 已併入 `007`，這裡仍照順序跑一次，確認舊資料庫補跑也正確
3. 跑每個 `*_test.sql`：每個 `check()` 比對「實際」與「預期」，通過印 `✓`，不一致印 `✗` 並顯示預期與實際，立刻中止

結果長這樣：

```
== 007_dispatch_test.sql
--- 拒絕 → 改派 → 逾時 → 沒有師傅
✓ 派給最近的 a1
✓ a1 拒絕
✓ 改派給 a2
...
=== 007 派單資料層：全部通過 ===
== 全部測試通過，已刪除測試資料庫 shuidian_test
```

## 檔案

| 檔案 | 用途 |
|---|---|
| `run_tests.sh` | 一鍵執行（建庫 → 模擬環境 → 編號 SQL → 測試 → 刪庫） |
| `supabase_stub.sql` | 模擬 Supabase 內建的角色、`auth`、`storage`。之後 SQL 用到新的 Supabase 內建功能（例如 `vault`、`cron`）要在這裡補假物件 |
| `011_route_test.sql` | 前一晚排程與完工、取消（W4）：21:00 截止後不能接單、要排程的師傅與日期、排程資料、寫回排程（抵達時間不在時段內當作排不進、重跑只推播有變的）、開始施工只能當天（管理者可提前）、完工解除預授權與平台費 $0、取消費（只有師傅已接單且過了 21:00 才收）、取消頁金額變了要重新確認、權限、後台取消列表與標記 |
| `007_dispatch_test.sql` | 派單資料層：派單與改派、拒絕、逾時、回應期限、改時段、預授權期限、時段容量與私人行程、接單試排資料、21:00 截止、自動撤單、撤單、無法前往、權限、截止撤回後改時段再派（009）、拒絕分兩種與改時段頁看派單條件 5、沒有師傅能接（通知管理者、重新檢查、到期自動撤單）（010） |

測試裡的時間都用參數傳入（例：`'2026-10-13 10:00+08'`），不受執行當下時間影響；日期固定，所以測試開頭會先關掉下單時段檢查（那是 `003` 的規則，不是這份要測的）。

`008`（pg_cron 排程）要真的 Supabase 才有 `cron`、`vault`、`net`，本機不測；部署後照 `functions/dispatch/README.md` 的檢查查詢確認。
