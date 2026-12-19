'use strict';
const {DatabaseSync}=require('node:sqlite');
const {validId}=require('../integrations/feeds/read.cjs');
const {digest}=require('../integrations/http/pair.cjs');

// Ordered synthetic deltas. Revision zero is the empty baseline. Each feed
// advances by one page or repeats its checkpoint with no changed records.
class ChangeIndex {
  #db;
  constructor(file) {
    this.#db=new DatabaseSync(file,{timeout:5000});
    this.#db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS checkpoint(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        orders INTEGER,support INTEGER,signature TEXT) STRICT;
      INSERT OR IGNORE INTO checkpoint VALUES(1,0,0,'');
      CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,ticket INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS promises(id TEXT PRIMARY KEY,customer TEXT NOT NULL
        REFERENCES accounts DEFERRABLE INITIALLY DEFERRED,cents INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS by_owner ON promises(customer);
      CREATE TABLE IF NOT EXISTS decisions(id TEXT PRIMARY KEY,customer TEXT,cents INTEGER,decision TEXT) STRICT;
      CREATE TEMP TABLE dirty(id TEXT PRIMARY KEY) STRICT;`);
  }
  close(){this.#db.close();}
  rows(){return this.#db.prepare('SELECT * FROM decisions ORDER BY id').all().map(r=>({...r}));}
  apply(page) {
    const db=this.#db;
    if(page.tenant!=='demo'||page.complete!==true) throw Error('Incomplete demo pair');
    const signature=digest(page);
    db.exec('BEGIN IMMEDIATE');
    try {
      const head=db.prepare('SELECT * FROM checkpoint').get();
      if(signature===head.signature) {db.exec('COMMIT');return 0;}
      db.exec('DELETE FROM dirty');
      const mark=db.prepare('INSERT OR IGNORE INTO dirty VALUES(?)');
      const related=db.prepare('INSERT OR IGNORE INTO dirty SELECT id FROM promises WHERE customer=?');
      const account=db.prepare('INSERT OR REPLACE INTO accounts VALUES(?,?)');
      const order=db.prepare('INSERT OR REPLACE INTO promises VALUES(?,?,?)');
      const dropAccount=db.prepare('DELETE FROM accounts WHERE id=?');
      const dropOrder=db.prepare('DELETE FROM promises WHERE id=?');
      let advanced=false;
      for(const name of ['support','orders']) {
        const {revision,changes}=page[name];
        const step=revision-head[name];
        if(!Number.isSafeInteger(revision)||![0,1].includes(step)||!Array.isArray(changes)||
           (!step && changes.length)) throw Error('Gap or conflicting revision');
        if(step) advanced=true;
        const seen=new Set();
        for(const row of changes) {
          const {id}=row;
          if(row.tenant!=='demo'||!validId(id)||seen.has(id)) throw Error('Invalid identity');
          seen.add(id);
          if(name==='support') {
            related.run(id);
            if(row.remove===true) dropAccount.run(id);
            else if(typeof row.ticket==='boolean') account.run(id,Number(row.ticket));
            else throw Error('Invalid account');
          } else {
            mark.run(id);
            if(row.remove===true) dropOrder.run(id);
            else if(validId(row.customer)&&Number.isSafeInteger(row.cents)&&row.cents>=0)
              order.run(id,row.customer,row.cents);
            else throw Error('Invalid commitment');
          }
        }
      }
      if(!advanced) throw Error('Conflicting pair');
      db.exec(`DELETE FROM decisions WHERE id IN (SELECT id FROM dirty);
        INSERT INTO decisions SELECT p.id,p.customer,p.cents,
        CASE WHEN a.ticket=1 THEN 'HOLD' ELSE 'REVIEW' END
        FROM dirty d JOIN promises p ON p.id=d.id JOIN accounts a ON a.id=p.customer;`);
      const count=db.prepare('SELECT count(*) AS n FROM dirty').get().n;
      db.prepare('UPDATE checkpoint SET orders=?,support=?,signature=?')
        .run(page.orders.revision,page.support.revision,signature);
      db.exec('COMMIT');
      return count;
    } catch(e) {db.exec('ROLLBACK');throw e;}
  }
}
module.exports={ChangeIndex};
