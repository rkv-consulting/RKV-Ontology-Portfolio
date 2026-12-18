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
  "expected_ids": ["K1", "K2", "K3", "K4", "K5", "K6", "K7", "K8", "K9"]
}
```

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
  "next_cursor": "eyJ2IjoxLCJmZWVkIjoib3JkZXJzIiwib2Zmc2V0IjoyfQ"
}
```

A support record looks like this.

```json
{"customer_id": "C8", "organization_id": "demo", "ticket_status": "open", "updated_at": "2026-12-18T11:45:00.000Z"}
```

`next_cursor` is `null` on the last page. Treat a cursor as opaque text. A cursor from one feed is rejected by the other.

**`GET /health`** returns `{"status": "ok", "feed": "orders"}`. Use it to wait for startup.

Errors use one shape: `{"error": {"code": "invalid_cursor", "message": "..."}}`. Codes are `invalid_cursor`, `invalid_limit`, `invalid_query` (400), `not_found` (404), `method_not_allowed` (405), `temporarily_unavailable` (503, with a `Retry-After` header) and `internal_error` (500).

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

Choose one per server with `--scenario NAME`. Run `node mock-feeds/orders/server.cjs --list-scenarios` for the list. Scenarios are deterministic: the same requests always produce the same responses.

| Scenario | What the feed does | How a consumer can tell |
|---|---|---|
| `none` | Healthy | |
| `missing_record` | Leaves out order K5 (support: account C9) | An ID in `expected_ids` never arrives |
| `substituted_record` | Serves K99 in place of K5 (support: C99 for C1). Count stays the same | Compare IDs, not counts |
| `missing_final_page` | Second-to-last page says `next_cursor: null` | Fewer records than `expected_count` |
| `duplicate_record` | K4 ends page 2 and starts page 3 (support: C1) | Same ID twice |
| `unknown_customer` | K5 points to C404 (support: C7 served as C77) | Customer missing from the other feed, or manifest ID mismatch |
| `misassigned_customer` | Orders only. K3 moves from C9 to C7 | **Not detectable from the manifest.** See limitations |
| `wrong_organization` | Support only. C7 is tagged `other-org` | `organization_id` differs from `manifest.tenant` |
| `stale` | Every page is snapshot `0000`. K8 still open (support: C8 ticket not recorded). `updated_at` a day older | Page `snapshot_id` differs from the manifest |
| `snapshot_change` | Page 1 is snapshot `0001`, later pages `0002`. K6 deadline one hour earlier (support: C9 gains a ticket) | `snapshot_id` not constant across pages |
| `repeated_cursor` | Page 2 returns its own cursor as `next_cursor` | A cursor you already used comes back |
| `timeout` | Page 2 gets no response. First attempt only | Client timeout, then retry the same cursor |
| `temporary_failure` | Page 2 returns 503 twice, then succeeds | Retry with a limit |

`--fail-times N` changes how many attempts fail for `timeout` and `temporary_failure`. `--fail-times always` never recovers. A hung connection is closed by the server after 30 seconds.

## Other options

| Option | Meaning |
|---|---|
| `--port N` | Listen on another port. `0` picks a free one and prints it |
| `--page-size N` | Default records per page, 1 to 100 |
| `--dataset synthetic --seed 42 --count 30` | Generated world of 10 to 10,000 orders. Same seed and count give identical records. Start both servers with the same values so customers line up |
| `--captured-at 2026-12-19T08:00:00.000Z` | Move the snapshot time, for freshness tests against a real clock |

Scenarios pick records by position, so they also run on synthetic data, but the record names in the table above describe the incident dataset.

## For the consuming agent (Codex)

Start servers inside tests without the command line.

```js
const orders = require('./mock-feeds/orders/server.cjs');
const server = orders.create({scenario: 'missing_record'}); // same option names as the flags, in camelCase
const {url} = await server.listen(0);                       // free port
// ... read url + '/manifest' and url + '/commitments'
await server.close();
```

Options are `scenario`, `dataset`, `seed`, `count`, `pageSize`, `failTimes` (a number or `Infinity`), `capturedAt`, `hangMs` and `log`.

Suggested read order for a safe consumer:

1. Fetch `/manifest` from both feeds. Check `feed` and `tenant`.
2. Read pages until `next_cursor` is null. Use a request timeout. Retry 503 and timeouts on the same cursor a limited number of times. Stop if a cursor repeats or a page limit is exceeded.
3. Require every page's `feed`, `snapshot_id` and `batch_id` to equal the manifest's.
4. Require received IDs to equal `expected_ids` exactly: none missing, none extra, none repeated.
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
| `tests/` | 31 tests. Root `node --test` also runs them |

## Limitations

- The manifest lists IDs only. A wrong value inside a record with a correct ID (`misassigned_customer`, or a changed amount) passes every manifest check. A content checksum in the manifest would close this gap and is not built.
- Cursors are an encoded position, not signed. A client can forge one. They are also not tied to a snapshot, which is what lets `snapshot_change` happen silently.
- No authentication, rate limiting, HTTPS or webhooks. Servers bind to 127.0.0.1 only.
- One scenario per server at a time. Failure counters reset only when the server restarts.
- Timestamps are fixed for reproducibility, so a consumer comparing `captured_at` with the real clock will see the default data as old. Use `--captured-at` or inject a clock in tests.
- The synthetic generator follows the same recipe as the commerce profile in `demo/core.js` but is a separate implementation. It has not been checked for identical output.
- Data is held in memory. The generator accepts up to 10,000 orders, but tests only exercise up to 50. No performance has been measured.
