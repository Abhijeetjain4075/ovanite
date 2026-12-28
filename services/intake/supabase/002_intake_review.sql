-- Ovanite intake — review state in the Supabase mirror.
--
-- The owner admin console records approval/rejection decisions for a
-- submission and for each of its attachments in D1. This migration adds the
-- same columns to the off-host copy so the mirror stays a faithful copy.
-- It is additive and idempotent.

alter table public.intake
  add column if not exists review_status text not null default 'pending'
  check (review_status in ('pending', 'approved', 'rejected'));
alter table public.intake
  add column if not exists reviewed_at timestamptz;

alter table public.intake_file
  add column if not exists review_status text not null default 'pending'
  check (review_status in ('pending', 'approved', 'rejected'));
alter table public.intake_file
  add column if not exists reviewed_at timestamptz;

-- Decisions are still written only by the Worker with the service key; the
-- deny-by-default grant model from 001 is unchanged. Restate it so a fresh
-- apply in a new project is self-contained.
alter table public.intake enable row level security;
alter table public.intake_file enable row level security;
revoke all on public.intake from anon, authenticated;
revoke all on public.intake_file from anon, authenticated;
grant select, insert, update, delete on public.intake to service_role;
grant select, insert, update, delete on public.intake_file to service_role;
