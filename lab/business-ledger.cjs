'use strict';
// Supplemental synthetic operating assumptions. No external actions.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {deflateSync} = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');

// One synthetic account per order. Check the effective binding at transfer.
function commerceBatch(orders, offset, transfer) {
  const input = {orders:[], accounts:[], bindings:[], at:1,
    manifest:{tenant:'demo',commitments:[],accounts:[]}};
  const actions = new Map();
  assert(orders.every(r => r.tenant === "demo-rkv"));
  orders.forEach(({id,lines:[line]}, j) => {
    if (line.reversedQty > line.coveredQty) return;
    const n = offset+j;
    const customer = (transfer ? 'B' : 'A')+n;
    const units = line.qty-line.coveredQty+line.reversedQty;
    const amount = units * [9999,10000,10001][n%3];
    input.orders.push({tenant:'demo',id,customer,amount,state:units?'open':'completed',resource:'R1',planned:0,due:n%25});
    input.accounts.push({tenant:'demo',customer,ticket:n%7===0});
    input.manifest.commitments.push(id);
    input.manifest.accounts.push(customer);
    if (transfer) input.bindings.push({tenant:'demo',id,customer:'A'+n,revision:'V1',from:0,to:1});
    input.bindings.push({tenant:'demo',id,customer,revision:transfer?'V2':'V1',from:1,to:2});
  });
  if (input.orders.length) {
    const result = require('./order-ownership.cjs').assessOrders(input);
    assert.equal(result.status,'READY');
    if (transfer) {
      // Isolate every order so the first mismatch cannot mask later ones.
      input.orders.forEach((order,j)=>{
        const customer = 'A'+order.customer.slice(1);
        const previous = require('./order-ownership.cjs').assessOrders({
          at:input.at, orders:[{...order,customer}],
          accounts:[{...input.accounts[j],customer}],
          bindings:input.bindings.slice(2*j,2*j+2),
          manifest:{tenant:'demo',commitments:[order.id],accounts:[customer]}
        });
        assert.equal(previous.reason,'OWNER_MISMATCH');
      });
    }
    for (const group of [...result.holds,...result.reviews]) {
      assert.equal(group.orderIds.length,1);
      actions.set(group.orderIds[0],group.reason ?? 'REVIEW_PROPOSAL');
    }
  }
  return actions;
}

function fitsShift(start) {
  return Number.isSafeInteger(start) && start >= 5 && start + 35 <= 480;
}

function plan(t, pages, section, actual) {
  const stock = new Map(), calendars = new Map(), seen = new Set();
  const dictionary = [], index = new Map(), bytes = Buffer.alloc(t.records * 2);
  const digest = createHash('sha256');
  let i = 0;
  for (const page of pages) {
    const batch = page[section];
    const actions = batch.orders && commerceBatch(batch.orders,i,t.scenario==='owner-change');
    for (const lot of batch.lots || []) {
      assert(!stock.has(lot.id));
      // A supplemental inspection can place the entire site lot on hold.
      const hold = t.scenario === 'partial-conflict' && lot.id === 'L0';
      stock.set(lot.id, {...lot, quality:hold ? 'hold' : lot.quality, issued: 0});
    }
    for (const r of batch.orders || batch.requests || batch.reservations) {
      const [id, decision, , quantity, access] = actual[i];
      assert.equal(id, r.id);
      assert.equal(r.tenant, 'demo-rkv');
      assert(!seen.has(id));
      seen.add(id);
      const ownerVersion = t.scenario === 'owner-change' ? 2 : 1;
      const site = id.split('R')[0];
      let action, value = 0;
      if (section === 'commerce') {
        const [line] = r.lines;
        if (line.reversedQty > line.coveredQty) action = 'QUARANTINE';
        else {
          const units = line.qty - (line.coveredQty - line.reversedQty);
          assert.equal(units, quantity);
          value = units * [9999,10000,10001][i % 3];
          action = actions.get(id) ?? (units ? 'ON_TIME' : 'RECONCILED');
        }
      } else if (section === 'fieldService') {
        // One technician per site. Include travel in the occupied interval.
        const start = Math.floor(i / t.sites) * 30;
        if (decision !== 'BOOKED') action = 'NO_DISPATCH';
        else if (i % 13 === 0) action = 'SKILL_HOLD';
        else if (!fitsShift(start)) action = 'SHIFT_LIMIT';
        else if (start - 5 < (calendars.get(site) ?? -Infinity)) action = 'OVERLAP';
        else {
          action = 'SIMULATED_VISIT';
          value = start + 30 + 5;
          calendars.set(site, value);
        }
      } else if (section === 'property') {
        assert.equal(access, 'NOT_INFERRED');
        const eta = (i % 3 + 1) * 30000;
        const slack = r.dueAt - r.observedAt - eta;
        action = r.urgent || slack <= 0 ? 'ESCALATE_NO_ENTRY' : 'REQUEST_ACCESS';
        value = slack;
      } else {
        const lot = stock.get(r.lotId);
        if (!lot || lot.sku !== r.sku || lot.tenant !== r.tenant) action = 'LOT_REVIEW';
        else if (decision !== 'RESERVED') action = 'NO_ISSUE';
        else if (lot.quality !== 'pass' || i % 17 === 0) action = 'QUALITY_HOLD';
        else {
          lot.issued += r.qty;
          assert(lot.issued <= lot.onHand);
          action = 'SIMULATED_PICK';
          value = lot.onHand - lot.issued;
        }
      }
      // A proposal belongs to the current owner. A v1 approval never follows a transfer.
      const key = JSON.stringify([action,value,ownerVersion]);
      if (!index.has(key)) {
        index.set(key,dictionary.length);
        dictionary.push([action,value,ownerVersion]);
      }
      bytes.writeUInt16LE(index.get(key),2*i++);
      digest.update(id+' '+key+'\n');
    }
  }
  assert.equal(i,t.records);
  return {dictionary,codes:deflateSync(bytes).toString('base64'),sha256:digest.digest('hex')};
}

