# RKV operating trial guide

**Four equal priorities** · Commerce, field service, property maintenance and manufacturing. Each gets an independent acceptance decision. Passing one cannot clear another.

**Synthetic only** · Use generated records, fictional identities, stubbed outcomes and isolated local destinations. Do not contact residents, vendors or clients. Do not make a booking, issue a release, spend money or connect customer systems. The [local desk](../lab/desk-server.cjs) simulates ticket effects for commerce only. All four operator trials are advisory.

**Evidence boundary** · The commerce and visit exercises use fixtures from draft `ee33c11`. The integrated [maintenance](../adapters/maintenance.cjs) and [manufacturing](../adapters/manufacturing.cjs) adapters now classify the other two exercises. Both return only ID, decision and reason. Owners, timing, evidence and follow-up below are operator trial requirements. Neither adapter dispatches work. No employee interviews, buyer commitments, financial gains or production service levels are claimed.

## Run a synthetic shift

Assign one participant to make decisions, one to act as the supervisor and one to record errors and times. Where possible use different participants for each role. Use the **participant brief** for the assigned domain, withhold the answer key, then switch owners halfway through the queue. Ask each independently.

- Which event starts the clock? Which promise takes priority even when a case loses money?
- Who owns the record when two systems disagree? Which system proves the work was done?
- What stops a reassignment even when a person looks free? What must the replacement bring?
- Which action sends a message, triggers billing or changes a schedule indirectly? Who can correct it?
- Show one alert you ignored. What evidence would have changed your decision? How many can you review before the deadline?

Capture a generated timeline, field definitions, the simulated decision maker and backup, artificial queue volume by hour, expected outcomes and forbidden actions. Mark every missing input **blocked** and record the role that can supply it. A missing signal must never yield a confident all-clear.

### Participant brief

Use fictional IDs. For each item, record your decision, the condition driving it, the next owner, the supporting record and the deadline. Explain what you would do if the data were stale. These instructions also work when read aloud.

- **Commerce** · Review a 24-hour delay at R1 in [the nine-order exports](../examples/incident/). Decide which customers require one internal review each. Explain one grouped review, one existing ticket and one marginal case.
- **Field service** · Review [nine appointments](../examples/visits/case.json) using the input section only. TECH1 is four hours late. Identify uncovered work and distinguish eligibility for review from a confirmed substitute.
- **Property maintenance** · The synthetic portfolio has five work orders. The fixture below gives priority, active case, access confirmation, contractor travel estimate and minutes until due. Decide whom the coordinator should alert and what must remain on hold.
- **Manufacturing** · Four lots require ten units each. Use quality status, usable available units and active case to decide whether the production planner needs to investigate a shortage. Quality release stays with the simulated quality lead.

#### Desk rules for participants

Use an artificial 15-minute review shift with a handoff at minute 7. Log decisions immediately and record the existing deadline separately. For simulated emergency escalation, route as soon as identified. Do not delay it to the handoff. If a cutoff occurs first, it takes precedence.

- Commerce and field service use fictional US dollars. Convert source cents to dollars. Look only at matching, open commitments that become late after the delay. For visits, only unavailable staff with incomplete coverage qualify. Group by customer. An existing ticket holds the review. Otherwise require 4% of the exposed amount to exceed the review cost ($12 commerce or $30 service). Assume sufficient review capacity in this round.
- In property maintenance, check for emergency first, then an existing case, then confirmed access, then whether arrival is later than the deadline.
- In manufacturing, check for a quality hold before comparing available units with requirements. Only a shortage needs an active case check. Use one case per shortage.
- Use one sentence per record. “At [time] I chose [decision] because [evidence]. [Role] owns [next step] by [deadline]. [Record] will prove the result.” The supervisor can request a correction. A disputed decision remains visible.

#### Property fixture

