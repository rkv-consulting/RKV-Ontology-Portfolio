'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Strict snapshot dialect for one tenant and one incident. Exact ASCII headers
// below, unquoted comma-separated fields, LF or CRLF, optional final newline.
// No escaping, blank lines, padding, or missing values. Both feeds need rows.
// Times are whole hours from the same origin. Amounts are integer USD cents.
// Load into memory and return only if every row and link passes validation.
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(value);
function read(directory, tenant, file, header, consume) {
  const lines = fs.readFileSync(path.join(directory, file), 'utf8').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines[0] !== header) throw Error(file + ' invalid header');
  if (lines.length < 2) throw Error(file + ' empty feed');
  const width = header.split(',').length;
  for (let i = 1; i < lines.length; i++) {
    const fail = message => { throw Error(file + ' line ' + (i + 1) + ' ' + message); };
    const fields = lines[i].split(',');
    if (fields.length !== width || lines[i].includes('"')) fail('invalid fields');
    if (fields[0] !== tenant) fail('wrong tenant');
    consume(fields, fail);
  }
}

function ingest(directory, tenant) {
  if (!validId(tenant)) throw Error('Invalid tenant');
  const tickets = new Map(), ids = new Set(), rows = [];
  read(directory, tenant, 'accounts.csv', 'tenant,customer,ticket',
    ([, customer, ticket], fail) => {
      if (!validId(customer)) fail('invalid customer');
      if (tickets.has(customer)) fail('duplicate customer');
      if (ticket !== 'true' && ticket !== 'false') fail('invalid ticket');
      tickets.set(customer, ticket === 'true');
    });
  read(directory, tenant, 'commitments.csv', 'tenant,id,customer,resource,planned,due,amount,state',
    ([, id, customer, resource, planned, due, amount, state], fail) => {
      if (!validId(id) || !validId(resource)) fail('invalid ID or resource');
      if (ids.has(id)) fail('duplicate commitment');
      if (!tickets.has(customer)) fail('missing account');
      if (![planned, due].every(x => /^-?\d+$/.test(x) && Math.abs(Number(x)) <= 1e9)) fail('invalid time');
      if (!/^\d+$/.test(amount) || Number(amount) > 1e10) fail('invalid amount');
      if (!['open', 'cancelled', 'completed'].includes(state)) fail('invalid state');
      ids.add(id);
      rows.push({ tenant, id, customer, resource, planned: Number(planned), due: Number(due),
        amount: Number(amount), state, ticket: tickets.get(customer) });
    });
  return rows;
}
module.exports = { ingest };
