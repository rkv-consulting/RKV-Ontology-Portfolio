# Commerce pilot, 250 orders

Run these commands from a clean checkout using Node 24. The snapshot inputs are fictional. The revised export tests a change of ownership on the same case. It is never a second case. The original ledger is retained byte for byte, including its historical source labels.

    node --test tests/commerce-250.test.cjs tests/commerce-receipt-integrity.test.cjs
    node rehearsal/commerce/reconcile.cjs > trace.json

For PostgreSQL, use a disposable, isolated non-root environment with PostgreSQL 17 server and client tools on PATH. The drill starts private clusters on loopback and removes the scratch directory on exit. It never uses an existing database.

    node postgres/trial-recovery.cjs --commerce > recovery.json
    python3 rehearsal/verify-recovery.py recovery.json

Both snapshots traverse the application queue and a simulated receiver. The recovery drill then writes their commitments and internal review transactions through separate synthetic PostgreSQL roles. It preserves the source clocks, uses a fresh test validity window, and checks actual stored rows before interruption, after WAL replay, after booting the physical backup and after logical restore. A different CI job derives expectations from the numbered inputs and checks all four captures.

The pilot has 201 covered orders and 49 reversals. Of the reversals, 40 link to 18 distinct internal receipts and nine remain held. No review receipt establishes fulfillment. PostgreSQL dispatch reservation is exercised without an external delivery worker. Human acceptance and independent adjudication remain separate.