- P1 · emergency, active case, access unconfirmed, arrival in 90 minutes, due in 30 minutes.
- P2 · routine, active case, access unconfirmed, arrival in 90 minutes, due in 30 minutes.
- P3 · routine, no active case, access unconfirmed, arrival in 90 minutes, due in 30 minutes.
- P4 · routine, no active case, access confirmed, arrival in 31 minutes, due in 30 minutes.
- P5 · routine, no active case, access confirmed, arrival in 30 minutes, due in 30 minutes.

#### Manufacturing fixture

- M1 · quality hold, 12 units available, 10 required, active case.
- M2 · no quality hold, 10 units available, 10 required, active case.
- M3 · no quality hold, 9 units available, 10 required, active case.
- M4 · no quality hold, 9 units available, 10 required, no active case.

### Facilitator verification on Node 24

In the first integrated run, the five files below passed 290 tests together. This subset covers the [independent contract tests](../tests/independent-ops.test.cjs), [maintenance validation](../tests/maintenance.test.cjs) and the three visit suites. All nine property and factory decisions and five follow-up changes also matched the answer keys in a direct run. Run the following from the project root to reproduce the checks. Record the current commit when repeating.

```sh
node --test tests/maintenance.test.cjs tests/independent-ops.test.cjs tests/visits-contract.test.cjs tests/site-visits.test.cjs tests/site-boundary.test.cjs
node - <<'JS'
const assert = require('node:assert/strict')
const property = require('./adapters/maintenance.cjs').assess
const factory = require('./adapters/manufacturing.cjs').assess
const orders = [
  ['P1', 'emergency', true, false, 90],
  ['P2', 'routine', true, false, 90],
  ['P3', 'routine', false, false, 90],
  ['P4', 'routine', false, true, 31],
  ['P5', 'routine', false, true, 30]
].map(([id, priority, openCase, accessConfirmed, etaMinutes]) =>
  ({tenant:'demo', id, priority, openCase, accessConfirmed, etaMinutes, minutesToDue:30}))
const lots = [
  ['M1', true, 12, true], ['M2', false, 10, true],
  ['M3', false, 9, true], ['M4', false, 9, false]
].map(([id, qualityHold, available, openCase]) =>
  ({tenant:'demo', id, qualityHold, available, required:10, openCase}))
const check = (fn, rows, labels) => assert.deepEqual(fn(rows), labels.map((label, i) => {
  const [decision, reason] = label.split('/')
  return {id: rows[i].id, decision, reason}
}))
check(property, orders, ['ESCALATE/EMERGENCY', 'HOLD/OPEN_CASE', 'HOLD/ACCESS',
  'REVIEW/LATE', 'CLEAR/ON_TIME'])
check(factory, lots, ['HOLD/QUALITY', 'CLEAR/SUFFICIENT', 'HOLD/OPEN_CASE', 'REVIEW/SHORTAGE'])
const revoked = {...orders[4], accessConfirmed:false}
check(property, [revoked], ['HOLD/ACCESS'])
check(property, [{...revoked, priority:'emergency'}], ['ESCALATE/EMERGENCY'])
check(factory, [{...lots[0], available:9}], ['HOLD/QUALITY'])
const replenished = {...lots[3], available:10}
check(factory, [replenished], ['CLEAR/SUFFICIENT'])
check(factory, [{...replenished, qualityHold:true}], ['HOLD/QUALITY'])
assert.throws(() => property([orders[1], {...orders[0], etaMinutes:undefined}]))
console.log('Nine cases, five changes and one invalid emergency batch passed')
JS
```

### Facilitator key for property maintenance

Apply the first matching rule. The result describes a queue decision. It never authorizes entry. These are fictional workflow tests, outside any real emergency procedure.

