# Badge Office: for judges

About three minutes, no account. Live app: [badge-office.vercel.app](https://badge-office.vercel.app/). The same route is in the app at [/for-judges](https://badge-office.vercel.app/for-judges).

## What it is

Badge Office onboards an AI agent the way a company onboards a new hire. Eight AI agents work out the least access a job needs and test it against an attacker. Ordinary code decides every action. A named person signs before anything is issued.

## What to do

1. **Click "Run it live, no account".** The Refund Agent job starts on the demo company. A box at the top says in plain words what is happening, and a picture shows which agent is working and what it handed on.
2. **Watch step 3, the test.** Two agents hold the same badge. One does the job. The other, the attacker, tries to do damage. What the attacker manages is used to tighten the badge, and the test runs again.
3. **Decide one action, then sign.** One refund is too large for the agent to pay alone: approve or deny it. At step 4 the badge is on hold. Type your name to accept the worst case for one day. No name, no badge.
4. **Read the result.** It opens with the same attack, twice: with a shared full-access login, and with the badge. Below that: what the agent may do, what needs a person, what is blocked, and the files to take away.

A live run takes two to four minutes. If you would rather watch first, **Watch a recording (1 minute)** replays a real earlier run.

The run opens in a **Simple** view in plain words. **Detailed**, top right of the run, shows the eight agents by name, every action with the reason for its decision, each version of the badge, the ten rules and the full log.

## What is live, what is recorded, what is a sandbox

| | |
| --- | --- |
| Live | Every agent step in a live run is a real call to the AI model, made on the server. Code, not the AI, allows or blocks every action. |
| Recorded | A recording replays a real earlier run through the same screens. Every recorded screen says so, with the date and the model. The name you sign with is your own. |
| Sandbox | The company is made up. No refund is paid and no email is sent: every action happens on a private copy of invented records. |

If the AI model is busy, or the day's live runs are used up, the recording of the same job takes over from the step the live run reached, and a banner says so. You always reach a finished result.

## Where to look for each criterion

| Criterion | Where it shows |
| --- | --- |
| Completeness and multi-agent orchestration | The run screen. Eight agents with separate jobs hand work to each other. Two of them work at the same time on the same badge, one checking the other. The findings go back and the badge is rewritten. |
| Technical execution | "How it works" in the app, and [ARCHITECTURE.md](ARCHITECTURE.md). The AI proposes and ordinary code decides: a gateway checks every action, the worst case is arithmetic, ten fixed rules give the verdict. The test results are on the same page. |
| Creativity and uniqueness | Step 3 of a run. The attacker is a second AI holding the very same badge, so it can only look for abuse the badge still allows. |
| Business value | The result of a run, and "Use a badge" in the app. A policy file an engineer can apply, a one-page charter a manager can sign off, and the code that enforces the badge in a real system. |
| Presentation and live product | The start page. One click, no account, a live run in a few minutes, and a recording that still plays if the AI model is busy. |

## The rules of the event, and how this entry meets them

| Rule | How |
| --- | --- |
| An agentic solution, not a single prompt | Eight agents with distinct roles. Four of them choose their own tool calls. Their work passes through a pipeline, two parallel stages and a loop. |
| Public or made-up data only | Every company, person and record in the demo is invented. A visitor can load a company file of their own only after ticking that it holds made-up or public data; the server refuses a run without that confirmation, refuses files that look like they hold keys, and flags likely personal details. |
| Live on a public address, usable with no login | There is no sign-in at all, and no database. A visitor's last run is kept in their own browser. |
| Works end to end | Every run ends in one of four defined states, and a failed live run hands over to a recording. |
| The model key stays out of the code | It is read from server environment variables only. `.env.local` is ignored by git. |
| Each agent's steps are shown | In the app during every run, and in the diagram in the [README](../README.md). |

## If you have more time

- **How it works**: the agents, the rule that code decides, the safeguards and the test results.
- **Use a badge**: how the result is applied to a real agent, with the enforcement code in [packages/badge-gateway](../packages/badge-gateway).
- **The guide**: real incidents, the numbers, and one run explained from start to finish.
- **`/api/health`**: whether live runs are on and the model is reachable right now.
