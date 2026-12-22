# RKV Ontology

A forward deployed engineering project for investigating delays, identifying affected customers and verifying internal tasks. The examples are fictional. No live accounts, messages, refunds or dispatches are connected.

## Interactive simulations

Run `node rehearsal/preview.cjs` with Node 24 and visit http://127.0.0.1:4174/ to replay any of the 240 synthetic cases. [Scope and reference data](rehearsal/PREVIEW.md).

## December engineering review

[What works and what still blocks a pilot](docs/ENTERPRISE-REVIEW.md) · [Run four synthetic shifts](docs/OPERATOR-TRIALS.md) · [Compare five projects](research/phase2-comparators.md) · [Action disputes](docs/ACTION-AUDIT.md) · [Restore PostgreSQL](docs/POSTGRES-TRIAL.md) · [Incremental updates](docs/VOLUME.md)

## Phase 2 engineering team

Start with [the team plan](team/PLAN.md) and [the iteration log](team/ITERATIONS.md). See [host setup](team/T3-HOST.md) for the supervised starter. The scheduled coding task works separately on the draft GitHub branch. Do not assign the same changes to a second scheduler.

Run `node --test` to check the combined code. Test [the field service case](examples/visits/case.json) with `node --test tests/visits-contract.test.cjs`. Run `node lab/matrix.cjs` for the local five-sector engine benchmark, or add `--million` on a machine with adequate memory. See [the measured runs](docs/sector-results.json). The HTTP pilot below has a separate 10,000-record cap.

## Run the persistent batch pilot

On Node 24, choose a fresh output path, then open `runs/pilot/report.html`. This demonstration deliberately stops a separate local ticket server after its first database commit and verifies delivery after restart. The default clock, data, model responses and approvals are synthetic.

```sh
mkdir -p runs
node lab/pilot.cjs runs/pilot 10000
node --test
```

[Measured results and limits](docs/PILOT-V2.md) · [PostgreSQL bridge](postgres/README.md) · [Worker permissions](docs/AGENT-POLICY.md) · [Set up T3 Code](team/T3-HOST.md)

## Reproduce a decision

Use Node.js 24. No dependencies or API keys. Open [the HTML demo](demo/RKV-Ontology.html) locally for the five generated profiles. The file-based pipeline below uses its own nine-row fixture and shares the same scoring engine.

```sh
node --test
mkdir -p runs
node run.cjs examples/incident runs/first
cat runs/first/tasks.json
```

Five orders become late. Four customers are affected. C8 already has a ticket and C1 breaks even. C7 has two newly late orders but gets one task. C9 gets the other. Open [the source files](examples/incident/) and compare the generated evidence with the due times. Choose a new output directory each time.

See [the simulation guide](demo/README.md), [stack](STACK.md) and [research](research/).

## Verify a simulated approval

Run these in the project root after creating the proposal above. The first command should stop for review. The second creates two local tasks. The third verifies them without creating duplicates.

```sh
node execute.cjs examples/incident runs/first runs/demo.sqlite
node execute.cjs examples/incident runs/first runs/demo.sqlite --approve
node execute.cjs examples/incident runs/first runs/demo.sqlite --approve
```

The rehearsal permits one automatic internal review task if the whole batch costs at most $12. More expensive batches require a simulated manager decision. A zero-task proposal writes nothing. Execute reads both source files again and compares the policy, underlying records and proposed effects. Changing a source or saved task blocks the write. A recorded incident with a changed snapshot requires reconciliation. Use a fresh database for unrelated experiments.

**Scope.** The CLI flag is a teaching aid. It does not prove identity. The demonstration trusts its local operator and assumes stable source files during each invocation. Direct use of the older standalone ledger skips the new preview checks. Use execute.cjs for the full workflow. Ledger schema v2 requires a fresh demo file. No monetary or customer action is taken.

[Build phases and review process](ROADMAP.md) · [Pilot and demo](docs/PILOT.md) · [Test evidence](docs/REVIEW.md)

## Read from two systems instead of files

Two fictional systems, an order system and a support system, serve the same example over HTTP on this computer. A reader checks both and saves a verified pair that the commands above accept. A feed that is incomplete, altered, stale or down blocks the proposal, and approval reads both systems again before writing.

```sh
node integrations/feeds/demo.cjs all
node integrations/feeds/demo.cjs approval
```

See [the mock systems](mock-feeds/README.md) and [the reader and its checks](integrations/feeds/README.md).

## Learn with the missing-order example

Start with [lesson 1 and the practice plan](lessons/README.md). The CSV decision path now requires [manifest.json](examples/incident/manifest.json) beside the two exports. It lists the tenant and the exact order and account IDs expected from the sender. Older two-file examples must supply this independent list before running. The original HTML simulator is separate and unchanged.

The manifest is a hand-written example of sender evidence. In production, obtain the expected IDs independently from the source before data transfer. Never regenerate the expected list from the received file. This check does not establish who sent it, whether it is fresh or whether individual values are correct. A manifest and export that are both wrong in the same way can still pass. The earlier fingerprint continues to detect changes after preview.
