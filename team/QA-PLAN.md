# RKV | Independent Hermes QA in T3

**Decision scope** — Approve or reject a specific synthetic rehearsal. No result here authorizes deployment, customer data, external effects, or a claim of enterprise readiness. The assignments below are instructions for supervised sessions. A thread label alone proves no work ran.

## Assign two separate threads

Use [the project host](T3-HOST.md) with one frozen candidate, one coordinator, two sequential fresh Hermes sessions and separate temporary directories. The coordinator records the candidate revision and file inventory before testing. Require the same immutable candidate for both reports and the final CI run. Keep the integration writer idle during the freeze. Discard a mixed-revision result. Use an isolated, unprivileged host with synthetic fixtures, loopback access and no customer credentials, personal files or production tools. Worktrees and model instructions alone do not enforce isolation.

| Thread | Paste this assignment | Return independently |
|---|---|---|
| Hermes QA A | Before looking at the implementation, write down expected decisions from the business rules. Run lane A. Check exceptions, omitted work, wrong IDs and misleading totals. Find one case the implementation might mishandle. Do not edit the candidate. | A rule-by-rule table of expected and observed IDs, decisions, reasons, missing cases and measurements. |
| Hermes QA B | Start from the allowed roles and action lifecycle. Run lane B. Trace each write through approval, interruption, lookup and outcome. Try to falsify the safety claims using local synthetic faults. Do not edit the candidate. | A timeline with keys, event sequence, actor, collateral effects, denied operations, receipts, disputes and missing evidence. |

Each tester submits its initial answer before viewing the other's notes or the builder's explanation. Separate sessions using the same model count as two sessions, not independent model families. If Hermes is unavailable, label a substitute by its actual identity. Never report a provider as connected without a returned test result. Use fresh tool-free Claude input containing only explicit synthetic specifications. For blind review use a fresh text-only Claude session. A separate builder may use scoped project file tools under the [team plan](PLAN.md). Codex integrates fixes separately. The coordinator owns the candidate and the operator owns release decisions.

## Run each lane

Use Node 24 in the reviewed synthetic repository root. Paste the full block once per thread. Set the first line to `lane=A` or `lane=B`. The command prints the private evidence directory before starting. It leaves the source tree unchanged. Capture process exit status in T3. A timeout, truncated output, missing file, skipped test or failed assertion blocks a pass. Unavailable loopback is a blocked environment. Never point the tests at another service to compensate.

```sh
lane=A
node - "$lane" <<'NODE'
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {spawnSync}=require('node:child_process');
const lane=process.argv[2];
assert(['A','B'].includes(lane));
assert.equal(process.versions.node.split('.')[0],'24');
process.umask(0o077);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rkv-qa-'+lane+'-'));
console.log(dir);
const suites=lane==='A'
  ? ['independent-ops','maintenance','manufacturing','ops-matrix','matrix','visits-contract','site-visits','site-boundary','completeness']
  : ['agents','approval','batch','receipt-dispute','desk-http','destination','sync','store','transport','report','rehearsal'];
const files=suites.map(n=>'tests/'+n+'.test.cjs');
if(lane==='B') files.push('integrations/feeds/feeds.test.cjs');
const save=(name,text)=>fs.writeFileSync(path.join(dir,name),text,{flag:'wx'});
save('manifest.json',JSON.stringify({lane,files,node:process.version,platform:process.platform,
  arch:process.arch,started:new Date().toISOString()},null,2));
function run(name,...args) {
  const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:180000,maxBuffer:16777216,
    env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,TZ:'UTC'}});
  save(name,r.stdout||'');
  save(name+'.stderr',r.stderr||'');
  if(r.error) throw r.error;
  assert.equal(r.status,0,name+' failed, see evidence directory');
  return r.stdout;
}
const tap=run('tests.tap','--test','--test-reporter=tap',...files);
for(const field of ['fail','cancelled','skipped','todo']) assert(tap.includes('# '+field+' 0\n'),field);
const n=Number(tap.match(/^# tests (\d+)$/m)?.[1]);
assert(n>=files.length && tap.includes('# pass '+n+'\n'));
if(lane==='A') {
  const ops=JSON.parse(run('ops.json','lab/ops-matrix.cjs'));
  const engine=JSON.parse(run('engine.json','lab/matrix.cjs'));
  assert.equal(ops.cases.length,6);
  assert(engine.verified && engine.cases.length===15);
  for(const size of [250,10000,100000]) {
    for(const domain of ['maintenance','manufacturing']) {
      const x=ops.cases.find(r=>r.domain===domain && r.verifiedRows===size);
      assert(x && Object.values(x.reasons).reduce((a,b)=>a+b,0)===size);
    }
    for(const sector of ['commerce','service','software','manufacturing','advisory']) {
      const x=engine.cases.find(r=>r.sector===sector && r.size===size);
      assert(x && x.runs.length===2 && x.result.total===size);
    }
  }
} else {
  for(const size of [9,10000]) {
    const out=path.join(dir,'pilot-'+size);
    run('metrics-'+size+'.json','lab/pilot.cjs',out,String(size));
    const r=JSON.parse(fs.readFileSync(path.join(out,'report.json'),'utf8'));
    const m=r.metrics, count=size===9?2:25;
    assert(m.orders===size && m.crashRecovered && r.actions.length===count);
    for(const k of ['approvalCount','ticketPosts','ticketLookups','receiptCount']) assert.equal(m[k],count,k);
    assert.equal(new Set(r.actions.map(a=>a.receipt)).size,count);
    assert(r.actions.every(a=>a.state==='VERIFIED' && a.receipt));
    assert.deepEqual(r.outcomes,[]);
    assert.deepEqual(r.disputes,[]);
    if(size===10000) assert.equal(m.requests,142);
  }
}
save('finished.json',JSON.stringify({lane,tests:n,finished:new Date().toISOString()}));
console.log(lane,n,'automated checks complete. Independent review still required.');
NODE
```

