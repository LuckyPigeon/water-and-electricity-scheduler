-- =====================================================================
-- 本機測試用：模擬 Supabase 環境（只給 run_tests.sh 用，不要在 Supabase 執行）
--   - 角色 anon / authenticated / service_role
--   - auth.users、auth.uid()（測試用 set local request.jwt.claim.sub 切換登入者）
--   - storage.buckets / storage.objects / storage.foldername()（002 的 Storage 權限會用到）
-- 之後在 002 起用到新的 Supabase 內建東西（例如 vault、cron），要在這裡補上對應的假物件。
-- =====================================================================
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;

create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create schema storage;
create table storage.buckets (
  id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create function storage.foldername(name text) returns text[] language sql as $$
  select string_to_array(name, '/')
$$;
alter table storage.objects enable row level security;
