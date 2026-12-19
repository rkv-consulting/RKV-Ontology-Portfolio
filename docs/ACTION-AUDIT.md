# RKV action and recovery audit

**Decision for the December 18, 2026 baseline** — Keep external writes disabled. A supervised demonstration can create internal reviews in the disposable desk. Run read-only for site forecasts. Require a separate release decision per connector, tenant and authorized action.

**Scope** — [PR 4 at ee33c11](https://github.com/rkv-consulting/RKV-Ontology/tree/ee33c116a5eae4e73da2036cd966d74abc52ec4b). The baseline observations precede the two corrections below. The post-fix results describe the working copy with these changes applied. All exercised records were synthetic. PostgreSQL observations below are from source inspection. No production access, live destination, identity provider or PostgreSQL cluster was used in this audit.

## Baseline evidence

With Node 24.24.0, 87 selected tests passed, zero failed and zero skipped. Run from the repository root.

```sh
node --test tests/batch.test.cjs tests/desk-http.test.cjs tests/sync.test.cjs tests/store.test.cjs tests/agents.test.cjs tests/site-boundary.test.cjs integrations/feeds/feeds.test.cjs
```

- [The feed synchronizer](../integrations/http/sync.cjs) validates both feeds, cross-checks the supplied order-to-customer map, confirms the versions and rejects stale results. Its cache only avoids full imports while versions and controls agree. The two version reads still require trusted sources. A changed pair triggers a full import.
- [The queue](../lab/queue.cjs) binds approval to the proposal. A fresh read precedes the batch and short transactions guard each claim. Timeout after a remote commit leads to a lookup. Overlapping queue clients and repeated dispatches have regression coverage in [the batch tests](../tests/batch.test.cjs). The [nine-order pilot test](../tests/sync.test.cjs) recovered two tickets across a real sandbox receiver exit.
- [The model boundary](../lab/agents.cjs) accepts a subset of witnessed cases and rejects foreign IDs, wrong scope and incomplete citations. The [pilot](../lab/pilot.cjs) supplies a deterministic response, a fixed business clock and simulated role names. A coding assistant passing a Git check is independent of the business agent's decision accuracy.

## Two corrected failures

Six initial regression tests and four follow-up dispute tests each failed before their respective fixes and passed after. The full Node suite passed 547 of 547 tests with zero skips on Node 24.24.0 in the working copy tested, including the independent operations tests. Run the targeted and full checks from the repository root.

```sh
node --test --test-name-pattern='receipt collision|receipt storage|receipt migration|receipt readback holds|row time' tests/batch.test.cjs integrations/feeds/feeds.test.cjs
node --test tests/receipt-dispute.test.cjs tests/batch.test.cjs
node --test
```

### 1. Prevent one desk receipt from verifying two customers

**Observed on the baseline.** A synthetic adapter returned the correct action key and payload for two eligible customers but reused receipt `desk-same`. Both actions became VERIFIED. The usual [sandbox desk](../lab/destination.cjs) issues distinct IDs. This test simulates a faulty provider.

**Change.** [ReviewQueue](../lab/queue.cjs#L303-L335) now reserves the receipt inside the same write transaction that checks approval and payload. The [SQLite schema](../lab/queue.cjs#L68-L110) enforces uniqueness on all non-null receipts. Each ID follows the demo desk's bounded reference format, with 1–160 ASCII characters beginning with a letter or digit and permitting letters, digits and `_.:/-` afterward. Each verified action must have one valid receipt. A partial index tracks invalid legacy rows so a later open can check that index without walking the whole history.

**Tested in [the batch suite](../tests/batch.test.cjs#L205-L279).** A delayed asynchronous lookup overlaps a synchronous verification through another connection. The first claim succeeds. The conflicting readback stays UNKNOWN with no receipt and causes no additional POST. Both actions enter manual review. Reopening and replaying the original key preserves one verification event. A later corrected provider lookup can supply a new receipt while the dispute remains open. Direct duplicate SQL writes fail. Invalid IDs, duplicate legacy IDs, missing verified receipts and unverified rows holding receipts block verification or opening as appropriate. Failed upgrades roll back without editing stored receipts or events.

**Follow-up failure and regression tests.** Independent review found that protecting the second action alone left the first receipt holder eligible for outcome credit. [The dispute tests](../tests/receipt-dispute.test.cjs) cover collisions before and after an attestation, delayed conflicting evidence that arrives after a second worker has verified both actions, and migration from a version that logged only the claimant. An unrelated action can still complete. Restarting the queue or obtaining a different valid receipt cannot lift a hold.

**How to read the queue.** A collision now records both action keys, the claimed receipt, verifier and time in one transaction. Existing receipt reservations stay in force. [The outcome check](../lab/queue.cjs#L341-L350) rejects both keys, including a replay of an earlier proof. [The snapshot](../lab/queue.cjs#L372-L392) marks both actions `DISPUTED`, exposes `readbackState` and links the keys in `disputes`. Earlier attestations move out of the snapshot's credited `outcomes` into `disputedOutcomes`. Original evidence, source references and audit events remain stored. The return values of `dispatch` and `reconcile` describe the underlying readback only. Use the latest snapshot for reporting and invalidate earlier reports if a dispute arrives.

**Operator response.** Stop old workers before upgrading. A legacy collision without linked keys blocks migration for manual review. Preserve the database, inspect both original approvals and provider records, correct any previously credited results and document the resolution. Never resend an uncertain action to discover whether it succeeded. This demo provides no release command. Resuming held work requires an independently reviewed repair or a future adjudication workflow. Define the tenant, provider and destination account namespace before connecting other desks.

### 2. Reject rows updated after their own source capture

**Observed on the baseline.** A synthetic order captured at 12:00:00 UTC had an update stamped 12:00:01 UTC. The source generated matching fingerprints after this change. CSV verification accepted all nine records. The HTTP import path already had its own update-time check.

**Change and tests.** [The common verifier](../integrations/feeds/verify.cjs#L116-L125) checks canonical UTC update timestamps against each source's capture after record and set fingerprints agree. [CSV pull](../integrations/feeds/pull.cjs#L12-L22) publishes only after verification. [Both feed regressions](../integrations/feeds/feeds.test.cjs#L242-L274) generate fresh manifests with a source captured one minute before its companion. They reject a row one millisecond past its own capture, a missing timestamp, an invalid timestamp and a noncanonical timestamp. Each rejection leaves the output directory empty. Equality with capture succeeds. A value changed after the manifest was created still reports a fingerprint mismatch.

**Residual risk.** Correct timestamps and matching fingerprints cannot prove that an upstream customer assignment is true. An independent ownership check remains essential.

### 3. Stop an older approval after site scope changes

Hermes identified an untested switch from an unscoped decision to a site forecast at dispatch. The first read-only check stopped that attempt. After restoring the original view and reopening the queue, both old approvals still sent to the local desk. The [new regression](../tests/batch.test.cjs) now requires both keys to become BLOCKED with a reason, and zero writes after restart and reversal. Temporary read failures remain eligible for a new check until expiry. This covers an observed scope change. A source change after the final check still requires a provider-side condition.

## Outstanding trials

The following are proposed trials. Each needs a runnable fixture, a named reviewer, preserved evidence and its own pass or fail record.

| Priority and owner | Current boundary | Trial and pass condition |
|---|---|---|
| P0 · Data owner | [The pilot's binding source](../lab/pilot.cjs#L15-L26) is a fixture. [The store](../lab/store.cjs) retains the linked order view. | Change an upstream assignment and regenerate its manifest. A separate accountable customer master must quarantine the pair. Preserve ownership history, ticket IDs and order coverage. Distinguish unknown coverage from a confirmed absence. |
| P0 · Identity administrator | [Roster state](../lab/agents.cjs#L5-L31) is in memory. The dispatcher checks approval authority again locally. The [updated database trial](POSTGRES-TRIAL.md) rechecks the planner and reviewer at claim time. The application still needs end-to-end identity binding. | Revoke a user during a delayed read, after approval, during a worker restart and between two claims. Replayed authorization must fail. Never attribute a human approval to a model. Verify login, tenant, site and role independently at each protected operation. |
| P0 · Operations lead | [Keys](../lab/queue.cjs#L8-L29) omit site and destination. [Site forecasts](../adapters/site-visits.cjs) use per-call capacity. | Reuse a customer ID at two sites. Simulate two workers using the final shared slot. Require correct independent routing and a single reserved slot, or an explicit hold. Keep multi-site writeback closed until this passes. |
| P0 · Integration lead | [Dispatch](../lab/queue.cjs#L226-L283) checks the local snapshot before a POST. An upstream edit can happen between this check and the destination commit. | Inject source changes on both sides of that boundary. Require receiver-side preconditions or a hold and human reconciliation for connectors that lack them. After an ambiguous response, reconcile by the stable business key. Missing, delayed, conflicting or inaccessible evidence must never cause a blind retry. |
| P0 · Database lead | [PostgreSQL](../postgres/001_pilot.sql) has row policies, role separation and receipt uniqueness. [The bridge](../postgres/publish.sql) publishes snapshots. [The smoke script](../postgres/smoke.sql) exercises roles serially. | Use separate real login connections, two tenants with reused IDs, overlapping workers and a disposable receiver. Atomically claim each action with one owner. Crash before send, after commit and during readback. On failover, reconcile open claims before resuming. Prove zero duplicate effects or cross-tenant rows and measure recovery time and loss against the pilot's agreed targets. |
| P1 · Data platform | [SQLite](../lab/store.cjs#L127-L133) accepts one advancing source with its companion unchanged. [SQL publication](../postgres/publish.sql#L35-L45) requires the overall latest capture to advance. [SQL schema](../postgres/001_pilot.sql#L30-L44) also makes that timestamp unique per tenant. | Hold orders at 09:02. Advance support from 09:00 to 09:01. The maximum stays 09:02. Define a shared ordered pair of source versions, preserve both timestamps and require matching acceptance or rejection in both stores. Include identical replay and one source moving backward. |
| P1 · Duty manager | [The queue](../lab/queue.cjs#L168-L220) holds changed intent and blocks expired approvals. The separate SQL trial supports reapproval of unclaimed work. SQLite still needs an equivalent and a terminal decision for confirmed non-delivery. | Correct a held order. Require a separately approved revision linked to its predecessor, preserve every historical decision, prove the original effect is absent or superseded and race an operator with a delayed original receipt. Escalate unresolved cases to a named owner. |
| P1 · Finance and service owner | [Outcome evidence](../lab/queue.cjs#L336-L371) is an operator assertion. [SQL receipt and outcome](../postgres/001_pilot.sql#L132-L149) rely on the application for semantic checks. | Reconcile receipts to actual provider records and independently sourced completions, cancellations and partial results. Reject reused references, future outcomes and incomplete coverage. Compare realized contribution to a matched baseline after costs. Keep forecast exposure, verified ticket and realized outcome separate. |

**Minimum evidence for any release** — Record revision, schema and fixture version, policy, independent expected IDs and cents, tenant/site scope, authoritative identity, input timestamps, claim and receipt IDs, error category, retry count, recovery duration, measured request counts and reviewer. Keep personal data, raw credentials and live customer payloads out of this repository. An application team should stop writes on a scope mismatch, unverified approval, duplicate effect or unknown destination state. Resume after documented reconciliation and explicit release approval.
