# RKV continuous engineering log

The unit of work is one small change with a failing example, an implementation, independent review and a reproducible test. Keep the current integration branch on GitHub. Each run must check the live head and previous CI, avoid duplicate work and record a short entry below. A successful demo is evidence for its stated workload only.

## First pass, December 18, 2026

- Based on draft PR 3 at 20c3daf. The field-service mapper and independent contract tests were developed by separate coding workers in the cloud session. A separate review identified two issues. A typo in the resource ID could leave a misleading empty forecast, and the benchmark missed altered payloads with correct IDs. Both have regression tests. The offline adapter accepts a validated technician list or requires evidence in the provided schedule. A real customer requires an authoritative roster.
- The nine-visit case maps five jobs. A four-hour delay to TECH1 affects three, with $2,700 exposed and one possible internal review for C1. The predicted $18 net contribution is hypothetical. The case does not send a ticket or establish a realized outcome.
- The Node suite passed 242 tests. A negative control dropping partial coverage failed four independent visit tests. The separate HTTP pilot committed 25 local tickets, lost the first response and verified 25 unique records on read-back. Source requests through dispatch were 142. No live business system participated.
- T3 Code 0.1.16 served its UI over loopback. Registration and a second launch of the same project were verified using the thread API. Supervised settings include Codex, Claude Code and Hermes. The isolated CLI profiles lack model logins. The cloud runtime denied Unix socket creation for the Hermes 1.0.7 gateway after a successful ACP initialization. No three-provider coding session is claimed. See [host setup](T3-HOST.md).
- The recurring coding schedule is independent of any one server process. Review the actual schedule status separately. GitHub CI validates branch changes. It does not start agents, deploy anything or perform customer writes.

## Local decision-engine measurements

[Raw JSON](../docs/sector-results.json) records two fresh Node processes per sector and size, 40 samples in all. Seed 42. Each median combines 10 samples from commerce, field service, software, manufacturing and professional services. This is a synthetic test of shared scoring and classification. Replay uses the same fixture generator with an independent calculation of expected values. Timings exclude the verification pass, model calls, database, network and concurrent tenants.

| Generated records | Median engine time | Peak RSS across samples |
|---:|---:|---:|
| 250 | 5.81 ms | 34.8 MiB |
| 10,000 | 25.87 ms | 46.2 MiB |
| 100,000 | 193.46 ms | 66.5 MiB |
| 1,000,000 | 2,656.26 ms | 270.0 MiB |

Reproduce on Node 24 with `node lab/matrix.cjs --million`. Use the default without that flag for regular CI. The persistent source reader stays capped at 10,000 records. Five simulation labels do not demonstrate five live connectors. Record count alone does not represent the complexity of an enterprise.

## First scheduled pass, started manually on December 18, 2026

- Parent 149098e on the draft integration branch. Separate implementation and QA worktrees were combined, tested and reviewed. Both reviewers approved the offline scope only. The new adapter assesses one named site, region and technician, preserving the owner, IANA zone and capacity in the evidence. It uses elapsed UTC hours through a repeated local hour.
- Tests cover 1, 5 and 50 sites (20 synthetic visits per site), including reused IDs, site-specific tickets, capacity limits, malformed excluded rows, foreign tenants and wrong regions. The old desk action key does not include a site. A negative control supplied a valid capture time and demonstrated that a site proposal could previously enter the unscoped queue. The explicit guard now blocks that path and dispatch. Do not enable site writes.
- The combined suite passed 253 tests. The default 15-case matrix ran twice per case and the separate 10,000-order recovery test again recorded 25 distinct receipts from 25 POSTs. The 1M engine benchmark above belongs to the initial pass. The site adapter validates the entire batch per site and has no cross-site capacity reservation or production identity provider.
- Next iteration should move to step 2. Keep site writeback blocked while shared reservations, trusted mappings and authorized identity are outstanding.

## Four-workflow review · December 18, 2026

The prior entries are historical. [Enterprise review](../docs/ENTERPRISE-REVIEW.md) and [operator trials](../docs/OPERATOR-TRIALS.md) cover commerce, field service, maintenance and manufacturing. The five-sector scoring examples are a separate generic workload.