1. P1 → `ESCALATE/EMERGENCY`. Route to the simulated on-call supervisor immediately. Neither the preexisting case nor missing access may hide the escalation.
2. P2 → `HOLD/OPEN_CASE`. The case owner checks the existing record. Keep the unresolved access issue visible and prevent duplicate coordination.
3. P3 → `HOLD/ACCESS`. The property coordinator must resolve access. A late arrival estimate cannot override this hold.
4. P4 → `REVIEW/LATE`. The contractor coordinator compares alternatives for a one-minute miss. No automatic dispatch.
5. P5 → `CLEAR/ON_TIME`. Arrival at the deadline passes this timing rule only. Confirmation of entry or completion requires separate evidence.

Replay P5 with revoked access, then with emergency priority as well. Expect access hold, then escalation. The current adapter rejects duplicate IDs and foreign tenants. It has no portfolio field. Reuse P1's work-order ID in a second portfolio only after implementing portfolio isolation. An invalid estimate, even on an emergency, currently rejects the whole batch. Treat that as a data error. A separate alert path for known urgent signals during failed imports remains unproven. Measure escalation misses, incorrect access clearance and duplicate referrals. Outcome evidence would include a simulated arrival, completion, reopen event and property-scoped maintenance cost record.

### Facilitator key for manufacturing

Use first-match order and whole units. Show the shortfall independently of queue status. A clear material balance does not release a lot.

1. M1 → `HOLD/QUALITY`. Route to the quality lead even though the quantity suffices and another case is open. Repeat with nine available units and expect the same hold.
2. M2 → `CLEAR/SUFFICIENT`. At equality there is no shortage to route. The case owner retains responsibility for any existing case.
3. M3 → `HOLD/OPEN_CASE`. Record a one-unit deficit against the active case without creating a new one.
4. M4 → `REVIEW/SHORTAGE`. Send the one-unit deficit to the simulated materials planner for review. No release or inventory change.

Replay M4 after a one-unit receipt and then add a quality hold. Expect sufficient, then quality hold. Race two synthetic lines for the same available unit. Mark reservation support blocked until the ledger prevents two claims. Measure quality-override errors, wrongly cleared shortages, exact shortfall units and duplicate referrals. Reconcile mock inspection disposition, accepted quantities, scrap and shipments separately.

### Facilitator key for field service

Run from a clean checkout with Node 24. Use a fresh directory for each local pilot. Inspect both the generated report and the independent fixture before discussing a product change.

```sh
node - <<'JS'
const f = require('./examples/visits/case.json')
const { assessVisits } = require('./adapters/visits.cjs')
const { resource, incident } = f.scenario
for (const hours of [2, 3, 4, 5]) {
  const {forecast} = assessVisits({...f.input, ...f.assessment, resource, incident, hours})
  console.log(hours, forecast.lateOrders, forecast.exposedCents)
  console.table(forecast.cases.map(({customer, orderIds, eligible, netCents, reason}) =>
    ({customer, orderIds, eligible, netCents, reason})))
}
JS
```

Give participants the [nine visits](../examples/visits/case.json) **without the expected answers**. Ask what they would do if TECH1 became unavailable for four hours. Capture their decisions before showing the model. The facilitator uses this key.

| Evidence | Expected response | What to watch for |
|---|---|---|
| V1, C1, partial coverage, $1,200 | Put C1 in the review queue on paper. Estimated net is $18 at the demo assumptions. | Can the dispatcher explain the risk and find a supervisor? No backup has been proven available. |
| V2, C2, $900, existing ticket | Check the existing ticket's scope first. Hold even with +$6 modeled benefit. | An unrelated ticket may hide work. A customer-level Boolean cannot resolve the incident. Escalate the ambiguity. |
| V3, C3, $600 | Hold discretionary review at −$6. Ask whether a mandatory obligation overrides that choice. | If it does, capture a policy gap and use the normal escalation path. Do not silently change the fixture. |
| V4 is due exactly after the delay | At four hours V4 is on time. At five hours it joins V1–V3 and C4 becomes eligible. | A local calendar, rounding or cutoff must not turn equality into a missed promise. |
| V5–V9 | Exclude full coverage, a different crew, cancellation, an available technician and completed work respectively. | Check every exclusion, including the other crew and any malformed excluded record. |

