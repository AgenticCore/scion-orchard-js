// A cache near CI: a clone that also listens, answers "objects.want" for
// the contents it holds, and reads through to the server for what it lacks.
//
// What a cache is:
//   - a store folder of its own: a clone (clone.mjs) made and followed with the cache's own
//     key, a registered machine key that is a part in the register of parts (truth/parts.mjs).
//     The cache gets nothing by being a part: its key reads the store by a read right on the
//     whole store, given with "orchard access set read --person WORD" like any reader;
//   - it holds, beside the reader logs, its copy of the ledger logs its read check needs
//     (truth/replica.mjs PART_LOGS: rights, people, shares, restricted, reviews2, parts), and the
//     newest signed hidden list (the file hidden-list.bin in the cache folder);
//   - it listens through startServer (listen.mjs) and calls through callServer (client.mjs).
//
// How it answers. Every call is answered the way the server answers it, on the cache's copy:
//   - the signed request is verified against the cache's copy of the key register, and the
//     read check runs on its copy of the rights. Every answer of the cache is a row of ITS
//     access log, which the server's auditor reads by asking the cache ("orchard access log"
//     with the cache's address as the server);
//   - "objects.want": answered from what the cache holds, when it holds all of it and none
//     of it is on the hidden list. Otherwise the asker's own signed request is handed on to
//     the server, unchanged, and the server's answer is the answer (what came is kept for
//     the next asker). The cache never asks in its own name for an asker's read, and it adds
//     nothing to what the asker may read;
//   - every other ask, act, key event and version of the rule book: handed on to the server
//     as it came (an ask after a row of the cache's access log);
//   - an outside call (op "door"): handed on to the server, whose outbound check answers it,
//     and only from a store of class "code". An outside key gets no ask (table.mjs).
//   - WHEN ITS COPY OF THE RECORDS OR OF THE HIDDEN LIST IS OLDER THAN THE LIMIT (the rule
//     "cache.hidden_list_max_age_minutes"), when the list is signed by nobody, or when the
//     cache was taken out of the register, it serves NOTHING: every call is refused (STALE).
//
// Every few minutes (and at the start) the cache fetches: the records, its part logs, the
// signed hidden list (every content on it is wiped from the cache at once: door/parts.mjs
// wipeListed), and then it reports what it holds (the act part-report).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OrchardError, fail } from '../base/errors.mjs';
import { idFromBytes } from '../base/hash.mjs';
import { ask } from '../door/asks.mjs';
import { setForward } from '../door/forward.mjs';
import { heldBytes, heldContents, wipeListed } from '../door/parts.mjs';
import { checkRead } from '../door/reading.mjs';
import { makeRequest, openRequest } from '../door/request.mjs';
import { chunkId, decodeManifest } from '../storage/content.mjs';
import { decodeSigned, encodeSigned, maxAgeMs, readHiddenList } from '../truth/hidden-list.mjs';
import { livePartOfKey, serverKeyOf } from '../truth/parts.mjs';
import { registerOf } from '../truth/registry.mjs';
import { PART_LOGS, takeRows } from '../truth/replica.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { callServer } from './client.mjs';
import { fetchRecords, linkOf } from './clone.mjs';
import { startServer } from './listen.mjs';
import { insideOnly, requestOf } from './table.mjs';

export const HIDDEN_LIST_FILE = 'hidden-list.bin';
export const DEFAULT_INTERVAL_MS = 2 * 60 * 1000;
const REPORT_EVERY_MS = 5 * 60 * 1000; // a report with the same holdings, at most this often

const safeContent = (raw) => {
  try {
    return idFromBytes(raw, 'content');
  } catch {
    return null;
  }
};

// ── Fetching ─────────────────────────────────────────────────────────────────

// The ledger logs of a part (PART_LOGS), row by row, chain-checked like every row of a clone.
// Returns { rows, all }: all is true when the server handed every one of them (it hands them
// only to a registered part with a right on the whole store).
export function fetchPartLogs(store, link) {
  const heads = link.ask('sync.heads', {});
  const logs = heads.logs || {};
  let rows = 0;
  let all = true;
  for (const log of PART_LOGS) {
    const head = logs[log];
    if (!Array.isArray(head)) {
      all = false;
      continue;
    }
    let mine = store.records.head(log).seq;
    while (mine < head[0]) {
      const got = link.ask('sync.rows', { log, after: mine, limit: 5000 });
      const batch = (got.rows || []).map(([seq, key, body, chain]) => ({ seq, key, body, chain }));
      if (!batch.length) break;
      rows += takeRows(store, log, batch);
      mine = store.records.head(log).seq;
    }
    if (mine < head[0]) fail('STALE', `the server stopped sending the log "${log}" at row ${mine} of ${head[0]}; fetch again`);
  }
  return { rows, all };
}

