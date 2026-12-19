# RKV | Enterprise deployment design

See [the batch implementation](PILOT-V2.md) for the controls tested so far. This document describes the deployment target.

**Current decision • Demonstration only.** [The lab audit](HTTP-LAB.md) separates measured behavior from proposed work. The next product is an operations review queue for one authorized customer. It should be useful with all language models switched off.

## 1. Give the customer one repeatable installation process

A customer connects existing sources and selects an outcome, such as protecting scheduled visits after a crew cancellation. The installation produces a versioned record of how this customer works. Map the company once, then reuse verified mappings across decisions.

| Step | Installer behavior | Evidence before enabling the next step |
|---|---|---|
| Inventory | Ask the process owner to walk through one incident. Identify the authoritative system for the promise, dependencies, owner, money, permission and proof of completion. | A reverse trace from a paid or cancelled item to its original promise. |
| Connect | Offer a read-only file import, database view or approved API connector. Identify tenant and environment from the authenticated connection. Discover supported objects, scopes, quotas, pagination, update markers and deletes. | A capability report. Unsupported writes default to recommendation-only. |
| Map | Suggest field matches, resolve account and location IDs, normalize time zones, currency and status. Have the data owner sign off on ambiguous definitions. | Hand-labeled matches and nonmatches. Quarantine unmatched rows. Never silently merge by name alone. |
| Reconcile | Do a bounded initial backfill. Compare independent source totals, IDs, ownership samples and watermarks. Track deleted rows and late corrections. | A source owner can reproduce the same totals and explain discrepancies. Partial runs cannot replace the last good view. |
| Configure | Agree incident trigger, required coverage, time window, owner, allowed action, review budget, deadlines, escalation and stop controls. | A versioned policy plus approved examples where the correct response is to do nothing. |
| Replay | Run historical incidents using only information available then. Compare with operator labels and the old process. | Every critical miss explained, workload acceptable to the customer and exceptions assigned. |
| Roll out | Observe changes without writing, try the receiving sandbox, then authorize a limited internal action. | A signed scope with named operators, rollback owner, limits and measurable outcome. |

A legacy application with only a nightly spreadsheet cannot support minute-by-minute intervention. Offer next-day reconciliation. If a vendor exposes no sanctioned write path, provide a review queue with direct links to the records and request human completion.

### Two installations that exercise reuse

| Common concept | Commerce | Field service |
|---|---|---|
| Commitment | Fulfill an order line before a carrier cutoff | Complete a booked visit within a time window |
| Dependency | Reserved stock, hub and pickup route | Crew assignment, required skill and location |
| Event | Pickup cancelled for a specific route and time | Qualified technician calls out for a shift |
| Edge that proves impact | This line requires the disrupted pickup | This visit needs the absent worker and lacks confirmed coverage |
| Invalid shortcut | Every order in the warehouse is late | Every visit in the ZIP code is affected |
| Internal response | Dispatch lead reviews alternate fulfillment | Scheduler verifies a qualified replacement |
| Outcome | Carrier acceptance, actual delivery and cancellation | Completed visit and linked invoice payment |

The second installation is the portability test. Record new connector code, mapping time, rule changes and reused tests. Reuse the approval, evidence and delivery logic. Expect different scheduling and recovery rules.

## 2. Build the operational model

Begin with a PostgreSQL service and a separately authorized worker. Introduce a workflow engine only when durable timers, retries and cross-team approvals justify it. The current SQLite files remain a reproducible local reference.