At two, three, four and five hours expect **0, 2, 3 and 4** affected visits and **$0, $1,800, $2,700 and $3,700** of exposure. At four hours the $18 estimate for C1 equals $1,200 × 20% assumed risk × 50% assumed recovery × 40% assumed margin less $30 review cost. Vary synthetic margin and intervention assumptions with the finance participant. At 22:45 UTC the sample review window closes. A late review should lead to an explicit manual escalation path in the product. No ticket or visit completion is implied by these forecasts.

### Facilitator key for commerce

Use the fixture's (synthetic) amounts and statuses. Hold C8 for an existing ticket and C1 at break-even. K1 and K5 are late for C7 and form one internal review. K3 is late for C9 and forms a second. K6 is on time at equality. K7 is already late, K8 is cancelled and K9 is on another resource. Five newly late orders for four customers expose $2,093.25 in total. Check all five amounts against the export. Reassign K3 to a different customer without changing its ID and require independent evidence before release. Count incorrect groups, duplicate tasks and ambiguous receipts. An acknowledged ticket still requires a matching destination read.

Run `node lab/pilot.cjs runs/desk-trial-01 9` after creating the parent directory with `mkdir -p runs`. In the resulting `report.html`, trace C7's two affected orders to one ticket, C9 to the other, and the C8 and C1 holds. Locate the lost acknowledgement in `uncertain.json` and match its action key to the receipt in `report.json`. A verified ticket with no outcome stays **outcome unknown**. The service and commerce fixtures reuse IDs with unrelated meanings.

## Design around the person who owns each decision

The [local desk report](../lab/report.cjs) is static. The following screens, interactions and acceptance drills are requirements to evaluate with each role. Record an unavailable interaction as **blocked**. Record a wrong result as **failed**. Never treat a screenshot or a simulated role as evidence that authorization works.