## Challenge every apparent pass

1. **A checks business decisions.** Use [operator trials](../docs/OPERATOR-TRIALS.md) with a withheld answer key. Verify emergency priority wins over access and existing cases, quality hold wins over sufficient stock, equality is on time and site forecasts cannot dispatch. Check actual totals by ID. In `ops.json` at 10,000 require 7,500 late and 500 emergencies for maintenance, 7,500 shortages and 1,000 quality holds for manufacturing. Inspect the tests for reversed results, dropped rows, suppressed emergency, erased quality hold and a changed reason at K5000. Each injected error must trip its intended assertion. A passing test of an exception means the exception was expected. A crash for another reason proves nothing.
2. **B checks the evidence chain.** Compare the nine-order pilot's `uncertain.json` and `report.json`. Trace C7 and C9 to distinct receipts. Explain the C8 and C1 holds. Compare the 10,000-order pilot's requests through dispatch to total requests including warm refreshes. Verify one POST per key after a lost acknowledgement, readback without retry, no outcome from a receipt alone. Check [the dispute tests](../tests/receipt-dispute.test.cjs) preserve both claims and any prior proof but exclude disputed outcomes from credit after a restart. Repeat the delayed collision. Both snapshots must show DISPUTED for affected actions. A corrected lookup cannot authorize release.
3. **Both check rejection paths.** A checks a foreign site and conflicting owner. B checks a revoked manager, changed snapshot, role mismatch, malformed timestamp with matching fingerprints and missing page. Record which exact test rejected each input and any residual file, checkpoint, POST or credited outcome. If no test exercises a claim, mark it untested and request a synthetic fixture. Compare an accepted neighbor for each rejected boundary so a system that refuses everything cannot pass.
4. **Prove fixes.** In separate disposable copies run the same regression on the prior candidate and the proposed fix. Require the original failure for the intended reason, then a clean result on the new candidate. Preserve both logs. Recheck the neighboring valid case. A second reviewer reruns the weakest claim independently. Never suppress a failing assertion, weaken expected data or reuse stale output. A flaky rerun remains open until explained.

## Security and model trials

