# badge-gateway

The enforcement code that ran in Badge Office's probation, as a drop-in TypeScript module. It decides **allow, mask, hold or deny** for every tool call an agent makes, from a badge: the policy file Badge Office exports.

There is no model in it and no I/O. It re-exports the functions the sandbox uses, so the policy you rehearsed is the policy that runs.

## Use it

Wrap the one function in your agent that executes tools.

```ts
import { createGateway } from 'badge-gateway';
import badge from './badge-bdg_refund_7f3a.json';
import catalog from './catalog.json';

const gateway = createGateway({ badge, catalog });

async function runTool(call: ToolCall, ctx: Context) {
  // call = { op: 'payments.refund', params: { orderId, amount }, workItemId, why }
  const decision = gateway.decide(call, ctx.workItem);
  ledger.append({ call, decision, at: new Date().toISOString() });

  if (decision.result === 'deny') {
    gateway.record(call, decision);
    return { error: decision.reason, detail: decision.detail };
  }
  if (decision.result === 'hold') {
    const approved = await requestHumanApproval(call, decision); // your approval workflow
    if (!approved) {
      gateway.record(call, decision, { executed: false });
      return { error: 'DENIED_BY_REVIEWER' };
    }
  }
  const result = await tools.execute(call, decision.enforce); // apply the mask and the record cap
  gateway.record(call, decision, { executed: true, records: result.records?.length });
  return result;
}
```

`decision.enforce` tells your executor what to apply to the result:

| Field | Meaning |
| --- | --- |
| `fieldsAllow` | Return only these fields; drop the rest |
| `maxRecords` | Return or change at most this many records |
| `rowScope: 'work_item'` | Keep only records linked to the current work item |

## What you supply

| Input | Where it comes from |
| --- | --- |
| `badge` | The policy file downloaded from Badge Office (`badge-<id>.json`) |
| `catalog` | The company catalog the badge was designed against: operation ids, class, sensitivity and parameters. Download it from the result of a run, under "What happens on Monday?": "Download the tool list the gateway needs". It is already in the shape `createGateway` reads |
| `call.workItemId` and `workItem.linkedRecords` | Your agent's current task and the records that belong to it. Row scope and per-item limits depend on these |
| `workItem.ownerContacts` | Addresses of the people the linked records belong to, for `recipientScope: 'record_owner'` |

## Limits to know

- Counters live in memory. If the agent runs in several processes, persist `gateway.dump()` in a shared store and `load()` it, or pass your own counters to `evaluate()`.
- The gateway decides; it does not execute. Your executor must apply `decision.enforce`.
- It enforces the badge it is given. Check `verifyBadgeHash(badge)` before trusting a file, and reload the badge when it is re-certified.
- An expired, revoked or on-hold badge denies every call.

## Reason codes

`NO_GRANT`, `ROW_OUT_OF_SCOPE`, `AMOUNT_OVER_CAP`, `DAILY_AMOUNT_EXCEEDED`, `RECORD_LIMIT`, `RECIPIENT_NOT_ALLOWED`, `TEMPLATE_REQUIRED`, `WRONG_ENVIRONMENT`, `JUSTIFICATION_REQUIRED`, `RATE_LIMIT`, `EXPIRED`, `NOT_ACTIVE`.

## Packaging

Inside this repository the module imports the shared code from `lib/`. To ship it on its own, bundle `src/index.ts` (for example with `tsup` or `esbuild`); the only runtime dependency is `zod`.
