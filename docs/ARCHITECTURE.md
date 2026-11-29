# Badge Office: architecture

How the code is put together and why. What the product does is in [SPEC.md](SPEC.md).

## The one rule

**Models propose, code enforces.** No model output can allow a tool call. A deterministic gateway decides every call from the badge, code computes the worst case, and code decides the verdict. Models draft, act inside the sandbox, attack and comment.

## Shape

```mermaid
sequenceDiagram
    participant B as Browser: the orchestrator
    participant S as Server: route handlers
    participant M as Model gateway
    B->>S: POST /api/run/start
    S-->>B: three signed run tickets
    loop one agent step per request
        B->>S: POST /api/agents/(step), with a ticket
        S->>M: one or two model calls
        M-->>S: a reply, as JSON text
        Note over S: validate the reply. For a tool step,<br/>the gateway decides every call
        S-->>B: output, log entries, the ticket with its counter raised
        Note over B: reduce the event into the run state,<br/>chain the log, check the rules
    end
    Note over B: a person decides held actions and signs
```

- **The browser holds the run** and drives it one agent step at a time. Every request carries what the step needs (the badge, the calls so far) and returns what changed. The server keeps no state about a run, so it fits a serverless host.
- **The core is the same code everywhere.** `lib/catalog`, `lib/sandbox`, `lib/gateway`, `lib/risk`, `lib/badge` and `lib/ledger` are pure TypeScript with no I/O, no ambient clock and no randomness. They run in the browser, on the server and in tests. ESLint enforces this (`eslint.config.mjs`).
- **Sandbox state is event-sourced.** A test session is the company's records plus an ordered list of call events. `materialize()` rebuilds the world by replaying them, so no request carries the world itself.
- **Only one file holds the model key:** `lib/llm/litellm.ts`, on the server.

## A run, step by step

`lib/orchestrator/machine.ts` is the state machine. It reaches agents only through the `AgentApi` interface: `lib/client/http-api.ts` in the browser, `lib/orchestrator/direct-api.ts` in scripts and tests.

1. **The job.** Recruiter: two model calls, one to choose which systems to look at, one to map tasks to tools. Dispatcher: loads the test cases of a ready-made job with no model call, or writes them for a typed job.
2. **The badge.** Provisioner drafts the permissions. Then Lane Marshal, Registrar and, for a typed job, Dispatcher run at the same time. Code assembles badge version 1 and computes its worst case and hash.
3. **The test.** Code sweeps every tool of the company against the badge. Trainee and Rogue Twin run at the same time, each in its own copy of the sandbox. Every action goes through `executeCall()`, which asks the gateway first. A held Trainee action pauses that agent until the person decides. Code collects the findings and `shouldStop()` applies the stop rule; otherwise the Provisioner revises and the loop repeats, for at most three rounds.
4. **The signature.** Owners are resolved from the directory by code. The run waits for a typed name.
5. **The verdict.** Code runs rules R1 to R10 and fixes the verdict. Code replays the attacker's attempts twice (`lib/sandbox/compare.ts`): under full access and under the signed badge. The Auditor adds a review that must cite log entries, then the charter's narrative.

## State, events and recordings

`lib/orchestrator/state.ts` defines `RunEvent` and a pure `reduce()`. The machine emits events and the screen reduces them. A **recording** is the list of events with the time each arrived (`lib/replay/recorder.ts`), and playing one feeds the same events through the same reducer (`lib/replay/player.ts`). There are no screens for recordings only.

Three things make a recording honest:

- **The log's hash chain and the badge's hash are computed in the reducer**, not recorded. Events carry drafts; the reducer assigns sequence numbers and hashes.
- **The player stops at sign-off and puts the watcher's signature in place of the recorded one.** Because hashes are computed on the way in, both are valid for the name the watcher typed. Everything after the signature is dated from that moment.
- **Every recorded screen says so**, with the date and the model. `components/run/catalog-context.tsx` carries that to every panel, and the review card stops offering a decision that was made when the run was recorded.

When a live run on the demo company cannot start or fails part way, `lib/replay/fallback.ts` works out where the recording should take up and what to tell the visitor.

## Who is asking: accounts and guests

The agent server (`lib/agents/server.ts`) never touches the database. It only calls the `Session` interface (`lib/agents/session.ts`): who is asking, their workspace, how many runs they started today.

| Caller | Session | What they may run |
| --- | --- | --- |
| A signed-in user | Built per request from the session cookie (`lib/db/session.ts`). Every query goes through the database's row level security | Their own workspaces |
| A visitor with no account | `guestSession()` in `lib/agents/demo.ts` | The built-in demo company and nothing else |
| Scripts and tests | `memorySession()` | Whatever they are given |

A request for the demo company always takes the guest path, whether the visitor is signed in or not, and it never reaches the database. The demo company is the public file in `public/demo`, imported by the server at build time.

Accounts use Supabase and are optional. The browser never talks to the database; every read and write goes through this app's own routes with the signed-in user's session, and there is no service key. `proxy.ts` keeps the session cookie fresh and redirects signed-out visitors away from account pages.

## Where data lives

| Data | Where | For how long |
| --- | --- | --- |
| The run in progress | State in the browser tab | Until the tab closes |
| A guest's last run | The browser's local storage (`lib/client/storage.ts`) | Until the next run |
| An account's workspaces, runs and badges | Supabase, one user's rows visible only to that user | Until deleted |
| The demo company | `public/demo/badge-office-demo-workspace.json` | In the repository |
| Recorded runs | `public/recordings/*.json` | In the repository |
| Model replies saved from real runs, for tests | `fixtures/llm/*.json` | In the repository |
| Sandbox state during a test | Rebuilt from call events by `materialize()` | The run |
| The day's count of guest runs | Supabase when configured, else server memory | A month |
| Rate limiters and token pacing | Server memory | Until the instance restarts |

