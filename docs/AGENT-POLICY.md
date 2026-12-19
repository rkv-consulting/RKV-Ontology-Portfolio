# RKV worker policy and proposal review

Run `node --test tests/agents.test.cjs` on Node 24 to try the policy locally. The tests supply synthetic responses. No LLM, provider key, external account or network access is required.

## Who can do what

The trusted application creates one roster and passes **only** its bound `allow` function to the review queue. The application chooses the identity for each operation. A model can nominate a subset of already eligible cases for human review. The service retains responsibility for eligibility, policy order, recipients, amounts, owner, deadlines and effects.

| Worker | Permitted role in the demo | Responsibility |
|---|---|---|
| Planner | propose | Submit evidenced candidates to the review queue. |
| Manager | approve | Examine the exact action, then accept or decline. Use an authenticated human for a real pilot. |
| Dispatcher | dispatch | Recheck the decision before writing to the sandbox desk. |
| Verifier | verify | Independently retrieve and match the destination record. |
| Analyst | outcome | Record separate evidence about what happened to the orders. |

`roster.list()` returns copies of each worker's name, assigned owner, role, tenant and state. An operator can call `roster.pause('dispatcher')` to deny future dispatch checks while leaving verification available. Resume a paused worker with `roster.resume('dispatcher')`. Revocation via `roster.revoke('dispatcher')` is final for that roster instance. A pause cannot undo an already committed action.

## Attach one optional model

Use one call for a batch. A model is unnecessary for the deterministic eligibility and ranking logic. The sandbox exercises how an optional reviewer could respond without trusting its instructions. A real reason to add an LLM would be disambiguating a human note against authorized records. That needs a separate, evaluated extraction tool.

```js
const {createRoster, modelInput, validateProposal} = require('./lab/agents.cjs');
const roster = createRoster();
// Construct the queue with allow: roster.allow and the same trusted read callback.
async function nominate(read, queue, invokeModel) {
  if (!roster.allow('planner', 'propose', 'demo')) throw Error('Planner disabled');
  const view = await read();
  const input = modelInput(view);
  if (!input.candidates.length) return [];
  const response = await invokeModel(input);
  const customers = validateProposal(view, response);
  if (!customers.length) return [];
  return queue.proposeBatch('planner', customers, view.fingerprint);
}
```

Implement `invokeModel` in the trusted server. Give the model no tools. Apply provider and tenant policy before transmitting even pseudonymous IDs. Enforce response length at the transport layer and a deadline per call. Supply the exact input projection and request one JSON object with four required fields.

| Field | Requirement |
|---|---|
| `tenant`, `incident`, `fingerprint` | Copy the strings from the current assessment exactly. |
| `proposals` | A list of zero or more entries, each containing only `customer` and `orderIds`. Cite all associated order IDs for each included customer exactly once. Use an empty list to abstain. |

Prefer the raw JSON string. The validator rejects text over 1 MiB, duplicate member names, fabricated evidence, repeated customers, held cases, partial groups, free text, proposed tools, permission fields and other extra fields. Objects are supported for trusted adapters that already parsed the response. Duplicate names discarded by a prior parser cannot be recovered. Do not pass executable objects or proxies from external code. Validation yields IDs in server policy order. Never pass a model-supplied payload or identity directly to the destination.

Fail the entire nomination on validation errors. Return the unfiltered review list to the operator if a provider is unavailable, refuses or abstains. Keep a record of skipped cases, response validity, model and prompt version, run ID, latency and cost. Compare against deterministic assignment, including omitted mandatory cases and false nominations. The model should never control mandatory work.

## Pilot boundaries

This roster is local, trusted and in memory. A restart restores default permissions. Anyone who controls the process can impersonate a worker. Before a pilot, derive actors from authenticated sessions or workloads, enforce tenant access on every tool and query, persist role and revocation state, prevent the model from reaching administrative operations, and log policy changes independently. The decision fingerprint binds a case set to an assessment. It does not authenticate its author or validate the source data. An exact citation can still reflect a wrong upstream customer assignment.