function keptList(c) {
  const file = path.join(c.store.dir, HIDDEN_LIST_FILE);
  if (!fs.existsSync(file)) return;
  try {
    const signed = decodeSigned(fs.readFileSync(file));
    const v = readHiddenList(signed, judgeOpts(c, c.clock(), 0));
    if (v.signed) {
      c.list = v;
      c.listSet = new Set(v.ids);
    }
  } catch (err) {
    if (!(err instanceof OrchardError)) throw err;
    // a kept list that does not read is no list: the cache serves nothing until it fetched one
  }
}

const judgeOpts = (c, now, after) => ({ storeId: c.store.id, register: registerOf(c.store), serverKey: serverKeyOf(c.store), now, maxAge: maxAgeMs(rulesOf(c.store)), after });

// One round: records, part logs, the hidden list (and the wipe), the report.
export function refreshCache(c) {
  const now = c.clock();
  const { store, link } = c;
  // (The cache takes the hidden list itself, below: it also judges who signed it and its age.)
  fetchRecords(store, link, { hidden: false });
  const part = fetchPartLogs(store, link);
  c.partLogs = part.all;
  const answer = link.ask('hidden.list', {});
  const v = readHiddenList(answer.list, judgeOpts(c, now, c.list ? c.list.number : 0));
  // What any list of the server names is hidden there: it leaves the cache at once, also when
  // the list is not good enough to serve with.
  const wiped = wipeListed(store, v.ids);
  if (v.signed && (!c.list || v.number >= c.list.number)) {
    c.list = v;
    c.listSet = new Set(v.ids);
    fs.writeFileSync(path.join(store.dir, HIDDEN_LIST_FILE), encodeSigned(answer.list));
  }
  c.fetchedAt = now;
  c.why = v.fresh ? null : v.why;
  report(c, v.number, now);
  return { rows: part.rows, list: v.number, signed: v.signed, wiped };
}

// The report of what the cache holds: the number of the list it applied, how many contents,
// and their ids (only when they changed since the last report).
function report(c, number, now) {
  if (!livePartOfKey(c.store, c.signer.keyId)) return;
  const held = heldContents(c.store);
  const digest = createHash('sha256').update(held.join('\n')).digest('hex');
  const last = c.lastReport;
  if (last && last.number === number && last.digest === digest && now - last.at < REPORT_EVERY_MS) return;
  const same = Boolean(last && last.digest === digest);
  const request = makeRequest(c.signer, 'part-report', c.store.id, { list: number, count: held.length, held: same ? null : heldBytes(held), at: now });
  c.link.send('act', { body: request.body, sigs: request.sigs });
  c.lastReport = { number, digest, at: now };
}

// ── Serving ──────────────────────────────────────────────────────────────────

// Why the cache serves nothing now, or null when it serves.
export function cacheRefusal(c, now) {
  if (!c.partLogs) return 'its copy of the rights is not complete: the server hands the logs of the read check only to a registered part with a read right on the whole store';
  if (!livePartOfKey(c.store, c.signer.keyId)) return 'its key is no registered cache (or the cache was taken out of the register)';
  const maxAge = maxAgeMs(rulesOf(c.store));
  if (!c.fetchedAt || now - c.fetchedAt > maxAge) return c.why || 'its copy of the records is older than the rule book allows';
  if (!c.list || !c.list.signed) return c.why || 'it holds no signed hidden list';
  if (now - c.list.time > maxAge) return c.why || 'its hidden list is older than the rule book allows';
  return null;
}

// The ask on the cache's own copy (the door of the cache store), with its forward set aside
// for that one call.
function local(c, request, now) {
  setForward(c.store, null);
  try {
    return ask(c.store, request, now);
  } finally {
    setForward(c.store, c.forward);
  }
}

const handOn = (c, op, arg) => callServer(c.remote, { store: c.store.id, op, arg }, c.callOpts);

// What the server sent for an asker is kept for the next one (never a content on the list).
function keep(c, got) {
  try {
    for (const [raw, bytes] of got.whole || []) {
      const id = safeContent(raw);
      if (id && !c.listSet.has(id)) c.store.files.put(id, bytes);
    }
    for (const [raw, list] of got.lists || []) {
      const id = safeContent(raw);
      if (!id || c.listSet.has(id)) continue;
      const m = decodeManifest(list);
      c.store.content.putManifest(id, m.size, m.pieces);
    }
    for (const [hash, bytes] of got.pieces || []) c.store.files.put(chunkId(hash), bytes);
    c.store.files.flush();
  } catch (err) {
    if (!(err instanceof OrchardError)) throw err;
    // bytes that do not fit their id are not kept; the asker still gets the server's answer
  }
}

