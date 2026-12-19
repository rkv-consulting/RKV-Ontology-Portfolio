'use strict';
const {buildQueues}=require('./work-queues.cjs');
const labels={commerce:'Commerce',fieldService:'Field service',property:'Property',manufacturing:'Manufacturing'};
const handoff={commerce:'Reconcile the uncovered lines with fulfillment.',
  fieldService:'Confirm a replacement slot with dispatch.',
  property:'Escalate urgent requests to the coordinator. Confirm access separately.',
  manufacturing:'Ask quality and planning to confirm lot release and availability.'};

// The synthetic service supplies the principal. Never include excluded counts
// or a hidden copy of another role's rows in the export.
function evidence(input,principal) {
  if(principal?.active!==true||principal.tenant!==input.tenant) throw Error('Access denied');
  const {queues}=buildQueues(input);
  const groups=[];
  for(const [name,q] of Object.entries(queues)) {
    if(principal.role!=='supervisor'&&principal.role!==q.role) continue;
    const items=q.intakeAlert && principal.role==='supervisor'?[q.intakeAlert,...q.items]:q.items;
    groups.push({name,role:q.role,items,handoff:handoff[name]});
  }
  if(!groups.length) throw Error('Access denied');
  return {tenant:input.tenant,groups};
}
const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
// Shared page design. href is the download link: render() embeds the scoped
// evidence as a data URI; the session handler links to /shift.json instead.
function page(data,instant,zone,href) {
  const stamp=new Intl.DateTimeFormat('en-US',{timeZone:zone,dateStyle:'medium',timeStyle:'long'}).format(instant);
  const sections=data.groups.map(({name,items,role,handoff})=>{
    const rows=items.map(({decision,reason,...details})=>{
      const reference=details.id||details.orderId||'Intake';
      const detail=Object.entries(details).map(([k,v])=>esc(k)+' = '+esc(v)).join(' · ');
      return '<li><details><summary><b>'+esc(reference)+'</b> '+esc(reason.replaceAll('_',' ').toLowerCase())+
        '<strong>'+esc(decision)+'</strong></summary><p>'+detail+'</p><p>'+handoff+'</p></details></li>';
    }).join('');
    return '<section><small>'+esc(role)+'</small><h2>'+labels[name]+'</h2><ul>'+rows+'</ul>'+
      (items.length?'':'<p>No assigned items</p>')+'</section>';
  }).join('');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RKV | Shift review</title><style>
body{margin:auto;max-width:1050px;padding:5vw;background:#f5f5f1;color:#162f31;font:16px/1.5 system-ui}
header,summary{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{border-bottom:2px solid;padding-bottom:18px}h1{font-size:clamp(36px,5vw,60px);letter-spacing:-.05em;margin:32px 0 0}
h2{margin:0 0 12px}small,header{letter-spacing:.08em;text-transform:uppercase;font:600 13px monospace}
section{border-top:1px solid #9cb0aa;padding:22px 0}ul{padding:0;list-style:none}li{background:white;margin:4px 0}
summary{cursor:pointer;padding:16px}summary:focus-visible,a:focus-visible{outline:3px solid #136abe}
summary b{min-width:100px}strong{font:600 14px monospace;color:#8d371e;margin-left:auto}details p{padding:0 16px 14px;overflow-wrap:anywhere}
a{color:#075e59}footer{padding:24px 0}</style>
<header><b>RKV / Synthetic operations</b><span>${esc(stamp)}</span></header>
<h1>Shift review</h1><p>Read-only forecasts for ${esc(data.tenant)}. Open a row to inspect evidence and handoff instructions.</p>
<main>${sections}</main><footer><a download="shift.json" href="${esc(href)}">Download scoped evidence</a></footer></html>`;
}
function render(input,principal,instant,zone='UTC') {
  const data=evidence(input,principal);
  return page(data,instant,zone,'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(data)));
}
function sample(){
  const tenant='demo-north';
  return {tenant,scope:'demo',commerce:{orders:[{tenant,id:'K3',lines:[{lineId:'L1',qty:8,coveredQty:8,reversedQty:2}]}]},
    fieldService:{slots:[{tenant,id:'AM',capacity:1}],requests:['V1','V2'].map(id=>({id,tenant,slotId:'AM',eligible:true,declined:false}))},
    property:{requests:[{tenant,id:'P7',unit:'U4',category:'heating',urgent:true}]},
    manufacturing:{lots:[{tenant,id:'Lot9',sku:'A',quality:'hold'}],inventory:[{tenant,sku:'A',onHand:20}],
      reservations:[{tenant,id:'M2',sku:'A',lotId:'Lot9',qty:4}]}};
}
if(require.main===module) {
  const input=sample();
  console.log(render(input,{active:true,tenant:input.tenant,role:'supervisor'},Date.parse('2026-12-18T14:00:00Z'),'America/New_York'));
}
// Fingerprint of exactly what a principal may see. The page embeds it and
// /shift/access returns it for the current principal, so any role, tenant or
// row change is a mismatch. It carries no evidence of its own.
function scopeKey(data) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
// Client guard for a page left open. Must contain no "<" or "$" (raw script
// text, string replacement). No timers or polling: the server is asked only
// when a person opens a row, and the page reloads only on return to the tab.
const GUARD=`
addEventListener('pagehide', () => document.documentElement.replaceChildren());
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
const granted = new Set();
let generation = 0, busy = false, dead = false, hidden = false;
const rows = () => document.querySelector('main');
function clearTenant() {
  const label = document.querySelector('h1 + p');
  if (label) label.remove();
}
function closeRow(details) {
  granted.delete(details);
  details.removeAttribute('data-confirmed');
}
const detailsOf = node => node && node.tagName === 'DETAILS' ? node : null;
function stale(download = false) {
  dead = true; granted.clear(); clearTenant();
  const main = rows(); if (!main) return;
  const note = document.createElement('p');
  note.setAttribute('role', 'alert'); note.tabIndex = -1;
  note.textContent = download ? 'Shift cleared for download. Reload to view current assignments.' : 'Access changed or could not be confirmed. Reload the page to continue.';
  main.replaceChildren(note); note.focus();
}
async function current() {
  try {
    const response = await fetch('/shift/access', {cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      headers: {accept: 'application/json'}, signal: AbortSignal.timeout(8000)});
    if (!response.ok) return false;
    const body = await response.json();
    return body !== null && typeof body === 'object' && body.key === KEY;
  } catch { return false; }
}
function reveal(details) {
  if (dead || hidden || busy) return;
  busy = true; details.setAttribute('aria-busy', 'true');
  const asked = generation;
  current().then(ok => {
    busy = false; details.removeAttribute('aria-busy');
    if (asked !== generation || hidden || dead) return;
    if (!ok) return stale();
    granted.add(details);
    details.setAttribute('data-confirmed', '');
    details.open = true;
  });
}
addEventListener('click', event => {
  // The browser handles the attachment independently. Retire this view
  // synchronously, including any row check still waiting on a reply.
  if (event.target?.closest?.('a[download]')) {
    stale(true);
    return;
  }
  const summary = event.target && event.target.closest ? event.target.closest('summary') : null;
  const details = summary && detailsOf(summary.parentElement);
  if (!details) return;
  if (details.open) { closeRow(details); return; }
  event.preventDefault(); reveal(details);
}, true);
addEventListener('toggle', event => {
  const details = detailsOf(event.target);
  if (!details) return;
  // Read the live state: toggle tasks can arrive after a later change.
  if (!details.open) { closeRow(details); return; }
  if (granted.has(details)) return;
  details.open = false; reveal(details);
}, true);
addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    hidden = true; generation++; granted.clear(); clearTenant();
    const main = rows(); if (main) main.replaceChildren();
  } else if (hidden) location.reload();
});
`;
function renderSession(input,principal,instant,zone='UTC') {
  // no-store alone does not prevent browser history restoring a live DOM.
  // Install before the first record, discard the old DOM on departure and
  // require a new authorization decision when a frozen page returns. A page
  // left open asks the server again before each row is opened, clears its rows
  // when the scope no longer matches or the check fails, and clears them when
  // the tab is hidden, reloading on return.
  const data=evidence(input,principal);
  // A native open can paint before its toggle event. Hide the detail
  // paragraphs even with scripting disabled until the access check succeeds.
  const mask='<style>details:not([data-confirmed]) > p{display:none}</style>';
  const guard=mask+'<script>\nconst KEY='+JSON.stringify(scopeKey(data))+';'+GUARD+'</script>';
  return page(data,instant,zone,'/shift.json').replace('</style>',()=>'</style>'+guard);
}
module.exports={evidence,render,renderSession,sample,scopeKey};
