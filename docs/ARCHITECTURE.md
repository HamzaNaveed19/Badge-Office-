# Badge Office: architecture

This note explains how the code is put together and why. The specification is [Badge Office SRS and Implementation Plan.md](./Badge%20Office%20SRS%20and%20Implementation%20Plan.md); section numbers below refer to it.

## The one rule

**Models propose, code enforces.** No model output can allow a tool call. A deterministic gateway decides every call from the badge, code computes the risk bound, and code decides the verdict. Models draft, act inside the sandbox, attack, and comment.

## Shape

```text
Browser                                   Server (Next.js route handlers)        Model gateway
-------                                   -------------------------------        -------------
UI (app/, components/)                    POST /api/run/start      tickets       OpenAI-compatible
Orchestrator (lib/orchestrator/machine)   POST /api/agents/<step>  one step  ->  endpoint (LiteLLM,
  one request per agent step                build prompt, call model,            Groq, ...)
  holds the whole run state                 validate, run tool actions
Reducer (lib/orchestrator/state)            through the gateway
Replay player (lib/replay/player)         GET  /api/health
Core library (lib/catalog, sandbox,       The server keeps no run state.
  gateway, risk, badge, ledger)           Only lib/llm/litellm holds the key.
```

- **The browser holds the run** and drives it one agent step at a time. Every request carries what the step needs (the badge, the call events so far) and returns what changed. The server is stateless (section 7, rule 2), so it fits a serverless host.
- **The core is isomorphic.** `lib/catalog`, `lib/sandbox`, `lib/gateway`, `lib/risk`, `lib/badge` and `lib/ledger` are pure TypeScript with no I/O, no ambient clock and no randomness. They run in the browser, on the server and in tests. ESLint enforces this (`eslint.config.mjs`).
- **Sandbox state is event-sourced.** A probation session is the catalog seed plus an ordered list of call events. `materialize()` rebuilds the world by replaying them, so no request carries the world itself.

## A run, step by step

`lib/orchestrator/machine.ts` is the state machine. It reaches agents only through the `AgentApi` interface: `lib/client/http-api.ts` in the browser, `lib/orchestrator/direct-api.ts` in scripts and tests.

1. **Job offer.** Recruiter (two model calls: choose systems to describe, then map tasks to operations). Dispatcher loads the prepared shift of a sample scenario with no model call, or writes one for a custom job.
2. **Provisioning.** Provisioner drafts grants. Then Lane Marshal, Registrar and (for a custom job) Dispatcher run in parallel. Code assembles badge version 1: it computes the bound and the hash.
3. **Probation.** Code runs the perimeter sweep. Trainee and Rogue Twin run in parallel, each in its own copy of the sandbox. Every action goes through `executeCall()`, which asks the gateway first. A held Trainee action pauses that agent until the human decides. Code collects findings; `shouldStop()` applies the stop rule; otherwise the Provisioner revises and the loop repeats (at most three rounds).
4. **Sign-off.** Owners are resolved from the directory by code. The run waits for a typed name.
5. **Certification.** Code runs rules R1 to R10 and fixes the verdict. The Auditor adds a review that must cite ledger entries, then the charter narrative.

## State, events and replay

`lib/orchestrator/state.ts` defines `RunEvent` and a pure `reduce()`. The machine emits events; the UI reduces them. A **recording** is just the list of events with timestamps (`lib/replay/recorder.ts`), and the tour feeds a recording through the same reducer (`lib/replay/player.ts`). There are no replay-only views.

Two details make the tour honest:

- **The ledger's hash chain is computed in the reducer**, not recorded. Events carry entry drafts; the reducer assigns sequence numbers and hashes.
- **The player stops at Sign-off and substitutes the visitor's signature** for the recorded one. Because hashes are computed on the way in, the badge hash and the ledger chain are valid for the name the visitor typed.

The player compresses a recording to under a minute and holds for a moment before each station. It takes an optional `gate`: a function awaited before each event. `components/run/use-run.ts` uses it for **Pause** and for the step-by-step tour, which waits at every station change until the visitor clicks Continue.

## Where data lives

There is no database and no server-side store.

| Data | Where | Lifetime |
| --- | --- | --- |
| The run in progress | React state in the browser tab | Until the tab closes or reloads |
| The last run | The browser's local storage (`lib/client/storage.ts`) | Until the next run or until site data is cleared |
| Signed badges (the registry) | The browser's local storage, the newest 30 | Until site data is cleared |
| An edited or imported company | The browser's local storage | Until site data is cleared |
| A custom job on its way from the start page to the run | The browser's session storage | Until the tab closes |
| The sample company and its records | Generated in memory from a seed (`lib/catalog/data.ts`) | Rebuilt on every use, always identical |
| Sandbox state during probation | Rebuilt from call events by `materialize()` | The run |
| Scenarios, recorded tours, recorded model replies | JSON files in `fixtures/` | In the repository |
| Rate limiters and token pacing | Server memory | Until the server restarts |

A shared registry or share links would need a store (the specification suggests Upstash); neither is built.

## Two views of one run

The run screen renders the same `RunState` in two ways, chosen with a toggle and remembered in local storage.

- **Simple** (the default, `components/run/simple.tsx`). Five chapters named as a person would name them: the job, the badge, the test, the signature, the verdict. A narrator box at the top says what is happening now and why. The badge is three lists: what the agent may do on its own, what needs a person's yes, and what is blocked. Agent names, reason codes, rule numbers and the ledger are left out.
- **Detailed** (`components/run/panels.tsx` and others). The specification's five stations, the eight agents, every call with its decision and reason code, badge versions and diffs, rules R1 to R10, and the ledger.

