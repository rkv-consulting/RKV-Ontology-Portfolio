# RKV Operations

Run `node rehearsal/preview.cjs` from the repository root with Node 24. Open http://127.0.0.1:4174/ and select a shift. Network, Record trace, Simulator, Shift evidence and Copilot share one workspace. Legacy sample and impact links now return to this dashboard.

Select a facility to model an interruption. Use **Model response** to change assumptions. Expand a customer and pick a commitment to see the same record in the work queue. Use **Only R1** (or the current resource) to narrow the table. Site selection limits the simulator and Copilot. Queue search and decision filters do not narrow the aggregate analysis.

The customer simulator uses the original Impact engine. Shift rows retain verified identities and decisions. Customer, resource, status of the commitment, dates and price are seeded what-if fields attached in shift order, independent of the verified ledger. Resource connections are illustrative. The property profile borrows the professional services assumptions. Changing a profile reassigns the modeled attributes. Changing the model or site clears the in-memory approval rehearsal. There is no external delivery.

Choose an Original simulator preset at the bottom of the case list to explore the seed-42 examples at 250, 10,000, 100,000 or one million commitments. These presets have no verified shift ledger. The aviation reference tab queries separate public samples. Copilot uses local deterministic queries and never calls a paid API.

The following notes describe the archived sample design only. Its original files remain in the repository.

A standalone, synthetic candidate for the [shift interface](../../team/CYCLE03.md) in phase 4. The runtime files match the owner-private [RKV Operations](https://rkv-operations-desk-7v2.longazure2048.chatgpt.site) deployment at Site revision `884f8b408ebf76f99aceefa1356ac80354aa5481`. The copies deploy separately.

From the repo root run `python3 -m http.server 4173 --bind 127.0.0.1 --directory ui/operations`, then visit http://127.0.0.1:4173/sample.html. There is no build or account setup. Use a fresh browser profile for repeatable results. All names, volumes, trends and records are illustrative. Keep prompts synthetic. Local rules interpret the chat. The browser stores conversation history and work in `rkv-demo-v3` on its own origin where storage is available. No customer system, hosted model, delivery service or shared task store is connected.

## Additional views

Open `brand.html` to compare 15 outlined logos in both colors, inspect the symbols at 16–64 pixels, export individual SVGs or open a temporary preview in the dashboard. Vector (01, Space Grotesk) is the default for the RKV workspace, app icon and Copilot. No trademark clearance is implied.

The company picker offers property, commerce, field service and manufacturing with 1–50 locations. Open `/?business=manufacturing&size=12&page=agents&record=LOT-284`. Run checks, inspect the proposed owner and priority, preview a review and confirm it. Rerun the same case. Verify a single local task under Review tasks and an entry in Activity log. No stock should change. Each simulated business and size has separate local state. This is a visual scenario test, not a throughput benchmark.

## Demo acceptance checks

1. Start on All sites. Ask “Chart exposure by site across all sites”. Verify five bars. Plant 01 leads with $27,300 from LOT-284, LOT-271 and LOT-288. Open the first record and check the inspection evidence.
2. Ask “Prepare reviews for critical issues”. Verify only LOT-284 and WO-108, preview, cancel and check that no tasks exist. Confirm once, reload and repeat. Expect exactly two reviews in total, no duplicates and no change to the underlying incidents.
3. Ask “Prepare a handoff for Plant 01”. Switch to West Depot, then open the earlier handoff. It should still identify Plant 01 and three records. An old review proposal containing a different site's records must be blocked.
4. Ask “Release LOT-284” with All sites selected. No stock may change. Try an unknown record and check that the desk does not invent evidence.

## Integration order for T3

- Codex should serve a validated, read-only scoped view from the shift and work queue modules first. Replace the demo arrays, illustrative metrics and timers together. Supply source revisions, currency units, authoritative deadlines, time zone and an explicit stale or unavailable state. Do not substitute synthetic rows after a read failure.
- Claude should check the operator, supervisor and analyst flows against the workflow cards. Test focus order, narrow screens, screen reader labels, role-specific exports and missing evidence. The site picker is a filter. Actual tenant and role checks belong on the server.
- Before enabling shared tasks, bind the preview to actor, tenant, IDs, revisions and intended effect. Recheck ownership and authority at execution. Use the existing queue and receipt reconciliation with an idempotency key. Never give a model direct access to the receiver. A queued review does not establish delivery.
- Hermes should independently retest stale approvals, changed owners, disabled roles, cross-tenant results, repeat confirmation, lost acknowledgments and recovery. Record revision, failures and the observed ledger. Keep the live write path off. Human acceptance and the full phase gate are still open.