- **Source history.** Store tenant, connector instance, external key, source version, event time, observation time, deletion marker and payload reference. Stage each batch. Save cursor and publish the version together after reconciliation. Rebuild from the previous checkpoint on a failed import. Record per-source lag, clock skew and permitted cross-feed skew. A new export timestamp alone cannot prove the underlying system was current.
- **Objects and links.** Represent organization, resource, incident, commitment, customer, case, owner, action and outcome. Each link records valid dates and its supporting source records. Bind every primary and foreign key to the tenant. Keep historical links so a reassignment does not rewrite an old decision. Preserve individual order lines, partial shipments, split visits, revisions, time zones and currency units.
- **Evidence.** Link each decision to the exact snapshot vector, policy version, affected and excluded records, economic assumptions, rejected alternatives, deadlines and reason codes. Partition storage and index dependency edges by tenant, resource and validity. A changed order updates only its dependent cases.
- **Decision.** Separate overdue recovery from prevention. Apply mandatory service and contractual obligations before discretionary economics. Compare alternatives including no action. Enforce labor, inventory, qualifications, budget, location and time constraints. Reserve shared capacity atomically. Use per-case calibrated probabilities and record uncertainty. If waiting or requesting missing information has greater value, surface it.
- **Execution.** Persist approved intent, budget reservation, queue event and trace reference in one transaction. Workers claim a lease with fencing, recheck scoped permissions, source versions and remaining capacity, then call one adapter. Leases do not establish whether an external effect occurred. Resolve unknown results before another create. Keep audit history, approval expiry and execution receipts separately from outcome data.
- **Isolation.** Authenticate employees through the customer's identity provider. Bind service identities to tenant, tool and environment. Enforce tenant and object access on every call and in the database, including logs, exports, retrieval indexes and caches. Separate secrets from model context. Support revocation, encrypted storage and transport, audit retention, deletion, redaction, backups and restore drills.

## 3. Manage agents as supervised workers

Use a registry for every worker. Store its owner, purpose, tenant, allowed data, permitted tools, approval limits, model and prompt version if any, deployment version, spend limit, evaluation results and active/paused/revoked state. A supervisor owns escalations even if the worker is unavailable. Check the registry at tool execution. A model cannot grant itself capabilities.

| Worker | Trigger and inputs | Tool and output | Escalate when |
|---|---|---|---|
| Intake service | Webhook, scheduled change sync or backfill | Validate, deduplicate, stage, publish a complete version | Missing pages, drift, stale dependencies or source disagreement |
| Interpretation agent, optional | Unstructured delay notice | Extract incident candidate, quote the supporting passage, attach resource ID options and time | Unknown resource, conflicting date or missing source. Treat embedded instructions as data. |
| Impact service | Authorized incident and records | Traverse valid links, compute affected IDs, give reasons for exclusions | Ambiguous dependency or incomplete coverage |
| Planning service | Impact, capacity, policy and alternatives | Rank feasible options with input evidence and deterministic money calculations | No feasible option, expiring deadline or conflict with mandatory work |
| Explanation agent, optional | Authorized case and cited records | Answer a user's question or draft a concise proposal. A tool validates returned evidence IDs. | Unsupported claim or inaccessible record. Abstain. |
| Human supervisor | Exact action preview, cost and deadlines | Approve, reject or request correction via authenticated session | Exceptional cost, wide scope or changed intent |
| Dispatcher service | Approved queued item | Invoke a narrowly scoped adapter with the approved fields | Revocation, expired evidence, quota or ambiguous response |
| Verifier service | Pending write or provider event | Look up external ID and match tenant, owner, target, state and fields | Missing, conflicting or overdue receipt |
| Outcome analyst | Delivery or invoice events | Reconcile completion and report actual value against baseline | Unlinked outcome, delayed payment or uncertain attribution |

**Supervisor view.** Put expired obligations, unresolved writes and unowned work at the top. Show case, priority, time left, last successful step, blocking reason, worker, accountable human, next action and evidence. Drill into run ID, parent event, principal, model version, tool, cost, latency, policy decision, attempt number, correlation key and redacted input/output references. Log externally visible decisions and evidence. Prompt text may contain confidential data. Give managers pause, cancel-before-send, reassign and reconcile controls. A pause must stop new dispatches while preserving readback for already-sent work.

**Model evaluation.** Compare each permitted model on the same held-out incidents. Measure correct resource, correct time, evidence support, appropriate abstention, unauthorized tool requests, latency and cost per accepted proposal. Include misleading instructions inside notes and records belonging to other tenants. Keep a deterministic fallback. Do not send private customer data to other development agents or model providers without the customer's authorization.

## 4. Specify each action before enabling writes

