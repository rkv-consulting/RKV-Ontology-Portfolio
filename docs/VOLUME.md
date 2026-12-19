# Incremental update trial

**Decision for a data engineering lead.** A local index can apply 10,000 known changes among a million simple records in about 70 milliseconds on this test host. The source already provides the changes. Finding them upstream, updating dependent decisions and reconciling external actions are separate steps. The existing HTTP pilot still has its 10,000-record ceiling.

## Reproduce

Use Node 24. No server, API key or package install is needed. The benchmark uses and removes a fresh temporary SQLite database for each size. Run it twice in separate processes to compare variability.

```sh
node --test tests/volume.test.cjs
node lab/volume.cjs --million
```

Omit `--million` for the first three sizes. No timing threshold controls correctness.

## What happened

Two independent launches with Node 24.24.0 in a cloud workspace on December 18, 2026. Each timing pair reports the first and second launch respectively. All times are milliseconds. Two samples give no reliable tail latency estimate.

| Initial keys | Changed keys | Initial load | Apply changes | Replay last page | Compare every persisted key to rebuilt truth |
|---:|---:|---:|---:|---:|---:|
| 250 | 3 | 3.21 / 2.81 | 0.34 / 0.24 | 1.11 / 1.13 | 0.95 / 2.23 |
| 10,000 | 100 | 119.65 / 44.45 | 2.95 / 0.83 | 0.15 / 0.14 | 27.46 / 17.89 |
| 100,000 | 1,000 | 311.92 / 290.20 | 7.54 / 8.19 | 0.76 / 0.75 | 158.55 / 152.39 |
| 1,000,000 | 10,000 | 2,898.48 / 4,180.69 | 66.46 / 71.01 | 3.05 / 3.44 | 1,948.25 / 1,532.66 |

Every million-key trial ended with a 21,364,736-byte database, 5,000 tombstones, 995,000 active keys, 49,749,884,003 active cents and checkpoint 202. This is fictional record value. It has no interpretation as savings. The query plan for retrieving an individual changed key was `SEARCH volume_items USING PRIMARY KEY (id=?)` at each size.

Initial load and delta timings include generation, source digest creation, consumer verification and committed page writes. The program closes and reopens the database after applying changes. Replay time measures verification of the already committed final page only, excluding the reopen. The replay page sizes were 3, 100, 1,000 and 5,000 respectively. Every replay changed zero keys. The final comparison streams the entire ordered index against expected records generated independently from ordinal numbers. It compares each identifier, revision and amount, including deleted records. This comparison does not time a second ingest.

## Contract and fault controls

- The lab models one demo producer in one database. Each row has an ID, positive source revision and whole cents. Null cents retains a tombstone while zero cents remains active. Corrections and explicit restorations require a higher revision. At most one revision per ID can appear within a page.
- The producer labels each ordered page of up to 5,000 changes with a consecutive sequence, count and digest. The consumer verifies that envelope before accepting the page. Identical prior pages are harmless even after later updates. An identical row at the same revision on a new page leaves the row unchanged and allows that page to advance.
- A single SQLite write transaction covers all row changes and the page ledger. Each page is visible at commit. Failed pages roll back without erasing prior pages. The stored ledger retains one digest and count per sequence. Only the latest row or tombstone is retained for each key.
- Six local tests passed. They include a checkpoint trigger that aborts after item writes, conflicting revisions after a good update on the same page, truncation, reordering, duplicate IDs, foreign rows, replay after reopening, stale resurrection and exact small-set totals. In a disposable mutation run, allowing equal-version overwrites by changing the SQL comparison from `>` to `>=` caused two of six tests to fail. The checked-in version rejects that behavior.

## Before connecting to a customer

The same synthetic source computes both the data and its expected page digest. This detects transport disagreement only. An incorrect authoritative source can still agree with itself. The next step is to compare with an independently generated source export, including wrong-owner cases and missing final pages. Require a trusted high-water mark and publish a cross-source decision version only after all required feeds agree. Persist source time, ingest time and the dependency links needed to update just the affected forecasts. Define quarantine ownership, late-event repair, retention and privacy rules before discarding tombstones or replay history.

Repeat on the actual target database with representative row widths, skew, 1/10/100 simultaneous readers, concurrent writers, a process kill during commit, failover, tested restoration and backlog catch-up. Measure p50/p95/p99 latency, queue age, correctness, database growth, lock contention and unit cost. The single-process local trial estimates none of those service-level guarantees. No live systems or 10-million-row run were used.

[Implementation](../lab/volume.cjs) · [Executable checks](../tests/volume.test.cjs)
