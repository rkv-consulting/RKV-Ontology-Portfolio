## Palantir OSDK and Harbor Desk

### 1. [palantir/osdk-ts](https://github.com/palantir/osdk-ts) · Connect a decision screen to an ontology

**Evidence.** I reviewed the official repository’s documentation and embedded TypeScript examples. The internal React hook implementations were unavailable for inspection. The [sample app README](https://github.com/palantir/osdk-ts/blob/main/examples/example-tutorial-todo-aip-app-sdk-2.x/README.md) describes a reference integration with a fictional backend. Running a real workflow requires an actual ontology, credentials and access to the selected data and actions.

**Follow the request through three examples.**

1. [docs/react/advanced-queries.md](https://github.com/palantir/osdk-ts/blob/main/docs/react/advanced-queries.md) shows how to filter an object set, combine sets, follow a named link with `pivotTo` and aggregate results. A linked query in this example cannot also stream updates. Refresh it before acting.
2. [packages/react-components/docs/ObjectTable.md](https://github.com/palantir/osdk-ts/blob/main/packages/react-components/docs/ObjectTable.md) distinguishes the selected rows already loaded in the browser from the complete selection across pages. Its editable-table example converts edits to action parameters and awaits the result.
3. [packages/react-components/docs/ActionForm.md](https://github.com/palantir/osdk-ts/blob/main/packages/react-components/docs/ActionForm.md) shows the default form deriving fields from action metadata and checking validity with Foundry before submitting. A custom `onSubmit` replaces that automatic preflight. Enforce authorization and business rules in the action handler regardless of the interface.

**RKV adaptation.** Start from a disrupted resource. Follow its open commitments to customers. A blocked apartment can affect several tour requests. A stalled shipment can affect several orders. Show the path behind each result, the number of unique customers and the number of affected commitments separately. Freeze the exact target IDs and versions when an operator approves a proposal. Recheck them immediately before execution.

**Test.** Give a reviewer 120 affected commitments across three pages and 90 distinct customers. Load only the first 50 rows. Verify that selecting all includes the full authorized set, a newly arriving case never enters an existing approval, and an already resolved case receives no action.

### 2. [ygorz/harbor-desk](https://github.com/ygorz/harbor-desk) · Put approval rules behind the action

**Evidence.** I inspected three source files. The separate approval and identity behavior below comes from the author’s [study guide](https://github.com/ygorz/harbor-desk/blob/main/docs/study-guide.md), rather than inspection of the approval handler. This community case study models investigations on Foundry.

1. [ontology/src/ontology.mts](https://github.com/ygorz/harbor-desk/blob/main/ontology/src/ontology.mts) defines cases, findings and analysts, links a case to its findings and requester, and maps distinct request and approval actions to functions.
2. [functions/typescript-functions/src/lib/policy.ts](https://github.com/ygorz/harbor-desk/blob/main/functions/typescript-functions/src/lib/policy.ts) centralizes status rules, severity weights and a threshold for review. It treats pending and closed cases as frozen for findings.
3. [functions/typescript-functions/src/functions/requestClose.ts](https://github.com/ygorz/harbor-desk/blob/main/functions/typescript-functions/src/functions/requestClose.ts) checks for an analyst, rejects closed or pending cases, and checks the returned findings for unresolved evidence. If clear, it returns edits that record the requester and move the case to pending. The guide describes a different analyst approving closure. Its identity switch is a demo convenience. Production approval needs authenticated identities.

**Specific scale risk.** The request handler fetches one page of 50 findings and filters by case in memory. An open finding outside that page could go unnoticed. Test 50 unrelated findings followed by the target case’s only blocker. Use a server-side existence check scoped to the organization and case, and pause approval when the check fails.

**RKV adaptation.** Make affected customers, evidence, proposed remedies and approvals separate records. Require a second authorized person for an expensive remedy. Reject self-approval and changed quotes. After approval, send one request per eligible target, retain the destination receipt and verify the updated record. An accepted task proves assignment. Measure real outcomes separately, such as attended tours or on-time shipments.

These are source and documentation observations from the linked main branches. Neither repository was deployed or benchmarked for this review. The RKV adaptations and test cases are proposals.
