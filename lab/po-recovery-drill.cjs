'use strict';
// T19-539..544 synthetic purchase-order recovery drill.
//
// Offline and disposable. Two separate SQLite files stand in for the caller's
// drill ledger and for a synthetic receiver. The receiver commits the order and
// then the acknowledgment is lost, so the caller only knows the outcome is
// UNKNOWN. That state is durable across restarts, a second send is refused,
// and only an independent receiver lookup (its own read-only connection, never
// the send path) can move the drill to VERIFIED. Absence or any mismatch in
// tenant, operation, order, currency, amount or owner escalates for a human
// and never notifies anyone. Nothing here touches production dispatch, real
// billing, customers or the network.
const {DatabaseSync}=require('node:sqlite');
const {isDeepStrictEqual}=require('node:util');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const DRILL={tenant:'demo',operation:'purchase_order.create',currency:'USD',amountCents:500000};
const FIELDS=['tenant','operation','orderId','currency','amountCents','owner'];

Object.freeze(DRILL);
Object.freeze(FIELDS);

class AckLost extends Error {}

// Only files inside a fresh temp directory are allowed: no :memory: shortcuts
// that would fake a restart, and no paths that could point at a real store.
function disposable(file) {
  if(typeof file!=='string' || !path.isAbsolute(file)) throw Error('Drill needs an absolute disposable file');
  const tmp=fs.realpathSync(os.tmpdir())+path.sep;
  const dir=fs.realpathSync(path.dirname(file))+path.sep;
  if(!dir.startsWith(tmp)) throw Error('Drill files must live under the OS temp directory');
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(stat && (!stat.isFile() || stat.nlink!==1)) throw Error('Unsafe drill file');
  return file;
}

function plainText(v) {
  return typeof v==='string' && v.trim()===v && v.length>0 && v.length<=64 && /^[\w.:-]+$/.test(v);
}

function validateOrder(order) {
  const o={...order};
  const keys=Object.keys(o).sort();
  if(keys.join()!==[...FIELDS,'synthetic'].sort().join()) throw Error('Drill order has unexpected fields');
  if(o.synthetic!==true) throw Error('Only synthetic drill orders are allowed');
  if(o.tenant!==DRILL.tenant) throw Error('Wrong tenant for drill');
  if(o.operation!==DRILL.operation) throw Error('Wrong operation for drill');
  if(o.currency!==DRILL.currency) throw Error('Drill currency must be USD');
  if(o.amountCents!==DRILL.amountCents) throw Error('Drill amount must be exactly 500000 cents');
  if(!plainText(o.orderId) || !o.orderId.startsWith('SYN-PO-')) throw Error('Drill order id must be synthetic');
  if(!plainText(o.owner)) throw Error('Drill owner is required');
  return Object.freeze({...o});
}

function keyOf(o) {
  return [o.tenant,o.operation,o.orderId].join('/');
}