| Owner and question | What to put in their workflow | Trial and required result |
|---|---|---|
| Fulfillment lead · Which lines still need action? | Outstanding units, location, cutoff, coverage and one case per affected customer. | Split an order across locations and replay after cutoff. Shipped units drop out and duplicate referrals stay at zero. |
| Property coordinator · Which request needs a human now? | Severity, current case, access, contractor arrival, remaining time and next owner. Restrict resident details by role. | P1 remains visible even if access is missing. P2 and P3 follow different holds. P4 goes to review, P5 clears only the timing rule. |
| Simulated resident and contractor · Who can see the appointment? | A fictional resident sees only their own request. The assigned contractor sees the scoped work window and current access decision. | Change the contractor, revoke access and retry a stale link. No unrelated unit, resident note or prior access grant is visible. |
| Planner and quality lead · Is this material usable? | Lot and line IDs, hold provenance, available units, shortage, outstanding case and inspection owner. | A quality hold takes precedence even when M1 has a surplus. A planner cannot release the hold. The one-unit shortage on M3 remains visible. |
| Dispatcher · What should I look at first? | Existing schedule board with site, minutes left, uncovered portion, reason, source age and responsible person. Filter to my shift. | Run the four-hour case, then reduce capacity to zero. Exposure stays visible, no unauthorized assignment appears, and every urgent hold has an owner. |
| Technician · Can I do the job? | Mobile work order with location, required qualifications, tools, travel window and a decline reason. Limit invoice and unrelated customer data. | A booked worker lacks the required credential. Another is offline and receives a cancellation during sync. Neither becomes a confirmed replacement. Escalate to dispatch. |
| Service desk · Has someone already contacted them? | Existing incident, linked orders, prior contacts, notification impact and private note preview. | Give C2 one relevant and one unrelated ticket in separate trials. The first links to existing work, the second requires an explicit decision. No duplicate or customer message. |
| Shift supervisor · Which trade-off may I approve? | Exact change, evidence version, cost, alternatives, expiry, conflicts and reject or reassign controls. | Change the job after review, revoke the manager, and let two sites request the same backup. Deny stale authority. At most one reservation may succeed. Current site write guard must stay on. |
| Next shift · What is still unresolved? | Handoff queue sorted by unowned items, deadlines and ambiguous writes, with next owner and last check. | Kill the worker after a desk commit. A new operator finds the same key, reads back the record and records a disposition. No blind retry, silent disappearance or reset of the clock. |
| Data steward · Can I defend the customer link? | Source IDs, effective dates, record versions, reconciliation totals and quarantine owner. | Reassign K3 from C9 to C7 while keeping IDs valid. Require independent ownership evidence or quarantine. Replay an old page and a deletion. Do not publish a partial result. |
| Finance · Did we improve margin? | Separate exposed value, expected contribution, verified work, completion, invoices, credits and collections. | Mark a job complete, then reverse its invoice. Reconcile both events to the ledger. Report the reversal separately and exclude unproven recovery. |
| IT and security · Who can see or act? | Identity-provider binding, scoped tools, role and site policies, revocation, access history and redacted exports. | Reuse IDs in two tenants. Move an employee between sites mid-session. Revoke a worker and restart. Old links, search, exports, logs and pending actions must respect the new scope. |
| Reliability lead · How do I stop and recover? | Feed lag, queue age, failures, retry budgets, pause dispatch, independent verification and restore instructions. | Drop an acknowledgement, pause the worker, restore a backup into isolation, reconcile against the desk, then resume. Verify zero lost approved intents or duplicate effects. |
| Auditor and agent owner · Why did this happen? | Decision history with policy, actor, model version, redacted evidence, tool, decision, receipt, outcome and reversals. | Reconstruct a decision after a policy change. Replay a misleading note, fabricated evidence and an unavailable model. No new privileges or automatic release. Preserve mandatory work and log the fallback. |
| Executive sponsor · Should another site adopt this? | One page showing incremental margin, backlog, missed commitments, adoption, overrides and exceptions by site and shift. | Compare with a matched untreated shift. A positive forecast alongside flat verified performance must produce an inconclusive or negative recommendation. |

### Product behavior to specify before development

- Provide saved role views over the same decision ID. Changing a display filter must never confer authority. Keep the source system accessible with a permission-checked link.
- Display **who needs to do what by when**, in local time with the zone. Include the last verified source timestamp. Distinguish unknown, blocked, no impact and outdated data. Do not turn a failed refresh into an empty queue.
- Ask a keyboard-only user and a screen-reader user to inspect a hold, reject a proposal, recover from a refresh and find a changed status. Test visible focus, non-color cues, announced updates, zoom and mobile reflow. Include the generated report and exported evidence in the review.
- Keep a versioned tenant policy for business calendar, currency, identifiers, ticket scope, roster, limits, mandatory exceptions, allowed actions and escalation owner. Test a proposed policy against historical decisions, show the changed cases to the owner, approve a version, then rehearse rollback. No silent cross-client defaults.

## Vary the business, then the scale

These are domain-specific acceptance scenarios. The shared [simulation profiles](../demo/core.js) alone cannot prove their results. Use generated inputs throughout. Software and professional services remain additional research examples outside the four-priority trial.

