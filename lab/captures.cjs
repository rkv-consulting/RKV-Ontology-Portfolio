'use strict';

// Legacy controls carry a single shared capture. A half-upgraded pair is ambiguous.
function captures(pin) {
  const feeds = [pin.orders, pin.support];
  if (feeds.some(f => !f || typeof f !== 'object' || Array.isArray(f)) ||
      Object.hasOwn(feeds[0], 'captured_at') !== Object.hasOwn(feeds[1], 'captured_at'))
    throw Error('Incomplete capture pair');
  const times = feeds.map(f => {
    const value = Object.hasOwn(f, 'captured_at') ? f.captured_at : pin.captured_at;
    const time = Date.parse(value);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== value)
      throw Error('Invalid capture times');
    return time;
  });
  if (new Date(Math.max(...times)).toISOString() !== pin.captured_at)
    throw Error('Invalid capture times');
  return times;
}
module.exports = {captures};
