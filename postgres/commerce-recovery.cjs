'use strict';
// Exercise the real publication and dispatch schema with synthetic role logins.
// No provider connection. Raw rows are retained for a separate verifier.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {exportPair,versionFor} = require('./export.cjs');
const {runPilot} = require('../rehearsal/commerce/reconcile.cjs');

const tenant = 'Commerce250';
const roles = {pilot_writer:'ingest',pilot_planner:'plan',pilot_reviewer:'review',
  pilot_sender:'dispatch',pilot_checker:'verify'};
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stamp = ms => new Date(ms).toISOString();
function token(value) {
  assert.match(value,/^[a-zA-Z0-9_-]+$/);
  return "'"+value+"'";
}
const json = value => "convert_from(decode('"+Buffer.from(JSON.stringify(value)).toString('base64')+
  "','base64'),'UTF8')::jsonb";

function makePair(name, stage, now) {
  const dir = name==='current' ? 'input-v1' : 'input-later-v1';
  const orders = require('../rehearsal/'+dir+'/orders.json');
  const accounts = require('../rehearsal/'+dir+'/accounts.json');
  const tickets = new Map(accounts.map(a=>[a.customer,a.ticket]));
  // Preserve both original clocks. Only the disposable dispatch window uses wall time.
  const pin = {tenant,captured_at:stamp(Math.max(stage.clock.orders,stage.clock.accounts)),
    time_origin:stamp(stage.clock.orders),fixture:stage.source,
    orders:{snapshot_id:name,batch_id:stage.source.orders,captured_at:stamp(stage.clock.orders),expected_count:250},
    support:{snapshot_id:name,batch_id:stage.source.accounts,captured_at:stamp(stage.clock.accounts),expected_count:25},
    lines:Object.fromEntries(stage.trace.map(r=>[r.id,r.line]))};
  return {pin,asOf:now,validUntil:now+600000,
    accounts:accounts.map(a=>({...a,tenant})),
    rows:orders.map(o=>({...o,tenant,ticket:tickets.get(o.customer)}))};
}

function seed(sql,name,stage,pair) {
  sql(exportPair(pair),'pilot_writer');
  const version=versionFor(pair);
  const groups=stage.committed.map(({id,payload,snapshotVersion})=>{
    const action=name+'-'+payload.customer;
    const evidence={payload,snapshotVersion};
    return {action,customer:payload.customer,digest:hash([version,evidence]),evidence,id:name+'-'+id};
  });
  assert.equal(groups.length,21);
  const batch=(role,statement)=>sql('BEGIN;\n'+groups.map(statement).join('\n')+'\nCOMMIT;',role);
  batch('pilot_planner',g=>`INSERT INTO rkv.intent
    (tenant,action_id,version,customer_id,incident,destination,kind,digest,evidence,cutoff)
    VALUES ('Commerce250',${token(g.action)},${token(version)},${token(g.customer)},${token(name)},
      'desk','internal_review',${token(g.digest)},${json(g.evidence)},now()+interval '5 minutes');`);
  batch('pilot_reviewer',g=>`INSERT INTO rkv.approval(tenant,action_id,digest,proposer)
    VALUES ('Commerce250',${token(g.action)},${token(g.digest)},'pilot_planner');`);
  assert.deepEqual(batch('pilot_sender',g=>'SELECT rkv.claim_review('+token(g.action)+');').split('\n'),
    groups.map(()=>'t'));
  batch('pilot_checker',g=>`INSERT INTO rkv.receipt(tenant,action_id,external_id,readback)
    VALUES ('Commerce250',${token(g.action)},${token(g.id)},${json(g.evidence)});`);
  return version;
}

