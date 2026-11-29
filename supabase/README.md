# Database and sign-in

Badge Office keeps accounts, workspaces, runs and signed badges in Supabase (Postgres plus its sign-in service).

**The database is optional.** A visitor with no account runs the built-in demo company, and that path never touches the database: it works with Supabase unset, unreachable or paused. The database is for people who want to keep their runs and upload a file describing their own company.

Three rules shape everything in this folder:

- **The browser never talks to Supabase.** Every read and write goes through this app's own routes. The session lives in an HttpOnly cookie.
- **No service key.** The server always acts with the signed-in user's session, so the database's row level security decides what a request may touch.
- **Each user sees only their own rows.** The policies are in `migrations/20261119000000_init.sql`; `npm run db:smoke` proves them.

## Local

You need Docker Desktop running.

```bash
npm run db:start      # starts Postgres, sign-in, the API gateway, Studio and a mail catcher
npm run db:status     # shows the addresses and keys
npm run db:reset      # wipes the local database and applies the migrations again
npm run db:stop
```

Put two values from `npm run db:status` into `.env.local`:

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` | "API URL", normally `http://127.0.0.1:54321` |
| `SUPABASE_PUBLISHABLE_KEY` | "Publishable key" (starts with `sb_publishable_`) |

Useful local addresses: Studio (browse tables and users) at http://127.0.0.1:54323, the mail catcher (every email the app "sends") at http://127.0.0.1:54324.

## Tables

| Table | One row is | Who can do what |
| --- | --- | --- |
| `profiles` | A user's name and job title, and whether they have seen the guide | Owner: read, update. Created by a trigger with the account |
| `workspaces` | One uploaded workspace file, already checked by the server | Owner: everything |
| `runs` | One onboarding run with its whole state and ledger | Owner: everything |
| `badges` | One signed badge in the registry | Owner: everything |
| `run_starts` | One run a user started; counted for the daily allowance | Owner: read, insert. Nobody can change or delete a row |
| `guest_run_days` | One day, and how many live runs visitors with no account started on it | Nobody reads or writes it directly. The anonymous role may call two functions: `guest_runs_on(day)` and `guest_run_started(day)` |

`delete_my_account()` removes the calling user; every table cascades from the user.

`guest_run_days` (migration `20261129000000_guest_runs.sql`) holds a date and a number, nothing about any visitor. It makes the daily cap on no-account runs the same on every server instance. If the table is missing or the database does not answer, the app counts in memory instead and says so once in its log; the demo keeps working.

## Checks

```bash
npm run db:smoke                                    # database rules only
npm run db:smoke -- --http http://localhost:3000    # also the app's routes, forms and the reset email (app must be running)
npm run db:smoke -- --http http://localhost:3000 --confirmations
```

The script creates throwaway accounts, deletes them again, and refuses to run against anything but a local database. The last form is for a database that asks new accounts to confirm their email: set `enable_confirmations = true` in `config.toml`, restart, run it, and set it back.

## Moving to a cloud project

1. Create a project at supabase.com.
2. Apply the schema: `npx supabase link --project-ref <ref>` then `npx supabase db push`, or paste both migration files into the SQL editor, in date order.
3. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (Project Settings, API) where the app runs. Use the publishable key. The secret and service-role keys are not used and must not be set.
4. Set `APP_URL` to the app's public address, for example `https://badges.example.com`. With an `https` address the session cookie is marked Secure.
5. Authentication, URL Configuration: set Site URL to the same address and add `<APP_URL>/auth/confirm` to the redirect URLs.
6. Authentication, Email Templates: paste `templates/confirmation.html` into "Confirm signup" and `templates/recovery.html` into "Reset password". Their links point at this app's `/auth/confirm` route, which checks the one-time token on the server. The default templates will not work, because the browser has no Supabase client to finish them.
7. Authentication, Sign In / Providers: keep Email on, set the minimum password length to 8.
8. Before real users arrive, configure your own SMTP server (Authentication, Emails). The built-in mailer is limited to a few emails per hour.

One thing to know about limits: sign-in requests reach Supabase from the app's server, not from the visitor's device, so Supabase's per-address sign-in limits see one address for everybody. The app has its own limiter in front (20 attempts per address in ten minutes); raise Supabase's "sign-ups and sign-ins" rate limit to match your traffic.