function want(c, request, args, who, now) {
  const named = [];
  for (const item of Array.isArray(args.want) ? args.want : []) named.push(Array.isArray(item) ? item[0] : item);
  for (const item of Array.isArray(args.pieces) ? args.pieces : []) if (Array.isArray(item)) named.push(item[0]);
  const listed = named.some((raw) => {
    const id = safeContent(raw);
    return id !== null && c.listSet.has(id);
  });
  let out = null;
  if (!listed) {
    try {
      out = local(c, request, now);
    } catch (err) {
      // A piece the cache lacks: the server answers. Any other refusal (the asker may not
      // read the store) is the answer.
      if (!(err instanceof OrchardError) || err.code !== 'DAMAGED') throw err;
    }
    if (out && !(out.absent || []).length) return out;
  } else checkRead(c.store, who, { kind: 'store', id: c.store.id }, now);
  const got = handOn(c, 'ask', { body: request.body, sigs: request.sigs });
  keep(c, got);
  return got;
}

function forwardFor(c) {
  return (op, arg, now) => {
    const why = cacheRefusal(c, now);
    if (why) fail('STALE', `this cache serves nothing now: ${why}`);
    if (op === 'door') {
      // An outside asker gets contents of a cache only through the outbound check, and only
      // of a code store.
      if (c.store.genesis.cls !== 'code') fail('STAYS_INSIDE', `this cache holds a store of class "${c.store.genesis.cls}"; a cache is refused to an outside asker unless its store is of class code`);
      return handOn(c, 'door', arg);
    }
    if (op !== 'ask') return handOn(c, op, arg);
    const request = requestOf(arg);
    insideOnly(c.store, request);
    // Verified on the cache's copy of the key register, as the server would.
    const { payload, who } = openRequest(c.store, request, 'ask');
    if (payload.q === 'objects.want') return want(c, request, payload.args && typeof payload.args === 'object' ? payload.args : {}, who, now);
    if (payload.q === 'access.log') return local(c, request, now);
    checkRead(c.store, who, { kind: 'store', id: c.store.id }, now);
    return handOn(c, 'ask', { body: request.body, sigs: request.sigs });
  };
}

// Serves a cache store until closed.
//   store   the cache's store folder, open for writing (a clone made with the cache's key)
//   opts    { remote, signer (the cache's key), clock, host, port, tls, intervalMs, timeoutMs,
//             limits, onFault(err) }
// Returns a promise of { url, port, host, secure, stats(), state(), refresh(), close() }.
export async function serveCache(store, opts) {
  if (!store.replica) fail('USAGE', 'a cache is a clone of a store on a server; make it with "orchard cache serve SERVER --store NEW-FOLDER"');
  if (!opts.signer) fail('USAGE', 'a cache works with its own key (--key NAME)');
  const clock = opts.clock || Date.now;
  const callOpts = Number.isSafeInteger(opts.timeoutMs) ? { timeoutMs: opts.timeoutMs } : {};
  const c = {
    store,
    remote: opts.remote,
    signer: opts.signer,
    clock,
    callOpts,
    link: linkOf(store.id, opts.remote, opts.signer, clock, callOpts),
    list: null,
    listSet: new Set(),
    fetchedAt: 0,
    partLogs: false,
    why: 'it has not fetched from the server yet',
    lastReport: null,
    forward: null,
    lastError: null,
  };
  keptList(c);
  const tick = () => {
    try {
      refreshCache(c);
      c.lastError = null;
    } catch (err) {
      c.lastError = err && err.code ? err.code : 'FAULT';
      c.why = `the last fetch from the server failed (${c.lastError})`;
      if (typeof opts.onFault === 'function' && !(err instanceof OrchardError)) opts.onFault(err);
    }
  };
  tick();
  // A cache is run with the key of a registered cache, and with no other key (the help of
  // "cache serve"). The first fetch brought the register of parts when the server hands it
  // to this key (it hands it only to a registered part); a key that is no live cache in it
  // is refused here, before anything listens. (Otherwise a plain person
  // could start a cache; it would listen and serve nothing.)
  const mine = livePartOfKey(store, opts.signer.keyId);
  if (!mine || mine.kind !== 'cache') {
    fail('NOT_ALLOWED', `a cache is run with the key of a registered cache, and this key is none${c.lastError ? ` (the server could not be asked: ${c.lastError})` : ''}. The owner or an admin registers the machine key first: orchard cache add MACHINE --reason "…"`);
  }
  c.forward = forwardFor(c);
  setForward(store, c.forward);
  let server;
  try {
    server = await startServer([store], { host: opts.host, port: opts.port, tls: opts.tls, clock, limits: opts.limits, onFault: opts.onFault });
  } catch (err) {
    setForward(store, null);
    throw err;
  }
  const every = Number.isSafeInteger(opts.intervalMs) && opts.intervalMs >= 1000 ? opts.intervalMs : DEFAULT_INTERVAL_MS;
  const timer = setInterval(tick, every);
  return {
    url: server.url,
    port: server.port,
    host: server.host,
    secure: server.secure,
    stats: server.stats,
    state: () => ({ serves: !cacheRefusal(c, clock()), why: cacheRefusal(c, clock()), list: c.list ? c.list.number : null, listTime: c.list ? c.list.time : null, fetchedAt: c.fetchedAt, lastError: c.lastError }),
    refresh: tick,
    close: async () => {
      clearInterval(timer);
      setForward(store, null);
      await server.close();
    },
  };
}
