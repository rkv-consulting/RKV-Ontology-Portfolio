'use strict';
// Fictional customer support system. Serves GET /manifest and GET /accounts.
// Start it with: node mock-feeds/support/server.cjs
const {createFeedServer} = require('../shared/server.cjs');
const {runCli} = require('../shared/cli.cjs');

const FEED = 'support';
const DEFAULT_PORT = 4102;
const create = (options = {}) => createFeedServer({...options, feed: FEED});

if (require.main === module) runCli({feed: FEED, defaultPort: DEFAULT_PORT, create});
module.exports = {create, DEFAULT_PORT};