For the initial internal review tool the caller selects a visible case. The server resolves a tenant, immutable incident identity, destination account, action type, exact order set, owner, evidence hash, budget, latest execution time and stable logical key. Show the exact change and downstream effects to the reviewer. Never expose raw credentials, arbitrary SQL, an arbitrary URL or editable tenant IDs to the model.

The live key should include destination account and logical action identity. Store payload and evidence versions separately. An edited proposal invalidates approval. A repeated proposal must not create a fresh logical key for the same intent. A deliberate second action requires an explicit supersession record and reconciliation of the first.

| Destination behavior | Adapter response |
|---|---|
| Definitive rejection before application | Log reason, release reservations as appropriate and return for correction. |
| Acknowledged or scheduled | Record provider ID or job ID, poll or consume events, then read the destination record. |
| Timeout after possible application | Hold as unknown, look up by provider ID or durable correlation key. Only retry the identical payload if safe under this provider's current guarantees. |
| Missing or conflicting evidence | Quarantine, alert accountable owner and reconcile. Never report success from an HTTP status alone. |
| Verified but wrong business action | Stop further writes. Propose a separate authorized compensation, such as a correction or closing an internal ticket. Some actions are irreversible. |

**Examples.** Zendesk ticket creation keys expire after two hours. Its asynchronous API can return an ID before completion and a lookup can return 404 while still processing. Inspect job status and ticket fields. Test notification rules before calling a ticket internal. Salesforce external-ID upsert can insert when there is no match. Use update-only semantics when the intent is to patch an existing object. The local desk deliberately has stronger duplicate protection than many providers.

## 5. Earn the first production pilot

| Gate | Work and owner | Required evidence |
|---|---|---|
| A · Independent data | Claude Code owns a second connector and a changed-record feed. Hermes generates independent expected cases from operator-approved rules. | Detect a plausible wrong customer even when source checksums agree, or quarantine when ownership is unverifiable. Demonstrate missing deletes, delayed events, version conflicts and restart. |
| B · Work queue | Codex owns tenant-scoped persistence, activity views and permissions. Customer provides a role matrix. | Two isolated tenants with overlapping IDs, denied cross-tenant calls and exports, role revocation, replay and restore. No partial publish. |
| C · Shadow operation | Operator labels history and observes live recommendations with writes disabled. | Record false alarms, missed mandatory work, review minutes, coverage and decision latency against a customer-agreed threshold. Explain each critical miss before advancing. |
| D · Provider sandbox | One integration owner plus an independent reviewer verifies one internal ticket operation. | Inject timeouts before and after commit, duplicate events, simultaneous workers, crash and restart, changed permissions, missing receipt, stale approval and quota exhaustion. No duplicate or unauthorized changes. Exercise stop and recovery. |
| E · Limited live pilot | One named manager, one team, one destination and one capped action type. | Begin with human approval for every write. Stop on scope or receipt discrepancies. Measure verified actions and completion separately. Expand only if measured incremental contribution exceeds operating cost. |

**Efficiency target.** Agree a decision deadline from the actual operating window. Measure change-to-decision and approval-to-verification p50/p95/p99, oldest pending item, source lag, requests and dollars per verified outcome. Load-test simultaneous tenants, realistic limits, a busy customer, restarts and backlog replay. Rate-limit each destination and tenant independently. Batch reads and bound retries. Never use an LLM call per database row.

**Commercial test.** For comparable eligible cases, estimate incremental completions versus the existing process, multiply by contribution per completion, subtract labor, intervention, integration, infrastructure and support. Include errors and negative outcomes. Avoid claiming all exposed revenue as recovered revenue.

## Primary references

- [Zendesk ticket creation and key lifetime](https://developer.zendesk.com/api-reference/ticketing/introduction/)
- [Zendesk asynchronous ticket verification](https://developer.zendesk.com/documentation/ticketing/managing-tickets/improving-performance-by-creating-tickets-asynchronously/)
- [Salesforce external ID upsert behavior](https://developer.salesforce.com/docs/platform/api-rest/guide/resources-sobject-upsert-patch.html)
- [AWS transactional outbox guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)
- [Microsoft Entra agent ownership and sponsorship](https://learn.microsoft.com/en-us/entra/agent-id/agent-owners-sponsors-managers)
