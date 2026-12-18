# Engineering log | December 18, 2026

## What changed

The simulator now has a separate command-line path for two synthetic CSV exports. The browser still uses generated profiles. The file adapter, local approval and database do not run in the browser.

| Concept | Code to read | Why |
|---|---|---|
| Objects and links | [CSV importer](../integrations/csv/import.cjs) | Each commitment points to one account and one resource. Reject an unknown customer before making a decision. |
| Properties and functions | [Core rules](../demo/core.js) | Count a previously on-time open order only if it crosses its deadline. Group by account and evaluate incremental contribution. |
| Proposed action | [Preview](../run.cjs) | Write the summary, supporting records, proposed tasks and a fingerprint of the inputs and decision. |
| Review | [Execution](../execute.cjs) | Read the current sources again and require the saved output to match. Simulate manager review above $12 total response cost. |
| Verification | [Ledger](../demo/ledger.cjs) | SQLite stores the incident fingerprint and tasks in a transaction. Check stored values and reject changed evidence. A separate process reopens the ledger in the chain test. |

## Trace one account

C7 has K1 worth $120.11 and K5 worth $209.89. Both are due before hour 34. A third order K6 is due exactly at 34 and stays on time. K9 uses another resource. Only $330 counts for C7. Expected net contribution from treating that account is $330 × 20% incremental loss × 50% recovery × 40% margin less $12, or $1.20. C9 contributes $6.53. The two tasks together project $7.73. These are assumed probabilities, not observed savings.

## What went wrong and what changed

- A missing runner caused four negative tests to pass. The tests now check specific diagnostics and require a working positive case.
- Replacing an order ID while preserving the amount and item count could look like a replay. We added a SHA-256 fingerprint over the complete normalized input and proposed results. A new ticket, altered proposal or a changed order now blocks the guarded execution. Reordering commitments can also require review.
- While adding the fingerprint to the database, an extra SQL parameter caused insertions to fail. The integration test caught it. The corrected statement matches its six task columns. A test fixture also needed its input directory passed into the new command.
- A standalone demo ledger remains for legacy tests. Use execute.cjs for the guarded workflow. The file digest checks consistency, not operator identity. Simultaneous source updates, malicious local edits and remote timeouts require separate production controls.

## Reproduce

From the repository root, run `node --test`. The local run passed 28 tests on Node 24. The nine-order case identified five newly late orders for four accounts and two proposed tasks. A second process verified both with zero new rows. The 10,000-order case found 613 new delays, 556 customers and 25 tasks. The replay verified 25 and created zero. The older million-row test in demo/evidence measures generated records only.

The source files require unquoted comma-separated fields, exact headers, a single fictional demo tenant, whole hours from one origin and integer USD cents. Inputs are held in memory. No live integration, authentication, AI calls, hosted service or independent real-browser visual test has been completed.

**Next unresolved risk** — A structurally valid but incomplete source snapshot can omit rows without detection. Add independent source counts, snapshot versions, completeness and freshness checks before allowing a connected action.
