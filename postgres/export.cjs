'use strict';
// Input is the reader's verified *output*. No API tokens or request options belong here.
const fs = require('node:fs');
const path = require('node:path');
const {digest} = require('../integrations/http/pair.cjs');
const check = (test, message) => { if (!test) throw Error(message); };
function id(x) {
  check(typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(x),'Invalid identifier');
  return x;
}
function stamp(x) {
  const ms = Date.parse(x);
  check(Number.isFinite(ms) && new Date(ms).toISOString() === x,'Invalid UTC timestamp');
  return ms;
}
function identity({rows,pin}) {
  const tenant = id(pin.tenant === undefined ? rows[0]?.tenant : pin.tenant);
  const times = require('../lab/captures.cjs').captures(pin);
  const sources = ['orders','support'].map((name,i) => {
    const f = pin[name];
    check(f.tenant === undefined || f.tenant === tenant,'Source tenant mismatch');
    return [id(f.snapshot_id),id(f.batch_id),times[i]];
  });
  check(Math.max(...sources.map(f=>f[2])) === stamp(pin.captured_at),'Capture mismatch');
  return {tenant,sources};
}
const versionFor = pair => digest(identity(pair));

function exportPair(pair) {
  const {rows,pin,asOf,validUntil} = pair;
  const {tenant} = identity(pair);
  stamp(pin.time_origin);
  check(Number.isSafeInteger(asOf) && Number.isSafeInteger(validUntil) &&
    stamp(pin.captured_at) <= asOf && asOf < validUntil,'Invalid freshness window');
  check(Array.isArray(rows) && (pin.orders.expected_count === undefined ||
    pin.orders.expected_count === rows.length),'Order count mismatch');
  const accounts = new Map(), ids = new Set();
  if (pair.accounts !== undefined) {
    check(Array.isArray(pair.accounts),'Invalid accounts');
    for (const a of pair.accounts) {
      check((a.tenant === undefined || a.tenant === tenant) &&
        typeof a.ticket === 'boolean' && !accounts.has(a.customer),'Invalid account');
      accounts.set(id(a.customer),a.ticket);
    }
    check(pin.support.expected_count === undefined || pin.support.expected_count === accounts.size,
      'Account count mismatch');
  }
  const orders = rows.map(r => {
    check(r.tenant === tenant && !ids.has(r.id),'Wrong tenant or duplicate order');
    ids.add(id(r.id));
    check([r.amount,r.planned,r.due].every(Number.isSafeInteger) &&
      r.amount >= 0 && r.amount <= 1e10 && Math.abs(r.planned)<=1e9 && Math.abs(r.due)<=1e9 &&
      ['open','completed','cancelled'].includes(r.state),'Invalid commitment');
    check(typeof r.ticket === 'boolean' && (accounts.has(r.customer)
      ? accounts.get(r.customer) === r.ticket : pair.accounts === undefined),'Unknown account or conflicting ticket');
    accounts.set(id(r.customer),r.ticket);
    return {id:r.id,customer:r.customer,resource:id(r.resource),amount:r.amount,
      planned:r.planned,due:r.due,state:r.state};
  });
  const orderById = (a,b) => a.id<b.id ? -1 : a.id>b.id ? 1 : 0;
  const data = {
    tenant, version:versionFor(pair), pin, expires:new Date(validUntil).toISOString(),
    orders:orders.sort(orderById),
    customers:Array.from(accounts,([id,ticket])=>({id,ticket})).sort(orderById)
  };
  // Encoding isolates all data from SQL and psql metacommands, including newlines.
  const body = Buffer.from(JSON.stringify(data),'utf8').toString('base64');
  return fs.readFileSync(path.join(__dirname,'publish.sql'),'utf8').replace('@@COPY_ROW@@',body);
}
module.exports={exportPair,versionFor};
if(require.main===module) {
  try { process.stdout.write(exportPair(JSON.parse(fs.readFileSync(0,'utf8')))); }
  catch(e) { console.error(e.message); process.exitCode=1; }
}
