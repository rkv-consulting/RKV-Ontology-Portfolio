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

## Next work in order

1. Completed for read-only synthetic data. Expand field-service cases to small, multi-site and multi-region operators. Model site, region, capacity, ownership, time zones, coverage and varying incident sizes. Add negative cross-tenant and wrong-site tests. Verify the expected IDs and cents by an independent method.
2. Add a distinct second operational mapping beyond commerce and visits. For each remaining sector, document business-specific definitions, hand-labeled hold cases and an independent expected decision. Avoid copying the commerce policy into another industry without evidence.
3. Test daily operation across launches with persistent run IDs, overlap detection, interruption after dispatch, stale or revoked approvals and changed payloads. Reconcile before retry. Do not launch a second paid worker when a previous response is missing.
4. Move active intent and claim persistence to disposable PostgreSQL tests. Prove concurrent claims, tenant and role isolation, restart, backup and restore. Protect the local reference path.
5. Add incremental changes, corrections, deletions and freshness controls. Compare full and incremental results. Extend the persistent benchmark in bounded steps only when memory and accuracy are proven. Report engine, HTTP, database and end-to-end results separately.
6. Build a realistic stub for a provider with conditional writes and independent read-back. Keep real customer credentials, paid accounts, external messaging and deployments outside this branch. Live sandbox and shadow validation require a connected approved environment and a named operator.

## Stop conditions and review

Ask independent implementation and QA reviewers to agree on each change using test evidence. Disagreement, missing evidence, mismatched commits, any cross-tenant effect, unverified writes or duplicate launches block signoff. Require two clean launches, a deliberate failing control, full tests and matching CI results for the final head. Record known limits even after a pass. If the bounded queue is exhausted or only external access remains, request the missing decision and pause new work. Separate model-provider readiness, product correctness and the decision to go live.
