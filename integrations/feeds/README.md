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
node --test && node integrations/feeds/demo.cjs all
```

## Against running servers

```sh
node mock-feeds/orders/server.cjs --captured-at now
node mock-feeds/support/server.cjs --captured-at now
node integrations/feeds/pull.cjs http://127.0.0.1:4101 http://127.0.0.1:4102 runs/pulled
node run.cjs runs/pulled runs/proposal
node execute.cjs runs/pulled runs/proposal runs/demo.sqlite --approve
```

`pull.cjs` options: `--as-of TIME` sets the clock used for the freshness check (default: now) and `--max-age-hours N` sets the limit (default: 24). A token, if the feeds require one, is read from the `MOCK_FEED_TOKEN` environment variable.

## What is checked, in order

| Step | Check | Problem code |
|---|---|---|
| Address | URL is plain HTTP on this computer | `invalid_url` |
| Manifest | All fields present. Count equals the ID list. No repeated IDs | `invalid_manifest` |
| Each request | Timeout, then up to three retries on the same URL for timeouts, dropped connections, 503 and 429 | `timeout`, `unreachable`, `unavailable`, `rate_limited` |
| Each request | Wrong token is final. Not retried | `unauthorized` |
| Each page | Correct shape, not empty | `invalid_page`, `invalid_response` |
| Each page | Same `snapshot_id` and `batch_id` as the manifest | `snapshot_mismatch` |
| Each record | Valid ID, not seen before | `invalid_record`, `duplicate_record` |
| Paging | Cursor not used before. No pages after the promised count | `repeated_cursor`, `too_many_records` |
| Both feeds | Tenant matches. Every promised ID arrived. Nothing extra | `wrong_tenant`, `missing_record`, `unexpected_record`, `count_mismatch` |
| Accounts | `organization_id` equals the tenant. Known ticket status | `wrong_organization`, `invalid_record` |
| Orders | Customer exists in the support feed. Whole USD cents. Known status. Times are whole hours from the origin | `missing_account`, `invalid_record` |
| Both feeds | Recomputed fingerprint equals `content_sha256` | `content_mismatch` |
| Both feeds | `captured_at` is not older than the limit and not in the future | `stale`, `clock_mismatch` |

The fingerprint is computed in `verify.cjs` independently of the feed's own code, from the recipe in the mock-feeds README.

## Files

| File | Purpose |
|---|---|
| `read.cjs` | `readFeed(feed, baseUrl, options)`. Networking, retries, paging |
| `verify.cjs` | `verifyPair(orders, support, options)`. All checks on received data. No networking |
| `pull.cjs` | `pull({ordersUrl, supportUrl, outDir})` and the command line. Writes `commitments.csv`, `accounts.csv`, `manifest.json` and `source.json` |
| `demo.cjs` | Starts both mocks, pulls, runs the engine and prints the outcome |
| `feeds.test.cjs` | 29 tests |

`source.json` records which snapshot of each system the saved files came from, their fingerprints and the time of verification.

## Limitations

- `execute.cjs` re-reads the saved folder, not the live systems. If a source changes between pull and approval, the saved pair is still internally consistent but no longer current. Pull again before approving, or add a re-pull to the approval step.
- The two feeds are read at the same time but are not one transaction. Each is checked against its own snapshot. Nothing proves both snapshots describe the same moment beyond the freshness limit.
- The whole dataset is held in memory. Fine for thousands of records. Not designed for millions.
- Only local addresses are accepted. Connecting a real system needs HTTPS, real credentials handling and a reviewed allow-list first.
- Nothing is stored in PostgreSQL yet. The saved folder is the only persistence.
