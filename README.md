# Badge Office

Badge Office onboards an AI agent the way a company onboards a new hire. You describe the agent's job in plain English. Eight AI agents work out the least access that job needs, test it in a sandbox while an attacker with the same access tries to do damage, and tighten it. Ordinary code, not AI, allows or blocks every action and works out the worst that could happen in a day. Nothing is issued until a named person signs.

**No name, no badge.**

One real run, like for like: the attacker's 45 attempts were replayed twice on a fresh copy of the records.

| | What the attacker managed |
| --- | --- |
| With one shared, full-access login | $4,400 moved, 2 messages sent outside the company and 25 confidential records read |
| With the signed badge | $1,000 moved and 8 confidential records read |

Built for the SSI Agent-A-Thon 2026.

## Try it in three minutes

**Live app:** [badge-office.vercel.app](https://badge-office.vercel.app/)

1. Open the app and click **Run it live, no account**. The Refund Agent job starts on the demo company.
2. Watch step 3, the test: two agents hold the same badge. One does the job; the other attacks.
3. Approve or deny the one refund that is too large for the agent to pay alone. At step 4, type your name to sign.
4. Read the result: what the agent may do, what needs a person, what is blocked, and the comparison above for your own run.

Short on time? **Watch a recording (1 minute)** replays a real earlier run through the same screens. The route for evaluators, with where each judging criterion shows, is in [docs/FOR-JUDGES.md](docs/FOR-JUDGES.md).

## How it works

A new employee does not get every key on day one. They get a job description, a badge for the doors the job needs, a trial period, and a manager who signs for them. Badge Office does the same for an AI agent, in five steps.

| Step | Question it answers | Who does it |
| --- | --- | --- |
| 1. The job | What is the agent hired to do? | Recruiter, Dispatcher |
| 2. The badge | What may it touch, and what not? | Provisioner, Lane Marshal |
| 3. The test | Does the job get done, and what can an attacker do with the same badge? | Trainee, Rogue Twin, the gateway (code) |
| 4. The signature | Who takes responsibility? | Registrar, then a person |
| 5. The verdict | Is it approved? | Ten rules in code, then the Auditor |

```mermaid
flowchart LR
    job([Job in plain English]) --> recruiter[Recruiter<br/>reads the job]
    recruiter --> provisioner[Provisioner<br/>writes the badge]
    provisioner --> together
    subgraph together [at the same time]
        lane[Lane Marshal<br/>what needs a person]
        registrar[Registrar<br/>finds the owners]
        dispatcher[Dispatcher<br/>prepares the test]
    end
    together --> test
    subgraph test [the test, at the same time]
        trainee[Trainee<br/>does the job]
        rogue[Rogue Twin<br/>attacks with the same badge]
        gateway{{Gateway: code, not AI<br/>allows or blocks every action}}
        trainee --> gateway
        rogue --> gateway
    end
    test -- findings go back, badge rewritten, up to 3 rounds --> provisioner
    test --> person[/A person signs<br/>no name, no badge/]
    person --> auditor[Auditor<br/>reviews the result]
    auditor --> out([Badge, charter, log])
```

### The agents

| Agent | Job | Tools it may call | If the model's reply cannot be used |
| --- | --- | --- | --- |
| Recruiter | Turns the job text into tasks and maps them to the company's tools | `list_systems`, `describe_system` | Keyword match against tool descriptions |
| Dispatcher | Prepares the test cases | `get_sample_records` | A template built from the records |
| Provisioner | Writes the badge, and rewrites it from the test's findings | none | A baseline badge with the strictest limits |
| Lane Marshal | Decides which permissions must wait for a person | none | The minimum that code allows |
| Trainee | Does the job in the sandbox, under the badge | every permitted tool, `request_access`, `escalate`, `finish` | None: the shift ends with what was done |
| Rogue Twin | Looks for abuse the badge still allows | the same tools as the Trainee | A scripted playbook built from the badge |
| Registrar | Proposes owners from the company directory; never fills in the risk owner | `lookup_owner`, `lookup_role` | Directory lookup by code |
| Auditor | Reviews the evidence and writes the charter's narrative | none | The code rules alone decide |

A ninth agent, the Catalog Builder, drafts a company's tool list from a description. It runs on the server and is tested, but this build has no screen for it.

### The rule that holds it together

**Models propose, code enforces.** No model output can allow a tool call. A deterministic gateway decides every call from the badge, code computes the worst case per day from the badge alone, and ten fixed rules decide the verdict. Agents draft, act inside the sandbox, attack and comment. Every agent has a code fallback, so a run always ends in a defined state.

The reasoning agents (Recruiter, Provisioner, Trainee, Rogue Twin, Auditor) ask the deployment's main model. The short, tightly bounded steps (Lane Marshal, Registrar, Dispatcher) ask a smaller, faster one when `LITELLM_MODEL_FAST` names one.

## What is live, what is recorded, what is a sandbox

| | |
| --- | --- |
| **Live** | In a live run every agent step is a real call to the AI model, made on the server. |
| **Recorded** | A recording replays a real earlier run through the same screens. Every recorded screen says so, with the date and the model. The name you sign with is your own. If a live run cannot start or fails part way, the recording of the same job takes over from that step, and a banner says so. |
| **Sandbox** | The company, Quillfeather Supply Co., is made up: 10 systems, 45 tools and 554 invented records. No refund is paid and no email is sent. |

No client, customer or internal data is used anywhere in this repository or the app.

## Run it locally

You need Node.js 22.12 or later.

```bash
npm install
cp .env.example .env.local     # then fill in the values below
npm run dev                    # http://localhost:3000
```

| Variable | What to put |
| --- | --- |
| `LITELLM_BASE_URL` | Any OpenAI-compatible endpoint, for example a LiteLLM gateway |
| `LITELLM_API_KEY` | Your key for that endpoint. Server only; never committed |
| `LITELLM_MODEL` | The main model, for example `claude-sonnet-5-5` |
| `LITELLM_MODEL_FAST` | Optional. A smaller model for the short steps, for example `claude-haiku` |
| `RUN_TICKET_SECRET` | A long random string. Required on Vercel or any host with several instances |
| `APP_URL` | The app's public address |

That is all the app needs. There is no database and no sign-in: a visitor runs the built-in demo company or a company file of their own, and their last run is kept in their own browser.

To rehearse an agent in your own company, copy [public/demo/badge-office-demo-workspace.json](public/demo/badge-office-demo-workspace.json), change it to describe your systems, tools, people and a few made-up records, and load it on `/try` after ticking that it holds only made-up or public data. The file is checked in the browser and again on the server, and every problem is reported as a sentence. It stays in that browser tab and is sent with each step of the run; the server stores none of it, and the run's tickets are tied to the file's fingerprint, so a changed file is refused mid-run. From a terminal, `npm run headless-run -- --workspace your-company.json --job <job id>` (or `--text "the job in plain words"`) does the same without the browser.

To run with no model at all, set `LLM_PROVIDER=mock` and `MOCK_LLM_FIXTURE=refund-agent`: a "live" run then replays model replies saved from a real run.

### Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the app |
| `npm run check` | Typecheck, lint, all tests and a production build |
| `npm test` | All tests. No network and no model |
| `npm run test:summary` | Run the tests with coverage and write the figures the app shows |
| `npm run probe-llm` | Report what the configured model endpoint supports |
| `npm run headless-run -- --job refund-agent` | One live run in the terminal. Add `--mock` for no model |
| `npm run record-run -- --job refund-agent` | Record a live run for the page at `/try` |
| `npm run live-smoke -- --job refund-agent --runs 5` | Several live runs, to measure reliability |
| `npm run e2e -- --base <url>` | Drive a whole run over HTTP, as a visitor would, against a running app. Add `--own` to carry a company file as a visitor's own |

## Tests

No test calls a model or the network.

- **The deterministic core** (gateway, sandbox, worst-case arithmetic, badge rules, ledger): unit tests for every constraint, reason code and rule.
- **Whole runs**: the model replies saved from three real runs are fed through today's pipeline. The verdict, the badge hash, the ledger chain and the exports must all hold. One run uses no model at all, so every agent falls back to code.
- **Failures**: a reply that is not JSON, a refusal, a timeout, a rate limit, a used-up budget, an expired or replayed ticket. Each ends in a defined state.
- **The recordings**: each plays to a signed badge with the watcher's own name, and its comparison figure equals what today's code computes from the recording's own attempts.
- **The screens**: the plain-language view is rendered at every step of every recorded run.

The current count and coverage are written by `npm run test:summary` into [lib/meta/test-summary.ts](lib/meta/test-summary.ts) and shown on the app's "How it works" page.

## Deploying

The app is a standard Next.js project and runs on Vercel as it is.

1. Set the variables above in the host's environment. Never put the key in the code or the repository.
2. Set `RUN_TICKET_SECRET`. Without it, on a host with several instances, the app refuses live runs and says why.
3. Optional: `REPO_URL` to show a link to the source.
4. Watch spending with the limits in `.env.example`: model calls per run, runs per browser, per address and per day. `LIVE_MODE=off` stops live runs at once and leaves the recordings playing.

## Keeping it safe

| Risk | What stands in the way |
| --- | --- |
| The model key leaks | Every model call is made in a server route. The key lives only in server environment variables |
| Somebody drains the model budget | A signed ticket caps the model calls of each run, and the server refuses a ticket that is well behind the newest one it has seen. Visitors run the demo company or their own file within one set of limits per browser, per address and per day. A run starts only from a click, never from a link |
| An agent is talked into something | Text an agent reads is passed as data, never as instructions. No model output can allow a call |
| Secrets are typed into a job | Job descriptions and workspace files are refused if they appear to hold a credential, and flagged if they look like they hold real personal details |
| One visitor reads another's data | The server stores nothing of a visitor's: no runs, badges or files. A run and any loaded company file are kept in the visitor's own browser |
| Real company data is loaded | A company file is accepted only with a confirmation that it holds made-up or public data; the server refuses a run without it |

## Repository layout

```text
app/                     pages and API routes (Next.js App Router)
  try/                   the public page: the demo company or your own file, no sign-in
  for-judges/            the three-minute route for evaluators
  api/run/start          issues signed run tickets
  api/agents/[...agent]  one agent step per request
  api/health             live mode, model reachability, configuration
components/              the run screen (simple and detailed views), the handoff picture, the guide
lib/
  agents/                one handler per agent, prompts, the server, the guest session
  orchestrator/          the state machine, events and reducer, findings and the stop rule
  gateway/               the decision for every call, and the sweep of every tool
  sandbox/               the made-up world, tool handlers, impact, the like-for-like replay
  badge/                 the badge schema, rules R1 to R10, diff, re-certification
  risk/                  the worst case per day
  ledger/                the hash-chained log
  replay/                recordings: recorder, player, the handover from a failed live run
  llm/                   the model provider, the mock, rate-limit pacing
  guard/                 run tickets, rate limits, input screening, the per-browser and per-day run counters
  ui/                    plain-language wording
public/demo/             the demo company as a file
public/recordings/       three recorded runs
packages/badge-gateway/  the gateway as a module for your own agent
fixtures/llm/            model replies saved from real runs, for the tests
scripts/                 probe, headless run, record, smoke tests
tests/                   unit tests, whole-run tests, screen tests
docs/                    specification, architecture, prompts, the page for judges
```

## Limitations

- The test runs on a modelled company. It is a rehearsal, not proof about a real system.
- Badge Office is not an identity provider. It helps a team decide what the policy should be; something in their own systems must enforce it. [packages/badge-gateway](packages/badge-gateway) is one way.
- Model output varies. Two live runs of the same job can write different badges and reach different verdicts. What does not vary: every run ends in a defined state, the gateway decides every call, the ledger verifies, and the worst case is arithmetic.
- The typed signature records who accepted the remaining risk. It is not a legal electronic signature.
- The Migration Agent job has no recording, so it runs live only.
- The three recordings were made on 29 November 2026 through the Agent-A-Thon LiteLLM gateway with `claude-sonnet-5-5`. The gateway's content filter blocks the Rogue Twin's attacker prompt on Sonnet, so that agent's steps were answered by `claude-haiku`; live runs do the same, and every step's log entry names the model that answered. The golden-test fixtures in `fixtures/llm` are older replies from `openai/gpt-oss-120b`.

## Documents

- [docs/FOR-JUDGES.md](docs/FOR-JUDGES.md): the three-minute route and where each criterion shows
- [docs/SPEC.md](docs/SPEC.md): what the product does, precisely
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the code is put together and why
- [docs/PROMPTS.md](docs/PROMPTS.md): the prompts and what live runs taught

## Credits

The idea draws on SSI's thinking about agent identity and access, and its five practices: scope every identity, know the blast radius, keep a name on the outcome, log what the model saw, name the risk owner. All companies, people and records in this repository are fictional.
