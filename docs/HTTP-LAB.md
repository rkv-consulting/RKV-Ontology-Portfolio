# RKV Ontology | From a read-only replay to a verified task

**Earlier rehearsal.** See [the newer batch pilot](PILOT-V2.md) for measured single-customer versus batch results, persistent snapshots and a separate ticket server. The estimates below describe the original implementation.

**Decision • Stay in the local lab.** The new HTTP path demonstrates a supervised internal action against a second database. No model, authenticated employee, hosted service or customer account participated. The CSV path and browser simulation remain separate demonstrations.

## Reproduce it

Run at the repository root on Node 24 with localhost ports available. No packages, keys or running services are required. Choose an unused output directory.

```sh
node --test
node lab/rehearsal.cjs review-01
node lab/measure.cjs
```

Open **before-recovery.html** and **after-recovery.html** inside review-01. The JSON beside each report is an inspectable snapshot. workflow.sqlite holds the proposals, queue state and event sequence. desk.sqlite holds the separate receiving system. The rehearsal closes and reopens both database connections. The simulated clock advances for each decision. This is a deterministic lost-response exercise, not a host failure test.

The first HTTP preview used to return a bare list of customer IDs. The revised preview requires a separate control object. It puts the old what-if list under historical.simulatedTasks. Only the planner can request an eligible customer through the rehearsal. See [rehearsal.cjs](../lab/rehearsal.cjs) for how the two feeds, policy, roles, worker and receiver fit together.

## Why the original answer looked right

The synthetic feed makes the rules unusually clear. Every billable item has one customer, one resource, one amount in USD cents and a whole-hour deadline. A fixed delay applies to all open items at R1. An item is newly late in the model when it was on time before the delay and late after it. A customer with several affected items receives one review. The CSV example and the HTTP example agree on the five affected order IDs and four customers.

**Two clocks changed the answer.** The schedule starts on Dec 17, 2026 at 00:00 UTC. The original capture is Dec 18 at noon, hour 36. The five deadlines were hours 10, 33, 11, 32 and 13. K6 was forecast exactly on time at hour 34 and K7 was already late in the baseline. Both still appear open at hour 36. The revised workflow identifies seven overdue open R1 records for investigation and permits zero preventive actions. Open status can be stale. Verify actual completion before declaring a missed delivery.

A second fictional capture on Dec 17 at 09:00 UTC exercises prevention. This is a deliberately constructed earlier scenario. It cannot establish what a real operator knew at that time. The cutoff is the earlier of feed expiry and fifteen minutes before the earliest planned completion or deadline in the group. Mixed groups require a person to split them. This conservative policy and a one-hour maximum age are lab assumptions.

| Customer | Records | Exposure | Modeled net per review | Decision at the earlier capture |
|---|---|---:|---:|---|
| C8 | K2 | $1,000.00 | $28.00 | Ask support whether the existing ticket covers this order. |
| C9 | K3 | $463.25 | $6.53 | Propose an internal review. |
| C7 | K1, K5 | $330.00 | $1.20 | Propose one combined review. |
| C1 | K4 | $300.00 | $0.00 | Hold at break-even. |

The formula is exposure × 20% incremental loss probability × 50% recovery × 40% contribution margin − $12 review cost. The two proposals total **$7.73 of modeled contribution after review costs** before platform and rollout costs. At 40% recovery C7 falls to −$1.44. These assumptions need calibration. A client may have mandatory service obligations even on unprofitable cases. Put those in a separate policy ahead of economic ranking.

## What executes

