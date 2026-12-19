# RKV | Verified batch pilot

**Release decision**   Ready to demonstrate with generated records. Customer writes remain disabled. There are no deployed agents or client credentials. The coding team and the simulated workers inside the product have separate jobs.

## Reproduce the result

Use Node 24, localhost ports and a new directory. Run the comparison separately on an idle machine. It starts six samples sequentially and cleans its own scratch data. The pilot retains evidence.

```sh
mkdir -p runs
node lab/pilot.cjs runs/incident 9
node lab/pilot.cjs runs/batch 10000
node lab/compare.cjs
node --test
```

Open the batch report in your browser. Check the first uncertain action in `uncertain.json`, then match its key to a receipt and verifier event in `report.json`. The directory also contains normalized source data, the local approval queue and a separate ticket database. The nine-order example is easiest to audit by hand. Only C7 and C9 should produce tickets. C8 needs an existing-ticket check and C1 breaks even.

## What changed

| Local measurement | Per customer | Batch |
|---|---:|---:|
| Full imports or scans | 51 | 1 |
| Source HTTP requests through dispatch | 7,038 | 142 |
| Median time through dispatch | 13,562 ms | 1,008 ms |
| Selected customers | 25 | 25 |
| Affected orders | 613 | 613 |
| Modeled exposure | $388,528 | $388,528 |

[Recorded samples](pilot-metrics.json) used 10,000 synthetic orders, seed 42, 100 rows per page and three fresh processes per strategy. The baseline reproduces the former per-customer method on the current queue and mock servers. The same customer action keys, count and exposure are asserted for every pair. The new path made 97.98% fewer source requests. Median elapsed time through dispatch improved by 13.45×. This comparison includes multiple code changes and local HTTP calls, so results will vary on a real network.

- **Read.** One import uses 138 requests to fetch both manifests and every page and recheck two compact versions. Both feeds must agree on tenant, time bounds, expected records and their contents. The code also validates the order control total, customer ownership and ticket link. The synthetic ownership extract at scale shares assumptions with the generator. A client needs a separate, authoritative cross-check.
- **Decide.** Reuse the verified snapshot only if the source versions still match. Make two more requests for the proposal and two before dispatch. Recalculate eligibility at the current time. The initial read took a median 800 ms. The median of 15 additional warm reads was 16.68 ms. Concurrent callers on one reader can share one active refresh.
- **Propose and approve.** The model stub may select eligible customers only. Application code constructs the write. A simulated manager approves the exact evidence and version. A worker rechecks permissions, deadlines and the current local head before each claim. A changed head stops remaining writes. The software cannot prevent an external edit racing an in-flight operation.
- **Deliver and verify.** A separate HTTP service stores the ticket and exits with code 73 before acknowledging the first write. The queue records the ambiguous result. Reopen the desk, source and workflow databases and read back every ticket by key. Replaying the dispatch adds no writes. There were 25 POSTs and 25 lookups, counted separately from the source calls. A restart check and five warm reads add 12 source calls, giving 154 over the full exercise.
- **Measure outcomes.** Twenty-five distinct receipts prove the internal records existed with the expected payload. No evidence says a delivery was saved or revenue was recovered. A separate analyst can record a linked outcome. This run records zero outcomes.

## What survives restart

| Component | Persistent state | Remaining boundary |
|---|---|---|
| Source SQLite | Immutable normalized versions, indexed customer links, current pointer | A changed version causes a full reimport. Memory and scoring still grow with data. |
| Workflow SQLite | Proposals, approvals, work states, events, receipts and linked outcomes | Single-host demo. No production identity provider or distributed claim fencing. |
| Desk SQLite | Independent unique keys and payloads, served by a separate HTTP process | Local sandbox. A provider must support write conditions, deduplication and read-back or fall back to review only. |
| PostgreSQL | One-way publication of a verified snapshot, database roles and tenant checks | Separate pilot. The running queue is still SQLite. Follow the [disposable test instructions](../postgres/README.md). |
| Worker roster | Simulated roles and an in-process pause/revoke control | Changes to this in-memory roster are lost after restart. Do not rely on it for production access. |

## Next release checks

1. Choose one real **sandbox** provider. Require an independently authorized read of the same ticket, immutable request key and conditional create or update. Race another writer, rotate credentials, expire approval, lose a response and replay. Require zero unexplained effects and zero duplicate tickets. Without those guarantees, leave writes off.
2. Move queue ownership, authorization, reservations and persistent worker revocation into the service database. Test two simultaneous workers, tenant isolation, crash recovery and restore from backup. Set a maximum batch age and retain a named operator for every unknown result.
3. Introduce incremental source changes, deletes, backfills and per-customer dependency indexes. Compare incremental and full recomputation on identical inputs. Test 100,000 and 1 million records only after replacing the pilot's explicit 10,000-row bound. Record p95 latency, memory, API spend, lag and recovery time. No unbounded-scale claim follows from this run.
4. Compare shadow recommendations with operator decisions and actual completions. Track false alerts, missed recoverable orders, labor, and realized net benefit. Treat historical exposure as money at risk. A verified ticket alone cannot establish realized benefit.

[Desk protocol](DESK.md) · [Worker evidence](AGENT-POLICY.md) · [Deployment design](ENTERPRISE-DESIGN.md) · [Coding team](../team/README.md)
