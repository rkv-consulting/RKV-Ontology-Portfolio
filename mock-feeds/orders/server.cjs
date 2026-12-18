'use strict';
// Fictional order management system. Serves GET /manifest and GET /commitments.
// Start it with: node mock-feeds/orders/server.cjs
const {createFeedServer} = require('../shared/server.cjs');
const {runCli} = require('../shared/cli.cjs');

const FEED = 'orders';
const DEFAULT_PORT = 4101;
const create = (options = {}) => createFeedServer({...options, feed: FEED});

if (require.main === module) runCli({feed: FEED, defaultPort: DEFAULT_PORT, create});
module.exports = {create, DEFAULT_PORT};