// Read back the stored facts, not the in-memory source. Left joins keep missing
// approvals, claims and receipts visible. Held customers must have none.
const projection = `SELECT json_agg(json_build_object(
  'id',c.order_id,'customer',c.customer_id,'ticket',u.has_open_ticket,
  'cents',c.amount_usd_cents,'resource',c.resource_id,'state',c.state,
  'plannedMs',(extract(epoch from c.planned_at)*1000)::bigint,
  'dueMs',(extract(epoch from c.due_at)*1000)::bigint,
  'line',s.source_pin->'lines'->c.order_id,
  'action',i.action_id,'proposer',i.proposer,'reviewer',a.reviewer,
  'sender',d.claimed_by,'receipt',r.external_id,'verifier',r.verifier,
  'readback',r.readback,'evidence',i.evidence,'digest',i.digest
) ORDER BY c.order_id COLLATE "C")
FROM rkv.commitment c JOIN rkv.customer u USING(tenant,version,customer_id)
JOIN rkv.snapshot s USING(tenant,version)
LEFT JOIN rkv.intent i USING(tenant,version,customer_id)
LEFT JOIN rkv.approval a ON (a.tenant,a.action_id)=(i.tenant,i.action_id)
LEFT JOIN rkv.dispatch_claim d ON (d.tenant,d.action_id)=(i.tenant,i.action_id)
LEFT JOIN rkv.receipt r ON (r.tenant,r.action_id)=(i.tenant,i.action_id)
WHERE c.tenant='Commerce250' AND c.version=`;

async function loadCommerce(sql) {
  const pilot=await runPilot();
  const versions={};
  for(const name of ['current','later']) {
    const stage=pilot[name];
    versions[name]=seed(sql,name,stage,makePair(name,stage,Date.now()));
  }
  const stages={};
  function inspect(label) {
    const facts={};
    assert.equal(sql('SELECT version FROM rkv.active_snapshot;','pilot_writer'),versions.later);
    assert.equal(sql("SELECT count(*) FROM rkv.commitment WHERE tenant='Commerce250';",'other'),'0');
    assert.equal(sql('SELECT count(*) FROM rkv.pending_review;','pilot_sender'),'0');
    for (const [table,count] of Object.entries({snapshot:2,commitment:500,customer:50,intent:42,
      approval:42,dispatch_claim:42,receipt:42,dispute:0,outcome:0})) {
      assert.equal(sql("SELECT count(*) FROM rkv."+table+" WHERE tenant='Commerce250';"),String(count),table);
    }
    for(const [name,version] of Object.entries(versions)) {
      const rows=JSON.parse(sql(projection+token(version)+';'));
      const clock=JSON.parse(sql("SELECT json_build_array((extract(epoch from orders_at)*1000)::bigint,"+
        "(extract(epoch from support_at)*1000)::bigint) FROM rkv.snapshot WHERE tenant='Commerce250' AND version="+token(version)+";"));
      assert.deepEqual(clock,[pilot[name].clock.orders,pilot[name].clock.accounts]);
      assert.equal(rows.length,250);
      const byId=new Map(pilot[name].trace.map(r=>[r.id,r]));
      for(const row of rows) {
        const item=byId.get(row.id);
        assert.ok(item && byId.delete(row.id));
        assert.deepEqual([row.customer,row.cents,row.ticket,row.line,row.receipt],
          [item.effectiveOwner,item.cents,item.ticket,item.line,item.receipt?name+'-'+item.receipt:null]);
        assert.deepEqual([row.proposer,row.reviewer,row.sender,row.verifier],item.receipt
          ? ['pilot_planner','pilot_reviewer','pilot_sender','pilot_checker']
          : [null,null,null,null]);
        assert.deepEqual(row.readback,row.evidence);
        if(row.action) assert.equal(row.digest,hash([version,{payload:pilot[name].committed.find(
          r=>name+'-'+r.id===row.receipt).payload,snapshotVersion:pilot[name].version}]));
      }
      assert.equal(byId.size,0);
      facts[name]={clock,version,rows};
    }
    if(label!=='baseline') assert.deepEqual(facts,stages.baseline);
    stages[label]=facts;
  }
  inspect('baseline');
  return {inspect,stages};
}
module.exports={roles,tenant,makePair,loadCommerce};
