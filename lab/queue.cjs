'use strict';
// Local transactional outbox. A production service must derive the caller
// identity, source access and permission checks from authenticated context.
const {DatabaseSync} = require('node:sqlite');
const {OwnershipConflict}=require('./ownership.cjs');
const {isDeepStrictEqual} = require('node:util');
const {digest} = require('../integrations/http/pair.cjs');

const ownerBlock='Ownership evidence invalidated. Reconcile before new approval. No write attempted.';
const siblingBlock='Shared ownership evidence invalidated. No write attempted.';

class SiteScopeError extends Error {}

function proposals(view) {
  // This desk's action key lacks a site component. Keep multi-site
  // decisions out of the write path even when the review window is live.
  if (Object.hasOwn(view.context.pin ?? {}, 'site'))
    throw new SiteScopeError('Site forecasts are read-only until the desk supports site-scoped actions');
  const {tenant,incident,owner,version}=view.context;
  if (tenant!=='demo' || version!=='review-v2') throw Error('Invalid scope');
  const byCustomer=new Map();
  for (const c of view.forecast.cases) {
    if (!c.eligible) continue;
    if (byCustomer.has(c.customer)) throw Error('Ambiguous eligible customer');
    byCustomer.set(c.customer,c);
  }
  return customer=>{
    const c=byCustomer.get(customer);
    if (!c) return null;
    const key=[tenant,incident,'internal_review',customer].join('/');
    const payload={tenant,incident,customer,kind:'internal_review',owner,orderIds:c.orderIds,
      exposureCents:c.exposureCents};
    const evidence={context:view.context,case:c,fingerprint:view.fingerprint};
    if(view.version!==undefined) evidence.snapshotVersion=view.version;
    return {key,payload,evidence,token:digest({key,payload,evidence})};
  };
}

function intact(key,p) {
  return p.key===key && digest({key,payload:p.payload,evidence:p.evidence})===p.token;
}

// The local desk uses the same bounded identifier format for receipts and outcome references.
const deskId=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/.test(value);
// The equivalent predicate for legacy rows. SQLite text functions can stop at embedded NUL.
const invalidReceipt=`(state='VERIFIED') <> (receipt IS NOT NULL)
  OR (receipt IS NOT NULL AND (instr(receipt,char(0))>0 OR length(receipt)>160
    OR receipt NOT GLOB '[A-Za-z0-9]*' OR receipt GLOB '*[^A-Za-z0-9_.:/-]*'))`;

function batch(values) {
  if(!Array.isArray(values) || values.length>10000 ||
    [...values].some(v=>typeof v!=='string' || !v || v.length>250 || v.includes('\0')))
    throw Error('Invalid batch');
  return [...values];
}

