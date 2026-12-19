'use strict';
// Isolated demo ledger. Each line owns its baseline supply; only incoming units
// are pooled. A reservation is an internal simulation, never a release or shipment.
const {DatabaseSync}=require('node:sqlite');
const {assess}=require('../adapters/manufacturing.cjs');
const {validId}=require('../integrations/feeds/read.cjs');
function check(value) { if (!validId(value)) throw Error('Invalid synthetic identifier'); }
class LotReservations {
  #db;
  constructor(file) {
    this.#db=new DatabaseSync(file,{timeout:5000});
    try {
      this.#db.exec(`
        PRAGMA trusted_schema=OFF;
        PRAGMA foreign_keys=ON;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS demo_lots(
          id TEXT PRIMARY KEY, required INTEGER NOT NULL, available INTEGER NOT NULL,
          original_hold INTEGER NOT NULL, held INTEGER NOT NULL, case_id TEXT
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demo_receipts(
          receipt TEXT PRIMARY KEY, lot TEXT NOT NULL REFERENCES demo_lots(id),
          units INTEGER NOT NULL CHECK(units>0)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS demo_claims(
          line TEXT PRIMARY KEY, lot TEXT NOT NULL REFERENCES demo_lots(id),
          units INTEGER NOT NULL CHECK(units>0)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS demo_receipt_lot ON demo_receipts(lot);
        CREATE INDEX IF NOT EXISTS demo_claim_lot ON demo_claims(lot);
      `);
    } catch (e) { this.#db.close();throw e; }
  }
  #tx(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {const result=fn();this.#db.exec('COMMIT');return result;}
    catch(e) {this.#db.exec('ROLLBACK');throw e;}
  }
  #lot(id) {
    check(id);
    const row=this.#db.prepare('SELECT * FROM demo_lots WHERE id=?').get(id);
    if(!row) throw Error('Unknown lot');
    return row;
  }
  register(row,caseId=null) {
    assess([row]);
    const {id,required,available,qualityHold,openCase}=row;
    if(openCase) check(caseId);
    else if(caseId!==null) throw Error('Unexpected case link');
    return this.#tx(()=>{
      this.#db.prepare('INSERT INTO demo_lots VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
        .run(id,required,available,+qualityHold,+qualityHold,caseId);
      const old=this.#lot(id);
      if(old.required!==required||old.available!==available||old.original_hold!==+qualityHold||old.case_id!==caseId)
        throw Error('Conflicting lot intake');
      return this.#view(id);
    });
  }
  #balance(id) {
    const incoming=this.#db.prepare('SELECT coalesce(sum(units),0) n FROM demo_receipts WHERE lot=?').get(id).n;
    const reserved=this.#db.prepare('SELECT coalesce(sum(units),0) n FROM demo_claims WHERE lot=?').get(id).n;
    if(!Number.isSafeInteger(incoming)||reserved>incoming) throw Error('Unreconciled incoming units');
    return {incoming,reserved,remaining:incoming-reserved};
  }
  stock(id) {return this.#tx(()=>{this.#lot(id);return this.#balance(id)});}
  receive(id,receiptId,qty) {
    check(receiptId);
    if(!Number.isSafeInteger(qty)||qty<=0)throw Error('Invalid receipt quantity');
    return this.#tx(()=>{
      const r=this.#lot(id);
      this.#db.prepare('INSERT INTO demo_receipts VALUES(?,?,?) ON CONFLICT(receipt) DO NOTHING').run(receiptId,id,qty);
      const old=this.#db.prepare('SELECT lot,units FROM demo_receipts WHERE receipt=?').get(receiptId);
      if(old.lot!==id||old.units!==qty)throw Error('Conflicting receipt');
      const balance=this.#balance(id);
      if(!Number.isSafeInteger(balance.incoming+r.available))throw Error('Unsafe quantity total');
      return balance;
    });
  }
  hold(id,actor) {
    if(actor!=='quality-lead')throw Error('Quality lead required');
    return this.#tx(()=>{
      this.#lot(id);
      this.#db.prepare('UPDATE demo_lots SET held=1 WHERE id=?').run(id);
      return this.#view(id);
    });
  }
  #view(id,lineId=null) {
    const lot=this.#lot(id);
    if(lineId!==null)check(lineId);
    const prior=lineId===null?null:this.#db.prepare('SELECT lot,units FROM demo_claims WHERE line=?').get(lineId);
    if(prior&&prior.lot!==id)throw Error('Line already bound to another lot');
    const {remaining}=this.#balance(id);
    const reserved=prior?.units??0;
    const available=lot.available+(reserved||remaining);
    const [result]=assess([{id,tenant:'demo',required:lot.required,available,
      qualityHold:!!lot.held,openCase:lot.case_id!==null}]);
    return {...result,lineId,caseId:lot.case_id,reserved,shortage:Math.max(0,lot.required-available),
      owner:lot.held?'quality-lead':lot.case_id?'case-owner':result.decision==='REVIEW'?'materials-planner':null,
      released:false};
  }
  inspect(id,lineId=null) {return this.#tx(()=>this.#view(id,lineId));}
  claim(id,lineId) {
    check(lineId);
    return this.#tx(()=>{
      // Recheck lead disposition and both stock ledgers under the same writer lock.
      const current=this.#view(id,lineId);
      if(current.decision!=='CLEAR'||current.reserved) return current;
      const lot=this.#lot(id);
      const units=lot.required-lot.available;
      if(units<=0)return current;
      this.#db.prepare('INSERT INTO demo_claims VALUES(?,?,?)').run(lineId,id,units);
      return this.#view(id,lineId);
    });
  }
  close(){this.#db.close();}
}
module.exports={LotReservations};
