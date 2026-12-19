# Mock feeds

Two fictional business systems that RKV Ontology can read over HTTP. All data is synthetic. Nothing here connects to a live system, and both servers are read-only.

| System | Start | Default address | Records |
|---|---|---|---|
| Order management | `node mock-feeds/orders/server.cjs` | `http://127.0.0.1:4101` | `GET /commitments` |
| Customer support | `node mock-feeds/support/server.cjs` | `http://127.0.0.1:4102` | `GET /accounts` |

Requires Node.js 24. No packages to install. Run each command from the repository root in its own terminal. Stop a server with Ctrl+C.

## Try it

```sh
node mock-feeds/orders/server.cjs
node mock-feeds/support/server.cjs
curl http://127.0.0.1:4101/manifest
curl http://127.0.0.1:4101/commitments
curl "http://127.0.0.1:4101/commitments?cursor=PASTE_NEXT_CURSOR_HERE"
node --test "mock-feeds/tests/*.test.cjs"
```

## Contract

Every server answers three paths. Anything else is 404. Any method other than GET is 405.

**`GET /manifest`** is the source's own statement of what a complete read contains. It is built from the clean dataset before any failure is simulated, so it is the same under every scenario.

```json
{
  "feed": "orders",
  "tenant": "demo",
  "snapshot_id": "orders-incident-snap-0001",
  "batch_id": "orders-incident-batch-0001",
  "captured_at": "2026-12-18T12:00:00.000Z",
  "time_origin": "2026-12-17T00:00:00.000Z",
  "expected_count": 9,
  "expected_ids": ["K1", "K2", "K3", "K4", "K5", "K6", "K7", "K8", "K9"],
  "content_sha256": "2873a41c0940b058ea854e2cf6b781c47b50f727e12821f71927f2174695c7af",
  "expected_total_cents": 605335,
  "expected_checksums": {"K1": "…64 hex characters…", "K2": "…", "…": "…"}
}
```

`content_sha256` is a fingerprint of every record's values. To recompute it: sort the received records by ID, sort each record's fields by name, write the list as compact JSON (`JSON.stringify`), and take the SHA-256 in hex. It does not depend on page size or arrival order. If one value differs, the fingerprint differs.

`expected_total_cents` is a control total: the sum of every order amount in the snapshot. Only the order system publishes it.

`expected_checksums` holds one fingerprint per record, keyed by ID, so a consumer can name the record that differs. Recipe for one record: sort its fields by name, write it as compact JSON, take the SHA-256 in hex.

**`GET /commitments`** or **`GET /accounts`** returns one page. Query parameters: `cursor` (the `next_cursor` from the previous page) and `limit` (1 to 100, default 2). Unknown or repeated parameters are rejected.

```json
{
  "feed": "orders",
  "snapshot_id": "orders-incident-snap-0001",
  "batch_id": "orders-incident-batch-0001",
  "items": [
    {
      "order_id": "K1",
      "customer_id": "C7",
      "resource_id": "R1",
      "planned_completion_at": "2026-12-17T10:00:00.000Z",
      "promised_deadline_at": "2026-12-17T10:00:00.000Z",
      "amount_cents": 12011,
      "currency": "USD",
      "status": "open",
      "updated_at": "2026-12-18T11:45:00.000Z"
    }
  ],
  "next_cursor": "eyJ2IjoyLCJmZWVkIjoib3JkZXJzIiwic25hcHNob3QiOiJvcmRlcnMtaW5jaWRlbnQtc25hcC0wMDAxIiwib2Zmc2V0IjoyLCJzaWciOiI0NDFiNDk4YmM1NTA3NGIwMzAwNmQxN2IifQ"
}
```

A support record looks like this.

```json
{"customer_id": "C8", "organization_id": "demo", "ticket_status": "open", "updated_at": "2026-12-18T11:45:00.000Z"}
```

`next_cursor` is `null` on the last page. Treat a cursor as opaque text. Cursors are signed and name their snapshot: an edited cursor or one from the other feed gets 400 `invalid_cursor`, and a cursor from a different snapshot gets 409 `snapshot_mismatch`, which means start again from the first page.

**`GET /health`** returns `{"status": "ok", "feed": "orders"}`. Use it to wait for startup.

Errors use one shape: `{"error": {"code": "invalid_cursor", "message": "..."}}`. Codes are `invalid_cursor`, `invalid_limit`, `invalid_query` (400), `unauthorized` (401), `not_found` (404), `method_not_allowed` (405), `snapshot_mismatch` (409), `rate_limited` (429, with `Retry-After`), `temporarily_unavailable` (503, with `Retry-After`) and `internal_error` (500).

## Mapping to the existing engine

`demo/core.js` expects the row shape the CSV importer produces. Convert like this. `tests/helpers.cjs` has a working version in `toEngineRows`.

| Engine field | Source |
|---|---|
| `tenant` | `manifest.tenant` |
| `id` | `order_id` |
| `customer` | `customer_id` |
| `resource` | `resource_id` |
| `planned` | hours between `manifest.time_origin` and `planned_completion_at` |
| `due` | hours between `manifest.time_origin` and `promised_deadline_at` |
| `amount` | `amount_cents` (integer USD cents) |
| `state` | `status` (`open`, `cancelled` or `completed`) |
| `ticket` | `true` when the matching account's `ticket_status` is `open`, `false` when it is `none` |

With both healthy feeds the engine returns five newly late orders, four affected customers (C8, C9, C7, C1), 209,325 cents exposed and two tasks (C9, C7). `tests/api.test.cjs` proves this over HTTP.

## Failure scenarios

