# PostgreSQL dispatch and recovery trial

**Decision on December 18, 2026** — Keep customer writes disabled. The revised pilot passed eleven groups of database checks on two consecutive fresh launches with PostgreSQL 17.12, Node 24.24.0 and Debian 13 x86-64. A worker can reserve an action once in this database. No requests went to a real receiver.

## What broke before the revision

The baseline was the tree from `ee33c11`. A trial on that version exposed these gaps.

- Two simultaneous dispatch logins each saw both unverified approvals. The view provided no mechanism to choose one sender.
- Disabling the reviewer left both approvals visible to an enabled sender.
- A verifier could add a receipt for an unclaimed action. The new regression check against the old migration failed with `no_claim unexpectedly succeeded`.
- The old unique constraint on the business operation excluded every later revision, even if the first had never been claimed.
- A physical base backup booted successfully, but a logical restore into a new cluster failed on the `approval_check` constraint. PostgreSQL compared the historical reviewer with the administrator importing the dump. The earlier smoke test rolled back its actors and rows, so a later dump of just that test would not exercise this case.

The revised [pilot schema](../postgres/001_pilot.sql) stamps actor identities at insertion and protects those columns with grants. It retains the durable reviewer/proposer separation rule, rechecks grants, reserves at most one row per business operation across revisions, and ties receipts to reservations. The migration targets a **new pilot database**. An existing installation needs a separate reviewed upgrade plan for historical approvals and receipts.

## Reproduce in a disposable environment

Run as a non-root POSIX account with Node 24 and the full PostgreSQL 17 server and client toolset on your PATH. From the repository root run each invocation separately.

```sh
node postgres/trial-recovery.cjs
node postgres/trial-recovery.cjs
```

The [standalone script](../postgres/trial-recovery.cjs) creates private temporary storage, starts a fresh cluster on a free IPv4 loopback port, generates temporary SCRAM passwords, and discards the cluster at completion. It constructs its own connection environment. It never accepts a target database URL or applies a migration to a supplied server. Allow local TCP and child processes. No npm dependencies or database credentials are needed. A failed assertion produces a nonzero exit. The trial is separate from the ordinary Node test suite.

## Evidence and acceptance criteria

| Trial | Required and observed result |
| --- | --- |
| Baseline | Existing migration, SQL role smoke and Node publication bridge smoke all passed. |
| Publication | Two writers blocked on the same tenant publication lock. The planner saw zero active versions while blocked. Both publications completed with one version and one order for 12,345 cents. The other tenant saw no order. |
| Duplicate decisions | Two planners used different IDs for one business event. The second waited for the first and then received SQLSTATE 23505. Only one intent remained. |
| Invalid work | A receipt without a claim failed with 23503. A planner could not execute the claim function. An expired, missing or foreign-tenant action returned false. |
| Revocation | Two readers initially saw the same approvals. A revoked sender read zero on its next READ COMMITTED statement. Disabled proposer or reviewer bindings, revoked group membership and a disabled reviewer login independently prevented admission. |
| Overlap | Two transactions overlapped on action a1. The first returned true, the other false. A rolled-back a2 reservation allowed another sender to take it. The pending view still showed both rows. |
| Crash | The database stopped immediately during an uncommitted receipt insert. WAL recovery preserved both claims, the committed a1 receipt and its separately recorded outcome. The a2 receipt vanished, a2 remained visible, and neither action could be claimed again. |
| Physical recovery | A streaming base backup passed manifest verification. With the source stopped, a separate boot of that backup reproduced the same identities, tenant boundaries, amounts, claims and outstanding work. |
| Logical recovery | A fresh cluster with the same bootstrap grantor restored the role definitions without passwords and the custom-format database dump in one restore transaction. Fresh application passwords were provisioned. The same checks passed. |
| Resumed work | The restored database rejected direct claim insertion and proposer overrides. A new snapshot changed the active order to 12,400 cents. A concurrent claim blocked on the publication lock and returned false after the new capture committed. Historical claims remained. |
| Reapproval | Stale proposals, stale approvals, duplicate revisions, reused IDs or digests, and replacements after either a claim or a receipt were rejected. The replacement of an unclaimed operation needed a fresh, matching approval. Both approval records survived. Exactly one claim succeeded. |

The trial synchronizes connections through PostgreSQL's observed activity and blocking process IDs. It checks that fsync and synchronous commits are enabled. It simulates an immediate database stop on one host. Network failover, disk loss, point-in-time recovery, production throughput and business outcomes remain unmeasured.

## How to renew a decision

Use READ COMMITTED. Keep the same tenant, incident, customer, destination and kind across snapshots. These five fields identify one business operation. If its source changes **before a committed claim**, build a new intent on the current valid snapshot with a distinct action ID and a fresh digest covering that revision. Obtain a new independent approval. A pending review in the old snapshot confers no authority on the replacement. A prior committed claim permanently blocks an automatic replacement even when the receiver's response was lost.

The database enforces distinct identities and digests. The caller must compute the digest correctly and preserve the actual business identity. Renaming an incident or destination creates a separate operation. A production implementation needs governed mappings, tests for changes of source identifiers and a reconciliation process for ambiguous identity.

## Operator procedure and remaining release gates

1. Treat `pending_review` as an observation. Call `claim_review` under a dedicated dispatcher login and commit the reservation before any external effect. If the result or commit is uncertain, pause the action and inspect durable state. Never interpret a visible approval as permission to resend.
2. Recheck authority, source version, cutoff and exact payload immediately before dispatch. Revocation during a statement or after a successful claim remains a separate race. The trial checks revocations committed before a later statement.
3. For a stranded claim such as a2, reconcile the receiver by a stable operation ID and verify content before accepting a receipt. Route ambiguity to an operator. Do not automatically free the claim or infer completion from a ticket.
4. Before enabling writes, prove the application actually uses this database for claims, establish provider-side deduplication and independent read-back, and test timeout after acceptance, lost replies and cancellation. Repeat the pre-claim recovery drill with an independently retained claim archive and an approved receiver before considering live use.
5. Repeat under representative tenant volume and outage conditions. Agree on acceptable data loss and recovery time with the operator, then measure those targets on the intended infrastructure. Record the source revision, database version, backup age, restore duration, and reconciled missing or duplicate effects.


## Synthetic pre-claim restore

The additional drill restores an older dump in a separate database with application connections disabled. A rolled-back control proves the old state alone would admit the accepted operation again. The drill restores two reservations from a later claim-only dump and checks a separate SQLite receiver by business key. Only the matching operation receives a receipt. The other stays reserved for investigation. Neither is dispatched again and no completion is inferred.

This assumes an intact later claim archive, a clean target with no existing application sessions and a known synthetic payload. The archive is captured from the surviving source in this drill. Loss of both copies, operator communications and production recovery objectives remain untested. Elapsed time covers the local restore drill including verification and cleanup.

Three negative controls use separate restores. One archive lacks the second claim, one restored row names a different claimant, and one receiver ticket differs by a cent. Each must leave all non-superuser dispatch logins without connection access, with no receipts or outcomes inserted. The drill compares every restored claim field against a separately captured source inventory. A real recovery would require an independently protected inventory that survived the outage. The fixture assumes the source is available and quiet during capture.
