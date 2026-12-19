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
    this.#upgrade();
  }
  // Exposure per customer and decision. Triggers on decisions keep only the
  // touched groups current inside the writer's transaction; the named CHECK
  // refuses any sum JavaScript cannot represent exactly, failing the statement
  // so apply() rolls the whole page back.
  #upgrade() {
    const db=this.#db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const found=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='exposure'").get();
      // A missing trigger can leave an existing summary stale across a restart.
      const intact=found && db.prepare(`SELECT count(*) AS n FROM sqlite_master
        WHERE type='trigger' AND tbl_name='decisions'
          AND name IN ('exposure_add','exposure_drop','exposure_edit')`).get().n===3;
      db.exec(`
        CREATE TABLE IF NOT EXISTS exposure(customer TEXT NOT NULL,decision TEXT NOT NULL,
          count INTEGER NOT NULL,cents INTEGER NOT NULL,
          CONSTRAINT unsafe_exposure CHECK(count>0 AND cents BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}),
          PRIMARY KEY(customer,decision)) STRICT, WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS exposure_add AFTER INSERT ON decisions BEGIN
          INSERT INTO exposure VALUES(new.customer,new.decision,1,new.cents)
          ON CONFLICT DO UPDATE SET count=count+1,cents=cents+excluded.cents;
        END;
        CREATE TRIGGER IF NOT EXISTS exposure_drop AFTER DELETE ON decisions BEGIN
          DELETE FROM exposure WHERE customer=old.customer AND decision=old.decision AND count=1;
          UPDATE exposure SET count=count-1,cents=cents-old.cents
          WHERE customer=old.customer AND decision=old.decision;
        END;
        CREATE TRIGGER IF NOT EXISTS exposure_edit AFTER UPDATE ON decisions BEGIN
          SELECT RAISE(ABORT,'decisions are replaced, not updated');
        END;`);
      if(!intact) db.exec(`DELETE FROM exposure; INSERT INTO exposure SELECT customer,decision,count(*),sum(cents)
        FROM decisions GROUP BY customer,decision;`);
      db.exec('COMMIT');
    } catch(e) {db.exec('ROLLBACK');this.#db.close();throw e;}
  }
  exposure() {
    return this.#db.prepare('SELECT customer,decision,count,cents FROM exposure ORDER BY customer,decision')
      .all().map(r=>({...r}));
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