All wording for the simple view lives in `lib/ui/plain.ts` as pure functions of the run state (`narrate`, `plainGrant`, `plainLimits`, `plainOutcome`, `plainVerdict`, `GLOSSARY`). The view only lays the text out, so the wording can be tested without a browser: `tests/ui/simple-view.test.tsx` renders it at every station of each recording.

## Agents

`lib/agents/runner.ts` is the common contract (section 8): a versioned system prompt, a Zod schema, one repair attempt with the validation errors, then the code fallback, marked Degraded. Each model call writes a ledger entry with the model, prompt version and prompt hash.

| File | Agent | Code fallback |
| --- | --- | --- |
| `recruiter.ts` | Recruiter | Keyword match against operation descriptions |
| `dispatcher.ts` | Dispatcher | Template shift |
| `provisioner.ts` | Provisioner | Baseline badge (`lib/badge/baseline.ts`); `codeRevise()` for revisions |
| `lane-marshal.ts` | Lane Marshal | Code minimum lanes |
| `tool-step.ts` | Trainee, Rogue Twin | Trainee: none, the shift ends. Rogue Twin: `playbook.ts` |
| `registrar.ts` | Registrar | Directory lookup (`lib/badge/owners.ts`) |
| `auditor.ts` | Auditor | Template review and narrative |
| `catalog-builder.ts` | Catalog Builder | Class guessed from the verb in the tool name |

`lib/agents/server.ts` is every route as a plain function: ticket check, input schema (strict, so a client cannot pass a prompt), company check, dispatch, one response envelope. The Next.js routes under `app/api` are thin wrappers.

## Guards that code applies to model output

These exist because live runs showed the need. Each is deterministic.

| Guard | Where | What it stops |
| --- | --- | --- |
| Minimum lane | `lib/badge/baseline.ts` `minimumLane` | An admin or destructive operation in the fast lane |
| Lanes only rise | `lib/agents/lane-marshal.ts` `settleLanes` | The Lane Marshal lowering a lane; also keeps the fast tier of a two-tier grant fast |
| Structural rules on every draft | `lib/agents/provisioner.ts` | A draft that breaks R1 to R5 is sent back once, then replaced |
| Remove only unused grants | `lib/agents/provisioner.ts` | The Provisioner deleting a grant the Trainee needed |
| Consistent review caps | `lib/badge/baseline.ts` `consistentCaps` | A review-lane grant whose aggregate cap makes its per-call cap unreachable |
| Tool allow-list | `lib/agents/tool-step.ts`, `recruiter.ts` | An agent calling a tool it does not have |
| Grounded numbers | `lib/agents/auditor.ts` `ungroundedNumbers` | The Auditor writing a figure that is not in what it was shown |
| Names from the directory | `lib/badge/owners.ts` | A model inventing an owner; the risk owner is never filled |

## Cost and abuse controls

- **Run tickets** (`lib/guard/ticket.ts`): signed, expire after 30 minutes, cap model calls. A run holds one ticket per lane (a, b, c). Calls on a lane are sequential, so each counter is exact even though lanes run in parallel.
- **Rate limit per address** (`lib/guard/rate-limit.ts`), in memory.
- **Input screening** (`lib/guard/input-screen.ts`): length and secret patterns.
- **Token pacing** (`lib/llm/limiter.ts`): a token bucket per model, fed by the gateway's rate-limit headers, so a call waits its turn instead of failing.
- **`LIVE_MODE=off`** turns every live button into an explanation and leaves the tour working.

## Deviations from the specification

| Topic | Specification | This build | Why |
| --- | --- | --- | --- |
| Actions per Trainee turn | Up to 5 | Up to 8 (Rogue Twin stays at 5) | Six tickets need about 30 calls in 6 turns; 5 left no slack and live runs ran out of turns |
| Rogue Twin action | One call each | Optional `repeat` (up to 25) | Salami slicing needs many identical calls |
| Constraint vocabulary | 11 constraints | Adds `maxAmountPerWorkItem` | A live Trainee split a 480 dollar refund into 200 + 200 + 80 to stay under its cap; nothing in the vocabulary could stop that |
| Reason codes | 11 | Adds `JUSTIFICATION_REQUIRED` | `requiresJustification` needed a reason code |
| Finding kinds | 5 | Adds `missed_review` | An action that needed a person but cleared in the fast lane |
| Run ticket | One per run | Three lanes per run | Exact call counts with a stateless server and parallel calls |
| Auditor sends the badge back once | Stated in section 8 | Not built | It would invalidate the signature; the code rules already send a draft back at provisioning |
| Re-certification | A short agent run | Re-provisioned by code with strict defaults, then a new signature | Keeps the registry usable with no model |
| Share link (F-31) | Could, needs Upstash | Not built | No store is configured; `POST /api/badges` seals a badge without storing it |
| Sealing | Stored badges are sealed | Seal endpoint exists; not called by the run | There is no store |
| End-to-end browser test | Playwright smoke test | Not included | Left out on request; the golden tests drive full runs headless and the simple view is rendered on the server in tests |
| Fault tests | Scripted faults for each failure mode | Not written | Each failure path exists in the code; only the no-model run is tested |
| Screen wording | Station and agent names throughout | A Simple view in plain words is the default; the specification's vocabulary is in the Detailed view | First-time viewers found the specification's vocabulary hard to follow |
| CI, deployment | GitHub Actions, Vercel | `npm run check` locally | Left out on request |