// Commerce uses a revision-bound receipt contract. Other desk protocols
// retain their original wire format and independent dispute handling.
function revisionBound(row) {
  return row.proposal.payload.owner==='commerce-case-analyst';
}
class ReviewQueue {
  #db; #desk; #read; #allow; #clock; #isCurrent;
  constructor(filename,{desk,read,allow,clock=Date.now,isCurrent,restoreActor}) {
    this.#desk=desk;
    this.#read=read;
    this.#clock=clock;
    this.#isCurrent=isCurrent;
    this.#allow=allow;
    this.#db=new DatabaseSync(filename,{timeout:5000});
    try {
      this.#db.exec('PRAGMA foreign_keys=ON');
      this.#transaction(()=>{
        this.#initialize();
        // Open an offline backup in recovery mode BEFORE exposing it to workers.
        // An ordinary open cannot distinguish a stale copy from a live queue.
        if(restoreActor!==undefined) {
          this.#permission(restoreActor,'verify');
          this.#db.exec('CREATE TABLE IF NOT EXISTS recovery_hold (id INTEGER PRIMARY KEY CHECK(id=1))');
          this.#db.exec('INSERT OR IGNORE INTO recovery_hold VALUES(1)');
          const pending=this.#db.prepare("SELECT key FROM actions WHERE state='QUEUED'").all();
          for(const {key} of pending)
            this.#transition(key,'QUEUED','UNKNOWN',restoreActor,
              'Restored approval. Check receiver before resuming. Original dispatch time unknown.');
        }
      });
    } catch(error) {
      this.#db.close();
      throw error;
    }
  }
  #initialize() {
    const migrateOwners=!this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='invalid_ownership'").get();
    const migrating=!this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='receipt_disputes'").get();
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS invalid_ownership(version TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS actions(
        key TEXT PRIMARY KEY, proposal TEXT NOT NULL, state TEXT NOT NULL,
        proposer TEXT NOT NULL, manager TEXT, receipt TEXT,
        CHECK(state IN ('PROPOSED','BLOCKED','QUEUED','DISPATCHING','UNKNOWN','VERIFIED'))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS actions_receipt_unique ON actions(receipt)
        WHERE receipt IS NOT NULL;
      CREATE INDEX IF NOT EXISTS actions_invalid_receipt ON actions(key)
        WHERE ${invalidReceipt};
      CREATE TABLE IF NOT EXISTS integrity_holds(key TEXT PRIMARY KEY REFERENCES actions(key)) STRICT;
      CREATE TABLE IF NOT EXISTS receipt_disputes(
        holder TEXT NOT NULL REFERENCES actions(key),
        claimant TEXT NOT NULL REFERENCES actions(key),
        receipt TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL,
        PRIMARY KEY(holder,claimant,receipt), CHECK(holder<>claimant)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS disputes_claimant ON receipt_disputes(claimant);
      CREATE TABLE IF NOT EXISTS events(
        seq INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL,
        event TEXT NOT NULL, key TEXT NOT NULL, detail TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS events_action ON events(key,event);
      CREATE TABLE IF NOT EXISTS reviews(
        key TEXT PRIMARY KEY REFERENCES actions(key), actor TEXT NOT NULL,
        token TEXT NOT NULL, approved INTEGER NOT NULL CHECK(approved IN (0,1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS outcomes(
        key TEXT PRIMARY KEY REFERENCES actions(key), actor TEXT NOT NULL,
        source_ref TEXT NOT NULL UNIQUE, proof TEXT NOT NULL
      ) STRICT;
    `);
    if(migrateOwners) {
      // Older queues recorded confirmed conflicts only as action events.
      this.#db.prepare(`INSERT OR IGNORE INTO invalid_ownership(version)
        SELECT json_extract(a.proposal,'$.evidence.snapshotVersion')
        FROM events e JOIN actions a ON a.key=e.key
        WHERE e.event='BLOCKED' AND e.detail IN (?,?)
          AND json_type(a.proposal,'$.evidence.snapshotVersion')='text'`).run(ownerBlock,siblingBlock);
      const stale=this.#db.prepare(`SELECT key,state FROM actions
        WHERE state IN ('PROPOSED','QUEUED') AND json_extract(proposal,'$.evidence.snapshotVersion')
          IN (SELECT version FROM invalid_ownership)`).all();
      for(const {key,state} of stale) this.#transition(key,state,'BLOCKED','migration',siblingBlock);
    }
    // The partial index is empty for a healthy queue. Reopening needs no history scan.
    if(this.#db.prepare('SELECT 1 FROM actions WHERE '+invalidReceipt+' LIMIT 1').get())
      throw Error('Invalid stored receipt. Reconcile the queue before opening it.');
    // Older collisions logged only the second key. Never guess which holder to quarantine.
    if(migrating && this.#db.prepare(`SELECT 1 FROM events WHERE event='RECEIPT_DISPUTED'
      OR (event='UNKNOWN' AND detail=?) LIMIT 1`)
      .get('Receipt already belongs to another action. Escalate both for human review.'))
      throw Error('Receipt collision history lacks linked records. Manual review required.');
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
    // A backup may omit entire actions. Keep this copy for readback only,
    // including after restart. Resumption requires a separate reconciled ledger.
    if(role!=='verify' && this.#db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='recovery_hold'").get())
      throw Error('Recovery copy is readback only');
    if(typeof actor!=='string' || !actor.trim() || this.#allow(actor,role,'demo')!==true)
      throw Error('Permission denied for '+role);
  }
  // Bind versioned decisions to the local source head. Synchronous and
  // fail-closed. This is a local guard, not a provider-side write condition.
  #requireCurrent(version) {
    if(version===undefined) return; // original unversioned rehearsal
    if(typeof version!=='string' || !version || typeof this.#isCurrent!=='function' ||
        this.#isCurrent(version)!==true) throw Error('Snapshot unavailable or superseded');
    if(this.#db.prepare('SELECT 1 FROM invalid_ownership WHERE version=?').get(version))
      throw new OwnershipConflict('Ownership evidence invalidated. Refresh the source snapshot.');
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
  #approved(row) {
    const review=this.#db.prepare('SELECT * FROM reviews WHERE key=?').get(row.key);
    return review?.approved===1 && review.actor===row.manager && review.actor!==row.proposer &&
      review.token===row.proposal.token && intact(row.key,row.proposal);
  }

  async propose(actor,customer) {
    return (await this.proposeBatch(actor,[customer]))[0];
  }
  // One read. Commit every proposed row and its event together, or none.
  async proposeBatch(actor,customers,expectedFingerprint) {
    this.#permission(actor,'propose');
    const ids=batch(customers);
    if(!ids.length) return [];
    const view=await this.#read();
    if(expectedFingerprint!==undefined && expectedFingerprint!==view.fingerprint)
      throw Error('Stale decision fingerprint');
    const lookup=proposals(view);
    return this.#transaction(()=>{
      this.#permission(actor,'propose');
      this.#requireCurrent(view.version);
      const insert=this.#db.prepare(`INSERT INTO actions(key,proposal,state,proposer)
        VALUES(?,?,'PROPOSED',?) ON CONFLICT(key) DO NOTHING`);
      return ids.map(customer=>{
        const p=lookup(customer);
        if(!p) throw Error('No eligible action');
        if(!this.#validWindow(p)) throw Error('Review window closed');
        const added=insert.run(p.key,JSON.stringify(p),actor).changes;
        const row=this.#row(p.key);
        if(added) this.#event(actor,'PROPOSED',p.key,
          'Review '+p.payload.orderIds.join(', ')+' with '+p.payload.owner+'. No change sent.');
        else if(!isDeepStrictEqual(row.proposal,p)) throw Error('Changed intent needs reconciliation');
        return row;
      });
    });
  }
  review(actor,key,token,approve) {
    return this.#transaction(()=>{
      this.#permission(actor,'approve');
      const {proposal:p,proposer,state}=this.#row(key);
      if(actor===proposer) throw Error('Separate approver required');
      if(!intact(key,p) || p.token!==token || typeof approve!=='boolean')
        throw Error('Review must match exact proposal');
      const previous=this.#db.prepare('SELECT * FROM reviews WHERE key=?').get(key);
      if(previous) {
        if(previous.actor===actor && previous.token===token && previous.approved===Number(approve)) return state;
        throw Error('Conflicting review');
      }
      if(state!=='PROPOSED') throw Error('Proposal is no longer pending');
      if(approve && !this.#validWindow(p)) throw Error('Review window closed');
      if(approve) this.#requireCurrent(p.evidence.snapshotVersion);
      this.#db.prepare('INSERT INTO reviews(key,actor,token,approved) VALUES(?,?,?,?)')
        .run(key,actor,token,Number(approve));
      return this.#transition(key,'PROPOSED',approve?'QUEUED':'BLOCKED',actor,
        approve?'Approved this evidence and exact task. Waiting for dispatch.':'Manager declined.',{manager:actor});
    });
  }

  // Old queued records without an independent review token fail closed.
  #ready(row,actor) {
    if(row.state!=='QUEUED') return false;
    if(this.#approved(row) && this.#validWindow(row.proposal) &&
       this.#allow(row.manager,'approve','demo')===true) return true;
    this.#transition(row.key,'QUEUED','BLOCKED',actor,'Approval expired, unbound or revoked.');
    return false;
  }
  #pending(actor,keys,failure=null) {
    return this.#transaction(()=>{
      this.#permission(actor,'dispatch');
      if(failure==='ownership') {
        // Invalidate proposals and approvals in other batches before any
        // waiting writer can claim its next item. Preserve issued receipts.
        const versions=new Set(keys.map(key=>this.#row(key).proposal.evidence.snapshotVersion)
          .filter(v=>typeof v==='string' && v.length));
        if(versions.size) {
          const invalidate=this.#db.prepare('INSERT OR IGNORE INTO invalid_ownership(version) VALUES(?)');
          for(const version of versions) invalidate.run(version);
          const siblings=this.#db.prepare(`SELECT key,state,
            json_extract(proposal,'$.evidence.snapshotVersion') AS version
            FROM actions WHERE state IN ('PROPOSED','QUEUED') AND json_valid(proposal)`).all();
          const requested=new Set(keys);
          for(const {key,state,version} of siblings) {
            if(!requested.has(key) && versions.has(version))
              this.#transition(key,state,'BLOCKED',actor,siblingBlock);
          }
        }
      }
      return keys.filter(key=>{
        if(!this.#ready(this.#row(key),actor)) return false;
        if(failure==='site') {
          this.#transition(key,'QUEUED','BLOCKED',actor,
            'Site scope changed after approval. Site forecasts are read-only. No write attempted.');
        } else if(failure==='ownership') {
          this.#transition(key,'QUEUED','BLOCKED',actor,ownerBlock);
        } else if(failure) this.#event(actor,'DEFERRED',key,'Source recheck failed. No write attempted.');
        return true;
      });
    });
  }
  #claim(actor,key,lookup,version) {
    return this.#transaction(()=>{
      this.#permission(actor,'dispatch');
      const row=this.#row(key);
      if(!this.#ready(row,actor)) return null;
      // An earlier POST in this batch may have awaited a slow destination.
      // Leave unsent work queued if another reader advanced the source head.
      this.#requireCurrent(version);
      const p=row.proposal;
      if(!isDeepStrictEqual(p,lookup(p.payload.customer))) {
        this.#transition(key,'QUEUED','BLOCKED',actor,'Authority, evidence, policy or deadline changed.');
        return null;
      }
      this.#transition(key,'QUEUED','DISPATCHING',actor,'Rechecked both feeds, decision, manager and time window.');
      return p.payload;
    });
  }
  async dispatch(actor,key) {
    return (await this.dispatchBatch(actor,[key]))[0];
  }
  // One fresh source read per batch. Each write has its own short claim
  // transaction. No DB lock is held while talking to the external desk.
  async dispatchBatch(actor,keys) {
    const ids=batch(keys);
    const states=()=>ids.map(key=>this.#row(key).state);
    const pending=this.#pending(actor,[...new Set(ids)]);
    if(!pending.length) return states();
    let lookup,version;
    try {
      const fresh=await this.#read();
      version=fresh.version;
      lookup=proposals(fresh);
    }
    catch(error) {
      // A scoped decision permanently invalidates this unscoped approval.
      // A temporary outage can wait for a successful source recheck.
      // Each pending approval is bound to the entire source pair.
      const failure=error instanceof SiteScopeError ? 'site' :
        error instanceof OwnershipConflict ? 'ownership' : 'unavailable';
      if(this.#pending(actor,pending,failure).length) throw error;
      return states();
    }
    for(const key of pending) {
      const payload=this.#claim(actor,key,lookup,version);
      if(!payload) continue;
      // A crash here may leave DISPATCHING. Both this and UNKNOWN require
      // readback. Another batch must never issue a second create.
      try { await this.#desk.create(key,payload,version); }
      catch {
        this.#transaction(()=>{
          if(this.#row(key).state==='DISPATCHING')
            this.#transition(key,'DISPATCHING','UNKNOWN',actor,'No reliable acknowledgment. Hold for readback without resending.');
        });
        continue;
      }
      this.#transaction(()=>{
        if(this.#row(key).state==='DISPATCHING')
          this.#event(actor,'ACKNOWLEDGED',key,'Desk returned a response. Verification pending.');
      });
    }
    return states();
  }
  reconcile(actor,key) {
    this.#permission(actor,'verify');
    const {state}=this.#row(key);
    if(state==='VERIFIED' && !revisionBound(this.#row(key))) return state;
    if(!['DISPATCHING','UNKNOWN','VERIFIED'].includes(state)) return state;
    let record;
    try { record=this.#desk.lookup(key); } catch { record=null; }
    if(typeof record?.then==='function') {
      Promise.resolve(record).catch(()=>{});
      throw Error('Use reconcileAsync with asynchronous desks');
    }
    return this.#verify(actor,key,state,record);
  }
  async reconcileAsync(actor,key) {
    this.#permission(actor,'verify');
    const {state}=this.#row(key);
    if(state==='VERIFIED' && !revisionBound(this.#row(key))) return state;
    if(!['DISPATCHING','UNKNOWN','VERIFIED'].includes(state)) return state;
    let record;
    try { record=await this.#desk.lookup(key); } catch { record=null; }
    return this.#verify(actor,key,state,record);
  }
  #matchesReceipt(row,key,record) {
    const revision=record?.snapshotVersion;
    return this.#approved(row) && record?.key===key && deskId(record.id) &&
      (!revisionBound(row) || (typeof revision==='string' && revision.trim().length>0 &&
        revision===row.proposal.evidence.snapshotVersion)) &&
      isDeepStrictEqual(record.payload,row.proposal.payload);
  }

  #verify(actor,key,state,record) {
    return this.#transaction(()=>{
      this.#permission(actor,'verify');
      const current=this.#row(key);
      const receipt=record?.id;
      const matched=this.#matchesReceipt(current,key,record);
      if(state==='VERIFIED') {
        if(current.state!==state) return current.state;
        if(this.#db.prepare('SELECT 1 FROM receipt_disputes WHERE holder=? OR claimant=?').get(key,key))
          return 'DISPUTED';
        const exact=matched && receipt===current.receipt;
        const changed=this.#db.prepare(exact?'DELETE FROM integrity_holds WHERE key=?':
          'INSERT OR IGNORE INTO integrity_holds VALUES(?)').run(key).changes;
        if(changed) this.#event(actor,exact?'INTEGRITY_RESTORED':'INTEGRITY_HOLD',key,
          exact?'Exact receiver evidence restored.':'Receiver evidence missing or changed. No resend.');
        return exact?'VERIFIED':'INTEGRITY_HOLD';
      }
      if(matched) {
        // The lookup and reservation share the same BEGIN IMMEDIATE transaction.
        const holder=this.#db.prepare('SELECT key FROM actions WHERE receipt=? AND key<>?').get(receipt,key);
        if(holder) {
          const inserted=this.#db.prepare(`INSERT INTO receipt_disputes(holder,claimant,receipt,actor,at)
            VALUES(?,?,?,?,?) ON CONFLICT(holder,claimant,receipt) DO NOTHING`)
            .run(holder.key,key,receipt,actor,new Date(this.#clock()).toISOString());
          if(inserted.changes) {
            for(const affected of [holder.key,key])
              this.#event(actor,'RECEIPT_DISPUTED',affected,
                'Receipt '+receipt+' claimed on two actions. Suspend outcome credit pending manual review.');
          }
          // A concurrent readback may have reserved a distinct receipt. Keep both reservations.
          if(current.state!==state) return current.state;
          return this.#transition(key,state,'UNKNOWN',actor,'Disputed receipt. Manual review required.');
        }
      }
      if(current.state!==state) return current.state;
      if(matched) {
        return this.#transition(key,state,'VERIFIED',actor,
          'Read back '+receipt+'. Owner and order details match. Delivery remains unconfirmed.',
          {receipt});
      }
      return this.#transition(key,state,'UNKNOWN',actor,'Missing or conflicting receipt. Escalate for human review.');
    });
  }

  // An authorized operator attests one final, all-orders outcome. This is
  // distinct from ticket readback. Partial or disputed results need a person.
  // proof = {tenant,customer,receipt,orderIds,result:'completed'|'cancelled',
  //          reference:<unique source event ID>,occurredAt:<UTC ISO time>}
  recordOutcome(actor,key,proof) {
    this.#permission(actor,'outcome');
    const row=this.#row(key);
    if(!revisionBound(row)) return this.#commitOutcome(actor,key,proof);
    if(row.state!=='VERIFIED') throw Error('Verified ticket required');
    const version=row.proposal.evidence.snapshotVersion;
    if(typeof version!=='string' || !version.trim())
      throw Error('Missing receipt revision. Manual review required.');
    if(typeof this.#desk.withStableReceipt!=='function')
      throw Error('Stable receiver readback required. Manual review required.');
    return this.#desk.withStableReceipt(()=>{
      const result=this.#commitOutcome(actor,key,proof);
      // Commit a newly detected hold before returning the refusal.
      if(result===null) throw Error('Receiver integrity hold');
      return result;
    });
  }

  #commitOutcome(actor,key,proof) {
    return this.#transaction(()=>{
      this.#permission(actor,'outcome');
      const row=this.#row(key);
      if(this.#db.prepare('SELECT 1 FROM receipt_disputes WHERE holder=? OR claimant=? LIMIT 1').get(key,key))
        throw Error('Verified ticket required. Receipt disputed. Manual review required.');
      if(this.#db.prepare('SELECT 1 FROM integrity_holds WHERE key=?').get(key))
        throw Error('Receiver integrity hold');
      if(row.state!=='VERIFIED' || !this.#approved(row)) throw Error('Verified ticket required');
      if(revisionBound(row)) {
        // An outcome writer may detect loss, never verify a ticket or clear a hold.
        let record;
        try {record=this.#desk.lookup(key);} catch {record=null;}
        if(!this.#matchesReceipt(row,key,record) || record.id!==row.receipt) {
          this.#db.prepare('INSERT INTO integrity_holds VALUES(?)').run(key);
          this.#event(actor,'INTEGRITY_HOLD',key,'Receiver evidence missing or changed. No resend.');
          return null;
        }
      }
      const {tenant,customer,orderIds}=row.proposal.payload;
      const {result,reference,occurredAt}=proof||{};
      const expected={tenant,customer,receipt:row.receipt,orderIds,result,reference,occurredAt};
      if(!isDeepStrictEqual(proof,expected) || !['completed','cancelled'].includes(result) ||
         !deskId(reference) ||
         reference===row.receipt || reference===key)
        throw Error('Expected exact order scope, receipt, result and independent reference');
      const dispatch=this.#db.prepare("SELECT at FROM events WHERE key=? AND event='DISPATCHING'").get(key);
      const when=Date.parse(occurredAt), now=this.#clock();
      if(!dispatch || !Number.isFinite(when) || new Date(when).toISOString()!==occurredAt ||
         !Number.isSafeInteger(now) || when<Date.parse(dispatch.at) || when>now)
        throw Error('Outcome time outside dispatch and observation window');
      const prior=this.#db.prepare('SELECT * FROM outcomes WHERE key=? OR source_ref=?').get(key,reference);
      if(prior) {
        if(prior.key===key && isDeepStrictEqual(JSON.parse(prior.proof),proof))
          return {key,actor:prior.actor,...expected};
        throw Error('Conflicting outcome or reused reference');
      }
      this.#db.prepare('INSERT INTO outcomes(key,actor,source_ref,proof) VALUES(?,?,?,?)')
        .run(key,actor,reference,JSON.stringify(expected));
      this.#event(actor,'OUTCOME',key,'Operator recorded '+result+' for '+orderIds.join(', ')+'. Source '+reference+'.');
      return {key,actor,...expected};
    });
  }
  // Read-only operator handoff for writes that may have reached the desk.
  // Lists only the stored approved key, owner and exposure with fixed
  // guidance. It never resends, reconciles, records events or exposes
  // receipts, proofs, event details or outcome credit.
  handoff(actor) {
    this.#permission(actor,'verify');
    this.#db.exec('BEGIN');
    try {
      this.#permission(actor,'verify');
      const held=new Set(this.#db.prepare('SELECT holder AS key FROM receipt_disputes UNION SELECT claimant FROM receipt_disputes')
        .all().map(r=>r.key));
      const missing=new Set(this.#db.prepare('SELECT key FROM integrity_holds').all().map(r=>r.key));
      const items=[];
      for(const r of this.#db.prepare('SELECT key,proposal,state,proposer,manager FROM actions ORDER BY rowid').iterate()) {
        const state=held.has(r.key) ? 'DISPUTED' : missing.has(r.key) ? 'INTEGRITY_HOLD' : r.state;
        if(!['DISPATCHING','UNKNOWN','DISPUTED','INTEGRITY_HOLD'].includes(state)) continue;
        let proposal=null;
        try { proposal=JSON.parse(r.proposal); } catch {}
        const p=proposal?.payload;
        // Tenant boundary: the permission is granted for 'demo' only.
        if(p?.tenant!=='demo' || !r.key.startsWith('demo/')) continue;
        const approved=proposal!==null && this.#approved({...r,proposal});
        const guidance=state==='INTEGRITY_HOLD'
          ? 'Receipt missing or changed. Do not resend or record an outcome. A verifier must recheck the original ticket ID, action, revision, owner and order details. Never guess a missing revision.'
          : state==='DISPUTED'
          ? 'Receipt claimed by more than one action. Do not resend. Manual review required. Look up '+r.key+' at the desk and compare the claimed ticket before any credit.'
          : 'Outcome unconfirmed. Do not resend. Manual review required. Look up '+r.key+' at the desk before any further action.';
        items.push(approved
          ? {key:r.key,state,owner:p.owner,exposureCents:p.exposureCents,approvedEvidence:true,
              resend:false,manualReview:true,guidance}
          : {key:r.key,state,owner:null,exposureCents:null,approvedEvidence:false,
              resend:false,manualReview:true,
              guidance:'Stored approval or evidence does not match. '+guidance});
      }
      this.#db.exec('COMMIT');
      return items;
    } catch(e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  snapshot(){
    return this.#transaction(()=>{
      // Preserve the original readback and evidence. A fresh lookup cannot lift an operator hold.
      const disputes=this.#db.prepare('SELECT * FROM receipt_disputes ORDER BY rowid').all().map(r=>({...r}));
      const held=new Set(disputes.flatMap(d=>[d.holder,d.claimant]));
      const missing=new Set(this.#db.prepare('SELECT key FROM integrity_holds').all().map(r=>r.key));
      const actions=this.#db.prepare('SELECT * FROM actions ORDER BY rowid').all().map(r=>{
        const {payload}=JSON.parse(r.proposal);
        const action={key:r.key,customer:payload.customer,owner:payload.owner,state:r.state,receipt:r.receipt};
        if(missing.has(r.key) && !held.has(r.key)) return {...action,state:'INTEGRITY_HOLD',readbackState:r.state};
        return held.has(r.key) ? {...action,state:'DISPUTED',readbackState:r.state} : action;
      });
      const events=this.#db.prepare('SELECT * FROM events ORDER BY seq').all().map(r=>({...r}));
      const outcomes=[],disputedOutcomes=[];
      for(const r of this.#db.prepare('SELECT * FROM outcomes ORDER BY rowid').iterate()) {
        const target=held.has(r.key) || missing.has(r.key) ? disputedOutcomes : outcomes;
        target.push({key:r.key,actor:r.actor,...JSON.parse(r.proof)});
      }
      return {actions,events,outcomes,disputes,disputedOutcomes};
    });
  }
}
module.exports={ReviewQueue};
