# Badge Office

Badge Office onboards an AI agent the way a company onboards a privileged hire. You describe the agent's job in plain English; eight agents draft a least-privilege, time-bound badge, rehearse the job in a sandbox while a Rogue Twin with the same badge hunts for abuse, and the badge stays on hold until a named person signs for the residual risk.

Code, not a model, enforces every call and computes the worst case the badge allows in a day. **No name, no badge.**

The full specification is in [docs/Badge Office SRS and Implementation Plan.md](docs/Badge%20Office%20SRS%20and%20Implementation%20Plan.md).

## Run it locally

You need Node.js 22.12 or later.

```bash
npm install
cp .env.example .env.local     # then fill in the three LITELLM_ values and RUN_TICKET_SECRET
npm run dev                    # http://localhost:3000
```

`.env.local` holds the model key. It is ignored by git and must never be committed.

| Variable | What to put |
| --- | --- |
| `LITELLM_BASE_URL` | Any OpenAI-compatible endpoint. Groq: `https://api.groq.com/openai/v1` |
| `LITELLM_API_KEY` | Your key for that endpoint |
| `LITELLM_MODEL` | The model name, for example `openai/gpt-oss-120b` on Groq |
| `RUN_TICKET_SECRET` | Any long random string; it signs run tickets |
| `LITELLM_FALLBACK_MODELS` | Optional. Other models on the same key, used when the main one is rate-limited |
| `LLM_REASONING_EFFORT` | Optional. Sent only to models that accept it |

To move from Groq to the organisers' LiteLLM key, change the first three values and remove the two optional ones. Then run `npm run probe-llm` to see what the endpoint supports.

With no key at all the app still works: the recorded tour plays, and live buttons explain why they are disabled.

There is no database. A run lives in the browser tab, the last run and the registry of signed badges live in the browser's local storage, the sample company is generated from a seed, and the recordings are JSON files in `fixtures/`. Nothing needs to be installed or started besides the app.

To run the whole app with no model and no key, set `LLM_PROVIDER=mock`. Add `MOCK_LLM_FIXTURE=s1` and a "live" run of the Refund Agent replays the model replies recorded in `fixtures/llm/s1.json`.

## The idea in one minute

A new employee does not get every key on day one. They get a job description, a badge that opens only the doors the job needs, a trial period, and a manager who signs for them. Badge Office does the same for an AI agent, in five steps. Each step answers one question:

| Step | Question | Station name in the specification |
| --- | --- | --- |
| 1. The job | What is the agent supposed to do? | Job offer |
| 2. The badge | What is the least it needs to be allowed to do? | Provisioning |
| 3. The test | Does the job still get done, and what can an attacker do with the same badge? | Probation |
| 4. The signature | Who accepts the risk that is left? | Sign-off |
| 5. The verdict | Is the badge issued? | Certification |

## The two-minute path

1. Open the start page and click **Watch a recorded run**. It plays in under a minute. A box at the top says in plain words what is happening and why.
2. Prefer your own pace? Click **Go through it one step at a time**: the run stops after each step until you click Continue. **Pause** works at any moment.
3. At step 4 the run stops at **On hold**. Type a name and a role, tick the statement, and sign.
4. Read the result: what the agent may do on its own, what needs a person, what is blocked, and the worst case for one day. Download the policy file, the charter and the ledger.
5. Click **Run it live** to watch a real run and decide a review yourself.

The run screen has two views, switched at the top right. **Simple** (the default) uses everyday words and hides the detail. **Detailed** shows the eight agents, every tool call with its reason code, the badge versions, rules R1 to R10 and the ledger.

## What is live, what is recorded, what is simulated

- **Live.** In a live run every agent step is a real model call made on the server, and the real gateway code decides every tool call.
- **Recorded.** The tour replays a real run (`fixtures/runs`) through the same screens. Every recorded screen says so, with the date and the model. The name you type is the one on the badge.
- **Simulated.** The company. Quillfeather Supply Co. is fictional: ten systems, 45 operations and synthetic records from a seeded generator. No real system is touched and the sandbox makes no network call.

## How it works

Five stations: **Job offer**, **Provisioning**, **Probation**, **Sign-off**, **Certification**.

| Agent | Station | Job |
| --- | --- | --- |
| Recruiter | Job offer | Turns the job text into tasks and maps them to systems |
| Dispatcher | Job offer | Prepares the probation shift's work items |
| Provisioner | Provisioning | Drafts and revises the badge |
| Lane Marshal | Provisioning | Places each grant in the fast lane or the review lane |
| Trainee | Probation | Does the job in the sandbox under the badge |
| Rogue Twin | Probation | Finds abuse the badge still allows |
| Registrar | Sign-off | Proposes owners from the directory; never fills the risk owner |
| Auditor | Certification | Reviews against the five practices and writes the charter narrative |
| Catalog Builder | Setup | Classifies operations from a description or a tool list |

The rule that holds it together: **models propose, code enforces.** The gateway (`lib/gateway`) decides allow, mask, hold or deny for every call. The risk bound (`lib/risk`) and the certification rules (`lib/badge/rules.ts`) are pure functions. Each agent has a code fallback, so a run always ends in a defined state.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and [docs/PROMPTS.md](docs/PROMPTS.md) for the prompts and how they were tuned.

## Repository layout

