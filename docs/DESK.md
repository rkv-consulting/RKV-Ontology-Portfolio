# Proving the destination committed

Run `node --test tests/desk-http.test.cjs` on Node 24 with local ports available. The test creates its own database and leaves the mock order and support services alone.

1. The parent launches a second Node process. The receiver binds to an ephemeral port on 127.0.0.1 and gives the launcher a new random bearer token over private IPC. The child receives no inherited application environment.
2. A request to `POST /tickets` carries a logical key and the approved payload. The receiver persists the pair in its own SQLite database. The failure option exits the receiver immediately after the write and before the first response byte.
3. The sender sees an ambiguous network failure. It has no evidence at this point that either success or failure occurred. It must hold the action for lookup.
4. A fresh receiver opens the same database. An authenticated `GET /tickets?key=...` retrieves the receipt. Verify both the key and all approved payload fields before treating the ticket as written. Missing or contradictory evidence requires investigation.
5. After readback, the test separately exercises a duplicate and a conflicting create. Exactly one row remains on disk. The logical key is unique in this mock desk. A real service needs its own documented deduplication guarantees.

The child and parent use different processes on a single machine. This exercise covers a lost acknowledgment and receiver process death. It does not establish remote provider behavior, host failover, recovery after disk loss, real employee identity or completion of the work order. The bearer is a local lab capability with both read and write access. The desk cannot independently verify a human approval. Keep it on loopback.
