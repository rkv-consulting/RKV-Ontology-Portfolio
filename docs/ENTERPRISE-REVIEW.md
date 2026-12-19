# RKV enterprise review · 18 December 2026

**Decision.** Demonstrate four synthetic workflows. Only the commerce rehearsal can create a local review ticket. No employee, customer, ERP, CRM or real warehouse has taken part. Keep live writes off. The next milestone is a trusted record of what changed and who may act on it across two systems, even after a crash.

[Run an operator trial](OPERATOR-TRIALS.md) · [Source comparison](../research/phase2-comparators.md) · [Action evidence](ACTION-AUDIT.md) · [Database recovery](POSTGRES-TRIAL.md) · [Scale evidence](VOLUME.md) · [Ordered engineering queue](../team/ITERATIONS.md)

## What to show a buyer

Demonstrate an order that changes hands while a supervisor is reviewing it. Start from the affected promise, show its customer and resource, display the evidence that led to the recommendation, then change the underlying assignment. A manager should see the old decision stop. A second screen should explain what the receiver actually did and whether the promise was eventually met. In the current demo the web report is static. The queue, rechecks and dispute handling are exercised in code. A working shift interface and measured improvement in resolution time remain open.

| Decision | Works in this draft | What a person needs next | Stop condition |
|---|---|---|---|
| Commerce · which orders need a review? | Paired feeds, local customer checks, forecast, approval, ticket lookup, outcome assertion | Fulfillment needs line quantities and the exact case covering each. Finance needs credits, cancellations and matched incremental margin. | Incomplete page, wrong owner, stale data, conflicting receipt or unallocated units |
| Field service · which visits could miss their window? | Technician delay, partial coverage, site and region forecasts, time zone and capacity tests at 1, 5 and 50 sites | Dispatcher needs available slots. Technician needs eligibility, travel time and a way to decline. | Two sites compete for the last slot or the assignment changes. No site writeback |
| Property maintenance · what needs urgent attention? | Emergency takes priority, then existing case, access, arrival versus deadline | Coordinator needs an urgent exception inbox even when an import fails. Contractor gets only assigned work. Resident needs a confirmed window. | Malformed urgent data, unknown access or missing owner. Never infer permission to enter |
| Manufacturing · which shortages require action? | Quality hold overrides stock. A shortage goes to review unless a case is open. Unexpected fields rejected. | Planner needs lot genealogy, units and other commitments. Quality lead owns release. | Held lot, duplicate allocation, substitution without approval or missing inspection |

