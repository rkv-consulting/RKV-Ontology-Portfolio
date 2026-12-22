# Run a synthetic shift

Use Node 24 from the repository root. Run `node rehearsal/preview.cjs`, open http://127.0.0.1:4174/ in a browser. The dashboard runs the selected synthetic shift. See [the unified workspace guide](../ui/operations/README.md) for the illustrated network, delay model, queue, evidence and chat. Stop the server with Ctrl+C.

The local server accepts one simulation at a time on IPv4 loopback. Keep this demo on a private development machine. It has no user accounts or tenant isolation. It cannot send work to a customer or change the acceptance register. The child process uses temporary records and the same runTrial implementation as the full diagnostic. A crash scenario deliberately interrupts a child and reads back its results.

The 240 SHA-256 values in preview-baseline.json were equal across two local runs and two CI runs of e8493d141a1567e2b7a6c73e1a90fa79fe4205c4. Each hashes the serialized row after removing revision, tree, generator, elapsed time and peak memory. This intentionally compares behavior across builds and does not validate provenance or carry acceptance forward. Incompatible changes must be investigated against independently reviewed reference data. Do not regenerate expected values from the candidate under test.

Run `node --test tests/preview.test.cjs` for targeted checks. The full campaign and operator requirements remain separate. This page is unsuitable for blinded scoring because it reveals the results.

To exercise the connected dashboard in Chrome, make Playwright Core available to Node and run `node scripts/operations-check.cjs` from the repository root. This optional check starts a temporary loopback server and tests selection, scope, exact record IDs, keyboard navigation, overlay focus, chat and failure handling. Complete record IDs use exact matching. Clear the search field to see the full queue again.

## Operating the synthetic service

Use Node 24 and run `node rehearsal/preview.cjs` from a clean checkout. The process binds to 127.0.0.1 only. Restart it after changing the build. Startup checks the presence and format of every reference and loads the UI assets. Each replay then compares the observed behavior with its frozen reference. No route writes customer data.

Check `curl -fsS http://127.0.0.1:4174/readyz` for synthetic mode, 240 cases and replay occupancy. A healthy process can still return a mismatch on a particular case. Concurrent replay requests return 409 with a two-second retry hint. Keep retries bounded. Investigate any mismatch before rerunning. SIGTERM closes the listener and allows a replay up to its 60-second deadline and closes remaining connections after 65 seconds. To roll back, stop the process and launch the previous tested checkout. Never copy the current outputs into the expected references.

The queue accepts exact IDs or explicit prefixes such as S1R5*. A temporary filter leaves the previous selection intact until a new record is chosen. Site totals cover all rows in the selected site, regardless of the queue filters. Sandbox metrics describe modeled commitments.

## Release boundary

The server has no customer identity provider, tenant authorization layer or live delivery worker. Keep it private and synthetic. Before live use, bind a named tenant and read-only source to a reviewed contract, validate reconciliation against independent exports and prove role separation, tenant isolation, retention, monitoring and rollback in that environment. Complete the independent and human workflow gates on the intended build. Obtain explicit approval before enabling any external write. A successful readiness check, AI review or diagnostic replay grants no acceptance credit.
