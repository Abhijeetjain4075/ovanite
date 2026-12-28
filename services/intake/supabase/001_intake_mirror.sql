-- Ovanite intake — Supabase mirror schema.
--
-- Apply this once per Supabase project (SQL editor, `supabase db push`, or the
-- migration helper used by the deployment runbook). It is additive and
-- idempotent: applying it again changes nothing.
--
-- The Worker's system of record stays D1 + R2. This schema is the off-host copy:
-- every submission row and every attachment object is mirrored here, so the
-- records are queryable with SQL and survive loss of the hosting account.
--
-- Access model:
--   * RLS is enabled and NO policies exist, so `anon` and `authenticated` can
--     read nothing even if a key leaks into a browser;
--   * `anon` / `authenticated` are revoked explicitly as well, so a future
--     default privilege cannot open the tables;
--   * only `service_role` — the key that lives exclusively in the Worker's
--     environment — can read or write;
--   * `storage.objects` for the bucket is likewise private: this repository
--     never mints a signed URL, downloads are streamed by the Worker after an
--     operator token check.

create table if not exists public.intake (
  id text primary key,
  kind text not null check (kind in ('contact', 'waitlist', 'participant')),
  name text not null check (char_length(name) > 0),
  email text not null check (char_length(email) > 0),
  message text,
  note text,
  project text,
  stack text,
  repository text,
  status text,
  -- Content digest from the authoritative store, kept for parity. The address
  -- digest (`ip_hash`) is deliberately NOT mirrored: the copy holds strictly
  -- less personal data than the original.
  dedupe_hash text,
  created_at timestamptz not null,
  source_origin text,
  request_id text,
  mirrored_at timestamptz not null default now()
);

create index if not exists intake_created
  on public.intake (created_at desc);

create unique index if not exists intake_dedupe
  on public.intake (kind, dedupe_hash)
  where dedupe_hash is not null;

create table if not exists public.intake_file (
  id text primary key,
  submission_id text not null
    references public.intake (id) on delete cascade,
  object_key text not null unique,
  name text not null check (char_length(name) > 0),
  size bigint not null check (size > 0 and size <= 20971520),
  content_type text not null,
  digest text not null check (char_length(digest) > 0),
  created_at timestamptz not null,
  mirrored_at timestamptz not null default now()
);

create index if not exists intake_file_submission
  on public.intake_file (submission_id);

-- Deny by default. No policies are created on purpose: with RLS on and no
-- policy, every request that is not `service_role` sees an empty relation and
-- cannot write.
alter table public.intake enable row level security;
alter table public.intake_file enable row level security;

revoke all on public.intake from anon, authenticated;
revoke all on public.intake_file from anon, authenticated;

grant select, insert, update, delete on public.intake to service_role;
grant select, insert, update, delete on public.intake_file to service_role;

-- Storage usage for the operator meter. Runs as the definer so the Worker can
-- read the total with the service key without a broad table scan over the wire.
create or replace function public.intake_usage()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'objects', count(*),
    'bytes', coalesce(sum(size), 0)::bigint
  )
  from public.intake_file;
$$;

revoke all on function public.intake_usage() from public;
revoke all on function public.intake_usage() from anon, authenticated;
grant execute on function public.intake_usage() to service_role;

-- The attachment bucket. Private, 20 MB per object (the service's own per-file
-- cap), and the extensions the intake form accepts. Storage enforces the size
-- again even though the Worker validates first.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'intake-attachments',
  'intake-attachments',
  false,
  20971520,
  array[
    'application/zip',
    'application/gzip',
    'application/x-7z-compressed',
    'application/vnd.rar',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/json',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/octet-stream'
  ]
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- No storage policy is created for anon/authenticated. Only service_role, which
-- bypasses RLS, can read or write these objects.