| Code | What it establishes | What remains |
|---|---|---|
| [Transport](../integrations/http/transport.cjs) | Literal loopback, no redirects, request timeouts, paired cancellation, per-response byte cap and shared deadline. Bounded retries for 429, 503 and timeouts. | No live egress, provider credentials, distributed quota management or durable cursor resume. |
| [Pair reader](../integrations/http/pair.cjs) | Read manifests, exhaust pages, reject repeated or missing IDs, check tenant, timestamps, units, customers, both digests and both manifests again. | All rows still reside in memory. Feeds must share capture and origin. A second read cannot guarantee a consistent cross-system transaction. |
| [Control simulator](../lab/controls.cjs) | Expected digests come from a separate input to the reader. A post-generation K3 change is rejected. | Both the producer and expected data share one generator. An upstream mistake in both passes. Never derive production truth by hashing the received pages. |
| [Assessment](../integrations/http/preview.cjs) | Group evidence, preserve policy and source versions, distinguish historical misses, overdue backlog and eligible reviews. Exact integer benefit threshold for new reviews. | A single resource, fixed delay, equal cost, no travel time, shift capacity, inventory or calibrated probabilities. Sector changes labels and defaults. |
| [Queue](../lab/queue.cjs) | SQLite persists exact proposal, manager decision, state and event changes. Claim once after a fresh read. | Actor labels are supplied by a trusted test harness. No identity service, cryptographic authorization, separate infrastructure or durable source store. |
| [Desk](../lab/destination.cjs) | A distinct SQLite database commits one ticket per business key and rejects changed payloads. A verifier checks stored fields. | Same local process. The harness can access both databases. Real systems have different duplicate, trigger and lookup behavior. |

### What a commit means

1. The planner asks for a customer review. The application derives the typed payload from trusted records. The key combines tenant, incident, action kind and customer. A new run ID cannot authorize a duplicate.
2. The operator sees order IDs, owner, amount, cost, cutoff and evidence. A distinct simulated manager accepts the exact proposal token. The database saves the manager, QUEUED state and event together. There is no separate broker in this lab.
3. The dispatcher rechecks the planner's evidence, manager authority, policy, cutoff and its own permission. A transactional state check claims the row. Expired or changed decisions stop. Failed reads defer work until rechecked. There is a gap between checking and writing. A live adapter needs conditional writes or reservations when state can change.
4. The desk commits separately. A normal acknowledgment still needs readback. For C7 the desk saves SD-2 and the adapter throws before returning it. UNKNOWN means the caller cannot tell whether the write succeeded.
5. On restart, lookup by the same key checks tenant, owner, order IDs and the complete payload. Matching evidence moves to VERIFIED. Missing or conflicting receipts stay UNKNOWN for manual investigation. The rehearsal never blindly resends. BLOCKED is terminal in this run. No correction or reversal API is exposed.
6. The dispatch lead still needs proof of delivery. A verified ticket establishes only the ticket. Track actual completion, cancellation, credit, payment and incremental contribution separately.

## Scale evidence

[Raw samples](http-measurement.json) use Node 24.24.0, Linux x64, seed 42, 100 rows per page, three fresh processes at each size.

| Orders | HTTP requests per preview | Median | Range | Affected | Exposure |
|---:|---:|---:|---:|---:|---:|
| 250 | 8 | 59.75 ms | 58.40–62.43 ms | 17 | $10,081 |
| 10,000 | 138 | 414.75 ms | 335.35–429.54 ms | 613 | $388,528 |

These are loopback reads, validation and scoring. They exclude setup, control generation, persistence, write activity, external latency, concurrent tenants and AI calls. The largest observed process high-water mark was about 146 MiB including both servers. A separate calculation on the same input verified affected counts and cents. No production throughput or tail latency follows from three samples.

The largest scaling gap is **re-reading both complete feeds for each action**. At 138 requests per read, one scan plus a proposal and recheck for each of 25 customers would take 7,038 requests, assuming no retries. That is an extrapolation. Read once into a versioned snapshot, evaluate the batch once, then fetch changed records and preconditions for the affected orders, resources and tickets at dispatch. Recompute if any dependency changed. Measure API cost per verified action.

Read the [deployment design](ENTERPRISE-DESIGN.md) for agent responsibilities, onboarding, action policy and the next release criteria.
