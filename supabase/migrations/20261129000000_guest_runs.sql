-- Badge Office: the daily count of live runs by visitors with no account.
--
-- A visitor with no account may run the built-in demo company. Each such run
-- calls the AI model about twenty-five times, so all of them together are
-- capped per day. The app's servers are stateless and there may be several, so
-- the count lives here: one row per UTC day.
--
-- Nothing about any visitor is stored: no address, no run, no name. Only a
-- date and a number.
--
-- The anonymous role cannot read or write the table. It may only call the two
-- functions below, which do exactly one thing each. Anyone who holds the
-- publishable key could call them too; the worst that does is use up the day's
-- count, after which visitors with no account get the recorded run instead.
-- It cannot spend model calls and it cannot read anything.

create table public.guest_run_days (
  day date primary key,
  runs integer not null default 0 check (runs >= 0)
);

alter table public.guest_run_days enable row level security;

-- No policies: with row level security on, no role reaches the rows directly.
revoke all on table public.guest_run_days from anon, authenticated, public;

-- How many no-account runs started on that day.
create or replace function public.guest_runs_on(p_day date)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select runs from public.guest_run_days where day = p_day), 0);
$$;

-- Count one more run for that day and return the new count. Only today and
-- yesterday (UTC) are accepted, so the table cannot be filled with other dates.
create or replace function public.guest_run_started(p_day date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  total integer;
begin
  if p_day is null or p_day > today or p_day < today - 1 then
    raise exception 'guest_run_started: day out of range';
  end if;
  insert into public.guest_run_days (day, runs) values (p_day, 1)
  on conflict (day) do update set runs = public.guest_run_days.runs + 1
  returning runs into total;
  -- Keep a month of days; older rows are of no use.
  delete from public.guest_run_days where day < today - 31;
  return total;
end;
$$;

revoke all on function public.guest_runs_on(date) from public;
revoke all on function public.guest_run_started(date) from public;
grant execute on function public.guest_runs_on(date) to anon, authenticated;
grant execute on function public.guest_run_started(date) to anon, authenticated;