Choose with `--scenario NAME`. Combine several with commas, for example `--scenario missing_record,timeout` (at most one of `timeout`, `temporary_failure` and `rate_limited`). Run `node mock-feeds/orders/server.cjs --list-scenarios` for the list. Scenarios are deterministic: the same requests always produce the same responses.

| Scenario | What the feed does | How a consumer can tell |
|---|---|---|
| `none` | Healthy | |
| `missing_record` | Leaves out order K5 (support: account C9) | An ID in `expected_ids` never arrives |
| `substituted_record` | Serves K99 in place of K5 (support: C99 for C1). Count stays the same | Compare IDs, not counts |
| `missing_final_page` | Second-to-last page says `next_cursor: null` | Fewer records than `expected_count` |
| `duplicate_record` | K4 ends page 2 and starts page 3 (support: C1) | Same ID twice |
| `unknown_customer` | K5 points to C404 (support: C7 served as C77) | Customer missing from the other feed, or manifest ID mismatch |
| `misassigned_customer` | Orders only. K3 moves from C9 to C7 | IDs and counts all match. Only the fingerprints differ. `expected_checksums` points at K3 |
| `wrong_organization` | Support only. C7 is tagged `other-org` | `organization_id` differs from `manifest.tenant` |
| `stale` | Every page is snapshot `0000`. K8 still open (support: C8 ticket not recorded). `updated_at` a day older | Page `snapshot_id` differs from the manifest |
| `snapshot_change` | Page 1 is snapshot `0001`, later pages `0002`. K6 deadline one hour earlier (support: C9 gains a ticket) | `snapshot_id` not constant across pages |
| `repeated_cursor` | Page 2 returns its own cursor as `next_cursor` | A cursor you already used comes back |
| `timeout` | Page 2 gets no response. First attempt only | Client timeout, then retry the same cursor |
| `temporary_failure` | Page 2 returns 503 twice, then succeeds | Retry with a limit |
| `rate_limited` | Page 2 returns 429 twice, then succeeds | Wait for `Retry-After`, retry with a limit |

`--fail-times N` changes how many attempts fail for `timeout`, `temporary_failure` and `rate_limited`. `--fail-times always` never recovers. A hung connection is closed by the server after 30 seconds.

## Other options

| Option | Meaning |
|---|---|
| `--port N` | Listen on another port. `0` picks a free one and prints it |
| `--page-size N` | Default records per page, 1 to 100 |
| `--dataset synthetic --seed 42 --count 30` | Generated world of 10 to 10,000 orders. Same seed and count give identical records. Start both servers with the same values so customers line up |
| `--captured-at 2026-12-19T08:00:00.000Z` | Move the snapshot time. `--captured-at now` uses the current time, which makes the data fresh against a real clock but no longer identical between runs |
| `--token TEXT` | Require the header `Authorization: Bearer TEXT` on `/manifest` and the data path. Also read from the `MOCK_FEED_TOKEN` environment variable. Use a made-up value. Never a real credential |

Scenarios pick records by position, so they also run on synthetic data, but the record names in the table above describe the incident dataset.

## Consuming the feeds

A working consumer lives in [`integrations/feeds/`](../integrations/feeds/README.md). It follows the read order below and saves a verified pair in the CSV format `run.cjs` already uses.

Start servers inside tests without the command line.

```js
const orders = require('./mock-feeds/orders/server.cjs');
const server = orders.create({scenario: 'missing_record'}); // same option names as the flags, in camelCase
const {url} = await server.listen(0);                       // free port
// ... read url + '/manifest' and url + '/commitments'
await server.close();
```

Options are `scenario`, `dataset`, `seed`, `count`, `pageSize`, `failTimes` (a number or `Infinity`), `capturedAt`, `token`, `hangMs` and `log`.

Suggested read order for a safe consumer:

1. Fetch `/manifest` from both feeds. Check `feed` and `tenant`.
2. Read pages until `next_cursor` is null. Use a request timeout. Retry 503 and timeouts on the same cursor a limited number of times. Stop if a cursor repeats or a page limit is exceeded.
3. Require every page's `feed`, `snapshot_id` and `batch_id` to equal the manifest's.
4. Require received IDs to equal `expected_ids` exactly: none missing, none extra, none repeated. Then recompute the fingerprint and require it to equal `content_sha256`.
5. Require every account's `organization_id` to equal the tenant and every order's `customer_id` to exist in the support feed.
6. Compare `captured_at` with your own clock and freshness rule.
7. Only then publish the pair of feeds to the decision engine. If any step fails, publish nothing.

## Files

| File | Purpose |
|---|---|
| `orders/server.cjs`, `support/server.cjs` | Entry points. Each sets its feed name and default port |
| `shared/dataset.cjs` | The incident world, the seeded generator, hour and timestamp conversion |
| `shared/feed.cjs` | Manifest, cursors and paging. No networking |
| `shared/scenarios.cjs` | Failure recipes |
| `shared/server.cjs` | HTTP layer |
| `shared/cli.cjs` | Command-line options |
| `tests/` | 38 tests. Root `node --test` also runs them |

## Limitations

- These are mocks for one computer. They bind to 127.0.0.1 and speak plain HTTP. There is no HTTPS.
- The cursor signing key and the optional token are teaching devices. The key is a constant in the source code, so signing shows the behaviour of a protected cursor without being a secret.
- A fingerprint names the record that differs, not the field. Finding the field needs the source's copy of the record.
- The manifest and the pages come from the same server. In production the expected list should reach the consumer by a separate route, as the root README already notes for the CSV manifest.
- Failure counters for `timeout`, `temporary_failure` and `rate_limited` reset only when the server restarts.
- Scenarios pick records by position. Their descriptions name records from the incident dataset.
- Data is held in memory. Tests generate, serve and read 10,000 orders in full. No timing or memory figures have been recorded.
