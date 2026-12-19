'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createFeedServer} = require('../shared/server.cjs');

for (const [feed, path] of [['orders','/commitments'], ['support','/accounts']]) {
  test(feed+' logs only route labels and outcomes, including denied requests', async t => {
    const lines = [];
    const token = 'INERT-HEADER-' + feed;
    const server = createFeedServer({feed, token, log: line => lines.push(line)});
    t.after(() => server.close());
    const {url} = await server.listen();
    const headers = {authorization:'Bearer '+token};
    for (const [suffix, status, route] of [
      ['/manifest?marker=INERT-DENIED',401,'/manifest'],
      ['/INERT-PATH',404,'unknown'],
      [path+'?cursor=INERT-CURSOR',400,'page'],
      ['/version?INERT-PARAM=1',400,'/version'],
      ['/version',200,'/version'],
      [path+'?limit=1',200,'page']
    ]) {
      const response = await fetch(url+suffix, status === 401 ? {} : {headers});
      await response.text();
      assert.equal(response.status,status);
      assert.doesNotMatch(lines.at(-1),/INERT/);
      assert.equal(lines.at(-1),'GET '+route+' -> '+status);
    }
    assert.equal(lines.length,6);
  });
  test(feed+' simulated timeout omits raw URL', async t => {
    const lines = [];
    const server = createFeedServer({feed, scenario:'timeout', hangMs:30, log: line => lines.push(line)});
    t.after(() => server.close());
    const {url} = await server.listen();
    const first = await (await fetch(url+path)).json();
    assert.ok(first.next_cursor);
    await assert.rejects(fetch(url+path+'?cursor='+first.next_cursor,{signal:AbortSignal.timeout(3000)}));
    assert.deepEqual(lines,['GET page -> 200','GET page -> (no response, simulated timeout)']);
  });
}