function publish(file, bytes) {
  const dir = path.dirname(file);
  const temporary = file+'.'+require('node:crypto').randomUUID()+'.tmp';
  let linked = false, identicalRetry = false;
  try {
    fs.writeFileSync(temporary,bytes,{flag:'wx',flush:true});
    try {
      // Never replace an earlier result. A retry can only confirm identical data.
      fs.linkSync(temporary,file);
      linked = true;
    } catch (error) {
      if (error.code === 'EEXIST') {
        try {
          linked = fs.lstatSync(file).isFile() && fs.readFileSync(file).equals(Buffer.from(bytes));
          identicalRetry = linked;
        } catch (inspection) { error.inspection = inspection; }
      }
      if (!linked) {
        try { fs.unlinkSync(temporary); } catch (cleanup) {
          error.cleanup = cleanup;
          try { fs.rmSync(temporary,{force:true}); }
          catch (failure) { error.orphan = temporary; error.cleanupRetry = failure; }
        }
        throw error;
      }
    }
    try { fs.unlinkSync(temporary); }
    catch (cleanup) {
      if (!identicalRetry) throw cleanup;
      // A retry created a separate file. It cannot be retained as a report link.
      try { fs.rmSync(temporary,{force:true}); }
      catch (failure) {
        cleanup.orphan = temporary;
        cleanup.cleanupRetry = failure;
        throw cleanup;
      }
    }
    const fd = fs.openSync(dir,'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch (cause) {
    if (!linked) throw cause;
    const error = new Error('Evidence exists but durability is unconfirmed', {cause});
    error.code = 'PUBLICATION_UNCONFIRMED';
    error.path = file;
    error.expectedSHA256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    error.message += ' '+file+' SHA256 '+error.expectedSHA256;
    throw error;
  }
  assert.ok(fs.readFileSync(file).equals(Buffer.from(bytes)),'publication readback mismatch');
}

// Only accept a leftover link to the very same report, never a name alone.
function reportLink(dir,name) {
  const match = /^(allcases-(?:(?:one|two)[01]\.jsonl|summary\.json))\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.tmp$/.exec(name);
  if (!match) return false;
  try {
    const stat = n => fs.lstatSync(path.join(dir,n),{bigint:true});
    const a = stat(match[1]), b = stat(name);
    return a.isFile() && b.isFile() && a.dev===b.dev && a.ino===b.ino && a.nlink>1n;
  } catch { return false; }
}

// Confirm the original bytes, including runtime metrics. No re-execution,
// replacement, or inference of a pass from a publication receipt.
function confirm(file, expectedSHA256) {
  assert.match(expectedSHA256,/^[a-f0-9]{64}$/);
  assert(fs.lstatSync(file).isFile());
  const raw = fs.readFileSync(file);
  const actual = require('node:crypto').createHash('sha256').update(raw).digest('hex');
  if (actual !== expectedSHA256) throw Error('Publication digest mismatch');
  const fd = fs.openSync(path.dirname(file),'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  assert(fs.readFileSync(file).equals(raw));
}

function save(dir, evidence) {
  const file = path.join(dir,'business.json');
  const bytes = JSON.stringify(evidence);
  publish(file,bytes);
  return () => {
    const persisted = fs.readFileSync(file,'utf8');
    assert.ok(persisted === bytes,'business evidence changed on disk');
    const restored = JSON.parse(persisted);
    assert.deepEqual(restored,evidence);
    return restored;
  };
}
module.exports = {plan,save,publish,fitsShift,reportLink,confirm};
