'use strict';
const {UrgentReview}=require('./urgent-review.cjs');
const valid=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(x);
class PropertyHandoff extends UrgentReview {
  constructor(file,options){
    super(file,options);
    try{
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS property_orders(
          portfolio TEXT, work TEXT, body TEXT NOT NULL, PRIMARY KEY(portfolio,work)) STRICT;
        CREATE TABLE IF NOT EXISTS property_transfers(
          portfolio TEXT, work TEXT, source TEXT, destination TEXT, at INTEGER) STRICT;
      `);
    }catch(e){this.close();throw e}
  }
  lookup(p,work){
    this.portfolio(p);
    const row=this.db.prepare('SELECT body FROM property_orders WHERE portfolio=? AND work=?').get(p,work);
    return row?JSON.parse(row.body):null;
  }
  transfer(p,work,from,to,generation=0){
    const cfg=this.portfolio(p);
    if(!valid(to)||to===from||![cfg.supervisor,...(cfg.backups??[])].includes(to))throw Error('Unknown receiving supervisor');
    return this.atomic(()=>{
      const row=this.lookup(p,work);
      if(!row||row.decision!=='ESCALATE'||row.owner!==from||(row.generation??0)!==generation)throw Error('Missing escalation or stale owner');
      row.owner=to;row.generation=generation+1;
      this.db.prepare('UPDATE property_orders SET body=? WHERE portfolio=? AND work=?').run(JSON.stringify(row),p,work);
      this.db.prepare('INSERT INTO property_transfers VALUES(?,?,?,?,?)').run(p,work,from,to,this.now());
      return row;
    });
  }
  validatePublication({portfolio:p,observedAt,eventId},rows,decisions){
    const cfg=this.portfolio(p);
    const read=this.db.prepare("SELECT json_extract(body,'$.observedAt') AS observed,json_extract(body,'$.eventId') AS source,json_extract(body,'$.decision') AS decision FROM property_orders WHERE portfolio=? AND work=?");
    for(const d of decisions){
      const old=read.get(p,d.id);
      if(old?.observed>observedAt)return 'OLDER_OBSERVATION';
      if(old?.observed===observedAt&&old.source!==eventId&&old.decision==='ESCALATE'&&d.decision!=='ESCALATE')return 'AMBIGUOUS_DOWNGRADE';
      if(d.reason==='OPEN_CASE'&&!valid(cfg.caseOwners?.[d.id]))return 'MISSING_CASE_OWNER';
      if(d.reason==='LATE'&&!valid(cfg.contractor))return 'MISSING_CONTRACTOR_COORDINATOR';
      if(['ACCESS','ON_TIME'].includes(d.reason)&&!valid(cfg.coordinator))return 'MISSING_COORDINATOR';
    }
    return null;
  }
  publish(env,rows,decisions){
    const {portfolio:p,eventId,version,observedAt}=env,cfg=this.portfolio(p);
    const save=this.db.prepare('INSERT INTO property_orders VALUES(?,?,?) ON CONFLICT(portfolio,work) DO UPDATE SET body=excluded.body');
    const read=this.db.prepare('SELECT body FROM property_orders WHERE portfolio=? AND work=?');
    return decisions.map((d,i)=>{
      const row=rows[i],prior=read.get(p,d.id);
      const last=prior?JSON.parse(prior.body):null;
      if(last&&last.observedAt>observedAt)throw Error('Older observation would replace a current decision');
      let owner=cfg.coordinator;
      if(d.reason==='EMERGENCY')owner=last?.decision==='ESCALATE'?last.owner:cfg.supervisor;
      if(d.reason==='OPEN_CASE')owner=cfg.caseOwners?.[d.id];
      if(d.reason==='LATE')owner=cfg.contractor;
      if(!valid(owner))throw Error('Missing scoped queue owner');
      const item={...d,portfolio:p,eventId,version,observedAt,owner,generation:last?(last.generation??0)+1:0,
        lateMinutes:Math.max(0,row.etaMinutes-row.minutesToDue),
        accessConfirmed:row.accessConfirmed,entryPermitted:false};
      save.run(p,d.id,JSON.stringify(item));
      return item;
    });
  }
}
module.exports={PropertyHandoff};
