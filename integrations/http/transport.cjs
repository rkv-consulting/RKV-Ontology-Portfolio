'use strict';

const {setTimeout: wait} = require('node:timers/promises');

function localEndpoint(input) {
  const value = String(input);
  // Require the literal loopback address, including an explicit port. Check
  // before normalization because URL accepts alternate numeric host spellings.
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})(?:[/?]|$)/.exec(value);
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
    throw Error('Local mock feeds only');
  const url = new URL(value);
  if (url.hostname !== '127.0.0.1' || url.username || url.password || url.hash)
    throw Error('Local mock feeds only');
  return url.href;
}

async function readJson(response, maxBytes) {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw Error('Response exceeds byte limit');
  }
  // Content-Length may be absent or refer to compressed bytes.
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw Error('Response exceeds byte limit');
    chunks.push(chunk);
  }
  const text = new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks, size));
  return JSON.parse(text);
}

function retryDelay(value, fallback) {
  if (value === null) return fallback;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  // An invalid delay is not permission to retry immediately.
  const date = Date.parse(value);
  if (!Number.isFinite(date) || !/GMT$/i.test(value)) throw Error('Invalid Retry-After');
  return Math.max(0, date - Date.now());
}

async function withReadBudget({timeout = 1500, budgetMs = 15000, maxBytes = 1048576, token}, callback) {
  if (token !== undefined && (typeof token !== 'string' || !/^[!-~]{8,200}$/.test(token)))
    throw Error('Invalid mock feed token');
  for (const [name, value] of Object.entries({timeout, budgetMs, maxBytes})) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647)
      throw RangeError('Invalid ' + name);
  }
  const scope = new AbortController();
  const expires = performance.now() + budgetMs;
  const expired = () => Error('Read budget exceeded');
  const timer = setTimeout(() => scope.abort(expired()), budgetMs);
  const stopped = new Promise((_, reject) => {
    scope.signal.addEventListener('abort', () => reject(scope.signal.reason), {once: true});
  });
  function assertActive() {
    scope.signal.throwIfAborted();
    if (performance.now() >= expires) throw expired();
  }

  async function request(input) {
    const url = localEndpoint(input);
    for (let attempt = 1; attempt <= 3; attempt++) {
      assertActive();
      const deadline = AbortSignal.timeout(timeout);
      const signal = AbortSignal.any([scope.signal, deadline]);
      let reason, retryAfter = null;
      try {
        const response = await fetch(url, {signal, redirect:'manual',
          headers: token ? {authorization:'Bearer '+token} : {}});
        if (response.status === 200) {
          const result = await readJson(response, maxBytes);
          assertActive();
          return result;
        }
        await response.body?.cancel();
        reason = 'HTTP ' + response.status;
        if (![429, 502, 503, 504].includes(response.status)) throw Error(reason);
        retryAfter = response.headers.get('retry-after');
      } catch (error) {
        assertActive();
        if (!deadline.aborted) throw error;
        reason = 'request timeout';
      }
      if (attempt === 3) throw Error('Retry limit reached after 3 attempts (' + reason + ')');
      const resume = performance.now() + retryDelay(retryAfter, 50 * attempt);
      if (resume >= expires) throw Error('Read budget insufficient for retry (' + reason + ')');
      while (performance.now() < resume)
        await wait(Math.ceil(resume - performance.now()), undefined, {signal: scope.signal});
    }
  }

  function get(url) {
    const pending = request(url);
    // Preserve the original failure for all consumers, even when a sibling
    // is still fetching a page or waiting for its retry window.
    pending.catch(error => scope.abort(error));
    return pending;
  }
  try {
    const result = await Promise.race([stopped, Promise.resolve().then(() => callback(get))]);
    assertActive();
    return result;
  } finally {
    clearTimeout(timer);
    scope.abort(Error('Read scope closed'));
  }
}

module.exports = {withReadBudget};