All four workflows carry equal priority. The [15 role and stakeholder rows](OPERATOR-TRIALS.md#design-around-the-person-who-owns-each-decision) are testable design hypotheses. No interviews or buyer commitments have occurred.

## What to take from Palantir

| Platform behavior and source | RKV evidence | Build next and prove it |
|---|---|---|
| [Incremental transforms](https://www.palantir.com/docs/foundry/api-reference/transforms-python-library/api-incremental) use previous build state. Joins and corrections require explicit handling. | Cached whole-pair HTTP imports and a separate million-key local index | Consume ordered changes from both feeds, including removals. Rebuild only affected promises. After partial delivery, late correction and replay, compare every link, decision and cent against an independent full rebuild. Never publish half a pair. |
| [Ontology](https://www.palantir.com/docs/foundry/ontology/overview) connects source data to business objects, relationships and operations. | Fixed adapters and a shared commerce/visit calculation | Version typed objects for parties, promises, resources, sites, assignments, cases and receipts. Store the source record and effective interval for each link. Query the decision as it was at approval. K3 moving from C9 to C7 with all IDs intact must trigger an independent ownership check. |
| [Object access](https://www.palantir.com/docs/foundry/object-permissioning/configuring-rv-access-controls/) and [action permissions](https://www.palantir.com/docs/foundry/action-types/permissions) control visible records and allowed changes. | Simulated actors and isolated PostgreSQL roles, separate from the application | Bind identities from a trusted login to service roles, tenant, site, purpose and tool. Revoke between preview and send. Test search counts, exports, links, model context and logs for the same isolation as direct reads. |
| [Webhooks](https://www.palantir.com/docs/foundry/action-types/webhooks) have ordering and failure implications. The [action log](https://www.palantir.com/docs/foundry/action-types/action-log) records successful submissions. | SQLite queue, local receiver and separate PostgreSQL claims | Define one stable business operation per provider. Make the receiver check the approved version. Journal attempts, uncertainty and failures too. Test a 200 response with mixed results, timeouts after commit and restore from before the claim. Never resubmit on uncertainty. |
| [AIP evaluations](https://www.palantir.com/docs/foundry/aip-evals/ontology-edits) isolate edits per scenario. [Observability](https://www.palantir.com/docs/foundry/aip-observability/overview) supports inspection of execution. | Deterministic fixtures and model-response validation. Coding agents built and tested code. | Hide expected answers from each candidate model. Capture proposed tool, policy result and resulting objects. Compare against a rules-only baseline on the same inputs. Require no unauthorized edits or invented evidence. Test abstention, cost and latency when a model is unavailable. |

The [repository comparison](../research/phase2-comparators.md) pins source revisions. Adopt order-line matching from Operational Ontology, separate validation and execution from OpenFoundry, explicit effect checks for Foundry Ontology Open, server checks on custom OSDK forms and independent close review from Harbor Desk. Test the blocking record on page two. Never infer complete coverage from the visible page. These are source reviews. The other products were not benchmarked.

## Measured synthetic evidence

Node 24.24.0 on a cloud workspace, two fresh launches unless stated. Millisecond timings are observations, with no latency guarantee.

| Exercise | Result | Boundary |
|---|---|---|
| Full Node suite | 547/547 twice, zero skips | Includes contract parameterizations. A passing count cannot certify customer outcomes. |
| Commerce, 10,000 orders per launch | 25 approvals, 25 POSTs, 25 lookups, 25 distinct receipts. The destination exited after the first commit. Both runs recovered. Through dispatch, 142 source requests each. Including restart and five warm reads, 154 each. Total run time 1,265 / 1,314 ms. | Local HTTP and SQLite with a fixed clock, demo roles, simulated model and no commercial API limits. |
| Property, 1M rows per launch | Assessment 1,305 / 764 ms. Including generation and comparison 2,370 / 1,420 ms. Peak RSS 146 / 139 MiB. | 200 batches of 5,000, six rotating fixtures per domain. No cross-batch deduplication. |
| Manufacturing, 1M rows per launch | Assessment 648 / 651 ms. Including generation and comparison 1,184 / 1,156 ms. Peak RSS 111 / 111 MiB. | Both adapter runs also checked each output at 250, 10,000 and 100,000 rows. No network, persistence, or inventory allocation. |
| Single-source storage | 10,000 corrections and deletions against 1M keys in 66.46 / 71.01 ms. A third verification took 58.53 ms. Full comparison matched after reopening. | Source supplied the changes. No multi-source join or decision recalculation. |
| PostgreSQL 17.12 | 11 groups twice including overlapping workers, denied access, reapproval, crash, physical backup and logical restore | Standalone disposable database. One committed claim per stable operation. No receiver attached. Backups included the claim. |

The previous five-sector scoring benchmark uses different parameters on one engine. It cannot establish industry-specific accuracy. The new two-domain test compares every ID, decision and reason with a labeled table. There is no million-order HTTP or ten-million-row result. No measurements of live profit, concurrent enterprise users, network cost, recovery service level or model accuracy are claimed.

## Run the trial

Use Node 24 and fresh directories. Each command has its own scope. PostgreSQL requires the separate setup in [the recovery guide](POSTGRES-TRIAL.md).

```sh
set -eu
for trial in 1 2
do
  work=$(mktemp -d)
  echo "Synthetic reports in $work"
  node --test
  node lab/pilot.cjs "$work/commerce" 10000
  node lab/ops-matrix.cjs --million > "$work/domains.json"
  node lab/volume.cjs --million > "$work/storage.json"
  node lab/matrix.cjs > "$work/scoring.json"
done
```

## Release sequence

1. **Data owner.** Prove matched source versions, capture chronology and an independent authority for ownership. Show the last trusted state while marking stale recommendations ineligible.
2. **Operations.** Complete the four [shift exercises](OPERATOR-TRIALS.md). Rehearse handoff, refusals, empty or broken data and conflicting evidence. Agree on urgency, workload, escalation owner and measurable service targets with each role.
3. **Platform.** Connect disposable PostgreSQL and a conditional receiver. Exercise ambiguous delivery, old backup recovery, role revocation, partial batches and disputes. Stop on any duplicate, unverified success, lost critical case or cross-tenant effect.
4. **Reliability.** Replay seasonal and skewed volumes, one busy tenant alongside small tenants, restarts and slow consumers. Measure queue age, p50/p95/p99 latency, peak memory, backlog drain, lost work, restore time and cost per verified outcome. Increase the HTTP ceiling only after correctness at each step. Ten million is a later resource-gated trial.
5. **Independent review.** Compare synthetic outcomes against pre-labeled cases, manual decisions and no-model rules. Require two reproducible launches, a failed negative control, recovery evidence and matching CI for each change. Disagreement stays open. A production decision would separately require operator acceptance, data authorization, security review, rollback ownership and connector-specific evidence.