- On the Mac, T3 Codex authored property triage. Hermes QA A authored independent contract tests for both adapters. Its first run found the factory adapter missing. Hermes QA B ran 22 existing tests and called out a scope change at dispatch. The first Claude worker was stopped for an out-of-scope read. Its replacement generated manufacturing code in a separate tool-free session. The two available Mac test files then passed 270 checks. The dedicated manufacturing suite and exact input field validation were completed in the combined draft. The first recovery used a fresh tool-free session. The operator subsequently selected Full access on the T3 parent. A fresh Claude builder can use project tools with local restrictions on personal directories, MCP and automatic memory. Keep blind reviewers text-only. These settings do not establish host isolation.
- Baseline ee33c11, Mac contribution 6c89212. The combined Node suite passed 547/547 twice. The rejected unexpected field, a site change that could later revive two approvals, shared receipts that could credit a disputed outcome, future-dated data and a logical restore failure were reproduced and corrected. Independent follow-up passed 36 targeted tests and 11 PostgreSQL checks. [Action audit](../docs/ACTION-AUDIT.md) and [PostgreSQL evidence](../docs/POSTGRES-TRIAL.md) document separate storage boundaries.
- Two 10k local HTTP trials each recovered 25 unique receipts after one interrupted acknowledgment. The 1M-key delta and two-domain classification trials have separate scopes. See [measurement limits](../docs/ENTERPRISE-REVIEW.md#measured-synthetic-evidence). Human trials, live writes and a production release remain outside scope.

## Combined verification · 27e89af

- GitHub passed the demo suite, PostgreSQL pilot and RKV rehearsal on both push and PR events. On the Mac, T3 Codex reported 547/547 and Hermes QA A 277/277 on the exact build. Claude returned eight paired-version examples in text. Hermes QA B was blocked by OpenRouter HTTP 402. Codex independently ran its 31 selected checks with zero failures. Leave that Hermes sign-off open. A key ceiling cannot supply missing credits.
- The [T3 execution plan](PLAN.md) links detailed implementation, workflow, tooling and QA assignments. D1 comes first. Do not duplicate work in progress. No new paid calls, competing schedulers, unapproved customer data or production actions.

## Next work in order

Use the [current team plan](PLAN.md) and [Cycle 03](CYCLE03.md) first. The ordered work below predates the 6f4f23d merge. Reconcile the newly implemented paths before selecting a gap. The Mac owns coding and the cloud schedule reviews independently. Use one bounded item per scheduled pass. Check live branch, active assignments and CI first. Skip completed cases. Avoid parallel writers for the same path. Only synthetic data and disposable local services are permitted. A passing adapter cannot authorize a write.

1. Correct the paired source-version mismatch documented in the [audit](../docs/ACTION-AUDIT.md). Keep the order feed at 09:02 and advance support from 09:00 to 09:01. Require the same safe verdict in both stores, including replay, backward moves and a failed half-pair. Preserve both capture times.
2. Define an independent versioned owner registry and effective dates. Reject ownership changes hidden behind a regenerated source manifest. Demonstrate K3, C7 and C9, partial coverage and a correction with a new owner.
3. Add a synthetic conditional receiver with per-item results, lookup by operation and a stable destination identity. Race assignment changes against send, accept mixed HTTP success and prove no blind retry. Bridge PostgreSQL claims and both-sided receipt disputes to this receiver. Restore an older backup and reconcile before resuming.
4. Implement site and shift capacity, shared stock reservations, an urgent fallback queue and line-level coverage in separate small passes. Run all four [workflow trials](../docs/OPERATOR-TRIALS.md) with injected exceptions. Keep scoped writes blocked.
5. Tie changes to dependent decisions with an atomic, restartable two-feed checkpoint. Compare full vs incremental rebuilds at 250, 10k and 100k. Increase to 1M only with bounded resource evidence, keep 10M deferred. Preserve the HTTP cap until measured.
6. Test durable worker run IDs, concurrent starts, expired leases, model outage and uncertain completion. Exercise identity and role revocation, redacted logs, row visibility, policy drift, approval expiry, provider budget and switch-off. Use deterministic model fixtures. Do not launch paid workers.
7. Deliver the synthetic shift interface and evidence export. Test supervisor review, role handoff, keyboard access, time zone changes, financial reversals, deployment rollback and the full recovery checklist. Record separate go/no-go by domain. Never substitute generated people for employee acceptance.

## Stop conditions and review

Ask independent implementation and QA reviewers to agree on each change using test evidence. Disagreement, missing evidence, mismatched commits, any cross-tenant effect, unverified writes or duplicate launches block signoff. Require two clean launches, a deliberate failing control, full tests and matching CI results for the final head. Record known limits even after a pass. If the bounded queue is exhausted or only external access remains, request the missing decision and pause new work. Separate model-provider readiness, product correctness and the decision to go live.
