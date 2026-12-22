# Run a synthetic shift

Use Node 24 from the repository root. Run `node rehearsal/preview.cjs`, open http://127.0.0.1:4174/ in a browser. The dashboard runs the selected synthetic shift. Pick a record to trace its site, proposal and any exception owner and readback. Copilot uses local pattern matching on the selected case and site. Use **Simulations** for the replay brief. The **Sample desk** and **Customer impact** links preserve the original independent examples and do not import live shift data. Stop the server with Ctrl+C.

The local server accepts one simulation at a time on IPv4 loopback. Keep this demo on a private development machine. It has no user accounts or tenant isolation. It cannot send work to a customer or change the acceptance register. The child process uses temporary records and the same runTrial implementation as the full diagnostic. A crash scenario deliberately interrupts a child and reads back its results.

The 240 SHA-256 values in preview-baseline.json were equal across two local runs and two CI runs of e8493d141a1567e2b7a6c73e1a90fa79fe4205c4. Each hashes the serialized row after removing revision, tree, generator, elapsed time and peak memory. This intentionally compares behavior across builds and does not validate provenance or carry acceptance forward. Incompatible changes must be investigated against independently reviewed reference data. Do not regenerate expected values from the candidate under test.

Run `node --test tests/preview.test.cjs` for targeted checks. The full campaign and operator requirements remain separate. This page is unsuitable for blinded scoring because it reveals the results.

To exercise the connected dashboard in Chrome, make Playwright Core available to Node and run `node scripts/operations-check.cjs` from the repository root. This optional check starts a temporary loopback server and tests selection, scope, exact record IDs, keyboard navigation, overlay focus, chat and failure handling. Complete record IDs use exact matching. Clear the search field to see the full queue again.
