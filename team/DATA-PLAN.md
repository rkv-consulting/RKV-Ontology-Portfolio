# T3 data and recovery work queue

Use one ticket per bounded pass from [the engineering log](ITERATIONS.md). This is a proposed implementation plan. The commands below exercise existing local software. New paths, simulations and pass conditions describe work to build. This document starts no agents or schedules and grants no authority for external effects.

## Start here

Use the project root, Node 24 and an unprivileged POSIX account with the PostgreSQL 17 server and client tools on PATH. Use synthetic fixtures, private temporary directories and loopback only. Skip a completed ticket only after checking evidence against the agreed integration revision. Record any missing prerequisite as blocked.

```sh
node --version
pg_config --version
node --test tests/version.test.cjs tests/sync.test.cjs tests/store.test.cjs
node postgres/trial-recovery.cjs
```

**First T3 assignment for D1.** Hermes QA A writes the shared two-pair fixture and expected decisions in `tests/paired-version.test.cjs`. Hermes QA B runs the same fixture through the disposable PostgreSQL harness in `postgres/trial-recovery.cjs`. Use a frozen UTC day, distinct support snapshot and batch IDs, the same orders pin and a valid freshness window. Publish orders 09:02 and support 09:00, then orders 09:02 and support 09:01. Assert two immutable snapshots, second head and unchanged maximum 09:02 in both stores. Capture the PostgreSQL rejection on the baseline before Codex changes SQL. If the baseline passes, inspect head selection and try the negative cases before declaring this fixed.

## Ownership and handoff

- Codex integrates and owns implementation paths below. For each ticket assign one writer per file, with separate worktrees at the same base. Sequence changes to shared schema, queue and harness files.
- Hermes QA A owns the named Node contract tests. Hermes QA B owns PostgreSQL trial additions, fault injection and independent reruns. For D1 use a shared data-only fixture `tests/fixtures/paired-version.json` owned by QA A. Expected rows, decisions and counts must come from the fixture or a separate calculation.
- Claude can review the synthetic specification and predict counterexamples in a fresh tool-free session. Do not provide repository, shell, personal notes or credentials. Record missing reviewers explicitly. No paid worker launches.
- The integrator records the revision, ticket, owners, changed files, commands, expected and observed results, failing control, seed, limits and next blocker in `team/ITERATIONS.md`. Require two clean process launches, full tests, matching CI and independent review of the same revision. A missing check or disagreement blocks promotion.

## Delivery order

D1 → D2 → D3 → D4 → D5 → D6. D7 depends on D1 and D2 plus the agreed domain rules for affected decisions. Schedule D7 after the recovery and domain passes. QA can design each next fixture while the current change is reviewed.

### D1 · Publish paired versions consistently

Codex owns `postgres/001_pilot.sql`, `postgres/publish.sql`, `postgres/export.cjs` and any required parity fixes in `lab/store.cjs` and `integrations/http/sync.cjs`. QA files are listed above.

- Preserve each source ID, batch ID, capture and content evidence. Compare sources separately under the tenant publication lock. Require neither capture to regress and at least one to advance. An unchanged side must retain identical evidence. Exact current replay is a no-op. Reject replaced content under a reused identity, same-time conflicts and historical rollback.
- Replace maximum-time uniqueness and head ordering with a tenant-scoped publication sequence or explicit head committed with the contents. Keep maximum capture for time calculations. Exercise direct ingest permissions, active view and claim freshness. Define backfill and rollback for existing schemas before any upgrade.
- Reverse which side advances. Race duplicate publishers, feed failures, a missing page and a backward side paired with a forward side. Assert prior head and row counts survive failures, stale approvals cannot claim, and a second tenant with the same IDs is unaffected. Use fresh databases for each ordering.

### D2 · Establish an independent customer master

Codex adds `lab/ownership.cjs` and adapts `lab/pilot.cjs`, `integrations/http/pair.cjs`, `integrations/feeds/recheck.cjs` and `postgres/export.cjs`. QA A adds `tests/ownership.test.cjs`. QA B extends the publication trial.

- Supply a separately curated synthetic registry keyed by tenant, order and effective interval [start, end). Include customer, accountable source, revision and coverage. Preserve previous bindings and ticket IDs. Bind the registry revision to the verified pair, cache and decision and recheck at dispatch.
- Move K3 from C9 to C7 and regenerate valid source fingerprints. Require quarantine, zero publication and zero sends against the original registry. Test gaps, overlaps, wrong tenant, stale registry, missing customer coverage and the exact effective boundary. Unknown coverage cannot clear an existing ticket.
- A legitimate dated correction needs a fresh verified pair and new approval. Recompute both customers. An unchanged feed cache must never hide a registry change.

### D3 · Make the synthetic receiver conditional

Codex owns `lab/desk-server.cjs`, `lab/desk-client.cjs` and `lab/destination.cjs`. QA A extends `tests/desk-http.test.cjs` and `tests/destination.test.cjs`.