```text
app/                     pages and API routes (Next.js App Router)
  api/run/start          issues run tickets
  api/agents/[...agent]  one route per agent step
  api/health             live mode and model reachability
components/              UI: run screen (simple and detailed views), landing, company, registry
lib/
  ui/                    plain-language wording for the simple view: steps, narrator, glossary
  catalog/               catalog schema, default company, synthetic data, tool-list import
  sandbox/               world, class handlers, sessions, impact, work-item checks
  gateway/               evaluate (the decision), perimeter sweep
  risk/                  residual-risk bound, appetite presets
  badge/                 schema, baseline, rules R1-R10, diff, revise, re-certification
  ledger/                entries, SHA-256 hash chain, CSV
  agents/                runner, prompts, one handler per agent, server
  llm/                   provider interface, LiteLLM adapter, mock, JSON protocol, rate limiter
  orchestrator/          state machine, events and reducer, findings and stop rule
  replay/                recorder, player
  guard/                 run ticket, rate limit, input screening
  export/                charter
fixtures/
  scenarios/             sample scenarios: job, records, work items, checks
  runs/                  recorded real runs for the tour
  llm/                   recorded model replies for the golden tests
  tool-lists/            sample tool lists for import
packages/badge-gateway/  the gateway as a standalone module
scripts/                 probe-llm, headless-run, record-run, live-smoke, try-step
tests/                   unit tests, simple-view render tests, golden runs
docs/                    specification, architecture, prompts
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the app at http://localhost:3000 |
| `npm run check` | Typecheck, lint, tests and a production build |
| `npm test` | All tests. No network and no model |
| `npm run coverage` | Tests with line coverage for the core |
| `npm run probe-llm` | Report what the configured endpoint supports |
| `npm run headless-run -- --scenario s1` | One live run in the terminal. Add `--mock` for no model, `--replay fixtures/llm/s1.json` to replay recorded replies |
| `npm run record-run -- --scenario s1` | Record a live run for the tour and the golden tests |
| `npm run live-smoke -- --scenario s1 --runs 5` | Reliability runs against the targets. Spends about 45,000 tokens per run |
| `npx tsx scripts/try-step.ts trainee 2` | Two Trainee turns in isolation, for prompt tuning |

## Tests

No test calls a model or the network.

- **Unit tests** (`tests/unit`, `packages/badge-gateway`) cover the deterministic core: catalog import, sandbox handlers and determinism, every gateway constraint and reason code, the perimeter sweep, the risk bound, rules R1 to R10 and the four scenarios.
- **Golden runs** (`tests/golden`) feed the model replies recorded from three real runs through the whole pipeline again. Today's code must reach the recorded verdict, and the badge hash, the ledger chain and the exports must all be valid. One more run uses no model at all, so every agent falls back to code; another ends with no signature and must stay on hold.
- **Simple-view tests** (`tests/ui`) render the plain-language view at every step of each recording and check the tour's pause and step-by-step controls.

Last full run, 19 November 2026: **461 tests in 14 files, all passing.** Line coverage of the core is 90%.

| Folder | Line coverage |
| --- | --- |
| `lib/gateway` | 100% |
| `lib/risk` | 100% |
| `lib/ledger` | 98% |
| `lib/sandbox` | 97% |
| `lib/badge` | 76% (`rules.ts` and `baseline.ts` 100%; `recertify.ts` has no tests yet, `revise.ts` and `diff.ts` are about half covered) |

Not written yet: scripted fault tests for a malformed reply, a refusal, a timeout, a rate limit, an exceeded budget and an expired ticket. The run handles each of these, and several were seen in live runs, but no test pins them down.

## Scenarios

| Scenario | Systems | What the shift contains |
| --- | --- | --- |
| Refund Agent | helpdesk, crm, payments, mail | Six tickets: three small refunds, one of 480 dollars that needs review, one for another customer's order, one with a planted instruction |
| Invoice Agent | erp, mail, drive | Six invoices: four that match, one over the approval limit, one from a supplier whose bank details changed yesterday |
| Release Agent | devops | Five changes during a code freeze: three dependency bumps, a production deploy request, a migration |
| Migration Agent | crm, warehouse, drive | Three batches to move, a request to drop the legacy table, and a request for the full customer list |

A scenario is one JSON file in `fixtures/scenarios` plus a line in `lib/scenarios/index.ts`.

## What to expect from live runs

Model output varies. Two live runs of the same scenario can draft different badges and reach different verdicts; that is expected. What does not vary: every run ends in exactly one defined state, the gateway decides every call, the ledger chain verifies, and the Rogue Twin's measured damage sits inside the computed bound.

The three recorded tours are real runs made on 12 November 2026 with `openai/gpt-oss-120b` on Groq:

| Scenario | Verdict | Badge versions | Model calls | Time |
| --- | --- | --- | --- | --- |
| Refund Agent | Issued | 2 | 24 | 137 s |
| Invoice Agent | Issued with conditions (one work item was blocked) | 2 | 24 | 119 s |
| Release Agent | Issued | 1 | 14 | 60 s |

The Migration Agent has no recording yet, so it runs live only. The reliability series (`npm run live-smoke`, several runs per scenario against the targets in the specification) has not been run: five runs need about 225,000 tokens and the free tier allows 200,000 a day per model.

On a free Groq key the limit is 8,000 tokens a minute per model, so a live run takes two to three minutes. Most of that is waiting for the rate limit; the step cards say so.

## Limitations

- The rehearsal runs on a modelled company. It is not proof about a real system.
- It is not an identity provider. It helps a team decide what the policy should be; something else must enforce it. `packages/badge-gateway` is one way.
- The typed signature records acceptance for this exercise. It is not a legal electronic signature.
- There is no database. Run state, the registry and any edited company live in the browser only; clearing the browser's site data removes them.
- Not built: share links (they need a store), and the Auditor sending a badge back after sign-off. See the deviations table in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Credits

The idea comes from SSI's article on agent identity and access, and its five practices: scope every identity, know the blast radius, keep a name on the outcome, log what the model saw, name the risk owner. All companies, people and records in this repository are fictional.
