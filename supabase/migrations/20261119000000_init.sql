-- Badge Office: first schema.
--
-- Every table belongs to a signed-in user. Row level security lets a user see
-- and change only their own rows; the anonymous role gets nothing. The app's
-- server always acts with the signed-in user's session, never with a service
-- key, so these policies are what actually protects the data.

-- ---------- helpers ----------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------- profiles: one row per user ----------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text check (char_length(full_name) <= 120),
  job_title text check (char_length(job_title) <= 120),
  -- When the user finished or skipped the first-visit guide.
  guide_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;

create policy "profiles: read own" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "profiles: update own" on public.profiles
  for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

revoke all on table public.profiles from anon, public;
grant select, update on table public.profiles to authenticated;

-- A profile row appears as soon as an account does.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, nullif(left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 120), ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- workspaces: an uploaded company file ----------

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  company_name text not null check (char_length(company_name) <= 120),
  source text not null default 'upload' check (source in ('upload', 'built')),
  -- The workspace in its file form (badge-office.workspace/v1), already validated by the server.
  content jsonb not null check (octet_length(content::text) <= 2000000),
  content_hash text not null,
  -- Tool ids whose classification a person confirmed. Matters only when source = 'built'.
  confirmed jsonb not null default '[]'::jsonb,
  -- True when a run may use the workspace: always for an upload, for a built one once every tool is confirmed.
  is_confirmed boolean not null default true,
  has_records boolean not null default false,
  -- Counts for lists: systems, tools, people, collections, records, jobs.
  stats jsonb not null,
  -- Job id, name, summary and risk, for lists.
  jobs jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index workspaces_user_created on public.workspaces (user_id, created_at desc);

create trigger workspaces_updated_at before update on public.workspaces
  for each row execute function public.set_updated_at();

alter table public.workspaces enable row level security;

create policy "workspaces: read own" on public.workspaces
  for select to authenticated using (user_id = (select auth.uid()));
create policy "workspaces: insert own" on public.workspaces
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "workspaces: update own" on public.workspaces
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "workspaces: delete own" on public.workspaces
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on table public.workspaces from anon, public;
grant select, insert, update, delete on table public.workspaces to authenticated;

-- ---------- runs: one onboarding run and everything it produced ----------

create table public.runs (
  id text primary key check (char_length(id) between 4 and 60),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete set null,
  job_id text,
  job_name text,
  job_text text,
  appetite text,
  company_name text,
  agent_name text,
  phase text not null,
  badge_status text,
  badge_id text,
  model text,
  llm_calls integer not null default 0,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  -- The company's tools as they were when the run happened, so an old run stays readable.
  catalog jsonb check (catalog is null or octet_length(catalog::text) <= 1000000),
  -- The whole run: steps, badge versions, test results, verdict and the hash-chained ledger.
  state jsonb not null check (octet_length(state::text) <= 4194304),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index runs_user_started on public.runs (user_id, started_at desc nulls last);
create index runs_workspace on public.runs (workspace_id);

create trigger runs_updated_at before update on public.runs
  for each row execute function public.set_updated_at();

alter table public.runs enable row level security;

create policy "runs: read own" on public.runs
  for select to authenticated using (user_id = (select auth.uid()));
create policy "runs: insert own" on public.runs
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "runs: update own" on public.runs
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "runs: delete own" on public.runs
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on table public.runs from anon, public;
grant select, insert, update, delete on table public.runs to authenticated;

-- ---------- badges: the registry of signed badges ----------

create table public.badges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  badge_id text not null check (char_length(badge_id) between 1 and 80),
  run_id text references public.runs (id) on delete set null,
  workspace_id uuid references public.workspaces (id) on delete set null,
  agent_name text not null default '',
  company_name text not null default '',
  status text not null,
  version integer not null default 1,
  hash text not null,
  signed_by text,
  signed_at timestamptz,
  expires_at timestamptz,
  badge jsonb not null check (octet_length(badge::text) <= 500000),
  -- Tools connected after the badge was issued; each one forces a new review.
  added_tools jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, badge_id)
);

create index badges_user_created on public.badges (user_id, created_at desc);
create index badges_run on public.badges (run_id);
create index badges_workspace on public.badges (workspace_id);

create trigger badges_updated_at before update on public.badges
  for each row execute function public.set_updated_at();

alter table public.badges enable row level security;

create policy "badges: read own" on public.badges
  for select to authenticated using (user_id = (select auth.uid()));
create policy "badges: insert own" on public.badges
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "badges: update own" on public.badges
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "badges: delete own" on public.badges
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on table public.badges from anon, public;
grant select, insert, update, delete on table public.badges to authenticated;

-- ---------- run_starts: the daily allowance ----------
--
-- One row per run a user started. The server counts the last 24 hours before
-- it lets another run start. There is deliberately no update or delete policy:
-- a user cannot erase rows to win back their allowance.

create table public.run_starts (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  run_id text not null check (char_length(run_id) between 4 and 60),
  workspace_id uuid,
  started_at timestamptz not null default now()
);

create index run_starts_user_started on public.run_starts (user_id, started_at desc);
create index run_starts_user_run on public.run_starts (user_id, run_id);

alter table public.run_starts enable row level security;

create policy "run_starts: read own" on public.run_starts
  for select to authenticated using (user_id = (select auth.uid()));
-- started_at must be "now": a user cannot back-date a start to keep it out of the count.
create policy "run_starts: insert own" on public.run_starts
  for insert to authenticated
  with check (user_id = (select auth.uid()) and started_at >= now() - interval '1 minute' and started_at <= now() + interval '1 minute');

revoke all on table public.run_starts from anon, public;
grant select, insert on table public.run_starts to authenticated;

-- ---------- closing an account ----------

-- Removes the calling user and, through the cascades above, everything they stored.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null then
    raise exception 'not signed in';
  end if;
  delete from auth.users where id = me;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
