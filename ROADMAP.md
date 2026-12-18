# RKV Ontology | Build and review plan
**Target demo date — December 31, 2026.** The engineering question is whether an operator can trace a disruption to specific people, authorize a response and verify the outcome. RKV Consulting can use that demonstration to offer a supervised pilot. A calendar date never overrides a failed test.

## Build order

| Phase and proposed dates | What we build in parallel | What must work before we advance |
|---|---|---|
| 1 · Dec 18–19 · Reference case | Data agent validates two CSVs. QA writes independent, hand-calculated cases. Lead integrates the existing rules and local SQLite. | Compare every affected ID and cent in the small case. Reject missing accounts and mixed companies. Prove the 10,000-row result still matches. Local reference passed. |
| 2 · Dec 20–21 · Independent feeds | Data agent builds separate mock order and support APIs with pagination. Model agent writes SQL schema and migrations. QA injects stale, partial and repeated pages. | Reconcile record counts, source versions and totals. Replay and restart without duplicates. A stale or failed feed must prevent dispatch. |
| 3 · Dec 22–23 · Ontology and evidence | Backend exposes objects, links, source references and decisions. Frontend builds the customer drill-down against a frozen example. QA checks permission boundaries. | Follow hub to order to customer to ticket in both directions. A user from another company sees nothing. API, SQL and screen agree, including records after page one. |
| 4 · Dec 24 · Alternatives | Decision agent compares wait, review and an alternate resource. QA independently enumerates feasible options on small cases. UI exposes assumptions. | Never exceed stock, capacity, time or budget. Show when doing nothing wins. Distinguish exposed revenue, expected lost revenue and net contribution. |
| 5 · Dec 25–26 · Governed action | Backend checks manager identity and version at submit. Adapter writes one sandbox ticket. QA injects timeout, denial and stale evidence. | Denial leaves no write. Timeout triggers lookup before retry. Verify ticket ID and owner from a separate read. Uncertain results stay pending. Local CLI today only rehearses these rules. |
| 6 · Dec 27–28 · Second business and AI | A field service adapter maps jobs and crews. An optional extraction agent parses a delay notice into a proposal. Reviewers label a held-out set. | Reuse the same engine with a different mapping. AI cites source text or abstains. It cannot grant approval. Drop AI from the release if evidence is unreliable. |
| 7 · Dec 29 · Reliability | QA runs fixed seeds, fresh seeds and disruptions. Performance agent records time, memory and concurrent load. Lead reviews every discrepancy. | Separate generator speed from full pipeline speed. Publish tested sizes only. Stop for duplicate writes, leaked records, missed critical cases or unreconciled totals. |
| 8 · Dec 30–31 · Portfolio | Demo agent drafts the walkthrough. Independent reviewer installs from a clean copy. Lead checks privacy, outputs and claims. | Run the full demo twice. Confirm no secrets, client files or unverified savings. Prepare a private release candidate and a two-minute recording. Public posting and outreach are separate decisions. |

## Daily working agreement

1. **Start with one user-visible decision.** Read the latest review, choose the first open gate, reproduce the current baseline. Write down what should happen before writing the feature.
2. **Freeze the handoff.** Agree on field names, types, units, versions, failure behavior and sample input/output. One writer per file. For larger tasks use separate branches or worktrees. A contract change goes through the lead and all affected tests first.
3. **Run parallel work.** Data owns source adapters. Backend owns model and decision functions. UI consumes example responses. QA owns independent fixtures and failure injection. Agents can work on independent modules while another agent is blocked. Integration waits for the agreed interfaces.
4. **Review twice.** The author runs focused tests. A second agent checks the diff and constructs a case likely to break it. The lead runs all tests and follows a real record through the assembled workflow. No model reviews its own output as sole evidence.
5. **Revise with evidence.** Reproduce a failure, write a failing regression test, change the smallest relevant code path, run focused tests, run the whole suite, then retest from a clean checkout. Keep a known-good commit. Revert a faulty change with a new commit. Never erase evidence to make tests pass.
6. **Close the session.** Record what changed, why it works, how to try it, test counts, known limitations and the next open gate. For each phase you should be able to explain one record, one tradeoff and one failure. Mark a blocked gate explicitly.

## Next session — start here

Build two read-only mock endpoints returning the same nine commitments and four accounts in pages of two. Include snapshot ID, expected count, captured time and next cursor. Save a complete pair before publishing any data. Exercise a missing last page, stale tickets, conflicting ID and retry after interruption. Compare against the existing CSV workflow, including C7's two distinct orders. Next, persist normalized data in PostgreSQL with organization-scoped foreign keys and immutable source versions. Preserve SQLite as the offline reference.

**Required now** — Git and Node.js 24. **Next phase** — Python, FastAPI, Pydantic, PostgreSQL and Pytest, with Docker for a reproducible setup. Add React, TypeScript, Next.js and Playwright when the API contract is stable. See [the stack](STACK.md) for deferred tools. No live credentials are needed for the demo.

**Schedule tradeoff** — If integrations take longer, keep one complete, verified flow. Defer AI, additional industries and the largest load test. Do not skip review, replay or readback.
