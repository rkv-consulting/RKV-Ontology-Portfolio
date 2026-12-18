'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const {withReadBudget} = require('../integrations/http/transport.cjs');

async function serve(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('only literal loopback HTTP with an explicit port and no credentials', async () => {
  for (const url of ['http://localhost:8800', 'http://127.1:8800', 'https://127.0.0.1:8800',
    'http://user@127.0.0.1:8800', 'http://127.0.0.1:8800@example.org',
    'http://127.0.0.1', 'http://127.0.0.1:0', 'http://127.0.0.1:65536']) {
    await assert.rejects(withReadBudget({}, get => get(url)), /Local mock feeds only/);
  }
});

test('reject invalid limits before starting work', async () => {
  for (const options of [{maxBytes: 0}, {timeout: 1.2}, {budgetMs: Infinity}])
    await assert.rejects(withReadBudget(options, () => assert.fail()), /Invalid/);
});

test('no redirect following or retries for permanent responses', async t => {
  const paths = [];
  const url = await serve(t, (req,res) => {
    paths.push(req.url);
    if (req.url === '/move') res.writeHead(302, {location: '/other'}).end();
    else res.writeHead(403).end();
  });
  await assert.rejects(withReadBudget({}, get => get(url+'/move')), /HTTP 302/);
  await assert.rejects(withReadBudget({}, get => get(url+'/deny')), /HTTP 403/);
  assert.deepEqual(paths, ['/move', '/deny']);
});

test('enforce declared and streamed limits in bytes, accept exact boundary', async t => {
  const url = await serve(t, (req,res) => {
    if (req.url === '/stream') res.writeHead(200, {'transfer-encoding':'chunked'});
    res.end('"é"');
  });
  for (const path of ['/stream', '/length']) {
    await assert.rejects(withReadBudget({maxBytes:3}, get => get(url+path)), /byte limit/);
    assert.equal(await withReadBudget({maxBytes:4}, get => get(new URL(url+path))), 'é');
  }
});

test('429 and 503 retries preserve cursor and wait for Retry-After', async t => {
  const calls = [];
  const url = await serve(t, (req,res) => {
    calls.push({path:req.url, at:performance.now()});
    if (calls.length===1) res.writeHead(429, {'retry-after':'1'}).end();
    else if (calls.length===2) res.writeHead(503, {'retry-after':'0'}).end();
    else res.end('{"ok":true}');
  });
  const path = '/items?cursor=Q%2F3%3D';
  assert.deepEqual(await withReadBudget({}, get => get(url+path)), {ok:true});
  assert.deepEqual(calls.map(c => c.path), [path,path,path]);
  assert.ok(calls[1].at - calls[0].at >= 1000);
});

test('stop if a requested retry would exceed the total budget', async t => {
  let hits = 0;
  const url = await serve(t, (req,res) => {
    hits++;
    const value = req.url === '/date' ? new Date(Date.now()+60000).toUTCString() : '60';
    res.writeHead(503, {'retry-after':value}).end();
  });
  for (const path of ['/date','/seconds'])
    await assert.rejects(withReadBudget({}, get => get(url+path)), /budget insufficient/);
  assert.equal(hits,2);
});

test('timeouts while streaming a body stop after three attempts', async t => {
  let hits=0;
  const url = await serve(t, (req,res) => {
    hits++;
    res.write('{"unfinished":');
  });
  await assert.rejects(withReadBudget({timeout:250}, get => get(url)), /Retry limit.*timeout/);
  assert.equal(hits,3);
});

test('one shared deadline also applies when the callback stops progressing', async () => {
  await assert.rejects(withReadBudget({budgetMs:40}, () => new Promise(()=>{})), /budget exceeded/);
});

for (const mode of ['failure', 'return', 'validation']) {
  test('cancel a sibling request on '+mode, {timeout:5000}, async t => {
    const started=Promise.withResolvers(), closed=Promise.withResolvers();
    const url = await serve(t, (req,res) => {
      if (req.url==='/other') return res.writeHead(400).end();
      res.once('close',closed.resolve);
      started.resolve();
    });
    let pending;
    const work=withReadBudget({timeout:10000}, async get => {
      pending=get(url);
      await started.promise;
      if (mode==='failure') {
        // A failed read cancels the scope even when the caller catches it.
        await get(url+'/other').catch(()=>{});
      }
      if (mode==='validation') throw Error('Invalid manifest');
      return 'done';
    });
    if (mode==='return') assert.equal(await work,'done');
    if (mode==='failure') await assert.rejects(work,/HTTP 400/);
    if (mode==='validation') await assert.rejects(work,/Invalid manifest/);
    await assert.rejects(pending,mode==='failure'?/HTTP 400/:/scope closed/);
    await closed.promise;
  });
}
