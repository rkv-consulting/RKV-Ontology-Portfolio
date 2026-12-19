# PostgreSQL pilot storage

The Node demo uses SQLite for local decisions. A one-way bridge can also publish verified snapshots into PostgreSQL. This pilot can reserve a dispatch in the database. The application has no live connector, identity provider, PostgreSQL delivery worker or automatic failover. Use a fresh cluster for this revised schema. Do not apply the bootstrap script as an upgrade to an existing installation.

Use a fresh disposable PostgreSQL 17 **server cluster** with a normal server process. Do not apply this migration in single-user bootstrap mode. Roles are cluster-wide. Run with the test administrator connected to an empty test database through standard libpq configuration. CI creates a fresh service without publishing host ports.

```sh
psql -X -v ON_ERROR_STOP=1 -f postgres/001_pilot.sql -f postgres/smoke.sql
```

The smoke transaction switches between seven ordinary login identities and rolls back. It checks incomplete and late records, cross-tenant reads, inserts and foreign keys, separation of approval, mismatched digests, receipt and business outcome separation, and revocation. For simultaneous transactions, competing claims, revision checks, revocation, crash recovery and two kinds of restore, run the [disposable recovery trial](../docs/POSTGRES-TRIAL.md) separately. Neither sends to a real receiver.

## Operational contract

- An administrator binds exactly one tenant per authenticated PostgreSQL login in rkv.principal, assigns one group role and names a sponsor. Use dedicated login pools for each identity. A shared administrator login with SET ROLE is unsafe. Never grant membership in the owner role, BYPASSRLS or superuser. Revoking a binding blocks later statements. Terminate outstanding sessions on emergency revocation.
- An ingestion transaction stages a version and inserts the expected records. Validate independent source IDs, content and timing upstream. Update only published_at to seal the version. Child insert locks and counts protect publication. Use READ COMMITTED, one publisher per tenant, and an explicit version per decision. Always query active_snapshot before using the corresponding rows. The planner can inspect its own tenant's staging data for diagnostics. The newest published capture wins, even if expired. Hold stale work.
- The business operation is identified by tenant, incident, customer, destination and kind. Keep those identifiers stable across revisions. On a new snapshot an unclaimed operation requires a new action ID, a new digest including the version, and a separate fresh approval. Application roles cannot override the recorded actor. A committed claim prevents another revision for the same operation.
- Treat `pending_review` as a list for observation. It includes claimed work awaiting a receipt. At READ COMMITTED a dispatch login may call `SELECT rkv.claim_review('action-id')`. Only a true result followed by a confirmed commit represents a new reservation. A false result or uncertain commit never authorizes another send. Check active role membership, business scope, freshness and receiver preconditions immediately before any future effect. Reconcile the receiver by stable operation ID after an interruption, including recovery from backups. A reservation alone cannot prove delivery. The database trusts the application to compute digests, verify receipt contents and substantiate outcomes. A ticket and an observed completion have separate records.
- These are append-only permissions for application roles. Administrators retain privileged access. A deployment must define data retention, audit export, key rotation, backups and restoration into a clean cluster. Provision real identities outside this smoke script.

## Publish a verified pair

Use an ordinary dedicated ingestion login bound to its tenant in `rkv.principal`, with membership in `rkv_ingest` and permission to create temporary tables. Supply connection parameters through libpq and a protected credential file. For an authorized database, run the following in Bash at the project root with Node 24 and psql. The file must be the output of a successful paired source read, never the decision report or an untrusted client request.

```bash
set -o pipefail
node postgres/export.cjs < verified-pair.json | psql -X -v ON_ERROR_STOP=1
```

To bridge directly from a trusted worker, call `require('./postgres/export.cjs').exportPair(pair)` and send the resulting string directly to psql's stdin. Check both exit codes and keep the output private. The SQL template carries one base64 COPY row. Base64 only encodes sensitive data. Node validates the paired shape and checks duplicate orders, links, scope, units and timing. The database checks the login's actual tenant, serializes competing publications by tenant, bulk-loads one transaction and seals the complete set. The exporter expects verified pins from trusted code. It cannot authenticate the underlying provider.

- The input keys are `rows`, `pin`, `asOf` and `validUntil`. Times on the last two fields are Unix milliseconds. The optional `accounts` array contains `{customer,ticket}` values and can preserve customers without linked orders. Otherwise only referenced customers are stored. The boolean `customer.has_open_ticket` signals uncertain coverage. No ticket ID is fabricated.
- `versionFor(pair)` uses tenant, capture times and both source snapshot and batch IDs. This PostgreSQL key identifies a source revision. SQLite uses its own content-based version. Replay returns the same version without extending validity. Different normalized data, source evidence or expiry under the same key raises a conflict. A previously unseen older capture is rejected.
- Historical snapshots may be stored for audit. An expired view is ineligible for dispatch. Transactions do not span external actions. The bridge is intended for bounded batches that fit in memory.

CI also runs `node postgres/bridge-smoke.cjs` as a test administrator after the migration and role checks. For a manual repeat, configure a disposable server on `PGHOST=127.0.0.1` with `PGDATABASE=rkv_test`, `PGUSER=postgres` and libpq authentication. The exercise creates a dedicated test login with a generated credential, switches to that identity, verifies stored rows, exercises replay and verifies rollback on conflicts. Discard that cluster afterward.
