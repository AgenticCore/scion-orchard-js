// The rows of the graph kept in memory while a graph is built from nothing.
//
// WHAT IT DOES. A build from nothing writes every row of the graph, and reads many of them
// back a moment later (the list of a name, the row of a node, the number of a file). Each
// read back is a question to the database. This handle stands in front of the database
// handle of the build: every row the build writes or reads in a graph map (g.*) is also kept
// here, and a later read of it is answered from memory. Every write still goes to the
// database at once, in the same transactions as before, so what is stored is the same row
// for row and byte for byte; only the questions are fewer. Maps that are not the graph's
// pass through untouched, and so does everything else of the handle (keys, transactions).
//
// NEVER AN OLD ROW. The database says when ANOTHER connection changed it since the last
// look (data_version): before each transaction the handle looks, and forgets all it kept
// when someone else wrote. Its own writes are kept as written.
//
// MEMORY. At most `budget` bytes are kept (buildBudget); a row past it is not kept and is
// read from the database as before. The build lets it all go before the pass of the words.

import os from 'node:os';

// What a build from nothing may hold in memory for one purpose (the rows kept here, the
// words worked out ahead, the lists of the words), worked out from this computer when the
// build starts: an eighth of its free memory, but never more than 2.5% of all its memory
// (205 MiB on 8 GiB, 410 MiB on 16 GiB, 1.6 GiB on 64 GiB) and never less than 64 MiB. A
// small laptop gets little, a large server more, and the build stays well inside either.
export const BUDGET_MIN = 64 * 1024 * 1024;
export function buildBudget(free = os.freemem(), total = os.totalmem()) {
  const most = Math.max(BUDGET_MIN, Math.floor(total / 40));
  return Math.max(BUDGET_MIN, Math.min(most, Math.floor(free / 8)));
}

const graphMap = (map) => typeof map === 'string' && map.startsWith('g.');
// A kept value is its own copy (a Uint8Array of its own), never a slice of the shared pool of
// small Buffers: a slice kept would hold its whole block of the pool (8 KiB) in memory.
const own = (bytes) => new Uint8Array(bytes);
const ROW_OVERHEAD = 320; // about what a kept row costs beside its key and value (the entry, the key string, the buffer and the object that hold it)

export function cachedRows(w, budget) {
  const rows = new Map(); // map + NUL + key -> { value, ver } | null (no such row)
  let bytes = 0;
  let version = null;
  const at = (map, key) => `${map}\u0000${key}`;
  const sizeOf = (k, v) => k.length * 2 + (v ? v.value.length : 0) + ROW_OVERHEAD;
  const forgetAll = () => {
    rows.clear();
    bytes = 0;
  };
  const look = () => {
    if (typeof w.dataVersion !== 'function') return forgetAll();
    const v = w.dataVersion();
    if (version !== null && v !== version) forgetAll();
    version = v;
  };
  const remember = (k, v) => {
    if (rows.has(k)) bytes -= sizeOf(k, rows.get(k));
    const size = sizeOf(k, v);
    if (bytes + size > budget) {
      rows.delete(k);
      return;
    }
    rows.set(k, v);
    bytes += size;
  };
  const handle = {
    get(map, key) {
      if (!graphMap(map)) return w.get(map, key);
      const k = at(map, key);
      if (rows.has(k)) {
        const v = rows.get(k);
        return v ? { value: Buffer.from(v.value), ver: v.ver } : null;
      }
      const r = w.get(map, key);
      remember(k, r ? { value: own(r.value), ver: r.ver } : null);
      return r;
    },
    set(map, key, value, expect) {
      const ver = w.set(map, key, value, expect);
      if (graphMap(map)) remember(at(map, key), { value: own(value), ver });
      return ver;
    },
    del(map, key, expect) {
      const out = w.del(map, key, expect);
      if (graphMap(map)) remember(at(map, key), null);
      return out;
    },
    transaction(fn) {
      look();
      try {
        return w.transaction(fn);
      } catch (err) {
        // What this transaction wrote was undone: what was kept of it is not true now.
        forgetAll();
        throw err;
      }
    },
  };
  look();
  // (The handle of the database is frozen: the stand-in is a proxy of an empty object that
  // hands on to it.)
  return new Proxy(Object.create(null), {
    get(_, prop) {
      if (Object.hasOwn(handle, prop)) return handle[prop];
      const v = w[prop];
      return typeof v === 'function' ? v.bind(w) : v;
    },
    has: (_, prop) => Object.hasOwn(handle, prop) || prop in w,
  });
}
