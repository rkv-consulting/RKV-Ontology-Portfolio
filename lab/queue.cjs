'use strict';
// The queue is a local transactional outbox. No model has an arbitrary write
// method. A production service must derive identity from authenticated context.
const {DatabaseSync} = require('node:sqlite');
const {isDeepStrictEqual} = require('node:util');
const {digest} = require('../integrations/http/pair.cjs');

function proposal(view, customer) {
  const c = view.forecast.cases.find(c=>c.customer===customer);
  if (!c?.eligible) throw Error('No eligible action');
  const {tenant,incident,owner,version}=view.context;
  if (tenant!=='demo' || version!=='review-v2') throw Error('Invalid scope');
  const key=[tenant,incident,'internal_review',customer].join('/');
  const payload={tenant,incident,customer,kind:'internal_review',owner,orderIds:c.orderIds,
    exposureCents:c.exposureCents};
  const evidence={context:view.context,case:c,fingerprint:view.fingerprint};
  const token=digest({key,payload,evidence});
  return {key,payload,evidence,token};
}

class ReviewQueue {
  #db; #desk; #read; #allow; #clock;
  constructor(filename,{desk,read,allow,clock=Date.now}) {
    this.#desk=desk;
    this.#read=read;
    this.#clock=clock;
    this.#allow=allow;
    this.#db=new DatabaseSync(filename,{timeout:5000});
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS actions(
        key TEXT PRIMARY KEY, proposal TEXT NOT NULL, state TEXT NOT NULL,
        proposer TEXT NOT NULL, manager TEXT, receipt TEXT,
        CHECK(state IN ('PROPOSED','BLOCKED','QUEUED','DISPATCHING','UNKNOWN','VERIFIED'))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events(
        seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL,
        event TEXT NOT NULL, key TEXT NOT NULL, detail TEXT NOT NULL
      ) STRICT;
    `);
  }
  close(){ this.#db.close(); }
  #transaction(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      this.#db.exec('COMMIT');
      return result;
    } catch(e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  #event(actor,event,key,detail) {
    this.#db.prepare('INSERT INTO events(at,actor,event,key,detail) VALUES(?,?,?,?,?)')
      .run(new Date(this.#clock()).toISOString(),actor,event,key,detail);
  }
  #permission(actor,role) {
    if(this.#allow(actor,role,'demo')!==true) throw Error('Permission denied for '+role);
  }
  #row(key) {
    const r=this.#db.prepare('SELECT * FROM actions WHERE key=?').get(key);
    if(!r) throw Error('Unknown action');
    return {...r,proposal:JSON.parse(r.proposal)};
  }
  #transition(key,from,state,actor,detail,{manager=null,receipt=null}={}) {
    const result=this.#db.prepare(`UPDATE actions SET state=?,manager=COALESCE(?,manager),
      receipt=COALESCE(?,receipt) WHERE key=? AND state=?`).run(state,manager,receipt,key,from);
    if(result.changes!==1) throw Error('Concurrent state change');
    this.#event(actor,state,key,detail);
    return state;
  }
  #validWindow(p) {
    const now=this.#clock();
    return Number.isSafeInteger(now) && now>=Date.parse(p.evidence.context.pin.captured_at)
      && now<p.evidence.case.cutoff;
  }
  async propose(actor,customer) {
    this.#permission(actor,'propose');
    const p=proposal(await this.#read(),customer);
    return this.#transaction(()=>{
      this.#permission(actor,'propose');
      if(!this.#validWindow(p)) throw Error('Review window closed');
      const added=this.#db.prepare("INSERT INTO actions(key,proposal,state,proposer) VALUES(?,?,'PROPOSED',?) ON CONFLICT(key) DO NOTHING")
        .run(p.key,JSON.stringify(p),actor).changes;
      if(added) this.#event(actor,'PROPOSED',p.key,
        'Review '+p.payload.orderIds.join(', ')+' with '+p.payload.owner+'. No change sent.');
      else if(this.#row(p.key).proposal.token!==p.token) throw Error('Changed intent needs reconciliation');
      return this.#row(p.key);
    });
  }
  review(actor,key,token,approve) {
    this.#permission(actor,'approve');
    return this.#transaction(()=>{
      const {proposal:p,proposer}=this.#row(key);
      if(actor===proposer) throw Error('Separate approver required');
      if(p.token!==token || typeof approve!=='boolean') throw Error('Review must match exact proposal');
      if(approve && !this.#validWindow(p)) throw Error('Review window closed');
      return this.#transition(key,'PROPOSED',approve?'QUEUED':'BLOCKED',actor,
        approve?'Approved this evidence and exact task. Waiting for dispatch.':'Manager declined.',{manager:actor});
    });
  }
  async dispatch(actor,key) {
    this.#permission(actor,'dispatch');
    const {state,proposal:p,manager}=this.#row(key);
    if(state!=='QUEUED') return state; // Never re-send pending or verified work.
    const checkBeforeRead=(failed=false)=>this.#transaction(()=>{
      const current=this.#row(key);
      if(current.state!=='QUEUED') return current.state;
      if(!this.#validWindow(p) || this.#allow(manager,'approve','demo')!==true)
        return this.#transition(key,'QUEUED','BLOCKED',actor,'Approval expired or revoked.');
      if(failed) this.#event(actor,'DEFERRED',key,'Source recheck failed. No write attempted.');
      return 'QUEUED';
    });
    const status=checkBeforeRead();
    if(status!=='QUEUED') return status;
    let fresh;
    try { fresh=await this.#read(); }
    catch(error) {
      const afterFailure=checkBeforeRead(true);
      if(afterFailure!=='QUEUED') return afterFailure;
      throw error;
    }
    const claim=this.#transaction(()=>{
      const current=this.#row(key);
      if(current.state!=='QUEUED') return false;
      this.#permission(actor,'dispatch');
      const eligible=fresh.forecast.cases.some(c=>c.eligible && c.customer===p.payload.customer);
      if(!this.#validWindow(p) || this.#allow(manager,'approve','demo')!==true ||
         !eligible || !isDeepStrictEqual(p,proposal(fresh,p.payload.customer))) {
        this.#transition(key,'QUEUED','BLOCKED',actor,'Authority, evidence, policy or deadline changed.');
        return false;
      }
      this.#transition(key,'QUEUED','DISPATCHING',actor,'Rechecked both feeds, decision, manager and time window.');
      return true;
    });
    if(!claim) return this.#row(key).state;
    // The local desk commits separately. A crash here may leave DISPATCHING.
    // Every ambiguous result needs lookup, never a second create on a timer.
    try { this.#desk.create(key,p.payload); }
    catch {
      return this.#transaction(()=>this.#transition(key,'DISPATCHING','UNKNOWN',actor,
        'No reliable acknowledgment. Hold for readback without resending.'));
    }
    this.#transaction(()=>this.#event(actor,'ACKNOWLEDGED',key,'Desk returned a response. Verification pending.'));
    return this.#row(key).state;
  }
  reconcile(actor,key) {
    this.#permission(actor,'verify');
    const {state,proposal:p}=this.#row(key);
    if(!['DISPATCHING','UNKNOWN'].includes(state)) return state;
    let record;
    try { record=this.#desk.lookup(key); } catch { record=null; }
    return this.#transaction(()=>{
      const current=this.#row(key);
      if(current.state!==state) return current.state;
      if(record && record.key===key && typeof record.id==='string' && record.id &&
          isDeepStrictEqual(record.payload,p.payload)) {
        return this.#transition(key,state,'VERIFIED',actor,
          'Read back '+record.id+'. Owner and order details match. Delivery remains unconfirmed.',
          {receipt:record.id});
      }
      return this.#transition(key,state,'UNKNOWN',actor,'Missing or conflicting receipt. Escalate for human review.');
    });
  }
  snapshot(){
    return this.#transaction(()=>({
      actions:this.#db.prepare('SELECT * FROM actions ORDER BY rowid').all().map(r=>{
        const {payload}=JSON.parse(r.proposal);
        return {key:r.key,customer:payload.customer,owner:payload.owner,state:r.state,receipt:r.receipt};
      }),
      events:this.#db.prepare('SELECT * FROM events ORDER BY seq').all().map(r=>({...r}))
    }));
  }
}
module.exports={ReviewQueue};
