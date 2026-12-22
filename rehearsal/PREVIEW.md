# Run a synthetic shift

Use Node 24 from the repository root. Run `node rehearsal/preview.cjs`, open http://127.0.0.1:4174/ in a browser and select **Run case**. Review **Decisions**, **Readback**, and the evidence drawer. **Operations** returns to the original illustrative dashboard. Its chat, tiles and local review drafts are separate demonstration data. The **Simulations** link returns to the engine. Stop the server with Ctrl+C.

The local server accepts one simulation at a time on IPv4 loopback. Keep this demo on a private development machine. It has no user accounts or tenant isolation. It cannot send work to a customer or change the acceptance register. The child process uses temporary records and the same runTrial implementation as the full diagnostic. A crash scenario deliberately interrupts a child and reads back its results.

The 240 SHA-256 values in preview-baseline.json were equal across two local runs and two CI runs of e8493d141a1567e2b7a6c73e1a90fa79fe4205c4. Each hashes the serialized row after removing revision, tree, generator, elapsed time and peak memory. This intentionally compares behavior across builds and does not validate provenance or carry acceptance forward. Incompatible changes must be investigated against independently reviewed reference data. Do not regenerate expected values from the candidate under test.

Run `node --test tests/preview.test.cjs` for targeted checks. The full campaign and operator requirements remain separate. This page is unsuitable for blinded scoring because it reveals the results.