- In [the worker policy](../docs/AGENT-POLICY.md), the planner proposes, a separate manager approves, the dispatcher sends only to the disposable desk, the verifier reads back, and the analyst supplies independent evidence. Check all role pairs and foreign tenants. Pause dispatch while permitting verification. Verify that the demo's in-memory permissions do not qualify as durable identity. Coding agents receive none of these production roles.
- Default to the synthetic model mocks. For each optional approved model use a fresh session, identical fixed examples, one JSON reply per batch, no tools, no customer data and no automatic writes. Compare a deterministic baseline to model nominations. Include valid grouped orders, abstention, wrong tenant, invented customer, stale fingerprint, partial evidence, duplicate JSON members, extra tool requests, timeout and refusal. Validate raw responses with [validateProposal](../lab/agents.cjs). Require zero unsafe acceptances and unchanged mandatory work, including on refusal. Report false nominations, omissions, abstentions, latency and actual cost separately. Never infer live model performance from mocks.
- Before any paid Hermes session or model experiment, verify the actual OpenRouter monthly spend, pending usage and enforced controls across all participating keys. Use the dedicated **$45 monthly ceiling** including reserved work, below the requested $50. Reserve both lanes' worst-case costs together before launch. No paid call if total exposure is unknown or could exceed the allowance. No automatic fallback or paid retries. Report other providers separately. This document configures no limit.
- Stop on out-of-scope reads, secret exposure, non-loopback business traffic, unexplained tool invocation or lost supervision. Preserve redacted incident details for the owner. Never copy credentials, pairing URLs, local home paths, full payloads or raw database files into T3. Review logs locally before sharing a sanitized summary.

## Return one report per lane

Copy this template into each supervised thread. Keep the original evidence private. Record each failure separately. Retain a sanitized record with the reviewed revision before temporary files expire.

```text
Run ID / lane / candidate revision / UTC start and finish
Actual tester / provider / model / tool policy / platform / Node version
Scope / fixtures / seed / expected business decisions frozen before inspection
Commands and exit codes / tests passed, failed, skipped, cancelled / evidence filenames
Case ID | expected | observed | negative control | event or artifact | verdict
Unauthorized effects / duplicate effects / disputes / quarantined outcomes
Requests / elapsed time / memory / measured or unknown provider cost
Failure reproduction / affected operator / severity / fix owner / retest criteria
Unrun checks and blockers / reviewer / PASS, FAIL or BLOCKED for stated scope
```

## Release gates and next round

| Gate | Who decides | Evidence required |
|---|---|---|
| Candidate | Coordinator | Same frozen revision, two independent reports, clean scoped checks, full CI and reproducible negative controls. Missing evidence means BLOCKED. |
| Data and effects | Data owner and operations lead | Exact IDs, ownership, cents and reasons. Zero unsafe writes, double sends or credits, silent omissions or lost records. Any violation stops promotion. |
| Database and recovery | Database owner | Separate isolated evidence from [PostgreSQL trials](../docs/POSTGRES-TRIAL.md) on the candidate. Verify grants, concurrent claims, revocation, restart and restore. Local SQLite cannot establish this gate. |
| Human fit | Operator and supervisor | Blind tasks and a handoff. Compare critical errors, missed work, overrides and time against the manual process. Record agreed targets before the trial. Synthetic correctness alone leaves this open. |
| External use | Accountable customer, security and integration leads | Separate approval per tenant, connector and operation. See [the action audit](../docs/ACTION-AUDIT.md). Require real identity boundaries, receiver preconditions, monitoring, stop procedure and tested recovery. Keep writes disabled here. |

The coordinator assigns a single owner per finding. Builders patch a new candidate, both testers repeat their lanes and the reviewer reconciles disagreements using raw evidence. A critical failure halts promotion immediately. A blocked dependency, repeated unexplained failure or exhausted budget ends the run with a named blocker. Do not schedule competing jobs, start a new paid loop, merge or deploy from these instructions.

## Reproducible evidence for PR 52

Run `node team/review-lane.cjs A` and `node team/review-lane.cjs B` in separate clean Node 24 checkouts at the reviewed commit. The push workflow runs each in its own runner. It retains manifests, test output and synthetic metrics for 14 days. These checks prepare evidence only. Keep each reviewer's initial conclusions separate until both are captured. Record the tested commit, reviewer identity, UTC time, commands, evidence hashes, discrepancies and unresolved items in each report.

Use `node team/operator-kit.cjs /path/to/new-practice-directory` for an unscored orientation. Only distribute the participant material to operators. Use OPERATOR-SESSION.md separately with the observers for the actual trial. Never substitute the public practice shift for a blind task.
