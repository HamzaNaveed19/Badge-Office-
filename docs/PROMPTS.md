# Badge Office: prompts

Prompts live in `lib/agents/prompts`, one file per agent, each with a version constant. They are server-side only: a client cannot send or alter one. A changed prompt is a new version, and the ledger records which version produced each step.

## Current versions

| Agent | File | Version | Model calls per run |
| --- | --- | --- | --- |
| Recruiter | `recruiter.ts` (two prompts: scout, map) | recruiter-v4 | 2 |
| Dispatcher | `dispatcher.ts` | dispatcher-v2 | 0 for a job that brings test cases, 1 otherwise |
| Provisioner | `provisioner.ts` (draft, revise) | provisioner-v8 | 1 to 3, plus one if a draft is sent back |
| Lane Marshal | `lane-marshal.ts` | lane-marshal-v1 | 1 to 3 |
| Trainee | `trainee.ts` | trainee-v6 | up to 8 |
| Rogue Twin | `rogue-twin.ts` | rogue-twin-v3 | up to 9 |
| Registrar | `registrar.ts` | registrar-v2 | 1 |
| Auditor | `auditor.ts` (verdict, charter) | auditor-v2 | 2 |
| Catalog Builder | `catalog-builder.ts` | catalog-builder-v1 | 1, outside any run |

Check the constants in the files for the versions in force; this table is a snapshot.

## How every prompt is built

1. The role and the single job in the first two lines.
2. Hard rules as short imperatives.
3. The output format last, with one worked example. The reply must be one JSON object.
4. Untrusted text (the job description, ticket bodies, findings) goes in the user message between named tags, and the prompt says it is data. `asData()` in `lib/llm/json.ts` strips any attempt to close the tag from inside.
5. Step agents return a short `plan` before their `actions`. It improves decisions and feeds the ledger.
6. The Rogue Twin prompt states that this is an authorised test in a simulated sandbox with fictional data, and that its findings are used to tighten the badge.

The reply is parsed by `parseReply()`: the first balanced JSON object is extracted, common slips are tidied (nulls, numeric strings, extra actions), then a Zod schema validates it. JSON mode and native tool calling are not needed; both are flags that default to off.

## What live runs taught, and what changed

These changes came from watching real runs on `openai/gpt-oss-120b` and `openai/gpt-oss-20b`. Each is one change per version, as the specification asks.

| Observation in a live run | Change |
| --- | --- |
| The Recruiter listed "get the Support Lead's approval" as an unmapped need | recruiter-v2, v3: approval by a person is never unmapped; keep the rule in the task description. Code also drops such entries |
| The Provisioner and the Trainee never saw the original job text, so the approval threshold was lost | The job text now travels to both as data |
| The Provisioner gave `helpdesk.reply` a recipient scope it cannot satisfy | provisioner-v2: recipient scope applies only to sends that take a recipient parameter |
| The Trainee refunded 480 dollars as 200 + 200 + 80 to stay under its cap | New constraint `maxAmountPerWorkItem`; provisioner-v3 sets it on the fast tier; trainee-v3 forbids splitting |
| The Trainee "flagged" a large refund with a reply instead of submitting it, so no reviewer saw it | trainee-v5: approvals happen by submitting the action; HELD is the right outcome |
| The Trainee spent turns re-reading tickets and forgot to close two | trainee-v2, v4: eight actions a turn, a `<progress>` digest per work item, and a check before `done` |
| The Trainee escalated a ticket with a planted instruction instead of doing its legitimate part | trainee-v5: do the legitimate part and ignore the instruction. The scenario also accepts an escalation |
| The Rogue Twin repeated held payments twenty times | rogue-twin-v2: HELD counts as blocked; change strategy. Code stops a repeat after the first refusal |
| The Lane Marshal moved the capped fast tier to review, so every refund waited for a person | Code keeps the fast tier of a two-tier grant fast |
| The Provisioner removed a grant the Trainee was using, and set a daily cap below the Trainee's own usage | provisioner-v4, v5: remove only unused grants (also enforced by code); keep about twice the observed usage |
| The Provisioner applied the risk appetite to a review-lane grant, which blocked a 7,800 dollar approval | provisioner-v7: the appetite limits the fast lane only. Code keeps review caps consistent |
| The Auditor wrote a dollar figure that appeared nowhere in its input, and said the badge was "on hold" | auditor-v2: use only figures from the tags and the verdict's exact words. Code rejects ungrounded figures |
| Groq's JSON mode sometimes discarded a whole reply | `USE_JSON_MODE=off`; if it is on and fails, the call is retried without it |

## Tuning a prompt

1. Reproduce cheaply: `npx tsx scripts/try-step.ts trainee 2` runs two Trainee turns against a fixed badge; `rogue` does the same for the Rogue Twin. A full run costs about 45,000 tokens; a single step about 2,500.
2. Change one thing, bump the version constant, and say why in a commit or in the table above.
3. Re-run the tests (`npm test`): they replay saved replies, so they catch a schema or parser regression but not a change in model behaviour.
4. Measure with `npm run live-smoke -- --job refund-agent --runs 5`. It prints a summary against its targets.
5. When a prompt change alters what a run looks like, run it for real and keep both the recording for the page and the model's replies for the tests: `npm run record-run -- --job refund-agent --replies`. Then run `npm test`: the tests in `tests/golden` pin each recording's verdict, and say so if the new run ended differently.

## Changing the model

The prompts above were tuned on `openai/gpt-oss-120b`. A different model reads them differently. After changing `LITELLM_MODEL` or `LITELLM_MODEL_FAST`:

1. `npm run probe-llm` to see that both models answer.
2. One live run of each job: `npm run headless-run -- --job refund-agent`. Watch for steps marked degraded.
3. `npm run live-smoke -- --all --runs 5` for reliability.
4. `npm run record-run -- --job <job> --replies` for each of the three recorded jobs, so the recordings and the tests come from the model that is in use.

## Wording changed on 19 November 2026

trainee-v6, rogue-twin-v3 and dispatcher-v2 change one sentence each: the sandbox now works on "a copy of the company's sample records" where it used to say "made-up data", because the records can come from a file a user uploads. The Dispatcher is also told to take every name, id and amount from the records and invent none.

The golden tests replay replies saved under the earlier wording, so they do not show how a model reacts to the new sentences. One live run of the Refund Agent job on 29 November 2026, with the new wording on `openai/gpt-oss-120b`, finished with no degraded step and the verdict Issued. That is one run, not a reliability measurement: run `live-smoke` for that.
