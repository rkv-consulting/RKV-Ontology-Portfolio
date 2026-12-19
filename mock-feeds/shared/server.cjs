'use strict';
// Thin HTTP layer over a feed. Read-only: GET is the only method.
const http = require('node:http');
const {createFeed, FeedError} = require('./feed.cjs');
const {loadWorld} = require('./dataset.cjs');

function singleParam(url, name) {
  const values = url.searchParams.getAll(name);
  if (values.length > 1) throw new FeedError(400, 'invalid_query', 'Send "' + name + '" only once');
  return values[0];
}
function allowParams(url, allowed) {
  for (const name of url.searchParams.keys()) {
    if (!allowed.includes(name)) throw new FeedError(400, 'invalid_query', 'Unknown query parameter "' + name + '"');
  }
}

// options: feed, scenario, dataset, seed, count, capturedAt, pageSize,
// failTimes, hangMs (how long a simulated timeout holds the connection), log,
// token (when set, every data request must send "Authorization: Bearer <token>").
function createFeedServer(options) {
  const {feed: name, scenario, pageSize, failTimes, hangMs = 30000, log = () => {}, token} = options;
  if (token !== undefined && !/^[\x21-\x7e]{8,200}$/.test(token)) throw Error('token must be 8 to 200 visible characters');
  const world = loadWorld(options);
  const feed = createFeed({feed: name, world, scenario, pageSize, failTimes});

  const server = http.createServer((req, res) => {
    // Do not log caller-controlled paths, query strings or stack traces.
    let route = 'unknown';
    const method = req.method === 'GET' ? 'GET' : 'other';
    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        ...headers
      });
      res.end(JSON.stringify(body, null, 2) + '\n');
      log(method + ' ' + route + ' -> ' + status);
    };
    const fail = (status, code, message, headers) => send(status, {error: {code, message}}, headers);

    try {
      if (req.method !== 'GET') return fail(405, 'method_not_allowed', 'This feed is read-only. Use GET.', {allow: 'GET'});
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname === feed.path) route = 'page';
      else if (['/health','/manifest','/version'].includes(url.pathname)) route = url.pathname.slice(1);

      if (url.pathname === '/health') {
        allowParams(url, []);
        return send(200, {status: 'ok', feed: feed.feed});
      }
      if (token !== undefined && req.headers.authorization !== 'Bearer ' + token) {
        return fail(401, 'unauthorized', 'Send the header "Authorization: Bearer <token>"', {'www-authenticate': 'Bearer'});
      }
      if (url.pathname === '/manifest') {
        allowParams(url, []);
        return send(200, feed.manifest);
      }
      if (url.pathname === '/version') {
        allowParams(url, []);
        return send(200, feed.version);
      }
      if (url.pathname === feed.path) {
        allowParams(url, ['cursor', 'limit']);
        const cursor = singleParam(url, 'cursor');
        const limitText = singleParam(url, 'limit');
        if (limitText !== undefined && !/^\d{1,3}$/.test(limitText)) {
          throw new FeedError(400, 'invalid_limit', 'limit must be a whole number');
        }
        const result = feed.page({cursor, limit: limitText === undefined ? undefined : Number(limitText)});
        if (result.fault === 'timeout') {
          // Say nothing. The client must give up on its own. Free the socket eventually.
          log(method + ' ' + route + ' -> (no response, simulated timeout)');
          const timer = setTimeout(() => req.socket.destroy(), hangMs);
          req.socket.once('close', () => clearTimeout(timer));
          return;
        }
        if (result.fault === 'unavailable') {
          return fail(503, 'temporarily_unavailable', 'Simulated outage. Retry the same request.', {'retry-after': '1'});
        }
        if (result.fault === 'rate_limited') {
          return fail(429, 'rate_limited', 'Simulated rate limit. Wait, then retry the same request.', {'retry-after': '1'});
        }
        return send(200, result.body);
      }
      return fail(404, 'not_found', 'Try /manifest or ' + feed.path);
    } catch (error) {
      if (error instanceof FeedError) return fail(error.status, error.code, error.message);
      return fail(500, 'internal_error', 'Unexpected mock feed error');
    }
  });

  return {
    feed,
    // Port 0 asks the operating system for any free port. Tests use that.
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const actual = server.address().port;
          resolve({port: actual, url: 'http://' + host + ':' + actual});
        });
      });
    },
    close() {
      return new Promise(resolve => {
        server.close(() => resolve());
        server.closeAllConnections(); // includes connections held by a simulated timeout
      });
    }
  };
}

module.exports = {createFeedServer};
