'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createRoster} = require('../lab/agents.cjs');
const {render} = require('../lab/report.cjs');

function sample() {
  return {
    asOf:'2026-12-17T09:00:00.000Z',historical:null,
    forecast:{lateOrders:1, exposedCents:40000, cases:[
      {customer:'C9',orderIds:['K3'],eligible:true,reason:'Review',exposureCents:40000,netCents:400}
    ]},
    actions:[{customer:'C9',owner:'Dispatch lead',key:'case-9',state:'VERIFIED',receipt:'SD-1'}],
    events:[{actor:'verifier',seq:9,event:'VERIFIED',at:'2026-12-17T09:05:00.000Z',key:'case-9',detail:'Read back'}],
    destinationCount:1
  };
}

test('legacy reports keep historical evidence and omit unsupported claims',()=>{
  const record=sample();
  record.historical={expired:1,lateOrders:1,exposedCents:40000};
  const html=render(record);
  assert.match(html,/Historical comparison/);
  assert.match(html,/owner still needs to confirm/);
  assert.doesNotMatch(html,/model stub|id="workers"|id="performance"|undefined/);
});

test('a recorded outcome requires a matching verified action and separate reference',()=>{
  const record=sample();
  const proof={customer:'C9',key:'case-9',receipt:'SD-1',orderIds:['K3'],
    actor:'analyst',result:'completed',reference:'SHIP-123',occurredAt:'2026-12-17T14:00:00.000Z'};
  record.outcomes=[proof];
  const html=render(record);
  assert.match(html,/1 of 1<\/b>Verified tickets with a recorded outcome/);
  assert.match(html,/Recorded completed/);
  assert.match(html,/SHIP-123/);
  assert.doesNotMatch(html,/owner still needs to confirm/);
  record.outcomes=[{...proof,receipt:'SD-2'}];
  assert.doesNotMatch(render(record),/SHIP-123/);
  record.actions[0].state='UNKNOWN';
  record.outcomes=[proof];
  assert.doesNotMatch(render(record),/SHIP-123/);
});

test('show worker state, simulated environment and distinct source and ticket metrics',()=>{
  const roster=createRoster();
  roster.pause('dispatcher');
  const metrics={orders:10000,requests:142,imports:1,versionChecks:2,hit:2,reloaded:1,
    approvalCount:25,elapsedMs:720,crashRecovered:true,ticketPosts:25,ticketLookups:25,
    receiptCount:25,restartRequests:2,additionalWarmRequests:10,totalSourceRequests:154,
    runTimeMs:950,coldRequests:138,coldMs:480,restartMs:32,warmTimesMs:[3.65,5.01]};
  const html=render({...sample(),roster:roster.list(),metrics});
  assert.match(html,/paused/);
  assert.match(html,/#9 · VERIFIED/);
  assert.match(html,/142<\/dd>/);
  assert.match(html,/through dispatch/);
  assert.match(html,/154/);
  assert.match(html,/3.65 ms, 5.01 ms/);
  assert.match(html,/deterministic model stub/);
  assert.match(html,/separate local process/);
  assert.doesNotMatch(html,/Historical comparison|undefined|<script/);
});

test('large reports retain eligible cases and escape worker and outcome fields',()=>{
  const record=sample();
  const held=Array.from({length:31},(_,i)=>({customer:'Held-'+i,eligible:false,orderIds:['K'+i]}));
  record.forecast.cases.unshift(...held);
  record.roster=[{actor:'<script>bad()</script>',owner:'<img src=x>'}];
  record.outcomes=[{customer:'C9',key:'case-9',receipt:'SD-1',orderIds:['K3'],
    actor:'analyst',result:'cancelled',reference:'<script>alert(1)</script>'}];
  const html=render(record);
  assert.match(html,/Show 1 additional held cases/);
  assert.ok(html.indexOf('<strong>Eligible') < html.indexOf('class="extra"'));
  assert.match(html,/Held-30/);
  assert.doesNotMatch(html,/<script|<img/);
});

test('static audit export omits free-form event details but preserves escalation guidance',()=>{
  const record=sample();
  const kinds=['UNKNOWN','RECEIPT_DISPUTED','DISPATCHING','VERIFIED','OUTCOME','BLOCKED','DEFERRED','ACKNOWLEDGED','PROPOSED','QUEUED','NEW_EVENT'];
  record.events=kinds.map((event,i)=>({...record.events[0],seq:i+1,event,
    detail:'INERT-DETAIL-'+i+' https://invalid.example/?cursor=INERT-CURSOR'}));
  const html=render(record);
  assert.doesNotMatch(html,/INERT-|invalid\.example/);
  for(const kind of kinds) assert.ok(html.includes('<b>'+kind+'</b>'));
  assert.match(html,/<th>Event and guidance<\/th>/);
  assert.match(html,/Guidance is based on the event type/);
  const guidance=['Escalate for human review','Suspend outcome credit','Do not resend','Readback verified',
    'Review the recorded outcome','Review the blocking condition','Recheck the source','Desk returned a response',
    'Review the proposal','Recheck authorization','Event details withheld'];
  kinds.forEach((kind,i)=>{
    const start=html.indexOf('<b>'+kind+'</b><div>');
    assert.ok(start>=0 && html.slice(start,html.indexOf('</div>',start)).includes(guidance[i]),kind);
  });
  assert.match(html,/Escalate for human review/);
  assert.match(html,/Suspend outcome credit/);
  assert.match(html,/Event details withheld/);
});
