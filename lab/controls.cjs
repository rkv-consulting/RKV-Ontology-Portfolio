'use strict';
// A simulator for the source-side control plane. Kept out of the HTTP consumer.
// Both fixtures and controls share the generator. See docs/HTTP-LAB.md for the trust gap.
const {loadWorld,CAPTURED_AT} = require('../mock-feeds/shared/dataset.cjs');
const {digest} = require('../integrations/http/pair.cjs');

const REPLAY = CAPTURED_AT;
const EARLY = '2026-12-17T09:00:00.000Z';
function controlFor(fixture) {
  const w = loadWorld(fixture);
  const pin = (name, rows) => ({
    snapshot_id: name+'-'+w.label+'-snap-0001',
    batch_id: name+'-'+w.label+'-batch-0001',
    digest: digest(rows)
  });
  return {time_origin:w.time_origin, captured_at:w.captured_at,
    orders:pin('orders',w.commitments), support:pin('support',w.accounts)};
}
module.exports={controlFor,REPLAY,EARLY};
