'use strict';

// Static report. No permissions, credentials or live controls are embedded here.
const money = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => entities[ch]);
const usd = cents => Number.isSafeInteger(cents) ? esc(money.format(cents / 100)) : '—';
const time = value => esc(String(value ?? '').replace('T', ' ').replace(/Z$/, ' UTC'));

function reference(key) {
  const value = String(key ?? '');
  if (!value) return '—';
  if (value.length <= 22) return `<code>${esc(value)}</code>`;
  return `<details><summary><code>${esc(value.slice(0, 9))}…${esc(value.slice(-6))}</code></summary>
    <code class="full">${esc(value)}</code></details>`;
}

function nextStep(state) {
  switch (state) {
    case 'VERIFIED': return 'The desk record matched. The owner still needs to confirm the customer outcome.';
    case 'UNKNOWN':
    case 'DISPATCHING': return 'Look up this key at the desk before considering another write. Escalate if the result is unclear.';
    case 'PROPOSED': return 'A manager must review the exact proposal before it can enter the queue.';
    case 'QUEUED': return 'The worker must recheck permission and current evidence before sending.';
    case 'BLOCKED': return 'Escalate to the operator. This run cannot reopen the action.';
    default: return 'Check the activity log and confirm the current state with the owner.';
  }
}

function render({asOf, historical, forecast, actions, events, destinationCount}) {
  const verified = actions.filter(a => a.state === 'VERIFIED').length;
  const unresolved = actions.filter(a => ['UNKNOWN', 'DISPATCHING'].includes(a.state)).length;
  const attention = unresolved
    ? 'Check unresolved writes at the desk before retrying.'
    : verified < actions.length ? 'Check the next step for each open action.'
      : verified ? 'Follow up with the task owners to learn what happened to the orders.'
        : 'Check the evidence and any exceptions before proposing work.';
  const title = actions.length ? `${verified} of ${actions.length} actions verified` : 'No actions recorded';
  const rows = actions.map(a => `<tr>
    <td><b>${esc(a.customer)}</b><small>${esc(a.owner || 'Unassigned')}</small></td>
    <td><span class="tag ${a.state === 'VERIFIED' ? 'good' : 'hold'}">${esc(a.state)}</span></td>
    <td>${reference(a.key)}<small>Receipt ${esc(a.receipt ?? 'pending')}</small></td>
    <td>${esc(nextStep(a.state))}</td></tr>`).join('');
  const decisions = forecast.cases.map(c => `<tr>
    <td><b>${esc(c.customer)}</b><small>${esc(c.orderIds.join(', '))}</small></td>
    <td class="num">${usd(c.exposureCents)}</td><td class="num">${usd(c.netCents)}</td>
    <td><strong>${c.eligible ? 'Eligible' : 'Held'}</strong> · ${esc(c.reason)}
      ${c.customer === 'C8' && !c.eligible ? '<small>Ask support whether the existing ticket covers this incident and these orders.</small>' : ''}</td>
    </tr>`).join('');
  const history = events.map(e => `<tr>
    <td class="seq">#${esc(e.seq)}</td><td><b>${esc(e.actor)}</b><small>${time(e.at)}</small></td>
    <td><b>${esc(e.event)}</b><div>${esc(e.detail)}</div></td><td>${reference(e.key)}</td>
    </tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>RKV Ontology · Action audit</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f6f7;color:#172d3c;font:15px/1.5 system-ui,sans-serif}
main,header{max-width:1140px;margin:auto;padding:0 28px}main{padding-bottom:44px}
header,nav,.row{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
header{padding-block:22px;font-size:14px}header b{font-size:16px;letter-spacing:-.03em}
header b:before{content:"";display:inline-block;width:14px;height:14px;margin-right:9px;background:linear-gradient(90deg,#147666 27%,transparent 27% 37%,#147666 37% 64%,transparent 64% 74%,#147666 74%);vertical-align:-1px}
nav{justify-content:flex-start}a{color:#155f60;text-underline-offset:4px}
.hero{background:#102d40;color:white;border-radius:16px;padding:30px 32px}
.label,.tag,th{font-size:11px;font-weight:700;letter-spacing:.075em;text-transform:uppercase}
.label{color:#8fe5d4}.stamp{color:#cedeeb;font-size:13px}
h1,h2,p{margin:0}h1{font-size:clamp(28px,4.2vw,48px);line-height:1.15;letter-spacing:-.045em;margin:20px 0 8px}
h2{font-size:22px;letter-spacing:-.03em}p{color:#506678}.hero p{color:#e1ebf1}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;margin-top:24px;padding-top:20px;border-top:1px solid #375366}
.stats div{font-size:13px;color:#cce0ed}.stats b{display:block;color:white;font-size:24px;line-height:1.25;font-variant-numeric:tabular-nums}
section{background:white;border:1px solid #dbe4e8;border-radius:14px;margin-top:20px;overflow:hidden}
.intro{padding:22px 24px 18px}.intro p{margin-top:5px;font-size:14px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px;min-width:715px;table-layout:fixed}
td,th{text-align:left;padding:14px 18px;border-top:1px solid #e3ebef;vertical-align:top;overflow-wrap:anywhere}
th{background:#f5f9fa;color:#476171;padding-block:11px}th:first-child,td:first-child{padding-left:24px}
th:last-child,td:last-child{padding-right:24px}td div{margin-top:4px;color:#486072}
small{display:block;color:#536a7a;font-size:13px;margin-top:4px}.num{text-align:right;font-variant-numeric:tabular-nums}
.tag{display:inline-block;padding:4px 8px;border-radius:5px;letter-spacing:.045em}
.good{background:#dcf5ec;color:#075a48}.hold{background:#fff0cf;color:#734706}
summary{cursor:pointer;color:#11635d}code{font-size:12px}.full{display:block;margin-top:5px}
.note{padding:16px 24px;background:#edf6f6;color:#2a5359;font-size:14px;line-height:1.6}
.seq{color:#567182;font-variant-numeric:tabular-nums}.w7{width:7%}.w16{width:16%}.w20{width:20%}.w25{width:25%}
footer{padding:22px 4px 0;color:#536a7a;font-size:13px}
@media(max-width:760px){header,main{padding-inline:12px}.hero,.intro,.note{padding:18px}.stats{grid-template-columns:1fr 1fr}.stats b{font-size:20px}.row{gap:6px}nav{font-size:13px}}
@media print{nav{display:none}body,.hero,section{background:white;color:black}.hero{padding:12px 0}.hero *{color:black!important}main,header{padding:0}.scroll,section{overflow:visible}tr{break-inside:avoid}table{min-width:0}td,th,small,code{font-size:10px;padding:5px}h2{break-after:avoid}}
</style></head><body>
<header><b>RKV Ontology</b><nav aria-label="Sections"><a href="#actions">Actions</a><a href="#cases">Decisions</a><a href="#events">Activity log</a></nav></header>
<main><div class="hero">
<div class="row"><span class="label">Synthetic rehearsal · Internal review</span><span class="stamp">${time(asOf)}</span></div>
<h1>${esc(title)}</h1><p>${esc(attention)}</p>
<div class="stats">
<div><b>${esc(forecast.lateOrders)}</b>Orders at risk of delay</div>
<div><b>${usd(forecast.exposedCents)}</b>Order value exposed</div>
<div><b>${esc(destinationCount)}</b>Tickets in the local desk</div>
<div><b>${esc(unresolved)}</b>Writes needing readback</div></div></div>
<section id="actions"><div class="intro"><h2>Who owns the next step</h2>
<p>Verification checks the internal ticket. A completed delivery or retained sale needs separate evidence.</p></div>
<div class="scroll" tabindex="0" role="region" aria-label="Action status"><table aria-label="Action status"><thead><tr>
<th class="w20">Customer / owner</th><th class="w16">Status</th><th class="w25">Action key / receipt</th><th>Next step</th>
</tr></thead><tbody>${rows || '<tr><td colspan="4">No actions recorded.</td></tr>'}</tbody></table></div></section>
<section id="cases"><div class="intro"><h2>Why each customer qualified or was held</h2>
<p>Each row groups affected orders for one customer. Modeled net estimates the contribution after review cost. Actual savings remain unknown.</p></div>
<div class="scroll" tabindex="0" role="region" aria-label="Forecast decisions"><table aria-label="Forecast decisions"><thead><tr>
<th class="w16">Customer / orders</th><th class="w16 num">Exposure</th><th class="w20 num">Modeled net per review</th><th>Decision and evidence</th>
</tr></thead><tbody>${decisions || '<tr><td colspan="4">No affected customers.</td></tr>'}</tbody></table></div>
<div class="note"><b>Historical comparison.</b> At the original capture, ${esc(historical.expired)} of ${esc(historical.lateOrders)} projected delays had already passed their deadlines. The original exposed value was ${usd(historical.exposedCents)}. This rehearsal uses a separate decision window to demonstrate prevention.</div></section>
<section id="events"><div class="intro"><h2>Activity log</h2>
<p>Match each worker’s event to its action above. Expand a shortened key to inspect the full identifier.</p></div>
<div class="scroll" tabindex="0" role="region" aria-label="Activity log"><table aria-label="Activity log"><thead><tr>
<th class="w7">Seq</th><th class="w25">Actor / time</th><th>Event and detail</th><th class="w25">Action key</th>
</tr></thead><tbody>${history || '<tr><td colspan="4">No events recorded.</td></tr>'}</tbody></table></div></section>
<footer>Offline snapshot · All workers and approvals are simulated. No live customer systems are connected.</footer>
</main></body></html>`;
}

module.exports = {render};
