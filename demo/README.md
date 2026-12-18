# RKV Ontology

**Which customers just became late, which commitments caused that, and what should the team do with its next 25 slots?** This offline proof of concept uses five fictional industry profiles and two independent public data exercises. Anyone with the report can explore it. Adapting it to a business requires mapping their data, rules and approval owners.

## Try it without installing anything

Open `RKV-Ontology.html` in a modern browser. If a document preview blocks JavaScript, download the HTML and open it locally. It needs no internet connection. The source links open only when clicked.

1. Start on E-commerce with 10,000 records and a 24-hour delay. Expand C001505. Its two orders would each arrive eight hours late. This is one proposed customer task.
2. Choose **Simulate approval** and then **Replay same batch**. The page checks its local list. Change an input to start a fresh rehearsal. The record of this browser rehearsal is temporary.
3. Set recovery to 0%. The engine should propose no discretionary tasks. Reset and change the delay to zero. No new deadlines should be missed. Try a different industry and compare 250 with 100,000 records. Only the commerce million-row case is part of the packaged scale benchmark.
4. Under **Public data**, switch cancellation ranking between count and rate. Then try the threshold exercise at 240 and 239 minutes. The affected flight count changes from seven to eight. This exercise uses a different sample from the cancellations.
5. Use **Export proposed tasks** to get a JSON input for the optional local SQLite run. **Export all affected** gives evidence per affected customer. It is for analysis, not a raw import.

## Reproduce the tests from this directory

Use Node.js 24 with built-in SQLite. Version 24.13.1 was tested on macOS. An experimental SQLite warning is expected on this version. The commands require no npm install. Output directories for lab.cjs must be new. Use a fresh name if you rerun a simulation.

```sh
node --test *.test.cjs
node lab.cjs simulate trial commerce 10000 42 24
node lab.cjs audit checked trial/input.json
node ledger.cjs rehearsal.sqlite trial/tasks.json --approve
node ledger.cjs rehearsal.sqlite trial/tasks.json --approve
node lab.cjs simulate smaller service 250 47 8
node lab.cjs simulate zero commerce 10000 42 0
node lab.cjs benchmark scale
node records.cjs 240
node records.cjs 239
```

The simulation arguments are output folder, sector, item count, seed, disruption hours. Sector keys are commerce, service, software, manufacturing and advisory. Use the same seed and size to isolate a change to the delay. Different sizes with the same seed overlap in random draws and are not independent trials. Seeds range from 1 to 2147483646 and rows from 1 to 2000000. Source JSON is emitted for up to 10,000 rows. Larger cases stream generated rows and retain only affected groups. Benchmark timings include local generation, evaluation and ranking only. They exclude external systems, browsers, database I/O, concurrency and production load. Scale runs compare 250, 10,000 and 100,000 records for five profiles, plus one million for commerce.

The default case produces 613 newly late items, 556 customers, 25 selected. A successful first SQLite batch creates 25 demo tasks. A second process sees 25 existing, zero created and 25 verified. A changed payload for an existing key fails and rolls back. Use a new database for a different what-if scenario. An empty queue needs no approval and the ledger rejects empty batches. SQLite stores the demo tasks and batch receipts. The browser never writes to SQLite. A receipt proves only a local record exists. No live CRM, email, customer action, AI, payment or financial recovery is connected.

## Audit a custom sanitized JSON export

After running the example commands, copy `trial/input.json` to a new file, replace its rows and adjust the assumptions. For a minimal example use this as the entire file.

```json
{
  "tenant":"alpha", "resource":"R1", "sector":"service",
  "assumptions":{"hours":24,"risk":20,"margin":40,"recovery":50,"cost":12,"capacity":25},
  "rows":[{"tenant":"alpha","id":"J42","customer":"C7","resource":"R1","planned":10,"due":14,"amount":95000,"state":"open","ticket":false}]
}
```

Run `node lab.cjs audit report your-file.json`. The example should give one hit, 95,000 cents exposed and 2,600 cents of modeled net contribution. Audit writes summary.json and affected.json only. The synthetic flag in an audit is false to indicate input mode. The tool cannot authenticate the source or determine whether supplied rows are real.

- Use distinct billable commitments, one source resource each, stable pseudonymous IDs, absolute integer hours from one common origin and integer USD cents. No repeated contract totals or double-counted line items. Normalize time zones, units and currencies before loading.
- Scope one organization and one disruption. Identifiers start with an ASCII letter or number and contain only letters, digits, hyphens or underscores, up to 50 characters. State is open, completed or cancelled. A Boolean ticket describes an existing response for this customer and incident. It must agree across this customer's rows.
- Risk, margin and recovery are integer percentages 0–100. Risk means added probability of losing the whole amount due to this disruption. Cost is whole dollars per newly treated account, 0–100000. Capacity is 0–10000 accounts. Delay is 0–336 whole hours.
- The model counts an open commitment on the disrupted resource when planned is at or before due and planned plus delay is strictly after due. Existing tickets stay in exposure and leave the new queue. The model ranks eligible customers by exposure because marginal risk, recovery, margin, effort and cost are constant. Projected contribution must strictly exceed cost. Ties use ascending customer ID.
- Treat the model as a sensitivity analysis. Current probabilities, amounts, ticket frequencies and capacity are invented. It has no calibration, arrival process, staffing constraints, tax or overhead model. No mandatory obligations should depend on financial ranking. Changed source data, authenticated approvals, authorization, cross-client controls, retries and independent verified outcomes require a pilot implementation.

## Inspect or change the code

- `core.js` defines the profiles, generator, typed checks, relations, impact calculation, policy and public aggregation.
- `lab.cjs`, `ledger.cjs` and `records.cjs` provide the CLI. Read the three test files for edge cases. The HTML tests run JavaScript in a minimal DOM stand-in. They do not check visual layout or downloads in a real browser.
- Edit `template.html` or `view.js` and run `node build.cjs` to regenerate the bundled HTML. The report embeds only trusted, packaged data. Use the CLI for custom inputs. Do not put customer records or untrusted HTML into the browser bundle.
- `evidence/demo` contains a seeded summary, proposed tasks and local receipts. `evidence/scale` contains the benchmark, observed cancellation totals and record-level deadline replay. `data` provides source notes, public CSVs and caveats. `../research` contains two studies of five GitHub repositories with source paths and proposed tests. `../STACK.md` separates the implemented lab from the target architecture.
