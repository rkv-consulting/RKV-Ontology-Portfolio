'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {PropertyHandoff}=require('../lab/property-handoff.cjs');
const {assess}=require('../adapters/maintenance.cjs');
const orders=[['P1','emergency',true,false,90],['P2','routine',true,false,90],
  ['P3','routine',false,false,90],['P4','routine',false,true,31],['P5','routine',false,true,30]]
 .map(([id,priority,openCase,accessConfirmed,etaMinutes])=>({tenant:'demo',id,priority,openCase,accessConfirmed,etaMinutes,minutesToDue:30}));
const [p1,p2,p3,p4,p5]=orders;
const missing=({...r})=>{delete r.etaMinutes;return r};
const e=(eventId,portfolio='north',version=1,observedAt=1000)=>({eventId,portfolio,version,observedAt,tenant:'demo'});
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'property-test-'));
  const portfolios=Object.fromEntries(['north','south'].map(p=>[p,{supervisor:p+'Duty',backups:[p+'Backup',p+'Second'],caseOwners:{P2:p+'Case'},contractor:p+'Contractor',coordinator:p+'Coord'}]));
  let now=1300,store;
  const restart=(supervisor)=>{if(supervisor)portfolios.north.supervisor=supervisor;store?.close();return store=new PropertyHandoff(join(dir,'test.sqlite'),{portfolios,clock:()=>now})};
  t.after(()=>{store?.close();rmSync(dir,{recursive:true,force:true})});
  return {s:restart(),restart,advance(ms){now+=ms}};
}
test('strict validator still rejects, P0 preserves emergency only and requires explicit correction disposition',t=>{
  const f=setup(t);let s=f.s;
  const damaged=[missing(p1)];
  assert.throws(()=>assess(damaged),/Invalid maintenance/);
  const r=s.ingest(e('E1'),damaged);
  assert.equal(r.status,'REJECTED');assert.deepEqual(r.decisions,[]);assert.equal(r.warnings.length,1);
  const w=r.warnings[0];
  assert.equal(w.owner,'northDuty');assert.equal(w.entryPermitted,false);assert.equal(w.latencyMs,300);
  assert.equal(w.kind,'UNVERIFIED_EMERGENCY');assert.equal(w.eventId,'E1');assert.equal(w.version,1);
  assert.match(w.reason,/row at 0/);
  f.advance(200);s=f.restart();assert.equal(s.ingest(e('E1'),damaged).replayed,true);
  assert.equal(s.warnings('north').length,1);assert.equal(s.warnings('north')[0].ageMs,500);
  assert.throws(()=>s.dispose('north','E1','northDuty','handled'),/corrected warning/);
  assert.equal(s.ingest(e('E1','north',2),[p1]).decisions[0].decision,'ESCALATE');
  s=f.restart();assert.equal(s.warnings('north')[0].correctedVersion,2);
  assert.throws(()=>s.dispose('north','E1','southDuty','handled'),/supervisor/);
  s.dispose('north','E1','northDuty','handled');
  assert.equal(s.warnings('north').length,0);
  assert.equal(s.warnings('north',{includeResolved:true})[0].disposedBy,'northDuty');
});
test('mixed import preserves exactly one warning; malformed routine alone no warning; no ordinary results',t=>{
 const {s}=setup(t);
 for(const [id,rows,n] of [['A',[p1,missing(p3)],1],['B',[missing(p3)],0],['C',[p1,p1],1]]){
   const r=s.ingest(e(id),rows);assert.equal(r.status,'REJECTED');assert.equal(r.decisions.length,0);
   assert.equal(r.warnings.length,n);
 }
 assert.equal(s.lookup('north','P1'),null);assert.equal(s.warnings('north').length,2);
});
test('unknown scope and foreign records restricted to anonymous intake',t=>{
 const {s}=setup(t);
 const result={status:'RESTRICTED',reason:'RESTRICTED_INTAKE',decisions:[],warnings:[]};
 assert.deepEqual(s.ingest(e('E','unknown'),[p1]),result);
 assert.deepEqual(s.ingest(e('F'),[{...p1,tenant:'other'}]),result);
 assert.equal(s.warnings('north').length,0);assert.equal(s.warnings('south').length,0);
 assert.equal(s.db.prepare('SELECT count(*) AS n FROM property_intake').get().n,2);
});
test('failed store rolls back batch and retry can recover the warning',t=>{
 const {s}=setup(t);
 s.db.exec("CREATE TEMP TRIGGER stop_write BEFORE INSERT ON property_warnings BEGIN SELECT RAISE(ABORT,'test storage fault'); END;");
 assert.throws(()=>s.ingest(e('F'),[missing(p1)]),/storage fault/);
 assert.equal(s.db.prepare('SELECT count(*) AS n FROM property_events').get().n,0);
 s.db.exec('DROP TRIGGER stop_write');
 assert.equal(s.ingest(e('F'),[missing(p1)]).warnings.length,1);
});
test('freshness edges: stale urgent is retained, future input never publishes',t=>{
 const {s,advance}=setup(t);advance(60000);
 for(const [obs,status] of [[1301,'PUBLISHED'],[1300,'PUBLISHED'],[1299,'REJECTED'],[61301,'REJECTED']]){
   const x=s.ingest(e('E'+obs,'north',1,obs),[{...p1,id:'P'+obs}]);
   assert.equal(x.status,status);assert.equal(x.warnings.length,status==='PUBLISHED'?0:1);
 }
});
test('P1–P5 across overlapping portfolios and a transfer, revocation, and clean restart',t=>{
 const f=setup(t);let s=f.s;
 for(const p of ['north','south']){
   const r=s.ingest(e('batch',p),orders);
   assert.deepEqual(r.decisions.map(d=>[d.decision,d.reason,d.owner]),[
     ['ESCALATE','EMERGENCY',p+'Duty'],['HOLD','OPEN_CASE',p+'Case'],['HOLD','ACCESS',p+'Coord'],
     ['REVIEW','LATE',p+'Contractor'],['CLEAR','ON_TIME',p+'Coord']]);
   assert.equal(r.decisions[3].lateMinutes,1);assert(r.decisions.every(d=>d.entryPermitted===false));
 }
 const revoked={...p5,accessConfirmed:false};
 assert.equal(s.ingest(e('revoke'),[revoked]).decisions[0].reason,'ACCESS');
 assert.equal(s.ingest(e('escalate'),[{...revoked,priority:'emergency'}]).decisions[0].decision,'ESCALATE');
 assert.throws(()=>s.transfer('north','P5','northDuty','southBackup'),/Unknown/);
 s.transfer('north','P5','northDuty','northBackup',s.lookup('north','P5').generation);s=f.restart();
 assert.equal(s.lookup('north','P5').owner,'northBackup');assert.equal(s.lookup('north','P5').entryPermitted,false);
 assert.equal(s.lookup('south','P5').decision,'CLEAR');assert.equal(s.lookup('south','P5').owner,'southCoord');
 assert.throws(()=>s.transfer('north','P5','northDuty','northBackup'),/stale/);
});
test('superseded urgent observation, missing owner and mixed-scope imports leave visible warnings',t=>{
 const {s}=setup(t);
 s.ingest(e('E1','north',1,1100),[p1]);
 for(const [id,rows,reason] of [['E2',[p1],'OLDER_OBSERVATION'],['E3',[{...p2,id:'P9'},p1],'MISSING_CASE_OWNER'],['E4',[p1,{...p3,tenant:'other'}],'RESTRICTED_INTAKE']]){
   const r=s.ingest(e(id),rows);
   assert.equal(r.status,'REJECTED');assert.equal(r.reason,reason);assert.equal(r.warnings.length,1);assert.equal(r.decisions.length,0);
 }
 assert.equal(s.lookup('north','P1').eventId,'E1');
});
test('old urgent delivery replay after a corrected, resolved event stays resolved across restart',t=>{
 const f=setup(t);let s=f.s;
 const original=e('retry');
 const bad=[missing(p1)];
 s.ingest(original,bad);
 s.ingest(e('retry','north',2,1200),[p1]);
 assert.equal(s.ingest(original,bad).replayed,true);
 assert.equal(s.warnings('north')[0].correctedVersion,2);
 s.dispose('north','retry','northDuty','checked');
 s=f.restart();
 const replay=s.ingest(original,bad);
 assert.equal(replay.replayed,true);
 assert.equal(replay.decisions.length,0);
 assert.equal(replay.warnings.length,0);
 assert.equal(s.lookup('north','P1').version,2);
 assert.equal(s.warnings('north',{includeResolved:true})[0].disposition,'checked');
});
test('all known urgent work orders must be explicitly reconciled, including new conflicting deliveries',t=>{
 const f=setup(t);let s=f.s;
 const newer={...p1,id:'PX'};
 const bad=[missing(p1)];
 s.ingest(e('E'),bad);
 const send=(v,rows)=>s.ingest(e('E','north',v),rows);
 assert.equal(send(2,[p3]).reason,'INCOMPLETE_EMERGENCY_CORRECTION');
 assert.equal(s.warnings('north')[0].correctedVersion,null);
 assert.throws(()=>s.dispose('north','E','northDuty','handled'),/corrected warning/);
 assert.equal(send(3,[p1]).status,'PUBLISHED');
 s.dispose('north','E','northDuty','handled');
 const conflict=[missing(newer)];
 assert.equal(send(1,conflict).warnings.length,1);
 assert.equal(send(4,[p1]).status,'REJECTED');
 assert.equal(send(5,[newer]).status,'REJECTED');
 assert.equal(send(6,[newer,p1]).status,'PUBLISHED');
 s.dispose('north','E','northDuty','handled');
 s=f.restart();
 for(const rows of [bad,conflict]){
  const replay=send(1,rows);assert.equal(replay.replayed,true);assert.deepEqual(replay.warnings,[]);
 }
});
test('equal-time unrelated events cannot downgrade an emergency',t=>{
 const {s}=setup(t);s.ingest(e('A'),[p1]);
 assert.equal(s.ingest(e('B'),[{...p1,priority:'routine'}]).reason,'AMBIGUOUS_DOWNGRADE');
 assert.equal(s.lookup('north','P1').decision,'ESCALATE');
});
test('generation check blocks delayed transfer after A to B to A',t=>{
 const f=setup(t);let s=f.s;
 const first=s.ingest(e('event'),[p1]).decisions[0];
 const second=s.transfer('north','P1','northDuty','northBackup');
 s=f.restart();
 const third=s.transfer('north','P1','northBackup','northDuty',second.generation);
 assert.throws(()=>s.transfer('north','P1','northDuty','northSecond',first.generation),/stale/);
 assert.throws(()=>s.transfer('north','P1','northDuty','northSecond'),/stale/);
 assert.equal(s.transfer('north','P1','northDuty','northSecond',third.generation).owner,'northSecond');
});
test('a replacement duty supervisor can receive a pending warning after restart',t=>{
 const f=setup(t);let s=f.s;
 s.ingest(e('E'),[missing(p1)]);
 s=f.restart('NewDuty');
 assert.throws(()=>s.reassignWarning('north','E','northDuty','southDuty'),/Current duty/);
 assert.throws(()=>s.reassignWarning('north','E','other','NewDuty'),/Stale/);
 const w=s.reassignWarning('north','E','northDuty','NewDuty',0);
 assert.equal(w.owner,'NewDuty');assert.equal(w.generation,1);
 s=f.restart();
 assert.equal(s.warnings('north')[0].owner,'NewDuty');
 s.ingest(e('E','north',2),[p1]);
 assert.throws(()=>s.dispose('north','E','northDuty','done'),/supervisor/);
 s.dispose('north','E','NewDuty','done');assert.equal(s.warnings('north').length,0);
});
