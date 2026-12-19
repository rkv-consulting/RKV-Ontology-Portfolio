'use strict';
// Offline demo only. Portfolio and source identity come from a trusted envelope,
// never from a work order. Calls are synchronous and return only after COMMIT.
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {serialize}=require('node:v8');
const {assess}=require('../adapters/maintenance.cjs');
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(x);
const hash=x=>createHash('sha256').update(serialize(x)).digest('hex');
const count=x=>Number.isSafeInteger(x)&&x>=0;
const empty=(status,reason)=>({status,reason,decisions:[],warnings:[]});
class UrgentReview {
  constructor(file,{portfolios,clock=Date.now}){
    this.clock=clock;
    this.portfolios=new Map(Object.entries(structuredClone(portfolios)));
    for(const [p,cfg] of this.portfolios)if(!id(p)||!id(cfg?.supervisor))throw Error('Portfolio needs a duty supervisor');
    this.db=new DatabaseSync(file,{timeout:5000});
    try {
      this.db.exec(`
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS property_events(
          portfolio TEXT, event TEXT, version INTEGER, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
          reason TEXT, PRIMARY KEY(portfolio,event,version)) STRICT;
        CREATE TABLE IF NOT EXISTS property_warnings(
          portfolio TEXT, event TEXT, first_version INTEGER NOT NULL, last_version INTEGER NOT NULL,
          observed INTEGER, visible INTEGER NOT NULL, reason TEXT NOT NULL, owner TEXT NOT NULL,
          corrected INTEGER, disposition TEXT, actor TEXT, disposed INTEGER,
          PRIMARY KEY(portfolio,event)) STRICT;
        CREATE TABLE IF NOT EXISTS property_required(
          portfolio TEXT,event TEXT,work TEXT,PRIMARY KEY(portfolio,event,work)) STRICT;
        CREATE TABLE IF NOT EXISTS property_rejections(
          portfolio TEXT,event TEXT,version INTEGER,fingerprint TEXT,reason TEXT,
          PRIMARY KEY(portfolio,event,version,fingerprint)) STRICT;
        CREATE TABLE IF NOT EXISTS property_reassignments(
          portfolio TEXT,event TEXT,generation INTEGER,src TEXT,dest TEXT,ts INTEGER,
          PRIMARY KEY(portfolio,event,generation)) STRICT;
        CREATE TABLE IF NOT EXISTS property_intake(fingerprint TEXT PRIMARY KEY, observed INTEGER NOT NULL) STRICT;
      `);
    } catch(e){this.db.close();throw e}
  }
  close(){this.db.close()}
  now(){const t=this.clock();if(!count(t))throw Error('Invalid observation clock');return t}
  atomic(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.db.exec('COMMIT');return result}
    catch(e){try{this.db.exec('ROLLBACK')}catch{}throw e}
  }
  portfolio(p){const cfg=this.portfolios.get(p);if(!cfg)throw Error('Unknown portfolio');return cfg}
  warnings(p,{includeResolved=false}={}){
    this.portfolio(p);
    const now=this.now();
    return this.db.prepare('SELECT w.*,(SELECT count(*) FROM property_reassignments r WHERE r.portfolio=w.portfolio AND r.event=w.event) generation FROM property_warnings w WHERE portfolio=? ORDER BY event').all(p)
      .filter(w=>includeResolved||w.disposition===null).map(w=>({
        portfolio:p,eventId:w.event,version:w.first_version,latestRejectedVersion:w.last_version,
        reason:w.reason,owner:w.owner,generation:w.generation,kind:'UNVERIFIED_EMERGENCY',entryPermitted:false,
        observedAt:w.observed,visibleAt:w.visible,latencyMs:w.observed===null?null:w.visible-w.observed,
        ageMs:w.observed===null?null:now-w.observed,correctedVersion:w.corrected,disposition:w.disposition,
        disposedBy:w.actor,disposedAt:w.disposed
      }));
  }
  reassignWarning(p,eventId,from,to,generation=0){
    const cfg=this.portfolio(p);
    if(to!==cfg.supervisor||to===from||!count(generation))throw Error('Current duty supervisor required');
    return this.atomic(()=>{
      const w=this.warnings(p).find(w=>w.eventId===eventId);
      if(!w||w.owner!==from||w.generation!==generation)throw Error('Stale warning transfer');
      this.db.prepare('INSERT INTO property_reassignments VALUES(?,?,?,?,?,?)').run(p,eventId,generation+1,from,to,this.now());
      this.db.prepare('UPDATE property_warnings SET owner=? WHERE portfolio=? AND event=?').run(to,p,eventId);
      return this.warnings(p).find(w=>w.eventId===eventId);
    });
  }
  dispose(p,eventId,actor,disposition){
    const cfg=this.portfolio(p);
    if(actor!==cfg.supervisor||!id(disposition))throw Error('Explicit supervisor disposition required');
    return this.atomic(()=>{
      const result=this.db.prepare(`UPDATE property_warnings SET disposition=?,actor=?,disposed=?
        WHERE portfolio=? AND event=? AND owner=? AND disposition IS NULL AND corrected IS NOT NULL`)
        .run(disposition,actor,this.now(),p,eventId,actor);
      if(!result.changes)throw Error('No corrected warning awaiting disposition');
      return {portfolio:p,eventId,actor,disposition};
    });
  }
  validatePublication(){return null}
  publish(env,rows,decisions){return decisions}
  ingest(env,rows){
    const {portfolio:p,eventId:event,tenant,version:v,observedAt}=env??{};
    const now=this.now();
    const trusted=tenant==='demo'&&this.portfolios.has(p)&&id(event)&&count(v)&&v>0;
    // An explicitly foreign row cannot be exposed in the claimed portfolio.
    const foreign=Array.isArray(rows)&&rows.some(r=>r&&Object.hasOwn(r,'tenant')&&r.tenant!=='demo');
    const urgent=Array.isArray(rows)&&rows.some(r=>r?.priority==='emergency'&&(!Object.hasOwn(r,'tenant')||r.tenant==='demo'));
    if(!trusted||foreign){
      this.db.prepare('INSERT OR IGNORE INTO property_intake VALUES(?,?)').run(hash([env,rows]),now);
      if(!trusted||!urgent)return empty('RESTRICTED','RESTRICTED_INTAKE');
    }
    const cfg=this.portfolio(p),fingerprint=hash([observedAt,rows]);
    const validTime=count(observedAt)&&observedAt<=now;
    const result=this.atomic(()=>{
      const prev=this.db.prepare('SELECT * FROM property_events WHERE portfolio=? AND event=? ORDER BY version DESC LIMIT 1').get(p,event);
      // An older delivery can reappear after correction. Match its own
      // recorded version before deciding whether this is a new rejection.
      const original=prev?.version===v?prev:prev&&prev.version>v?
        this.db.prepare('SELECT * FROM property_events WHERE portfolio=? AND event=? AND version=?').get(p,event,v):null;
      if(original?.fingerprint===fingerprint)
        return {...empty(original.status,original.reason),replayed:true};
      const rejected=this.db.prepare('SELECT reason FROM property_rejections WHERE portfolio=? AND event=? AND version=? AND fingerprint=?').get(p,event,v,fingerprint);
      if(rejected)return {...empty('REJECTED',rejected.reason),replayed:true};
      let reason=null,decisions;
      if(prev&&v<=prev.version)reason='OUT_OF_ORDER_OR_CONFLICTING_EVENT';
      else if(foreign)reason='RESTRICTED_INTAKE';
      else if(!validTime||now-observedAt>60000)reason='INVALID_OR_STALE_SOURCE';
      else if(!Array.isArray(rows)||rows.length===0)reason='MISSING_ROWS';
      else {
        try{decisions=assess(rows)}
        catch(e){
          if(!/^(Invalid maintenance row|Missing maintenance row|Duplicate maintenance id) at [0-9]+$/.test(e.message))throw e;
          reason=e.message;
        }
      }
      if(!reason)reason=this.validatePublication(env,rows,decisions);
      if(!reason&&this.db.prepare('SELECT 1 FROM property_warnings WHERE portfolio=? AND event=? AND disposition IS NULL').get(p,event)){
        const required=this.db.prepare('SELECT work FROM property_required WHERE portfolio=? AND event=?').all(p,event);
        const escalations=new Set(decisions.filter(d=>d.decision==='ESCALATE').map(d=>d.id));
        if(!required.length||required.some(r=>!escalations.has(r.work)))reason='INCOMPLETE_EMERGENCY_CORRECTION';
      }
      const status=reason?'REJECTED':'PUBLISHED';
      if(!prev||v>prev.version)this.db.prepare('INSERT INTO property_events VALUES(?,?,?,?,?,?)')
        .run(p,event,v,fingerprint,status,reason);
      if(reason){
        this.db.prepare('INSERT INTO property_rejections VALUES(?,?,?,?,?)').run(p,event,v,fingerprint,reason);
        if(urgent){
          const remember=this.db.prepare('INSERT OR IGNORE INTO property_required VALUES(?,?,?)');
          for(const r of rows)if(r?.priority==='emergency'&&(!Object.hasOwn(r,'tenant')||r.tenant==='demo'))
            remember.run(p,event,id(r.id)?r.id:'');
          const visible=this.now();
          this.db.prepare(`INSERT INTO property_warnings(portfolio,event,first_version,last_version,observed,visible,reason,owner)
            VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(portfolio,event) DO UPDATE SET
            last_version=max(property_warnings.last_version,excluded.last_version),corrected=NULL,disposition=NULL,actor=NULL,disposed=NULL,
            reason=excluded.reason`)
            .run(p,event,v,v,validTime?observedAt:null,visible,reason,cfg.supervisor);
        }
        return empty(status,reason);
      }
      const published=this.publish(env,rows,decisions);
      this.db.prepare(`UPDATE property_warnings SET corrected=? WHERE portfolio=? AND event=?
        AND last_version<? AND disposition IS NULL AND corrected IS NULL`).run(v,p,event,v);
      return {status,decisions:published,replayed:false};
    });
    result.warnings=this.warnings(p).filter(w=>w.eventId===event);
    return result;
  }
}
module.exports={UrgentReview};
