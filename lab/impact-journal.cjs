'use strict';
// Durable wrapper around ImpactIndex. Every accepted revision is one committed SQLite page.
// A restart replays the contiguous committed pages once. Wrong scope, gaps or corrupt pages
// fail closed: the journal refuses all further work instead of serving a partial forecast.
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {ImpactIndex}=require('./impact.cjs');

const ROW_KEYS=['tenant','id','customer','resource','planned','due','amount','state','ticket'];
const FORMAT=1;
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
// Same canonical form and digest as ImpactIndex, so a stored page can be checked against it.
const canonical=c=>Object.hasOwn(c,'remove')?{tenant:'demo',id:c.id,remove:true}
  :Object.fromEntries(ROW_KEYS.map(k=>[k,c[k]]));
const digestOf=(revision,changes)=>sha(JSON.stringify([revision,changes]));

class JournalError extends Error{}
const broken=msg=>new JournalError(msg);

class ImpactJournal{
  #db;#version;#idx;#delay;#resource;#scope;#fault=null;#closed=false;
  constructor(file,delay,resource='R1'){
    this.#idx=new ImpactIndex(delay,resource); // validates delay and scope before touching disk
    this.#delay=delay;this.#resource=resource;
    this.#scope=JSON.stringify({format:FORMAT,tenant:'demo',delay,resource});
    try{this.#db=new DatabaseSync(file,{timeout:5000})}
    catch(e){throw broken('Journal unreadable: '+e.message)}
    try{this.#open()}
    catch(e){try{this.#db.close()}catch{}this.#closed=true;throw e}
  }
  #open(){
    const db=this.#db;
    try{
      db.exec('PRAGMA journal_mode=WAL');db.exec('PRAGMA synchronous=FULL');
      const ok=db.prepare('PRAGMA quick_check').all().map(r=>Object.values(r)[0]);
      if(ok.length!==1||ok[0]!=='ok')throw broken('Journal corruption: integrity check failed');
    }catch(e){throw e instanceof JournalError?e:broken('Journal unreadable: '+e.message)}
    this.#tx('IMMEDIATE',()=>{
      const fresh=!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('journal_meta','journal_pages')").get();
      db.exec(`CREATE TABLE IF NOT EXISTS journal_meta(k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS journal_pages(revision INTEGER PRIMARY KEY CHECK(revision>=1),
          digest TEXT NOT NULL, body TEXT NOT NULL) STRICT`);
      if(fresh)db.prepare("INSERT INTO journal_meta VALUES('scope',?),('head','0')").run(this.#scope);
      this.#catchUp();
    });
  }
  // Runs fn inside one SQLite transaction. Any error rolls the transaction back.
  #tx(mode,fn){
    this.#db.exec('BEGIN '+mode);
    let out;
    try{out=fn();this.#db.exec('COMMIT')}
    catch(e){if(this.#db.isTransaction)try{this.#db.exec('ROLLBACK')}catch{}throw e}
    return out;
  }
  #usable(){
    if(this.#closed)throw broken('Journal closed');
    if(this.#fault)throw broken('Journal unavailable: '+this.#fault.message);
  }
  #fail(e){if(e instanceof JournalError&&!this.#fault)this.#fault=e;return e}
  // Applies committed pages newer than the in-memory index. Must run inside a transaction.
  #catchUp(){
    const db=this.#db,have=this.#idx.revision;
    const meta=Object.fromEntries(db.prepare('SELECT k,v FROM journal_meta').all().map(r=>[r.k,r.v]));
    if(meta.scope!==this.#scope)throw broken('Wrong journal scope');
    const shape=db.prepare('SELECT count(*) n, coalesce(min(revision),0) lo, coalesce(max(revision),0) hi FROM journal_pages').get();
    if(shape.n!==shape.hi||(shape.n&&shape.lo!==1))throw broken('Journal gap: '+shape.n+' pages for revisions '+shape.lo+'..'+shape.hi);
    if(shape.hi<have)throw broken('Journal truncated: '+shape.hi+' committed pages, '+have+' already applied');
    if(meta.head!==String(shape.hi))throw broken('Journal truncated or committed head mismatch');
    // A different connection may have edited any page, even if the last digest is unchanged.
    const version=db.prepare('PRAGMA data_version').get().data_version;
    if(have&&version!==this.#version){
      for(const p of db.prepare('SELECT revision,digest,body FROM journal_pages WHERE revision<=?').iterate(have)){
        let changes;
        try{changes=JSON.parse(p.body)}catch{throw broken('Journal corruption: invalid page')}
        if(p.digest!==this.#idx.digests[p.revision-1]||digestOf(p.revision,changes)!==p.digest)
          throw broken('Journal corruption: page '+p.revision+' changed after it was applied');
      }
    }
    this.#version=version;
    if(shape.hi===have)return;
    for(const p of db.prepare('SELECT revision,digest,body FROM journal_pages WHERE revision>? ORDER BY revision').iterate(have)){
      let changes;
      try{changes=JSON.parse(p.body)}catch{throw broken('Journal corruption: page '+p.revision+' is not JSON')}
      if(!Array.isArray(changes)||digestOf(p.revision,changes)!==p.digest)
        throw broken('Journal corruption: page '+p.revision+' does not match its digest');
      let r;
      try{r=this.#idx.apply({tenant:'demo',revision:p.revision,complete:true,changes})}
      catch(e){throw broken('Journal corruption: page '+p.revision+' rejected: '+e.message)}
      if(r.replayed||this.#idx.digests[p.revision-1]!==p.digest)
        throw broken('Journal corruption: page '+p.revision+' replayed out of order');
    }
  }
  // Rebuilds the in-memory index from committed pages only (used after a failed commit).
  #rebuild(){
    this.#idx=new ImpactIndex(this.#delay,this.#resource);
    try{this.#tx('DEFERRED',()=>this.#catchUp())}catch(e){throw this.#fail(e instanceof JournalError?e:broken(e.message))}
  }
  get revision(){return this.#idx.revision}
  apply(batch){
    this.#usable();
    let pending=false;
    try{
      return this.#tx('IMMEDIATE',()=>{
        this.#catchUp();                      // another writer may have committed first
        const before=this.#idx.revision;
        const r=this.#idx.apply(batch);        // validates; throws leave the index unchanged
        if(r.replayed)return r;                // already committed: never written twice
        pending=true;
        const changes=batch.changes.map(canonical),digest=digestOf(r.revision,changes);
        if(r.revision!==before+1||digest!==this.#idx.digests[r.revision-1])throw new Error('Batch changed while it was applied');
        this.#db.prepare('INSERT INTO journal_pages VALUES(?,?,?)').run(r.revision,digest,JSON.stringify(changes));
        this.#db.prepare("UPDATE journal_meta SET v=? WHERE k='head'").run(String(r.revision));
        return r;
      });
    }catch(e){
      this.#fail(e);
      // The page did not commit: drop the in-memory revision and return to the committed state.
      if(pending&&!this.#fault)this.#rebuild();
      throw e;
    }
  }
  snapshot(){
    this.#usable();
    try{this.#tx('DEFERRED',()=>this.#catchUp())}catch(e){throw this.#fail(e)}
    return this.#idx.snapshot();
  }
  close(){if(!this.#closed){this.#closed=true;this.#db.close()}}
}
module.exports={ImpactJournal,JournalError};