- Keep an independent durable receiver ledger with a stable operation key scoped by tenant, provider account, destination, incident, customer and kind. Bind payload digest, owner revision and expected destination state. Compare conditions and commit the effect and receipt atomically at the receiver. Return individual results and support lookup by operation.
- Race an assignment edit just before commit and immediately after. Expect zero effects for failed conditions and durable evidence for a completed action. Submit a mixed batch with success, rejection and unknown under HTTP 200. Drop the response after commit and restart. Require one effect, same receipt on lookup and zero blind resends. Changed payload on a reused key must fail. Hold unsupported destinations and all scoped site writes.

### D4 · Bridge PostgreSQL claims to that receiver

Codex adds `postgres/dispatch.cjs` and updates `postgres/001_pilot.sql`. QA B adds `postgres/trial-dispatch.cjs` using only disposable clusters and the D3 receiver. QA A adds `tests/dispatch-contract.test.cjs`.

- Use separate login connections. Recheck current planner, reviewer and dispatcher, tenant, expiry, snapshot and owner revision. Commit a winning `rkv.claim_review` transaction before any send. The pending view is observational. Bind the stable operation to the claimed action and require independently verified readback for a receipt.
- Race two workers and two revisions, revoke roles during a wait, switch the active snapshot and reuse IDs across two tenants. Require one winner per operation, no effects after denied claims and no cross-tenant exposure. Crash before send, after receiver commit and before recording readback. Leave ambiguous claims held for reconciliation without automatic release.

### D5 · Match two-sided dispute handling

Codex owns `postgres/001_pilot.sql` and `postgres/dispatch.cjs`. QA B extends `postgres/trial-dispatch.cjs` using the SQLite behavior in `tests/receipt-dispute.test.cjs` as a comparison. QA A extends `tests/dispatch-contract.test.cjs`.

- Race two operation keys presenting one provider receipt in the same destination namespace. Preserve both claims, original evidence and the collision in a committed dispute. A uniqueness exception alone loses the second observation. Block both operations and remove disputed outcomes from verified totals without erasing history.
- Repeat in reverse order, after prior outcome credit, across a restart and across unrelated tenants. Require safe identical replay, no information leak and no automatic release. Reject future outcomes and double credit. Document the human correction path.

### D6 · Recover a backup older than the external effect

Codex adds `postgres/reconcile.cjs` and a persistent startup hold in `postgres/001_pilot.sql`. QA B extends `postgres/trial-recovery.cjs` and `postgres/trial-dispatch.cjs`. Record results separately in `docs/POSTGRES-TRIAL.md`.

- Take pre-claim logical and physical backups. Commit two external sandbox operations after the backup, lose one acknowledgment, then restore each backup separately while retaining the newer receiver ledger. Start with sending disabled outside the restored database. Fence the old writer and reconstruct missing operations from independent receiver inventory, including keys absent from the backup.
- Inject incomplete inventory, delayed lookup, conflicting receipts and unavailable evidence. Fail closed. Require reconciliation counts, retained disputes, zero repeated effects, measured downtime and lost records, and explicit operator review before a simulated release. Existing post-claim restore evidence alone cannot close this ticket. Obtain service-owner recovery targets before declaring them met.

### D7 · Scale the two-feed path in stages

Codex adds `lab/paired-volume.cjs` and updates `integrations/http/sync.cjs` and `lab/store.cjs`. QA A adds `tests/paired-volume.test.cjs`. QA B injects crash and replay cases. Keep `lab/volume.cjs` as a separate simple index benchmark.

- Commit both feed checkpoints, changed rows, tombstones, ownership revision, affected decisions and head together. Kill the process before and after commit. Replay duplicate pages, omit a page, reorder updates, move a customer and reopen a support ticket. Compare exact IDs, coverage, cents and eligible actions to a separate full rebuild.
- Start at 250 and 10,000 using loopback. Run 100,000 through an offline paged fixture. Record elapsed time, peak memory, disk, request counts, retries, rows recomputed and recovery time per run. Test 0%, 1% and 100% churn. Require two clean launches per size and pre-agreed resource ceilings before 1M offline. Stop at a ceiling or any mismatch. Defer 10M and keep the HTTP limit at 10,000. Separate model, scoring, indexing, HTTP and recovery measurements.

## Validation and stop rule

Existing checks from the project root follow. The pilot creates a fresh local directory. Keep artifacts for inspection without publishing raw data.

```sh
node --test integrations/feeds/feeds.test.cjs tests/receipt-dispute.test.cjs tests/batch.test.cjs tests/desk-http.test.cjs tests/destination.test.cjs tests/volume.test.cjs
node lab/pilot.cjs "$(mktemp -d)/pilot" 10000
node lab/volume.cjs
node postgres/trial-recovery.cjs
node --test
```

After the proposed files exist, run each applicable command separately. Passing the Node suite alone does not run the PostgreSQL trials.

```sh
node --test tests/paired-version.test.cjs tests/ownership.test.cjs
node --test tests/dispatch-contract.test.cjs
node postgres/trial-dispatch.cjs
node --test tests/paired-volume.test.cjs
node lab/paired-volume.cjs --size 100000 --seed 42
```

Stop immediately on a duplicate worker, unexpected endpoint, unauthorized read, lost evidence, wrong tenant, double effect, unresolved conflict or unbounded resource use. Preserve a redacted reproduction, disable further sends and assign a named owner. Resume the synthetic trial only after review. No result here authorizes a production launch.
