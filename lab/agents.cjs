'use strict';

// Sandbox only. The harness chooses the actor. The model never receives
// administration methods or an object with access to the desk or queue.
function createRoster() {
  const workers = new Map([
    ['planner', 'propose', 'Operations lead'],
    ['manager', 'approve', 'Duty manager'],
    ['dispatcher', 'dispatch', 'Dispatch lead'],
    ['verifier', 'verify', 'Controls lead'],
    ['analyst', 'outcome', 'Operations lead']
  ].map(([actor, role, owner]) => [actor, {actor, role, owner, tenant:'demo', state:'active'}]));

  function change(actor, state) {
    const worker = workers.get(actor);
    if (!worker) throw Error('Unknown worker');
    if (worker.state === 'revoked' && state !== 'revoked') throw Error('Worker revoked');
    worker.state = state;
  }
  return Object.freeze({
    allow(actor, role, tenant) {
      const worker = workers.get(actor);
      return worker?.state === 'active' && worker.tenant === tenant && worker.role === role;
    },
    list: () => Array.from(workers.values(), worker => ({...worker})),
    pause: actor => change(actor, 'paused'),
    resume: actor => change(actor, 'active'),
    revoke: actor => change(actor, 'revoked')
  });
}

// The only trusted input is the service's own assessment. Include identifiers
// and evidence in the prompt, never free-form notes, tools or credentials.
function modelInput(view) {
  const {tenant, incident, version} = view.context;
  if (tenant !== 'demo' || version !== 'review-v2' ||
      typeof incident !== 'string' || !/^[a-zA-Z0-9_-]{1,60}$/.test(incident) ||
      typeof view.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(view.fingerprint))
    throw Error('Invalid assessment scope');
  const candidates = view.forecast.cases.filter(c => c.eligible === true && c.cutoff > view.asOf)
    .map(c => ({customer:c.customer, orderIds:[...c.orderIds]}));
  return {tenant, incident, fingerprint:view.fingerprint, candidates};
}

function check(ok, message) {
  if (!ok) throw Error(message);
}

function dataProperty(value, key) {
  const prop = Object.getOwnPropertyDescriptor(value, key);
  return prop?.enumerable && Object.hasOwn(prop, 'value');
}

function exactFields(value, keys) {
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).length === keys.length && keys.every(key => dataProperty(value, key)),
    'Unexpected proposal fields');
}

function array(value, max) {
  check(Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype &&
    value.length <= max && Reflect.ownKeys(value).length === value.length + 1,
    'Invalid proposal list');
  for (let i = 0; i < value.length; i++) check(dataProperty(value, i), 'Expected a dense list');
}

function parseResponse(raw) {
  if (typeof raw !== 'string') return raw;
  check(Buffer.byteLength(raw) <= 1024 * 1024, 'Proposal exceeds byte limit');
  const result = JSON.parse(raw);
  // JSON.parse keeps only the last value of duplicate member names. A valid
  // response has exactly four root keys and two keys per proposed customer.
  // Count member separators outside JSON strings after syntax validation.
  let fields = 0, quoted = false;
  for (let i = 0; i < raw.length; i++) {
    if (quoted && raw[i] === '\\') i++;
    else if (raw[i] === '"') quoted = !quoted;
    else if (!quoted && raw[i] === ':') fields++;
  }
  check(Array.isArray(result?.proposals) && fields === 4 + 2 * result.proposals.length,
    'Unexpected or duplicate proposal fields');
  return result;
}

function validateProposal(view, response) {
  const value = parseResponse(response);
  exactFields(value, ['tenant','incident','fingerprint','proposals']);
  const input = modelInput(view);
  check(value.tenant === input.tenant && value.incident === input.incident &&
    value.fingerprint === input.fingerprint, 'Stale or wrong proposal scope');
  array(value.proposals, input.candidates.length);
  const eligible = new Map(input.candidates.map(c => [c.customer,c.orderIds]));
  const chosen = new Set();
  for (const proposal of value.proposals) {
    exactFields(proposal, ['customer','orderIds']);
    const {customer, orderIds} = proposal;
    check(eligible.has(customer) && !chosen.has(customer), 'Unknown, held or repeated customer');
    const expected = eligible.get(customer);
    array(orderIds, expected.length);
    const cited = new Set(orderIds);
    check(expected.length > 0 && orderIds.length === expected.length &&
      cited.size === expected.length && expected.every(id => cited.has(id)),
      'Order citations must match the complete customer group');
    chosen.add(customer);
  }
  // Discard model ordering and objects. The queue must independently derive
  // payloads and compare this assessment's fingerprint before proposing.
  return [...eligible.keys()].filter(customer => chosen.has(customer));
}

module.exports = {createRoster, modelInput, validateProposal};
