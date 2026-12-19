'use strict';
// Opt-in, synthetic grant-checked read of one mock feed. Wraps readFeed without
// changing it for existing callers. The caller supplies an inert demo marker and a
// grant book (lab/mock-grants.cjs); the marker is checked against the fixed demo
// tenant and the requested feed before every request, every retry, and once more
// before any record is returned. The marker never leaves this process: it is not
// sent in a header, URL or body, and it never appears in an error.
const {readFeed, FeedProblem} = require('./read.cjs');
const {GrantDenied} = require('../../lab/mock-grants.cjs');

const DEMO_TENANT = 'demo';
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

const denied = (feed, code) => {
  const problem = new FeedProblem('grant_denied', feed + ' read denied by grant check: ' + code);
  problem.grantCode = code;
  return problem;
};

async function readFeedGranted(feed, baseUrl, options = {}) {
  const {grants, marker, ...rest} = options;
  if (!grants || typeof grants.check !== 'function') throw Error('grants must be a grant book with check()');
  for (const name of ['getJson', 'beforeRequest', 'tenant']) {
    if (Object.hasOwn(rest, name)) throw Error(name + ' is not accepted by the granted reader');
  }
  // Synthetic loopback only; read.cjs also refuses non-local addresses.
  let host;
  try { host = new URL(baseUrl).host.replace(/:\d+$/, ''); } catch { host = null; }
  if (!LOOPBACK.has(host)) throw new FeedProblem('invalid_url', feed + ' granted read is loopback only');
  if (rest.token !== undefined && typeof rest.token !== "string") throw denied(feed, "invalid_request");
  // A feed token is separate from the grant marker; refuse to send the marker as one.
  if (rest.token?.includes('INERT-DEMO-')) {
    throw denied(feed, 'invalid_request');
  }

  let checks = 0;
  const gate = () => {
    checks++;
    try {
      return grants.check({tenant: DEMO_TENANT, feed, marker});
    } catch (error) {
      if (error instanceof GrantDenied) throw denied(feed, error.code);
      throw denied(feed, 'invalid_request');
    }
  };

  let result;
  try {
    result = await readFeed(feed, baseUrl, {...rest, beforeRequest: gate});
  } catch (error) {
    if (error instanceof GrantDenied) throw denied(feed, error.code);
    throw error;
  }
  // The source's own tenant must be the demo tenant the grant was checked for.
  if (result.manifest.tenant !== DEMO_TENANT) throw new FeedProblem('wrong_tenant', feed + ' feed tenant is not the demo tenant');
  // Final check: nothing is returned if the grant lapsed during the last request.
  const final = gate();
  return {feed: result.feed, manifest: result.manifest, items: result.items, grant: {id: final.grant, checks}};
}

module.exports = {readFeedGranted, DEMO_TENANT};
