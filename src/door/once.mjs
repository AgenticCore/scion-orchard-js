// A signed request that only reads or sends (an "ask", a "send") leaves no record of its
// own, so nothing in the records says that it was used. Whoever holds such a request could
// send it again inside its ten minutes. The server remembers the requests it took for as
// long as they are good, and takes each one once.
// (This closes the problem that "a signed send request can be used again inside its ten
// minutes", for everything that goes through a server process.)
//
// The memory lives in the process that has the store open: a server that was started again
// has forgotten it. It is short on purpose (ten minutes of requests, at most MAX of them).

import { fail } from '../base/errors.mjs';

const MAX = 200000;
const seen = new WeakMap(); // store -> Map(request id -> the time it stops being good)

// Refuses a request that was taken before. id: requestId(request); until: when it stops
// being good (its signed time plus the window).
export function takeOnce(store, id, until, now) {
  let m = seen.get(store);
  if (!m) seen.set(store, (m = new Map()));
  if (m.size > 1000) for (const [key, end] of m) if (end < now) m.delete(key);
  if (m.has(id)) fail('STALE', 'this signed request was used already; a request that reads or sends is good once. Sign a new one');
  if (m.size >= MAX) fail('BUSY', 'the server took too many requests in the last minutes; try again in a moment');
  m.set(id, until);
}
