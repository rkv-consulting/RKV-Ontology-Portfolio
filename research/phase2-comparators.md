# RKV compared with five ontology projects and three agent tools

18 December 2026 · Baseline [RKV ee33c11](https://github.com/rkv-consulting/RKV-Ontology/tree/ee33c116a5eae4e73da2036cd966d74abc52ec4b) · Decision for the next pilot

**Ship the next demo as a read-only exception review.** A dispatcher should be able to answer which commitments depend on this resource, who owns the response, what evidence changed since approval and what the destination actually did. Keep multi-site actions off until site-specific authorization, reservations and independent receipts survive a restart. The current local desk verifies a narrowly defined ticket. That is useful evidence for one integration pattern.

This review revisits the repositories in [the ontology study](research-ontology.md), [the SDK study](research-sdk.md) and [the team guide](../team/README.md). GitHub links below pin the exact revisions inspected. Evidence from third parties is source code, tests or documentation reviewed directly. We did not run their products or measure comparative performance. Proposed customer needs and acceptance thresholds require a process owner’s validation.

## Two checks that change the release decision

**A single ticket ID can pass twice.** On the baseline, I ran two synthetic actions through an in-memory [ReviewQueue](../lab/queue.cjs). For each lookup the fake desk returned the correct logical key and payload but the same external ID, `shared-receipt`. Both actions became `VERIFIED`. The [PostgreSQL pilot](../postgres/001_pilot.sql) already enforces uniqueness per tenant and external ID. The running SQLite queue checked one response at a time. A connector that promises one ticket per action needs a consistent rule across stores.

**Two appointments can become one review.** Two uncovered visits for customer C1, both four hours late relative to the original plan, became one eligible case containing V1 and V2. This is appropriate for customer-level review. An appointment-level reschedule needs individual assignment and completion evidence. A customer-level "has a ticket" flag can neither prove which appointment is covered nor distinguish an unrelated ticket. See [visit mapping](../adapters/visits.cjs) and [the decision policy](../integrations/http/preview.cjs).

| Business promise | Required rule | Trial that decides it |
|---|---|---|
| One new ticket per action | Within tenant, environment and destination namespace, one external ticket belongs to one logical action. Audit contradictions. | Two matching payload echoes reuse one external ID. Stop the conflicting verification, flag both references and block credit pending review. Repeat after restart and with two verifiers. |
| One destination batch serves multiple actions | An explicit child or line ID must distinguish each approved target. | One batch ID covers two jobs. Return evidence for only one line. Exactly one job can advance. |
| One customer conversation covers several visits | Store which visits the conversation covers and preserve separate appointment states. | One of two visits gains coverage while a manager is reviewing. Invalidate the stale proposal and show only the remaining visit for a fresh decision. |

The first two observations use synthetic data only. Here is the baseline reproducer, run from the project root on Node 24. It performs no network calls or disk writes. The duplicated ID is a deliberate faulty response. An improved version should fail closed on that condition.

```sh
node <<'JS'
const { ReviewQueue } = require('./lab/queue.cjs')
const { assess } = require('./integrations/http/preview.cjs')
const { assessVisits } = require('./adapters/visits.cjs')
const origin = '2026-12-17T00:00:00.000Z'
const asOf = Date.parse(origin) + 9 * 3600000
const validUntil = asOf + 3600000
const visits = ['V1', 'V2'].map(visitId => ({
  visitId, tenant:'demo', customerId:'C1', technicianId:'TECH1',
  amountCents:120000, plannedAt:'2026-12-17T10:00:00.000Z',
  dueAt:'2026-12-17T11:00:00.000Z', status:'scheduled',
  technicianAvailable:false, coverage:'none', ticketOpen:false
}))
const v = assessVisits({tenant:'demo', origin, incident:'I1', resource:'TECH1',
  hours:4, asOf, validUntil, visits})
console.log(v.forecast.lateOrders, v.forecast.cases.map(c => [c.orderIds, c.eligible]))
const rows = ['C1','C2'].map((customer, i) => ({
  tenant:'demo', id:'K'+i, customer, resource:'R1',
  amount:120000, state:'open', planned:10, due:11, ticket:false
}))
const view = assess({rows, pin:{time_origin:origin, captured_at:new Date(asOf).toISOString()},
  asOf, validUntil})
const seen = new Map()
const q = new ReviewQueue(':memory:', {
  read:async () => view, clock:() => asOf,
  allow:(actor, role, tenant) => actor === role && tenant === 'demo',
  desk:{create:(key, payload) => seen.set(key,payload),
        lookup:key => ({key, id:'shared-receipt', payload:seen.get(key)})}
})
async function run() {
  const batch = await q.proposeBatch('propose', ['C1','C2'])
  for (const r of batch) q.review('approve', r.key, r.proposal.token, true)
  await q.dispatchBatch('dispatch', batch.map(r => r.key))
  for (const r of batch) console.log(r.key, q.reconcile('verify', r.key))
}
run().finally(() => q.close())
JS
```

I also ran 36 existing checks from seven test files on the baseline. All passed, including overlapping SQLite claims, a lost response, actor checks and read-only site boundaries. The team tests use mock Hermes replies. The receipt collision above explains how passing the existing tests and finding a business defect can both be true.

```sh
node --test tests/agents.test.cjs tests/batch.test.cjs tests/site-boundary.test.cjs tests/desk-http.test.cjs tests/destination.test.cjs tests/team.test.cjs tests/version.test.cjs
```

## The reference point

Palantir describes its [Ontology](https://www.palantir.com/docs/foundry/ontology/overview) as a model of operating entities, their relationships and the operations users can perform. Its [webhook documentation](https://www.palantir.com/docs/foundry/action-types/webhooks) distinguishes an external write performed before ontology edits from a later side effect. A remote success can still precede a local failure. RKV should expose the order of operations and partial failures to the operator. It should never infer that a booking changed from a successful notification.

RKV has a fixed row format, sector-specific policy parameters, two-feed snapshot checks, a scoped visit preview and a simulated internal action. Its [worker roster](../lab/agents.cjs) is local and resets on restart. Its [queue](../lab/queue.cjs) distinguishes an acknowledgment, a matching lookup and an attested outcome. The next investment is a small versioned contract per decision with typed relationships, permissions and effect verification. General purpose graph storage, a service for every module and another scheduler can wait.

## What to reuse from each product project

### 1. Operational Ontology · gura105

**Evidence.** The [recall action](https://github.com/gura105/operational-ontology/blob/cd8dea35e4084f52792dd43ea88382b6ff5e7f57/examples/recall/ontology.ts#L69-L98) checks the overlap between shipped orders for a customer and orders containing the recalled product. The [tests](https://github.com/gura105/operational-ontology/blob/cd8dea35e4084f52792dd43ea88382b6ff5e7f57/examples/recall/scenario.test.ts#L35-L118) cover ten affected customers, three already served, seven new tickets, duplicate rejection and stale selections. Its [support adapter](https://github.com/gura105/operational-ontology/blob/cd8dea35e4084f52792dd43ea88382b6ff5e7f57/examples/recall/support-adapter.ts) commits the ticket and its references in one insert. The [runtime](https://github.com/gura105/operational-ontology/blob/cd8dea35e4084f52792dd43ea88382b6ff5e7f57/src/core.ts#L82-L90) trusts supplied caller identifiers.

**RKV decision.** Give the dispatcher a link from a disruption to a specific order line or appointment, a dated resource assignment and the matching case. Keep the independent read-back in [RKV’s local desk](../docs/DESK.md). Test a customer with a shipped line for product A and an unshipped line for recalled product B. Expect zero recall cases. Change the assignment after preview and require a fresh decision.

### 2. OpenFoundry · Przyval

**Evidence.** The [action routes](https://github.com/Przyval/openfoundry/blob/96ff1dea5df01a8f5a8c40ffd21efac2f7239ac1/services/svc-actions/src/routes/v2/actions.ts#L60-L244) distinguish read access for validation from execute access for submission. The batch route records successes and failures per request and can return HTTP 200 with failures. Its success path can run without a handler. [Scope tests](https://github.com/Przyval/openfoundry/blob/96ff1dea5df01a8f5a8c40ffd21efac2f7239ac1/services/svc-actions/tests/ontology-scoping.test.ts#L55-L127) reject unsupported branches, scenarios and transactions before execution. This is a community implementation. We did not verify advertised SDK compatibility.

**RKV decision.** Publish a connector capability record that says which reads, conditional writes, duplicate protections and lookups are supported. Preserve the queue’s exact approval and per-item verification. Simulate an accepted batch with two matching records, one refusal, one missing ID and one stale owner. Only two may verify. An unsupported site, branch or missing handler must cause zero writes. Operators need a filtered list of unresolved items.

### 3. Foundry Ontology Open · cloudbadal007

**Evidence.** The [energy example](https://github.com/cloudbadal007/foundry-ontology-open/blob/b578b7899dc06f075c55a3abcc87586180264f2e/examples/energy_asset_maintenance/ontology_definition.py#L135-L182) has a concrete escalation effect, an empty work-order effect list and a fixed list for risk prediction. The [executor](https://github.com/cloudbadal007/foundry-ontology-open/blob/b578b7899dc06f075c55a3abcc87586180264f2e/foundry_ontology/engine/action_executor.py#L129-L165) records notification details, while the [notification test](https://github.com/cloudbadal007/foundry-ontology-open/blob/b578b7899dc06f075c55a3abcc87586180264f2e/tests/test_action_executor.py#L166-L180) checks recorded effects. These observations still hold at the newer revision reviewed here.

**RKV decision.** Ask the maintenance planner to distinguish a flagged asset, a dispatched work order, an accepted assignment and completed repair. Retain required proof for each transition. Inject a valid response with no matching order, a retired asset and a stale sensor. Expect, respectively, unresolved delivery, denied action and a data-quality hold. A repair requires independent completion evidence before finance counts any benefit.

### 4. Palantir OSDK TypeScript · official client library

**Evidence.** [ActionForm](https://github.com/palantir/osdk-ts/blob/3f6fba6e59e0660ea1af0c59f2183c85b83453af/packages/react-components/src/action-form/ActionForm.tsx#L254-L277) validates on default submission. Supplying a custom submit handler replaces that automatic path. [useOsdkAction](https://github.com/palantir/osdk-ts/blob/3f6fba6e59e0660ea1af0c59f2183c85b83453af/packages/react/src/new/useOsdkAction.ts#L82-L166) manages validation and application separately. The [selection helper](https://github.com/palantir/osdk-ts/blob/3f6fba6e59e0660ea1af0c59f2183c85b83453af/packages/react-components/src/object-table/utils/deriveSelectionObjectSet.ts#L27-L59) can represent select-all as the underlying object set, distinct from the loaded rows. These are client semantics. The backend’s transaction boundaries cannot be inferred from them.

**RKV decision.** Retain the server’s authority over eligibility, even with a custom form. Materialize the authorized selection at review time and display commitments, unique customers, eligible cases and capacity separately. Give an operator 120 rows across three pages and 90 customers. Load only 50. Add a new case and revoke access to another after approval. The approved set must never expand, the inaccessible item must never execute, and the changed scope requires a new review. Compare every ID with independent labels.

### 5. Harbor Desk · ygorz

**Evidence.** [Request close](https://github.com/ygorz/harbor-desk/blob/08ab4e1a1d3d1b52d1174ab2eed1184dc99faf39/functions/typescript-functions/src/functions/requestClose.ts#L17-L55) reads one page of 50 findings before matching the case. [Approve close](https://github.com/ygorz/harbor-desk/blob/08ab4e1a1d3d1b52d1174ab2eed1184dc99faf39/functions/typescript-functions/src/functions/approveClose.ts#L13-L44) checks pending state, requester presence and unequal analyst IDs. The function accepts an analyst object. Caller authentication and identity binding require separate evidence.

**RKV decision.** [Local reviews](../lab/queue.cjs) already reject identical proposer and reviewer strings and bind the exact proposal. Bind all roles to actual principals through the service. Test a blocking record at position 51 after 50 unrelated records, a second screen name for the same principal and a revoked manager after process restart. Deny all three. If the blocking-record query times out, show “evidence incomplete” and leave the item pending.

## Which agent tooling belongs in the build

| Tool and primary evidence | RKV operating decision | Trial required |
|---|---|---|
| T3 Code [delegation](https://github.com/pingdotgg/t3code/blob/9f58828d16046d01bcbb58b0152d6641c9277b8c/docs/user/subagents.md), [permission modes](https://github.com/pingdotgg/t3code/blob/9f58828d16046d01bcbb58b0152d6641c9277b8c/docs/user/permission-modes.md) and [workflow behavior](https://github.com/pingdotgg/t3code/blob/9f58828d16046d01bcbb58b0152d6641c9277b8c/docs/user/workflows.md#L79-L100) | Keep one visible parent, separate worktrees for writers and an independent reviewer of the combined change. A scheduled coding task is already documented. Avoid scheduling the same backlog in T3. | Cancel a harmless parent with live children. Confirm work stops, old approvals cannot authorize a new change and a restarted run recognizes completed steps. |
| Hermes [owner receipt tests](https://github.com/NousResearch/hermes-agent/blob/db233300833e0a3db4927e59171af5df15e2b3fd/tests/hermes_cli/test_kanban_owner_receipt_reclaim.py#L160-L208) and [live claim tests](https://github.com/NousResearch/hermes-agent/blob/db233300833e0a3db4927e59171af5df15e2b3fd/tests/hermes_cli/test_kanban_complete_live_claim_guard.py#L45-L89) | Treat an unanswered worker launch as uncertain. Persist a run ID before requesting work and the provider receipt immediately after. The [archived RKV launcher](../team/board.cjs) accumulates task IDs in memory. Keep it idle until recovery is tested. | Lose the acknowledgment for worker two. Reboot the coordinator. Find the active owner or block for review. Exactly one billable launch per logical role. |
| MCP Agent Mail [reservation tests](https://github.com/Dicklesworthstone/mcp_agent_mail/blob/564ec94affffeca4c3988a8a99004ea26f6dbd5f/tests/test_file_reservation_lifecycle.py#L253-L358) and [cross-worktree hook](https://github.com/Dicklesworthstone/mcp_agent_mail/blob/564ec94affffeca4c3988a8a99004ea26f6dbd5f/tests/test_worktree_conflict_integration.py#L30-L79) | Borrow explicit file ownership and expiring reservations. The [Python project](https://github.com/Dicklesworthstone/mcp_agent_mail/blob/564ec94affffeca4c3988a8a99004ea26f6dbd5f/README.md#L1-L14) directs new deployments to its Rust successor. Avoid adding another service for this trial. | Two agents request the same adapter. At most one publishes it. Check actual changed paths at integration, including edits from a stale worktree after a lease expires. |
| [Conductor](https://www.conductor.build/docs), an alternative in the Phase 2 plan | Its workspace and review features overlap with the present assignment. Retain T3 while the three-provider trial is the priority. | Reconsider only if a same-base test demonstrates successful Hermes integration, less operator intervention and no duplicate execution. |

## Acceptance rule for the next company trial

1. The process owner labels affected, held and excluded records before seeing model output. Record disagreement between reviewers. Distinguish customer contact, internal assignment and completed service.
2. The data owner explains every join through an authoritative source and checks renamed, reassigned, deleted and late-arriving records. Retain event and observation times. A complete list of wrong relationships is still wrong.
3. The operator practices reviewing, declining, correcting and reconciling a conflicting ticket without a developer. Record time to first correct decision, backlog age, rework and the number of cases with no accountable owner.
4. The integration owner demonstrates concurrent writes, changed target state, delayed visibility, restart and restore in an approved provider sandbox. Require zero unauthorized, cross-tenant or duplicate effects, with an owner and next check for every uncertainty.
5. The sponsor compares the workflow to the existing process on the same incident types. Include all review, integration, model, correction and support costs. Set numerical benefit and reliability thresholds with that customer before observing the trial. Retain a read-only fallback if the trial fails.
