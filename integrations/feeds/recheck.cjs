'use strict';
// Before an approval is carried out, look at the live systems one more time.
// A proposal is built from a saved snapshot. Minutes or hours may pass before
// a manager approves it. This reads both feeds again, runs every check again,
// and requires the result to be identical to what the proposal was built on.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pull} = require('./pull.cjs');
const {FeedProblem} = require('./read.cjs');

const FILES = ['commitments.csv', 'accounts.csv', 'manifest.json'];

function readSource(input) {
  let source;
  try {
    source = JSON.parse(fs.readFileSync(path.join(input, 'source.json'), 'utf8'));
  } catch {
    throw new FeedProblem('invalid_source', 'source.json is missing or unreadable. Pull the feeds again.');
  }
  for (const feed of ['orders', 'support']) {
    const f = source?.feeds?.[feed];
    if (!f || ![f.url, f.snapshot_id, f.batch_id, f.content_sha256].every(v => typeof v === 'string' && v)) {
      throw new FeedProblem('invalid_source', 'source.json does not say where the ' + feed + ' data came from. Pull the feeds again.');
    }
  }
  return source;
}

// Resolves quietly when the live feeds still match the saved folder.
// Throws a FeedProblem otherwise. Never changes the saved folder.
async function recheck(input, options = {}) {
  const saved = readSource(input);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rkv-recheck-'));
  try {
    const fresh = path.join(work, 'fresh');
    // The same pull as before: a missing record, a stale snapshot or a feed
    // that is down fails here with its usual problem code.
    await pull({...options, ordersUrl: saved.feeds.orders.url, supportUrl: saved.feeds.support.url, outDir: fresh});
    const now = readSource(fresh);
    for (const feed of ['orders', 'support']) {
      for (const field of ['snapshot_id', 'batch_id', 'content_sha256']) {
        if (now.feeds[feed][field] !== saved.feeds[feed][field]) {
          throw new FeedProblem('source_changed', 'The ' + feed + ' system has changed since this proposal was built (' +
            field + ' differs). Pull again and review a new proposal.');
        }
      }
    }
    for (const file of FILES) {
      if (!fs.readFileSync(path.join(fresh, file)).equals(fs.readFileSync(path.join(input, file)))) {
        throw new FeedProblem('source_changed', 'Saved ' + file + ' no longer matches the live systems. Pull again and review a new proposal.');
      }
    }
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

module.exports = {recheck};