// Synthetic receiver. commit() is the write path; lookup is deliberately only
// exposed through ReceiverReadback, which opens its own read-only connection.
class SyntheticPOReceiver {
  #db; #insert; #select;
  constructor(file) {
    this.file=disposable(file);
    this.#db=new DatabaseSync(file,{timeout:5000});
    try {
      if(this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE lower(name)='drills'").get())
        throw Error('Separate drill files required');
      this.#db.exec(`
        PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS po_orders (
          receipt INTEGER PRIMARY KEY,
          op_key TEXT NOT NULL UNIQUE,
          tenant TEXT NOT NULL, operation TEXT NOT NULL, order_id TEXT NOT NULL,
          currency TEXT NOT NULL, amount_cents INTEGER NOT NULL, owner TEXT NOT NULL,
          synthetic INTEGER NOT NULL CHECK (synthetic = 1)
        ) STRICT;`);
      this.#insert=this.#db.prepare(`INSERT INTO po_orders
        (op_key,tenant,operation,order_id,currency,amount_cents,owner,synthetic)
        VALUES (?,?,?,?,?,?,?,1) ON CONFLICT(op_key) DO NOTHING`);
      this.#select=this.#db.prepare('SELECT receipt FROM po_orders WHERE op_key=?');
    } catch(e) { this.#db.close(); throw e; }
    this.commits=0;
  }
  // Commit then, optionally, lose the acknowledgment. The row is durable
  // whether or not the caller ever hears back.
  commit(order,{loseAck=false}={}) {
    const o=validateOrder(order);
    this.commits++;
    this.#insert.run(keyOf(o),o.tenant,o.operation,o.orderId,o.currency,o.amountCents,o.owner);
    const {receipt}=this.#select.get(keyOf(o));
    if(loseAck) throw new AckLost('Receiver acknowledgment timed out');
    return {receipt:'PO-'+receipt};
  }
  // Test-only tampering of the receiver's own record, used to drive mismatch
  // escalations. It never touches the caller ledger.
  tamper(orderKey,column,value) {
    if(!['tenant','operation','order_id','currency','amount_cents','owner'].includes(column))
      throw Error('Unknown receiver column');
    this.#db.prepare(`UPDATE po_orders SET ${column}=? WHERE op_key=?`).run(value,orderKey);
  }
  remove(orderKey) { this.#db.prepare('DELETE FROM po_orders WHERE op_key=?').run(orderKey); }
  count() { return this.#db.prepare('SELECT count(*) AS n FROM po_orders').get().n; }
  close() { this.#db.close(); }
}

// Independent lookup: a separate read-only connection, queried by order
// identity only, so a wrong tenant/operation/amount on the receiver side is
// visible rather than filtered away.
class ReceiverReadback {
  #db;
  constructor(file) {
    this.#db=new DatabaseSync(disposable(file),{readOnly:true,timeout:5000});
  }
  find(opKey,orderId) {
    const rows=this.#db.prepare(`SELECT receipt,op_key,tenant,operation,order_id,currency,
      amount_cents,owner FROM po_orders WHERE op_key=? OR order_id=? ORDER BY receipt`).all(opKey,orderId);
    return rows.map(r=>({source:'independent_lookup',receipt:'PO-'+r.receipt,opKey:r.op_key,
      tenant:r.tenant,operation:r.operation,orderId:r.order_id,currency:r.currency,
      amountCents:r.amount_cents,owner:r.owner}));
  }
  close() { this.#db.close(); }
}

const lookup=ReceiverReadback.prototype.find;

// Caller-side drill ledger. States: PREPARED -> SENDING -> (CONFIRMED_BY_ACK |
// UNKNOWN) -> VERIFIED | ESCALATED. A drill that has left PREPARED is never
// sent again, regardless of what the caller believes happened.
class PORecoveryDrill {
  #db;
  constructor(file,{clock=()=>Date.parse('2026-12-19T07:16:41.000Z')}={}) {
    this.file=disposable(file);
    this.clock=clock;
    this.#db=new DatabaseSync(file,{timeout:5000});
    try {
      if(this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE lower(name)='po_orders'").get())
        throw Error('Separate drill files required');
      this.#db.exec(`
        PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS drills (
          op_key TEXT PRIMARY KEY,
          order_json TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN
            ('PREPARED','SENDING','CONFIRMED_BY_ACK','UNKNOWN','VERIFIED','ESCALATED')),
          sends INTEGER NOT NULL DEFAULT 0 CHECK (sends <= 1),
          ack_receipt TEXT,
          evidence_json TEXT,
          escalation TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS drill_events (
          id INTEGER PRIMARY KEY, at TEXT NOT NULL, op_key TEXT NOT NULL,
          event TEXT NOT NULL, detail TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS notifications (
          id INTEGER PRIMARY KEY, op_key TEXT NOT NULL, channel TEXT NOT NULL
        ) STRICT;`);
    } catch(e) { this.#db.close(); throw e; }
  }
  #event(key,event,detail=null) {
    this.#db.prepare('INSERT INTO drill_events(at,op_key,event,detail) VALUES(?,?,?,?)')
      .run(new Date(this.clock()).toISOString(),key,event,detail);
  }
  #row(key) {
    const r=this.#db.prepare('SELECT * FROM drills WHERE op_key=?').get(key);
    if(!r) throw Error('Unknown drill');
    return r;
  }
  prepare(order) {
    const o=validateOrder(order);
    const key=keyOf(o);
    return this.#atomic(()=>{
      const res=this.#db.prepare(`INSERT INTO drills(op_key,order_json,state) VALUES(?,?,'PREPARED')
        ON CONFLICT(op_key) DO NOTHING`).run(key,JSON.stringify(o));
      if(res.changes) this.#event(key,'PREPARED');
      else if(!isDeepStrictEqual(JSON.parse(this.#row(key).order_json),o)) throw Error('Drill conflict for same order');
      return key;
    });
  }
  // Single send. SENDING is persisted before the receiver is called, so a
  // crash between commit and acknowledgment still reads as "may have sent".
  send(key,receiver,opts) {
    this.#db.exec('BEGIN IMMEDIATE');
    let order;
    try {
      const r=this.#row(key);
      if(r.state!=='PREPARED' || r.sends!==0) throw Error(`Resend forbidden: drill is ${r.state}`);
      this.#db.prepare("UPDATE drills SET state='SENDING',sends=1 WHERE op_key=?").run(key);
      this.#event(key,'SENDING');
      this.#db.exec('COMMIT');
      order=JSON.parse(r.order_json);
    } catch(e) { if(this.#db.isTransaction) this.#db.exec('ROLLBACK'); throw e; }
    let receipt, failure;
    try { ({receipt}=receiver.commit(order,opts)); }
    catch(e) { failure=e instanceof AckLost ? 'ack_timeout' : 'send_error'; }
    return this.#atomic(()=>{
      const current=this.#row(key).state;
      if(current!=='SENDING') return current;
      if(failure || typeof receipt!=='string' || !/^PO-[1-9]\d*$/.test(receipt)) {
        this.#db.prepare("UPDATE drills SET state='UNKNOWN' WHERE op_key=?").run(key);
        this.#event(key,'UNKNOWN',failure ?? 'invalid_ack');
        return 'UNKNOWN';
      }
      this.#db.prepare("UPDATE drills SET state='CONFIRMED_BY_ACK',ack_receipt=? WHERE op_key=?").run(receipt,key);
      this.#event(key,'ACKNOWLEDGED',receipt);
      return 'CONFIRMED_BY_ACK';
    });
  }
  #atomic(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      this.#db.exec('COMMIT');
      return result;
    } catch(e) {
      if(this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw e;
    }
  }
  recover() {
    return this.#atomic(()=>{
      const stuck=this.#db.prepare("UPDATE drills SET state='UNKNOWN' WHERE state='SENDING' RETURNING op_key").all();
      for(const {op_key} of stuck) this.#event(op_key,'UNKNOWN','recovered_after_restart');
      return stuck.length;
    });
  }
  reconcile(key,readback) {
    if(!(readback instanceof ReceiverReadback)) throw Error('Reconciliation needs an independent receiver lookup');
    const r=this.#row(key);
    if(r.state==='VERIFIED') return this.verifiedOutcome(key,readback).state;
    if(!['UNKNOWN','CONFIRMED_BY_ACK'].includes(r.state)) return r.state;
    const o=validateOrder(JSON.parse(r.order_json));
    if(keyOf(o)!==key) throw Error('Inconsistent drill identity');
    let found;
    try { found=lookup.call(readback,key,o.orderId); }
    catch {
      const state=this.#row(key).state;
      if(state==='VERIFIED') throw Error('Receiver evidence unavailable');
      return state;
    }
    return this.#atomic(()=>{
      const current=this.#row(key);
      if(current.state==='VERIFIED') return this.verifiedOutcome(key,readback).state;
      if(current.state!==r.state) return current.state;
      if(current.order_json!==r.order_json) throw Error('Changed drill order');
      return this.#decide(key,current,o,found);
    });
  }
  #decide(key,r,o,found) {
    const escalate=reason=>{
      this.#db.prepare("UPDATE drills SET state='ESCALATED',escalation=?,evidence_json=? WHERE op_key=?")
        .run(reason,JSON.stringify(found),key);
      this.#event(key,'ESCALATED',reason); // human review only: no notification row
      return 'ESCALATED';
    };
    if(found.length===0) return escalate('absent');
    if(found.length>1) return escalate('ambiguous');
    const ev=found[0];
    if(ev.source!=='independent_lookup' || !/^PO-[1-9]\d*$/.test(ev.receipt)) return escalate('evidence_not_independent');
    const bad=FIELDS.filter(f=>ev[f]!==o[f]);
    if(ev.opKey!==key && !bad.includes('operation')) bad.push('operation');
    if(bad.length) return escalate('mismatch:'+bad.join(','));
    if(r.ack_receipt && r.ack_receipt!==ev.receipt) return escalate('mismatch:receipt');
    this.#db.prepare("UPDATE drills SET state='VERIFIED',evidence_json=? WHERE op_key=?").run(JSON.stringify(ev),key);
    this.#event(key,'VERIFIED',ev.receipt);
    return 'VERIFIED';
  }
  // A verified claim must carry independent evidence; an ack receipt alone
  // or caller-supplied evidence never counts.
  // The operator supplies the trusted receiver. This checks ledger consistency,
  // not the authenticity of the receiver or a jointly modified pair of files.
  verifiedOutcome(key,readback) {
    const r=this.#row(key);
    if(r.state!=='VERIFIED') throw Error(`No verified outcome: drill is ${r.state}`);
    const ev=JSON.parse(r.evidence_json ?? 'null');
    const order=validateOrder(JSON.parse(r.order_json));
    if(ev?.source!=='independent_lookup' || ev.opKey!==key || keyOf(order)!==key ||
       !/^PO-[1-9]\d*$/.test(ev.receipt) || (r.ack_receipt && ev.receipt!==r.ack_receipt) ||
       FIELDS.some(field=>ev[field]!==order[field])) throw Error('Verified outcome lacks independent evidence');
    if(!(readback instanceof ReceiverReadback)) throw Error('Independent receiver lookup required');
    let rows;
    try { rows=lookup.call(readback,key,order.orderId); }
    catch { throw Error('Receiver evidence unavailable'); }
    if(rows.length!==1 || !isDeepStrictEqual(rows[0],ev)) throw Error('Receiver evidence changed');
    return {key,state:r.state,receipt:ev.receipt,evidence:ev};
  }
  // Read-only list of unresolved sends. No automatic retry or notification.
  handoff() {
    return this.#db.prepare(`SELECT op_key,state FROM drills
      WHERE state IN ('SENDING','UNKNOWN','CONFIRMED_BY_ACK','ESCALATED') ORDER BY op_key`).all()
      .map(r=>({key:r.op_key,reason:r.state,instruction:'Check receiver. Do not resend.'}));
  }
  snapshot() {
    return {
      drills:this.#db.prepare(`SELECT op_key,state,sends,ack_receipt,escalation,
        json_extract(evidence_json,'$.source') AS evidence_source FROM drills ORDER BY op_key`).all()
        .map(r=>({...r})),
      events:this.#db.prepare('SELECT op_key,event,detail FROM drill_events ORDER BY id').all().map(r=>({...r})),
      notifications:this.#db.prepare('SELECT count(*) AS n FROM notifications').get().n
    };
  }
  close() { this.#db.close(); }
}

// Invariants a drill run must satisfy. Used by the tests and by the failing
// controls, which feed deliberately broken traces through the same checks.
function checkDrill({snapshot,receiverCommits,receiverRows}) {
  const defects=[];
  for(const d of snapshot.drills) {
    if(d.sends>1) defects.push(`${d.op_key}: resent`);
    if(d.state==='VERIFIED' && d.evidence_source!=='independent_lookup')
      defects.push(`${d.op_key}: verified without independent evidence`);
  }
  if(receiverCommits>snapshot.drills.length) defects.push('receiver saw more commits than drills');
  if(receiverRows>snapshot.drills.length) defects.push('receiver holds duplicate orders');
  if(snapshot.notifications!==0) defects.push('escalation sent a notification');
  return defects;
}

function drillOrder(overrides={}) {
  return {synthetic:true,tenant:'demo',operation:DRILL.operation,orderId:'SYN-PO-0001',
    currency:'USD',amountCents:DRILL.amountCents,owner:'ops-drill-owner',...overrides};
}

module.exports={DRILL,FIELDS,AckLost,SyntheticPOReceiver,ReceiverReadback,PORecoveryDrill,
  checkDrill,drillOrder,keyOf};
