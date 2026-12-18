# Feed integration

Reads the two mock systems in [`mock-feeds/`](../../mock-feeds/README.md), verifies them as a pair, and saves the result in the three-file format the existing pipeline already uses. If any check fails, nothing is saved and no decision can be made.

```
order system  --+
                +--> read.cjs --> verify.cjs --> pull.cjs --> NEW_DIR --> run.cjs --> execute.cjs
support system -+     (network)    (checks)      (save)       (files)    (propose)   (approve)
```

## One command

From the repository root. Runs every test, then the full path on healthy feeds, then every failure in turn.

```sh
node --test && node integrations/feeds/demo.cjs all && node integrations/feeds/demo.cjs approval
```

The last part walks through approval: a proposal that needs a manager, the approval, a replay that creates nothing new, and an approval blocked because the support system changed in between.

## Against running servers

```sh
node mock-feeds/orders/server.cjs --captured-at now
node mock-feeds/support/server.cjs --captured-at now
node integrations/feeds/pull.cjs http://127.0.0.1:4101 http://127.0.0.1:4102 runs/pulled
node run.cjs runs/pulled runs/proposal
node execute.cjs runs/pulled runs/proposal runs/demo.sqlite --approve
```

`pull.cjs` options: `--as-of TIME` sets the clock used for the freshness check (default: now), `--max-age-hours N` sets the age limit (default: 24), `--max-skew-minutes N` sets how far apart the two snapshots may be (default: 60) and `--page-size N` asks for up to 100 records per request. A token, if the feeds require one, is read from the `MOCK_FEED_TOKEN` environment variable.

## What is checked, in order

| Step | Check | Problem code |
|---|---|---|
| Address | URL is plain HTTP on this computer | `invalid_url` |
| Manifest | All fields present. Count equals the ID list. No repeated IDs | `invalid_manifest` |
| Each request | Timeout, then up to three retries on the same URL for timeouts, dropped connections, 429, 502, 503 and 504 | `timeout`, `unreachable`, `unavailable`, `rate_limited` |
| Each request | Wrong token is final. Not retried | `unauthorized` |
| Each page | Correct shape, not empty | `invalid_page`, `invalid_response` |
| Each page | Same `snapshot_id` and `batch_id` as the manifest | `snapshot_mismatch` |
| Each record | Valid ID, not seen before | `invalid_record`, `duplicate_record` |
| Paging | Cursor not used before. No pages after the promised count | `repeated_cursor`, `too_many_records` |
| Both feeds | Tenant matches. Every promised ID arrived. Nothing extra | `wrong_tenant`, `missing_record`, `unexpected_record`, `count_mismatch` |
| Accounts | `organization_id` equals the tenant. Known ticket status | `wrong_organization`, `invalid_record` |
| Orders | Customer exists in the support feed. Whole USD cents. Known status. Times are whole hours from the origin | `missing_account`, `invalid_record` |
| Both feeds | Each record's recomputed fingerprint equals its entry in `expected_checksums`, so the message names the record. Then the whole set equals `content_sha256` | `content_mismatch` |
| Both feeds | `captured_at` is not older than the limit and not in the future | `stale`, `clock_mismatch` |
| Both feeds | The two `captured_at` times are within the skew limit of each other | `snapshot_skew` |

The fingerprints are computed in `verify.cjs` independently of the feed's own code, from the recipes in the mock-feeds README.

When the input folder came from a pull, `run.cjs` copies each system's snapshot ID, batch ID, capture time and fingerprint into `evidence.json` under `source`. Every proposal therefore names the exact data it was built from, and that record is covered by the proposal fingerprint.

## Approval looks again

A proposal is built from a saved snapshot, and time passes before someone approves it. When the input folder contains `source.json`, `execute.cjs` reads both systems again from the addresses recorded there, runs every check above again, and requires the snapshot IDs, fingerprints and saved files to be unchanged. Anything else stops with a problem code before the ledger is opened.

| What happened after the proposal | Approval result |
|---|---|
| Nothing | Proceeds as before |
| A record is missing, altered or reassigned | Blocked with the usual code (`missing_record`, `content_mismatch` and so on) |
| The source published a new, valid snapshot | Blocked: `source_changed`. Pull again and review a new proposal |
| A system is down or hangs | Blocked: `unreachable` or `timeout` |
| The snapshot is now older than the limit | Blocked: `stale` |
| The saved folder was edited | Blocked: `source_changed` |

A folder without `source.json`, such as `examples/incident`, behaves exactly as before and needs no running feeds. In code, use `executeLive(input, proposal, db, flag, options)`. Calling the older synchronous `execute` on a pulled folder is refused.

## Files

| File | Purpose |
|---|---|
| `read.cjs` | `readFeed(feed, baseUrl, options)`. Networking, retries, paging |
| `verify.cjs` | `verifyPair(orders, support, options)`. All checks on received data. No networking |
| `pull.cjs` | `pull({ordersUrl, supportUrl, outDir})` and the command line. Writes `commitments.csv`, `accounts.csv`, `manifest.json` and `source.json` |
| `recheck.cjs` | `recheck(inputDir, options)`. The second look before approval |
| `demo.cjs` | Starts both mocks, pulls, runs the engine and prints the outcome |
| `feeds.test.cjs` | 42 tests |

`source.json` records each system's address, which snapshot the saved files came from, their fingerprints and the time of verification.

## Limitations

- The re-check and the ledger write are two steps. A source could still change in the instant between them. Closing that needs the destination system to accept a snapshot ID with the write, which is Phase 5 work.
- The two feeds are not one transaction. Each is checked against its own snapshot, and the skew limit only bounds how far apart they were captured. A change inside that window in one system is not visible.
- The whole dataset is held in memory. Tested with 2,000 orders through the full pipeline. Not designed for millions.
- Only local addresses are accepted. Connecting a real system needs HTTPS, real credentials handling and a reviewed allow-list first.
- Nothing is stored in PostgreSQL yet. The saved folder is the only persistence.