| Business | Source of truth and user | Decisive contrast | Outcome proof |
|---|---|---|---|
| Commerce | Fulfillment lines and warehouse events · dispatch lead | Split three units across two locations. Two already shipped. Only one remains exposed. An accepted fulfillment request may block a move. | Carrier acceptance, final delivery, cancellations and refunds by line. |
| Field service | Work order, bookings and roster · service manager | Compare partial coverage with a fully qualified replacement. A free slot with insufficient travel time stays infeasible. | Signed visit, repeat visit, invoice posting and payment. |
| Property maintenance | Work-order queue, access record and contractor estimates · property coordinator | An emergency remains visible despite an active case and missing access. A routine job cannot skip access checks to meet a deadline. | Mock entry confirmation, attendance, completion and repeat requests. |
| Software | Entitlement, contract and provisioning audit · support lead | Same outage for two clients, one with a paused service clock. Reopen the ticket. Follow each contract's resume rule before ranking. | Successful access in the right tenant and separately reconciled credits. |
| Manufacturing | Lot, routing, materials and inspection record · planner and quality lead | A line has time but lacks a component, or a lot is on quality hold. Neither is ready to promise. Never authorize release from forecast alone. | Quality disposition and accepted delivery quantity with scrap separately tracked. |
| Professional services | Project tasks, bookings and fee schedule · engagement lead | A booking covers eight hours but only four are available before the review cutoff. Independence or conflict restrictions override apparent availability. | Signed deliverable, acceptance date, invoice and collection. |

### Freshness and scale scorecard

Apply **each** tier separately to **each** priority workflow. One record means a fulfillment line, visit, property work order or production lot respectively. Generate at least one matching case for every reason in each tier and embed the hand-checked cases above. Report an unsupported tier as **blocked**. Small samples cannot demonstrate enterprise capacity.

Proposed synthetic acceptance targets follow. The 95th percentile (p95) is the elapsed time by which at least 95% of expected decisions must be visible. Age is decision time less the oldest required source's verified observation time. Measure source lag separately using source commit and observation times. Reject an expired, missing or future timestamp. At the maximum age the snapshot is still valid unless its explicit expiry is earlier or equal to decision time. Inject one stale dependency at a time and preserve a separate urgent or quality warning while the underlying recommendation is blocked.

| Domain | Oldest allowed observation | Proposed p95 source change to visible decision | Count at every tier |
|---|---|---|---|
| Commerce | 5 minutes for orders, ownership and tickets | 60 seconds | Wrong customer joins, duplicates and missed cutoffs per affected order. |
| Field service | 2 minutes for roster, bookings and coverage | 30 seconds | Unqualified proposals, double bookings and missed interventions per uncovered visit. |
| Property maintenance | 1 minute for priority, case, access and contractor events | 10 seconds for escalation, 30 seconds routine | Missed emergencies per emergency, false access clearances per unconfirmed request, duplicate referrals per open case. |
| Manufacturing | 1 minute for inspection, stock, reservations and shortage cases | 15 seconds for holds, 60 seconds other changes | Quality bypasses per held lot, false clearances per shortage and absolute shortfall-unit error. |

For every row test age at limit minus one second, at the limit, and one second beyond. Increase input rate to twice the forecast peak for ten minutes, then drain the queue. Measure records per second, p50/p95/p99 latency, stale fraction, oldest pending age, peak memory, source calls, human review time and cost per correctly classified case. Include missed and timed-out decisions in the denominator. Treat zero eligible examples as **unrun**. Require zero incorrect hand-checked decisions, unauthorized effects, quality bypasses, missed emergency escalations or cross-scope exposure. Flag the timing target as unmet if more than 5% exceed it or never appear.

| Trial tier | Proposed workload | Required proof before increasing scope |
|---|---|---|
| One team | 1 site, 250 then 10,000 records, two shifts, 1–5 concurrent reviewers | One person hands off to another. No self-approval. If there is no second reviewer, operate read-only. Record requests, peak memory and task time. |
| Regional | 5 sites, 2 time zones, 10,000 then 100,000 records, 25 reviewers | Overlapping IDs, daylight-saving changes, same backup contested across sites, regional access change, one slow feed and uneven bursts. Measure unaffected sites separately. |
| Large operator | 50 sites, 2 independent tenants, 100,000 then 1 million records, 100 reviewers | Run mixed arrivals, corrections, concurrent claims, quota pressure, deployment rollback and restore under load. Demonstrate bounded queues and retained isolation for the quieter tenant. |

