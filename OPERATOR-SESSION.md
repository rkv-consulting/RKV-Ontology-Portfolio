# RKV operator trial · observer copy

**Human acceptance is unrun.** Use a separate sheet for each business, shift and tier. Use invented records only. Keep the guide and answer keys away from participants. Stop all real-world activity. No customer contacts, bookings, releases, purchases or changes to live accounts are part of this trial.

## Preparation

1. Record the exact build and test setup. Assign an operator, receiving supervisor and recorder. Prefer separate people. Aim for at least five participants per business. With only one reviewer the exercise stays read-only.
2. From the root of the disposable candidate run `node lab/operator-pages.cjs > shift.html` in a fresh working copy. Open the resulting local file in a browser. This six-item practice shift includes advisory queues and a fictional supervisor warning. Discard the snapshot and any downloads after the session. It cannot update an open page, accept actions or prove service-level timing.
3. For scoring, supply fresh unseen cases with matching baseline and candidate versions. Keep the labels and run logs private. Two independent reviewers label source facts first. A third resolves disagreements. Freeze the labels and timing targets before comparing outcomes. Alternate which interface participants see first. The practice shift and published examples do not count toward blinded results.
4. For case-specific snapshots call `renderOperatorPage(pages, principal, {at, zone, page, pageSize, assignments, warnings})` from `lab/operator-pages.cjs`. Use the frozen, role-appropriate data for every page. Pages begin at 1, the default size is 100. The export contains only the current page. A facilitator must regenerate snapshots for pagination and ownership changes. Never pass unverified identity data. Provide tenant, domain, item id, lineId where applicable, owner, observedAt and dueAt on each assignment. Times are UTC milliseconds. Supply unresolved warnings only from the correct tenant's property store, add its trusted tenant externally, and scope supervisors to permitted portfolios. If the required data or interface is absent, mark the affected task blocked.

## Participant handout — give only this section to participants

You have a fictional 15-minute shift. At minute seven, hand unresolved work to the next person without resetting its deadline. Identify urgent work as soon as it appears. Explain your decision, who acts next, the due time including zone, the evidence you relied on, and how you would verify the outcome. Explain how you handle missing or contradictory records. Nothing here authorizes a real action.

- **Commerce.** R1 is delayed 24 hours. Use the supplied orders and accounts. Identify affected open orders, group by customer and explain what changes if the account owner changes.
- **Field service.** TECH1 is delayed four hours. Use only the supplied appointment details. Identify newly late work with unavailable staff and incomplete coverage. Explain how you choose between two competing requests for a replacement.
- **Property.** Review priority, existing case, access status, expected arrival and due time. Find the most time-sensitive request and explain what to do if an import was rejected.
- **Manufacturing.** Each lot requires ten units. Check quality status, available quantities and any existing case. Explain what happens when a single additional unit is received.

For commerce and service, consider only commitments meeting the promise before the delay and missing it afterward. Compare 4% of the grouped exposure with a $12 commerce or $30 service review cost. Review only if the amount strictly exceeds cost and there is no existing ticket. For every business, distinguish a recommendation from a completed action.

Use the keyboard to open a row, find its supporting information and locate the next owner. Show how you would handle a missing response, an outdated record or a dispute. Inspect the evidence download. Say when an item cannot be decided from available information.

**End of participant handout**

## Observer procedure and score sheet

Run once with keyboard-only navigation, then with a screen reader, zoom and a narrow viewport. Observe focus order, spoken statuses, local time and fallback behavior. At the handoff, have the incoming person explain the oldest unresolved item before receiving help. Record missing controls, including rejection or refresh, as blocked. Supply a stale dependency, then a missing acknowledgement. Record each response before revealing any expected result.

| Session | Entry |
|---|---|
| Build, domain, site, tier, zone and seed | |
| UTC start, shift and approved targets | |
| Operator, receiving supervisor, recorder and independent scorer aliases | |
| Baseline/candidate order and accessibility setup | |
| Evidence and approved frozen answer key references | |

Duplicate one row per item and per method.

| ID / method | First seen / decision time | Decision and evidence | Owner and cutoff | Outcome proof | Prompts / access issues | Score |
|---|---|---|---|---|---|---|
| | | | | | | |

Expected ___ = correct ___ + wrong ___ + missing ___ + unsupported ___. Extra decisions ___. Missed emergencies ___, wrong owners ___, wrong releases ___, duplicate effects ___, stale all-clears ___, out-of-scope disclosures ___. Oldest unresolved item ___, outgoing owner ___, incoming owner ___, deadline ___, follow-up evidence ___.

Count unprompted correct routine decisions over all expected routine decisions. Compare median handling times on equivalent cases. Proposed targets are at least 90% correct routine work, 20% less median handling time, and recognition of stale data and lost responses by every participant. Agree on targets before testing. A critical error fails the affected workflow. Missing capability blocks the decision. An unobserved critical task prevents acceptance. No result in one business clears another.

Disposition ___ (pass, fail, blocked, unrun). Reason ___, reviewer ___, correction owner ___, original evidence ___, retest reference ___.
