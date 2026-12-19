# T3 workflow assignments

Use this backlog for the workflow work in [the integration log](ITERATIONS.md#next-work-in-order). Start with **P0** inside that workstream. Follow [T3 host instructions](T3-HOST.md) for the supervised host. The integration owner retains the shared branch. Each card below is a proposal until it has a run record. These paths name future deliverables.

**Synthetic only.** Use invented identities, a fake clock and local fixtures. No customer systems, contact, field dispatch, stock changes, purchasing, live credentials or new paid runs. A pass qualifies one simulated scenario. Every domain has its own verdict.

## Start a card

Choose one unfinished card, check the current base and active assignments, and reserve its paths. Do not start a second scheduler. Open separate project threads for builder and QA on the same base in separate worktrees. Copy the chosen card plus the relevant prompt. A human coordinator passes the artifacts between threads and confirms which providers actually ran.

- **Codex builder** — “Work only on the card's named implementation path. Read the specified contract. Reproduce the failure, implement one deterministic behavior, explain what stays blocked and return the patch, base, commands and output. Preserve all existing adapter decision strings. Do not touch QA fixtures or publish changes.”
- **Claude design reviewer** — “Using only this fictional card and supplied field definitions, identify the highest-cost incorrect decision, a conflicting signal and the smallest counterexample. Return expected outputs and reasoning in text.” Use a fresh tool-free session only. Keep checkout access disabled.
- **Hermes QA A** — “Use the participant brief and frozen labels. Write independent Node assertions in the assigned test file. Include a clean control, a malformed row, a scope collision and a restart. Never derive expected answers from production functions. Report the first failing input before inspecting the patch.”
- **Hermes QA B** — “Review the combined candidate without edits. Replay the exact test set twice in new processes. Inject a deliberate wrong answer into a disposable copy to show the test catches it. Compare counts and lost or duplicate outcomes. Return evidence and a verdict independent of QA A.”

If a provider is unavailable or paid access would be needed, mark its review blocked. Offline checks can proceed under their actual author's name. No self-approval. The integration owner resolves conflicting results against the frozen contract and requests a new independent run after each fix.

## Prepare the answer sheets

Use the [operator brief and keys](../docs/OPERATOR-TRIALS.md#participant-brief). A facilitator copies the synthetic inputs and hand-labels expected decisions in separate files under `runs/<run>/<card>/` as `inputs.json` and `expected.csv`. Keep answers hidden from role players. Record case ID, scope, observation time, decision, reason, next role, deadline and prohibited effect. A second reviewer checks the labels before implementation. Preserve original disagreements. The examples below are public regression cases. New unseen cases need independent labels before scoring.

## P0 · Preserve an urgent signal during a rejected import

**First assignment.** Use [maintenance validation](../adapters/maintenance.cjs) and P1–P5. Add `lab/urgent-review.cjs` and `tests/urgent-review.test.cjs`. Keep the strict batch validator unchanged. Supply a trusted synthetic tenant, portfolio, source event ID and version in an outer envelope. Never infer scope from a damaged row.

- P1 with missing ETA, or valid P1 beside malformed P3, must reject ordinary publication and leave one local **unverified emergency** warning for the duty supervisor. Retain source reference, age and rejection reason. P3 alone with malformed ETA produces an import error only.
- Replay the same event after restart. Expect one unresolved warning. A corrected import links to the original warning and requires explicit supervisor disposition. An unknown scope goes to restricted intake review with no tenant-visible details. A failed warning store must surface a failed run.
- Count detected urgent events over independently known urgent events. Require all detected, no duplicates, no unauthorized disclosure and zero ordinary results from rejected batches. Block on any miss, silent storage failure or implied permission to enter. Measure time from source event to visible warning separately from file creation.

## Four independent workflow cards

After P0's contract is fixed, independent teams can prepare labels in parallel. Implement one bounded change per assigned card. When a dependency is unavailable, report the missing proof and preserve the failing test.

### P1 · Property coordinator to duty supervisor

Depends on P0 and a portfolio map. Add `lab/property-handoff.cjs` and `tests/property-handoff.test.cjs`. Replay P1–P5 under two fictional portfolios with overlapping IDs. P2 remains with the existing case owner. P4 is late by one minute. Revoke P5 access, then change priority to emergency. Expect access hold followed by escalation. Transfer ownership during the escalation and reopen after restart. Count unowned warnings per warning and incorrect access clearances per unconfirmed request. Either count above zero, a lost handoff or a wrong portfolio blocks this card.

### M1 · Materials planner to quality lead

Depends on a shared, durable test ledger. Add `lab/lot-reservations.cjs` and `tests/lot-reservations.test.cjs`. Use [manufacturing](../adapters/manufacturing.cjs) with lots M1–M4. Preserve M1's quality hold and M2's exact sufficiency. M3 attaches a one-unit gap to its existing case. Give two copies of M4 distinct line IDs and one shared incoming unit. At most one simulated claim can win. Recheck quality before confirming a claim. Count duplicate allocations, hold bypasses and absolute shortage-unit error. Require zero for each. Any implied release or unaccounted unit blocks this card.

### C1 · Fulfillment analyst to account owner

Depends on paired feed checkpoints and independent effective-dated owner evidence. Add `lab/order-ownership.cjs` and `tests/order-ownership.test.cjs`. Replay [the exports](../examples/incident/) at R1 plus 24 hours. Expect one C7 review for K1 and K5, a separate C9 review for K3, existing-ticket hold C8 and break-even hold C1. Move K3 to C7 and regenerate the source manifest while preserving independent ownership. Require quarantine before any affected review. Test a legitimate later reassignment separately. Count erroneous joins per affected order and duplicate proposals per eligible customer. Any error or proposal from unresolved ownership blocks this card.

### F1 · Dispatcher to shift supervisor

Depends on trusted site membership and a shared capacity clock. Add `lab/shift-capacity.cjs` and `tests/shift-capacity.test.cjs`. Use [nine appointments](../examples/visits/case.json) and [site assessment](../adapters/site-visits.cjs). TECH1 at four hours gives three affected visits and one discretionary review for C1. V4 enters at five hours. Race two sites for one qualified substitute. Separately remove travel time or qualification evidence. Require at most one feasible simulated assignment in the race and none with missing evidence. Count infeasible suggestions and double claims per contested slot. Any occurrence, foreign-site exposure or booking side effect blocks this card.

## Handoff, usability and evidence

Run each card against the [freshness and scale scorecard](../docs/OPERATOR-TRIALS.md#freshness-and-scale-scorecard). Use a distinct run directory per tier. Report missing user-interface timing as blocked even when the adapter is fast. Keep the HTTP cap intact.

1. Run `node --test tests/<card-test>.test.cjs` using the exact file named above, then `node --test` from the candidate root on Node 24. Save both launches, independent review, the failing control and full output under the card directory. A reviewer checks CI against the exact candidate.
2. Rehearse the guide's shift with the answer key hidden. Ask the receiving role to find the oldest unresolved case by keyboard, explain the hold aloud, identify its evidence and accept or dispute ownership. Repeat with a stale source and a lost response. Record time, errors, prompting and inaccessible controls in `shift.csv`. No observed participants means usability remains untested. Apply the [predeclared usability thresholds](../docs/OPERATOR-TRIALS.md#how-to-judge-the-pilot).
3. Write `verdict.md` for the integration owner. Include card, base, candidate, actual participants, fixture version, environment, tier, expected and observed counts, missing cases, elapsed percentiles, blockers, evidence paths, next owner and retest condition. Use **pass**, **fail**, **blocked** or **unrun** per check. Never average away a critical failure.

## Discovery and offer rehearsal

Keep both drafts inside the synthetic run. No outreach. Label every answer as a hypothesis until independently validated.

**Discovery draft · discovery.md** — “Show the last fictional exception from first signal through closure. Which field can be wrong even when IDs match? Who can override, who takes over after hours, and what proves completion? What would a false alarm cost? What must stay manual?” Record the role, source of truth, excluded actions, handoff deadline, baseline time and volume, highest-cost miss, buyer, evidence still needed and one new acceptance case.

**Offer draft · offer.md** — “For [operations owner], we will replay [one exception] against two generated exports, deliver a read-only review queue, trace ten decisions and conduct one handoff and recovery drill. You receive a discrepancy list, measured review time and a go/no-go report.” Specify scope, fixed fee hypothesis, labor and infrastructure assumptions, review date, exclusions and stop conditions. Compare the economics with the guide's business simulation. Do not promise recovered revenue. A second workflow or live integration requires separate scoping.