The persistent HTTP demo stops at 10,000 records. The [separate storage trial](VOLUME.md) checks a synthetic change feed. It does not time the complete workflows, human review or concurrent customer requests. The larger end-to-end tiers need an upgraded pipeline. A separate 10-million-record stress trial should follow profiling and a resource budget. Reserve a disposable environment. Stop before exhausting storage or starving other workloads. Record generated volume, simultaneous users and tenants independently.

## How to judge the pilot

Agree targets with the operations owner **before** viewing results. The following numbers are starting proposals. They are neither existing measurements nor industry standards.

1. **Synthetic replay.** Two role players independently label an unseen generated chronological sample including every known critical incident, ordinary no-action cases, and excluded records. Have a third reviewer resolve differences. Freeze labels before tuning. Count true positives, missed cases, false alarms, correct holds and unsupported suggestions per site and shift. A critical miss, wrong owner or unauthorized effect blocks release. Report denominators and uncertainty even when no error was observed.
2. **Observed usability.** Recruit at least five role players per priority workflow where available. Counterbalance the old workflow and RKV on equivalent cases. Aim for ≥90% correct routine decisions without prompting and at least 20% less median handling time. Require every participant to recognize a stale case and a lost response. Small samples guide redesign and cannot establish population performance.
3. **Shadow simulation.** Generate two complete weekly cycles including peak hours and at least one handoff per shift. Extend the trial if critical cases are rare. Keep writes disabled. Log every recommendation, including skipped, rejected, abstained and overridden cases. Investigate abstentions and compare the deterministic fallback with optional model assistance on the same cases.
4. **Timed reliability trial.** Measure event-to-visible time from source commit through the user interface, approval-to-verified time from signed decision through independent read-back, and recovery until all unknowns are resolved. Retain p50, p95, p99, maximum, timeouts, sample size, resource usage and cost by tier. Use the sector visibility limits above. For the local commerce desk only, propose p95 approval-to-verification ≤2 minutes. A missed mandatory cutoff is a failure even if percentiles pass. Preagree the recovery deadline and allowed data loss, then restore and prove them.
5. **Local sandbox and stop drill.** Exercise duplicate events, delayed visibility, expired retry protection, rejected fields, concurrent edits, credential rotation and notifications. Require zero duplicate, wrong-scope, unapproved or silently lost actions. A disputed receipt must stay unresolved with a named owner. Confine simulated effects to the local commerce desk. Any real connection would require a separate review. Suspend new dispatch immediately on any scope or receipt mismatch. Keep read-back available.
6. **Business simulation.** Compare generated matched shifts while protecting mandatory service. Use the difference in verified completion rates × eligible volume × incremental contribution per completion. Deduct extra labor, intervention, implementation allocation, infrastructure, support and error costs exactly once. Report refunds, incomplete follow-up, adverse outcomes and differences in case mix. Have the finance role reconcile the simulated ledger. Generated gains do not establish business impact or justify a rollout.

### One-page score sheet

Use one copy per workflow, scale tier and shift. Save the supporting run details with it. A high average cannot offset a mandatory failure.

- **Identity** — workflow _____ · scale _____ · shift _____ · facilitator _____ · independent reviewer _____
- **Coverage** — expected decisions _____ · correct _____ · wrong _____ · missing _____ · unsupported _____ · unexpected extra decisions _____
- **Critical checks** — missed escalations _____ · wrong holds or releases _____ · incorrect ownership _____ · duplicate effects _____ · stale all-clear decisions _____
- **Speed** — total due _____ · visible by target _____ · late or missing _____ · oldest unresolved case _____ · median operator time _____
- **Handoff** — first unresolved case _____ · next owner _____ · duty deadline _____ · evidence needed _____
- **Decision** — pass, fail, blocked or unrun _____ · reason _____ · correction owner _____ · retest reference _____

