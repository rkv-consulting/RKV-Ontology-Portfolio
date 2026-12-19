# Synthetic shift validation candidate

Base 0f32611f885d8caf70e8b015a00ac4c9aef862a3. Offline only. No live dispatch, account or provider integrations. All assignments, clock values, statuses, approvals and effects are fictional.

## Run in a fresh, disposable copy

Use Node 24.24 or compatible with node:sqlite. Do not use the live team checkout. Run from the root. Each worker creates an exclusive log in its working copy, so use a new isolated copy for each complete rerun.

    node --test tests/commerce.test.cjs tests/dispute.test.cjs tests/exception-shift.test.cjs tests/field.test.cjs tests/lot.test.cjs tests/operator-checks.test.cjs tests/operator-pages.test.cjs tests/property-offline.test.cjs
    node expected-shift.cjs
    node allcases.cjs one 0 & left=$!
    node allcases.cjs one 1 & right=$!
    wait "$left" && wait "$right"
    node allcases.cjs two 0 & left=$!
    node allcases.cjs two 1 & right=$!
    wait "$left" && wait "$right"
    node allcases.cjs compare

The four logs use the allcases- prefix. revision identifies the base, generator fingerprints the driver and candidate modules. Retain the tested Git commit separately. Each frozen ID occurs once per pass. All records remain BLOCKED for formal scoring. The queue reference and shift reference were written separately from the candidate by reviewers given a business contract, without its implementation. They check only the simulated rules. A diagnostic failure exits nonzero. An interrupted development case has no completion credit.

## What was observed

The focused suite passed 47/47 in two fresh processes. Each of the two 240-ID runs matched across 8,820,000 source records. Among 1,484,064 exceptions, 1,078,202 had simulated review receipts, 307,401 were held, and 98,461 required fresh approval. The independent ledger checks every flagged ID, owner, status and quantity after reopening. Batch receipts are checked against exact work contents. The role-to-site assignment and REVIEWED status are synthetic rules. A receipt does not establish service delivery. Separate tests hold conflicting receipts, reject stale handoffs, preserve urgent records, and test shared stock and technician capacity.

One domain-specific follow-up and internal desk operation per ID exercise the deeper workflow. 48 controlled exits occurred after receiver commit, 48 old-owner operations were blocked, and 192 operations were checked on restored preclaim copies. The crash is a child-process exit; a separate PostgreSQL drill exercises database interruption. The full set of queue rows has not undergone domain-specific fulfillment, paired-feed ingestion, or human approval. The all-exception exercise has no authority to release real work. See OPERATOR-SESSION.md for human acceptance tasks. No operator acceptance has been recorded.

## Database drill

Use a non-root account and a trusted installed PostgreSQL binary directory first on PATH. Run python3 -I pg_rehearsal.py twice in separate invocations. Only dedicated temporary clusters and private local Unix sockets are used. No existing database connection is accepted. Keep the process supervised. The program checks the base migration hash and uses a new private directory per run. Two fresh runs each on PostgreSQL 16.12 and 18.4 passed WAL recovery of an uncommitted receipt, logical restore and cold physical copy restore, including an older backup with two pending but already received operations. The older backup was read-only for comparison and the mock desk's keys were checked before any retry. There is no automated production reconciliation. The PostgreSQL 17 full recovery protocol, paired-source integration, human handoff and review gates remain separate.
