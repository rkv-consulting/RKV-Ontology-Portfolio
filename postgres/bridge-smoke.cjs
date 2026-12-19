'use strict';
// This script provisions one login on the disposable CI cluster.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {exportPair,versionFor}=require('./export.cjs');
if (process.env.PGDATABASE !== 'rkv_test' || !['127.0.0.1','db'].includes(process.env.PGHOST))
  throw Error('Run only on the disposable CI database');
const credential = randomBytes(24).toString('hex');
function sql(input,ingest=true,expected=null) {
  const env=ingest?{...process.env,PGUSER:'rkv_ci_bridge',PGPASSWORD:credential}:process.env;
  const r=spawnSync('psql',['-X','-v','ON_ERROR_STOP=1','-qAt'],{env,input,encoding:'utf8'});
  if(r.error) throw r.error;
  if(expected){
    assert.notEqual(r.status,0);
    assert.match(r.stderr,expected);
  } else assert.equal(r.status,0,ingest?r.stderr:'Unable to provision temporary test identity');
  return r.stdout.trim();
}
// psql :'<name>' quotes the synthetic test credential as a literal.
sql("\\set pass "+credential+"\nCREATE ROLE rkv_ci_bridge LOGIN PASSWORD :'pass' IN ROLE rkv_ingest;\n"+
    "INSERT INTO rkv.principal(login,tenant,sponsor) VALUES ('rkv_ci_bridge','demo','CI');",false);
const now=Date.now();
const date=new Date(now-60000).toISOString();
const pair={asOf:now, validUntil:now+300000,
  pin:{tenant:'demo',captured_at:date,time_origin:date,orders:{snapshot_id:'o1',batch_id:'b1'},
    support:{snapshot_id:'s1',batch_id:'b2'},note:"'\\n\\. unexpected SQL text"},
  rows:[{tenant:'demo',id:'K1',customer:'C7',resource:'R1',planned:1,due:2,
    amount:12011,state:'open',ticket:true}]};
const inspect="SELECT customer_id,has_open_ticket,amount_usd_cents,version FROM rkv.commitment "+
  "JOIN rkv.customer USING (tenant,version,customer_id) JOIN rkv.active_snapshot USING (tenant,version)";
sql(exportPair(pair));
sql(exportPair({...pair,asOf:now+100}));
assert.equal(sql(inspect),'C7|t|12011|'+versionFor(pair));
assert.equal(sql("SELECT count(*) FROM rkv.ticket"),'0');
const changed=structuredClone(pair);
changed.rows[0].amount++;
sql(exportPair(changed),true,/snapshot version conflict/);
const other=structuredClone(pair);
other.pin.tenant=other.rows[0].tenant='other';
sql(exportPair(other),true,/identity does not match tenant/);
const older=structuredClone(pair);
older.pin.captured_at=new Date(now-120000).toISOString();
sql(exportPair(older),true,/stale or conflicting capture/);
assert.equal(sql(inspect),'C7|t|12011|'+versionFor(pair));
assert.equal(sql("SELECT count(*) FROM rkv.snapshot"),'1');
assert.throws(()=>exportPair({...pair,rows:[...pair.rows,...pair.rows]}),/duplicate/);
console.log('PostgreSQL bridge passed. Insert, replay, mismatched content, scope, stale, duplicate.');
function skew(o,s) {
  const next=structuredClone(pair);
  const stamp=n=>new Date(now-60000+n*1000).toISOString();
  next.pin.orders.captured_at=stamp(o);
  next.pin.support.captured_at=stamp(s);
  next.pin.captured_at=stamp(Math.max(o,s));
  return next;
}
for (const next of [skew(2,0),skew(2,1),skew(2,4),skew(3,4)]) {
  sql(exportPair(next));
  sql(exportPair(next));
  assert.equal(sql(inspect),'C7|t|12011|'+versionFor(next));
}
for (const stale of [skew(2,4),skew(5,3),skew(2,5)])
  sql(exportPair(stale),true,/stale or conflicting capture/);
const half=skew(5,5);
delete half.pin.support.captured_at;
assert.throws(()=>exportPair(half),/Incomplete/);
assert.equal(sql('SELECT count(*) FROM rkv.snapshot'),'5');
console.log('Paired capture advances, replay, regression and partial input passed.');
for(const [fixed,next] of [['orders',skew(3,5)],['support',skew(5,4)]]) {
  next.pin[fixed].snapshot_id='replacement';
  sql(exportPair(next),true,/unchanged feed/i);
  assert.equal(sql(inspect),'C7|t|12011|'+versionFor(skew(3,4)));
  assert.equal(sql('SELECT count(*) FROM rkv.snapshot'),'5');
}
const hiddenOrder=skew(3,5);
hiddenOrder.rows[0].amount++;
sql(exportPair(hiddenOrder),true,/unchanged orders/);
const hiddenSupport=skew(5,4);
hiddenSupport.rows[0].ticket=false;
sql(exportPair(hiddenSupport),true,/unchanged support/);
assert.equal(sql(inspect),'C7|t|12011|'+versionFor(skew(3,4)));
assert.equal(sql('SELECT count(*) FROM rkv.snapshot'),'5');
const supportOnly=skew(3,5);
supportOnly.rows[0].ticket=false;
sql(exportPair(supportOnly));
assert.equal(sql(inspect),'C7|f|12011|'+versionFor(supportOnly));
const empty=skew(4,5);
empty.rows=[];
sql(exportPair(empty));
sql(exportPair(skew(5,5)),true,/unchanged support/);
const orderOnly=skew(5,5);
orderOnly.rows[0].ticket=false;
orderOnly.rows[0].amount++;
sql(exportPair(orderOnly));
assert.equal(sql(inspect),'C7|f|12012|'+versionFor(orderOnly));