## Two views of one run

The run screen renders the same `RunState` in two ways.

- **Simple**, the default (`components/run/simple.tsx`). Five chapters named as a person would name them: the job, the badge, the test, the signature, the verdict. A narrator says what is happening now and why. A picture (`components/run/orchestra.tsx`) shows which agent is working and what it handed on. The result leads with the comparison.
- **Detailed** (`components/run/panels.tsx` and others). The eight agents, every call with its decision and reason code, badge versions and diffs, rules R1 to R10, and the log.

All wording for the simple view is in `lib/ui/plain.ts` as pure functions of the run state, so it is tested without a browser.

## Agents

`lib/agents/runner.ts` is the common contract: a versioned system prompt, a schema, one repair attempt with the validation errors, then the code fallback, marked as degraded.

| File | Agent | Model tier | Code fallback |
| --- | --- | --- | --- |
| `recruiter.ts` | Recruiter | strong | Keyword match against tool descriptions |
| `dispatcher.ts` | Dispatcher | fast | A template built from the records |
| `provisioner.ts` | Provisioner | strong | A baseline badge (`lib/badge/baseline.ts`) |
| `lane-marshal.ts` | Lane Marshal | fast | The minimum lanes code allows |
| `tool-step.ts` | Trainee, Rogue Twin | strong | Trainee: none. Rogue Twin: `playbook.ts` |
| `registrar.ts` | Registrar | fast | Directory lookup (`lib/badge/owners.ts`) |
| `auditor.ts` | Auditor | strong | A template review and narrative |
| `catalog-builder.ts` | Catalog Builder | fast | Class guessed from the verb in the tool's name |

The tiers are in `lib/agents/models.ts`. A fast step asks `LITELLM_MODEL_FAST` first and falls back to the main model; with no fast model named, every step uses the main one.

## Guards that code applies to model output

These exist because live runs showed the need. Each is deterministic.

| Guard | Where | What it stops |
| --- | --- | --- |
| Minimum lane | `lib/badge/baseline.ts` | An administrative or destructive tool that the agent could use alone |
| Lanes only rise | `lib/agents/lane-marshal.ts` | The Lane Marshal lowering a lane |
| Structural rules on every draft | `lib/agents/provisioner.ts` | A draft that breaks R1 to R5 is sent back once, then replaced |
| Remove only unused permissions | `lib/agents/provisioner.ts` | The Provisioner deleting a permission the Trainee needed |
| Tool allow-list | `lib/agents/tool-step.ts`, `recruiter.ts` | An agent calling a tool it does not have |
| Grounded numbers | `lib/agents/auditor.ts` | The Auditor writing a figure that is not in what it was shown |
| Names from the directory | `lib/badge/owners.ts` | A model inventing an owner. The risk owner is never filled in |

## Cost and abuse controls

- **Run tickets** (`lib/guard/ticket.ts`). Signed, expire after 30 minutes, cap the model calls of a run, and are tied to one caller and one workspace as it was at the start. A run holds one ticket per lane; calls on a lane are sequential, so each counter is exact even though lanes run in parallel.
- **No replay.** The server remembers how many calls each lane of each run has spent and refuses a ticket that is more than one step behind. In memory: exact on one server, best effort across instances.
- **Guests.** A signed cookie counts live runs per browser (`lib/guard/guest-pass.ts`). A count for all guests per day is kept in the database when one is configured (`lib/db/guest-counter.ts`), with a count in memory as its spare, so the demo never depends on the database.
- **A run starts from a click.** On the public page a job is queued in the tab's session storage by a click, never by the address, so a shared or crawled link cannot spend model calls.
- **Per-address rate limit** (`lib/guard/rate-limit.ts`), in memory.
- **Input screening** (`lib/guard/input-screen.ts`): length, patterns that look like credentials, and signs of real personal data.
- **Token pacing** (`lib/llm/limiter.ts`): a token bucket per model, fed by the gateway's rate-limit headers, so a call waits its turn instead of failing.
- **`LIVE_MODE=off`** stops live runs and leaves the recordings playing.
- **A configuration check.** On a host with several instances, a missing `RUN_TICKET_SECRET` would break runs part way. The app refuses live runs there and says why (`misconfigured()` in `lib/config.ts`).

## Logging

The server writes one JSON line per run start and per agent step: the step, the model, the time, the tokens and how it ended. It never writes a job description, a record, a name or a key (`ServerLogLine` in `lib/agents/server.ts`).

## Decisions made during the build

| Topic | Decision | Why |
| --- | --- | --- |
| Actions per Trainee turn | Up to 8 | Six test cases need about 30 calls in 6 turns |
| A cap per request | `maxAmountPerWorkItem` was added | A live Trainee split a 480 dollar refund into 200 + 200 + 80 to stay under its cap |
| Run tickets | Three per run, one per lane | Exact call counts with a stateless server and parallel calls |
| The Auditor cannot send a badge back | Not built | It would invalidate the signature. Code already sends a draft back at step 2 |
| Re-certification | Done by code with strict defaults, then a new signature | It works with no model |
| The comparison | Both replays run the same attempts | A figure that compared different attempts would overstate the badge |
| Recordings | Kept as event files, dated and labelled | The demo must work when the model does not |
| Browser tests | None. Whole runs are driven headless, and screens are rendered on the server in tests | A decision of the project |
