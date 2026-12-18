'use strict';

// A manifest is the list the sender says it sent. The CSV parser already
// rejects repeated IDs, so only unique incoming IDs reach this function.
function checkIds(feed, expected, received) {
  if (!Array.isArray(expected) || !expected.length ||
      !expected.every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(id))) {
    throw Error('Invalid manifest for '+feed);
  }
  const promised = new Set(expected);
  if (promised.size !== expected.length) throw Error('Duplicate manifest ID for '+feed);

  for (const id of promised) {
    if (!received.has(id)) throw Error(feed+' incomplete, missing '+id);
  }
  for (const id of received) {
    if (!promised.has(id)) throw Error(feed+' unexpected ID '+id);
  }
}
module.exports={checkIds};
