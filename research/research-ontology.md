# From a business record to a verified action

**Start with the product recall example.** It answers the question that a dashboard leaves open. After identifying affected customers, can an operator create only the missing support work and prove that the support system received it?

This review covers three independent open-source projects. I read the linked source, tests and documentation without installing or running the repositories. Counts below come from the projects’ own examples. The proposed RKV designs and acceptance tests are independent recommendations. Branch links may change.

## 1. Operational Ontology — follow one action all the way through

[gura105/operational-ontology](https://github.com/gura105/operational-ontology) · TypeScript · MIT

**What the example does.** The [recall walkthrough](https://github.com/gura105/operational-ontology/blob/main/examples/recall/README.md) uses two fictional order systems and a support database. A recalled product appears in 31 shipped orders belonging to 10 distinct customers. Three already have tickets for this product. The demo creates seven tickets, deliberately tries a duplicate and reloads the source data. It verifies ticket coverage for all 10 customers. Whether someone actually contacted them or replaced their purchases remains unknown.

| Source reviewed | What to follow |
|---|---|
| [examples/recall/ontology.ts](https://github.com/gura105/operational-ontology/blob/main/examples/recall/ontology.ts) | The action checks that the product exists, the customer lacks a matching ticket and at least one shipped order contains that product. It proposes a ticket and its link to the customer. |
| [examples/recall/support-adapter.ts](https://github.com/gura105/operational-ontology/blob/main/examples/recall/support-adapter.ts) | The adapter checks the proposed edits and persists the ticket with its customer and product references in one database insert. |
| [examples/recall/scenario.test.ts](https://github.com/gura105/operational-ontology/blob/main/examples/recall/scenario.test.ts) | Tests cover duplicate requests, tickets for a different product, changes at the source, audit entries and recovery after reloading. |
| [src/core.ts](https://github.com/gura105/operational-ontology/blob/main/src/core.ts) | The shared runtime separates object and link definitions, action parameters, preconditions, proposed effects and source writes. |

**Boundary.** The [runtime notes](https://github.com/gura105/operational-ontology/blob/main/README.md#scope-and-declared-behavior) describe self-declared callers, synchronous execution and potential divergence if the source accepts a change but the local commit fails. The three databases do not share a transaction. An agent and a staff application can call the same action even without putting a model in charge of enforcement.

**RKV adaptation.** For a service cancellation, follow the affected visit to the customer and check for an existing rescheduling case tied to that visit. Create only the missing case. Read back its ID and owner. Track customer contact and completed service separately.

**Acceptance test.** An employee creates the same task between preview and submission. The second attempt should find or reconcile the existing task, record the reason, and leave exactly one task in the destination. Two different visits for the same customer should still be eligible for separate tasks.

## 2. OpenFoundry — expose the model to an application

[Przyval/openfoundry](https://github.com/Przyval/openfoundry) · TypeScript · Apache-2.0

**What the source shows.** In [services/svc-ontology/src/routes/v2/ontologies.ts](https://github.com/Przyval/openfoundry/blob/master/services/svc-ontology/src/routes/v2/ontologies.ts), the full-metadata route checks read permission and gathers the ontology, object types, action types, links and interfaces. A caller can request extra action details. The code derives create and modify operations from the entities an action declares it affects.

**What the documentation describes.** The [feature inventory](https://github.com/Przyval/openfoundry#working-features) describes a local emulator with 47 pest-control records across seven object types, technician assignments, eight link types and four action types. Its [API guide](https://github.com/Przyval/openfoundry#api-compatibility) documents separate validation and application endpoints. The [service list](https://github.com/Przyval/openfoundry#running-services) places actions, objects and functions in distinct services and says the default startup script leaves the webhook service inactive. I reviewed the metadata route, not the complete execution service or its SDK compatibility claims.

**Boundary.** The source leaves property-level parameter mappings empty and can omit a modification rule when a matching parameter is absent. A catalog can describe which object could change without proving the exact fields an action will update. The preview should come from the actual action handler and current data.

**RKV adaptation.** Give each application the same catalog of valid actions. A dispatcher looking at an interrupted appointment could preview the replacement technician, changes to the calendar and affected customers. Recheck authority and availability at submission. Start with one application and separate modules. A service per module can wait until independent scaling or operational needs justify it.

**Acceptance test.** Preview a reassignment while the replacement technician is free. Fill that slot from another session, then submit the original request. Expect a refusal and a refreshed set of options with no conflicting assignment.

## 3. Foundry Ontology Open — distinguish a declared action from an implemented effect

[cloudbadal007/foundry-ontology-open](https://github.com/cloudbadal007/foundry-ontology-open) · Python · MIT · Source reviewed at revision `1992b308`

**What the source shows.** The energy example connects equipment, readings, maintenance events, technicians and work orders. A named escalation validates equipment status and can change it to escalated. That is a useful, small implementation of an operational change.

| Source reviewed | What to follow |
|---|---|
| [examples/energy_asset_maintenance/ontology_definition.py](https://github.com/cloudbadal007/foundry-ontology-open/blob/1992b308/examples/energy_asset_maintenance/ontology_definition.py) | Inspect the equipment properties, one-to-many reading links, escalation rule, work-order declaration and risk function. |
| [examples/energy_asset_maintenance/run_scenario.py](https://github.com/cloudbadal007/foundry-ontology-open/blob/1992b308/examples/energy_asset_maintenance/run_scenario.py) | The scenario retrieves equipment state for validation and attempts escalation for both active and retired equipment. |
| [foundry_ontology/engine/action_executor.py](https://github.com/cloudbadal007/foundry-ontology-open/blob/1992b308/foundry_ontology/engine/action_executor.py) | The executor resolves actions, checks supplied role information, evaluates validation rules, applies configured effects and records results. |
| [tests/test_action_executor.py](https://github.com/cloudbadal007/foundry-ontology-open/blob/1992b308/tests/test_action_executor.py) | Tests exercise a successful update, validation failure, denied role, audit entry, link creation and notification handling. |

**Boundary.** In this revision, the risk function returns a fixed list, the work-order action declares no effects and the notification handler records a proposed notification without delivering one. A successful return value alone cannot demonstrate that a technician received work.

**RKV adaptation.** Calculate exposure from current readings and service history. A manager can then approve a work order, obtain the external order ID and verify the technician assignment. Track acknowledgement, actual repair and downtime independently.

**Acceptance test.** Simulate the work-order provider returning success while a follow-up lookup finds no order. Keep the action pending, preserve the request ID and reconcile before trying again. Give no credit for a dispatch, repair or saving.

## A common design for customer impact across industries

Model the incident, affected item, customer commitment, evidence, response case, owner and verified outcome. Keep the relationship that proves impact. A customer owning a recalled product and having some other shipped order does not establish that the recalled item shipped.

| Business | Relationship to verify | Permitted first action | Outcome to check later |
|---|---|---|---|
| Commerce | Affected batch to shipped line to customer | Create one exchange case per eligible customer and product | Replacement received and duplicate contacts avoided |
| Leasing | Unavailable unit to confirmed tour to prospect | Assign one rescheduling task per affected appointment | Replacement tour attended |
| Field service | Unavailable technician to scheduled visit to customer | Propose or reserve a qualified replacement after a fresh schedule check | Visit completed within the agreed window |
| Software | Interrupted feature to entitled workspace to verified failed access | Open one restoration case per incident, workspace and feature | Access check passes and the customer can use the feature |

**Build in this order.** Define one rule and a few hand-labeled cases. Make the proposed change inspectable. Submit through a narrowly authorized adapter, record the source response, then query the destination. Check the actual business result separately. Add an AI assistant for interpreting notes or proposing actions once these same rules apply to every caller.

**Prove the economics.** Compare similar cases under the existing and new process. Count verified time saved at an agreed labor cost and incremental contribution from completed work, then subtract review, integration, support and error costs. Keep the value of affected records separate from proven savings.
