'use strict';
// One isolated receiver. The launcher uses private IPC only at startup.
// All ticket operations go through authenticated loopback HTTP.
const {randomBytes} = require('node:crypto');
const http = require('node:http');
const {SandboxDesk} = require('./destination.cjs');

const MAX_BYTES = 1024 * 1024;
function serve({filename, dropAfterCommit}) {
  const desk = new SandboxDesk(filename);
  const token = randomBytes(32).toString('hex');
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, {'content-type':'application/json', 'cache-control':'no-store'});
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== 'Bearer '+token) return send(401, {error:'unauthorized'});
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/tickets') return send(404, {error:'unknown route'});
      if (req.method === 'GET') {
        if (url.searchParams.size !== 1 || !url.searchParams.has('key'))
          return send(400, {error:'one ticket key required'});
        return send(200, desk.lookup(url.searchParams.get('key')));
      }
      if (req.method !== 'POST') return send(405, {error:'unsupported method'});
      if (url.search || req.headers['content-type'] !== 'application/json')
        return send(400, {error:'expected JSON ticket request'});
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) return send(413, {error:'body too large'});
        chunks.push(chunk);
      }
      const {key,payload} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const receipt = desk.create(key,payload);
      // This is an actual process exit, *after* SQLite's independent commit
      // but before sending any response bytes. Do not run cleanup first.
      if (dropAfterCommit) process.exit(73);
      return send(200,receipt);
    } catch (error) {
      if (error.message.startsWith('Ticket conflict')) return send(409, {error:'ticket conflict'});
      if (error.code?.startsWith('ERR_SQLITE')) return send(500, {error:'storage failure'});
      return send(400,{error:'invalid sandbox ticket'});
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.listen(0, '127.0.0.1', () => process.send({port:server.address().port, token}));
  process.once('disconnect', () => {
    server.close(() => desk.close());
    server.closeAllConnections();
  });
}
if (require.main === module) {
  if (!process.send) throw Error('Launch using startDesk()');
  process.once('message', serve);
}