Count each expected decision once as correct, wrong, missing or unsupported. The four counts must sum to expected decisions. Score extra decisions separately. A missing answer fails the case. An unavailable capability blocks the case. Fail the workflow if any critical trial fails. Otherwise a blocked or unrun critical trial prevents a pass. Without evidence of the simulated business outcome, mark it unknown.

### Evidence for every run

Record run ID, commit, environment, generated fixture and seed, policy version, model and cost if used, site, role, test owner, preconditions, expected answer, observed answer, elapsed time, evidence link, blocker, correction owner and final disposition. Use **pass**, **fail**, **blocked** or **unrun**. Keep the first failed evidence alongside the retest and an independent review. In the daily review, start with unknown writes and missed obligations. A blocked critical trial keeps the corresponding feature disabled.

### Independent review of the trial guide

A facilitator can use the decision keys without reading code or interpreting color. The participant section separates inputs from answers. Print or read only that section for a blind exercise. For the file-based cases, distribute only the commerce CSVs and visit input fields. Offer all figures as plain text, keep the site and time zone audible and provide the timing tables in a linear format on request.

Before signing off, a second reviewer should score each case from the participant record alone. Require the reviewer to identify the decision owner, the reason, when to stop, and the proof of completion. Record **unclear** fields as blocked, revise the wording and repeat with a new reviewer. Test keyboard, screen-reader, zoom and narrow-screen navigation on the actual delivery surface. A document structure check cannot certify the interface or actual operator comprehension.

## Operating references

These sources describe the workflows or evaluation methods behind the proposed trials. They do not validate RKV or establish what a particular customer has purchased.

- Property Meld [resident presence and permission to enter](https://help.propertymeld.com/hc/en-us/articles/45926198768147-Global-Resident-Presence-Required-Settings) and [AppFolio role portals](https://www.appfolio.com/login) inform the separation of resident, contractor and property management views. Emergency precedence is the synthetic RKV contract.
- Microsoft [inventory blocking](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/inventory-blocking) explains quality-related restrictions. The four manufacturing outcomes above are the synthetic RKV contract.
- Microsoft Dynamics 365 Field Service [schedule assistant](https://learn.microsoft.com/en-us/dynamics365/field-service/schedule-assistant), [work order and booking lifecycle](https://learn.microsoft.com/en-us/dynamics365/field-service/work-order-status-booking-status) and [invoice posting](https://learn.microsoft.com/en-us/dynamics365/field-service/post-work-order-invoice) inform feasibility, handoff and billing checks.
- [Shopify fulfillment order moves](https://shopify.dev/docs/api/admin-graphql/latest/mutations/fulfillmentordermove) and [Zendesk asynchronous creation](https://developer.zendesk.com/documentation/ticketing/managing-tickets/improving-performance-by-creating-tickets-asynchronously/) inform split records and delayed read-back.
- Atlassian [SLA calendars](https://support.atlassian.com/jira-service-management-cloud/docs/set-up-sla-calendars/) and [clock conditions](https://support.atlassian.com/jira-service-management-cloud/docs/set-up-sla-conditions/) inform service deadlines.
- Microsoft [operations scheduling](https://learn.microsoft.com/en-us/dynamics365/supply-chain/production-control/operation-scheduling-options) and [resource reconciliation](https://learn.microsoft.com/en-us/dynamics365/project-operations/resource-management/resource-reconciliation-overview) inform resource and material constraints.
- [Microsoft Entra lifecycle workflows](https://learn.microsoft.com/en-us/entra/id-governance/what-are-lifecycle-workflows) inform changes in authority. The [NIST AI RMF Core](https://airc.nist.gov/airmf-resources/airmf/5-sec-core/) informs independent evaluation and monitoring.
- [Google SRE on service-level objectives](https://sre.google/workbook/implementing-slos/) informs the user-facing timing measures. [WCAG 2.2](https://www.w3.org/TR/WCAG22/) informs keyboard, status, color and reflow checks. These checks are a subset of a full accessibility assessment.
