'use strict';
const {DatabaseSync}=require('node:sqlite');
const {validId}=require('../integrations/feeds/read.cjs');

// An expired lease is uncertain. Recovery is by evidence, never by relaunch.
class RunLedger {
  #db;
  constructor(file) {
    this.#db=new DatabaseSync(file,{timeout:5000});
    this.#db.exec(`CREATE TABLE IF NOT EXISTS runs(
      id TEXT PRIMARY KEY, worker TEXT NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('ACTIVE','UNKNOWN','DONE')),
      receipt TEXT UNIQUE) STRICT`);
  }
  close(){this.#db.close();}
  claim(id,worker,now,ttl) {
    if(![id,worker].every(validId)||![now,ttl,now+ttl].every(Number.isSafeInteger)||ttl<=0)
      throw Error('Invalid lease');
    return this.#db.prepare("INSERT OR IGNORE INTO runs VALUES(?,?,?,'ACTIVE',NULL)")
      .run(id,worker,now+ttl).changes===1;
  }
  state(id,now) {
    if(!Number.isSafeInteger(now)) throw Error('Invalid clock');
    this.#db.prepare("UPDATE runs SET state='UNKNOWN' WHERE id=? AND state='ACTIVE' AND expires<=?")
      .run(id,now);
    return this.#db.prepare('SELECT state FROM runs WHERE id=?').get(id)?.state;
  }
  confirm(id,worker,lookup) {
    const proof=lookup(id);
    if(!validId(proof?.receipt)||proof.id!==id||proof.worker!==worker||proof.tenant!=='demo')
      throw Error('Missing independent run evidence');
    return this.#db.prepare("UPDATE runs SET state='DONE',receipt=? WHERE id=? AND worker=? AND state<>'DONE'")
      .run(proof.receipt,id,worker).changes===1;
  }
}
module.exports={RunLedger};
