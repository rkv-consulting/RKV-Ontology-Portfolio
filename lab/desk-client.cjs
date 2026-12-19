'use strict';
const {fork} = require('node:child_process');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');

async function startDesk(filename, {dropAfterCommit=false}={}) {
  if (typeof filename !== 'string' || !filename.trim() || filename === ':memory:' ||
      typeof dropAfterCommit !== 'boolean') throw Error('Expected a persistent desk filename and boolean fault flag');
  const child = fork(path.join(__dirname,'desk-server.cjs'), [], {
    env:{}, execArgv:[], stdio:['ignore','ignore','ignore','ipc']
  });
  const finished = new Promise(resolve => {
    child.once('exit',resolve);
    child.once('error',resolve);
  });
  let closed = false;
  async function close() {
    if (!closed) {
      closed = true;
      if (child.connected) child.disconnect();
    }
    const timer = setTimeout(()=>child.kill('SIGKILL'), 2000);
    try { return await finished; } finally { clearTimeout(timer); }
  }
  let config;
  try {
    config = await new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>reject(Error('Desk startup timed out')),5000);
      child.once('error', error=>{ clearTimeout(timer); reject(error); });
      child.once('exit', ()=>{ clearTimeout(timer); reject(Error('Desk exited before startup')); });
      child.once('message', message=>{ clearTimeout(timer); resolve(message); });
      child.send({filename:path.resolve(filename),dropAfterCommit});
    });
  } catch (error) {
    await close();
    throw error;
  }
  const endpoint = 'http://127.0.0.1:'+config.port+'/tickets';

  async function request(key, payload, write) {
    if (closed || !child.connected) throw Error('Desk unavailable');
    if (typeof key !== 'string' || !key.trim() || !key.isWellFormed() || key.includes('\0') ||
        key.length > 250) throw Error('Invalid ticket key');
    const url = new URL(endpoint);
    const headers = {authorization:'Bearer '+config.token};
    let body;
    if (write) {
      body = JSON.stringify({key,payload});
      if (!isDeepStrictEqual(JSON.parse(body),{key,payload})) throw Error('Expected a plain JSON payload');
      headers['content-type']='application/json';
    } else url.searchParams.set('key',key);
    // Never replay a create following a disconnect or redirect.
    const response = await fetch(url, {method:write?'POST':'GET', headers, body,
      signal:AbortSignal.timeout(6000), redirect:'error'});
    const record = await response.json();
    if (response.status !== 200) throw Error('Desk HTTP '+response.status+' '+record.error);
    return record;
  }
  return {pid:child.pid, port:config.port, close,
    create:(key,payload)=>request(key,payload,true),
    lookup:key=>request(key,undefined,false)};
}
module.exports={startDesk};
