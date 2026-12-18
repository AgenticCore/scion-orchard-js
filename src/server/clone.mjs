// A clone: a store on a person's machine that follows a store on a server.
//
//   - Its records are a copy of the server's, fetched row by row and checked against the
//     server's chain (truth/replica.mjs). The clone writes no record of its own.
//   - It is THIN: it holds the contents it fetched, and fetches what it lacks when it is
//     asked for (store.fill, store.content.get), each time in one batched request. After
//     "fill" it holds everything of a line, and every file opens with the server stopped.
//   - Its door hands every request on to the server (door/forward.mjs). A change made on a
//     clone therefore lands on the server or not at all; before it is sent, the contents it
//     names that the server lacks are sent, with the sealed records of masked secrets.
//
// Which server a clone follows is written in <store>/remote.json (a setting of this
// machine, not a record): { url, pin, name }.
//
// A "link" is the clone's way to its server with one key:
//   const link = linkOf(store.id, remote, signer, clock)
//   link.ask(q, args)      a signed ask
//   link.send(op, arg)     an act, a key event or a version of the rule book, as signed
//
// Every call has a time limit (client.mjs). A server that does not answer is OFFLINE.

import fs from 'node:fs';
import path from 'node:path';
import { decode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes, isId } from '../base/hash.mjs';
import { makeAsk } from '../door/asks.mjs';
import { setForward } from '../door/forward.mjs';
import { wipeListed } from '../door/parts.mjs';
import { chunkId, decodeManifest, manifestId } from '../storage/content.mjs';
import { decodeSigned, encodeSigned, readHiddenList } from '../truth/hidden-list.mjs';
import { decodePacket } from '../truth/proposals.mjs';
import { registerOf } from '../truth/registry.mjs';
import { ADMIN_LOGS, READER_LOGS, REPLICA_MAPS, takeMap, takeRows } from '../truth/replica.mjs';
import { initReplica, setFetcher } from '../truth/store.mjs';
import { setServerKind } from '../truth/stores.mjs';
import { callServer } from './client.mjs';

export const REMOTE_FILE = 'remote.json';
const PUT_BATCH_BYTES = 8 * 1024 * 1024; // what one call carries of contents on their way in
const WHOLE_LIMIT = 4 * 1024 * 1024; // as storage/chunker.mjs: larger contents travel in pieces

// ── The setting "which server" ───────────────────────────────────────────────

export function remoteOf(storeDir) {
  const file = path.join(storeDir, REMOTE_FILE);
  if (!fs.existsSync(file)) return null;
  let r;
  try {
    r = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('DAMAGED', `${file} is not readable; write it again with "orchard remote add"`);
  }
  if (!r || typeof r.url !== 'string') fail('DAMAGED', `${file} names no server`);
  return { url: r.url, pin: typeof r.pin === 'string' ? r.pin : null, name: typeof r.name === 'string' ? r.name : 'origin' };
}

export function writeRemote(storeDir, remote) {
  checkUrl(remote.url);
  fs.writeFileSync(path.join(storeDir, REMOTE_FILE), `${JSON.stringify({ name: remote.name || 'origin', url: remote.url, pin: remote.pin || null }, null, 2)}\n`);
}

export function checkUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    fail('USAGE', `"${String(url).slice(0, 100)}" is not the address of a server; it looks like http://127.0.0.1:7420`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail('USAGE', 'the address of a server starts with http:// or https://');
  if (u.username || u.password || u.search || u.hash) fail('USAGE', 'the address of a server holds no name, no password and no question mark: who asks is said by the key');
  return u;
}

// ── The link ─────────────────────────────────────────────────────────────────

export function hello(remote, opts) {
  return callServer(remote, { store: null, op: 'hello', arg: null }, opts);
}

export function linkOf(storeId, remote, signer, clock, opts = {}) {
  if (!signer) fail('USAGE', 'the server is asked with your key: say which key signs (--key NAME)');
  const call = (op, arg) => callServer(remote, { store: storeId, op, arg }, opts);
  return Object.freeze({
    remote,
    storeId,
    signer,
    ask: (q, args) => call('ask', makeAsk(signer, storeId, q, args, clock())),
    send: (op, arg) => call(op, arg),
  });
}

// ── Records: fetch ───────────────────────────────────────────────────────────

// Brings the records of the clone up to the server's. Returns { rows, maps, logs: { name: n },
// wiped }. With the records comes the server's hidden list: what is on it leaves this clone
// (applyHiddenList below; wiped: how many contents left). opts.hidden false: the caller
// takes the list itself (a cache, which also judges its signature and its age).
export function fetchRecords(store, link, opts = {}) {
  const heads = link.ask('sync.heads', {});
  keepKind(store, heads.kind);
  const out = { rows: 0, maps: 0, logs: {} };
  const known = new Set([...READER_LOGS, ...ADMIN_LOGS]);
  for (const [log, head] of Object.entries(heads.logs || {})) {
    if (!known.has(log)) continue;
    let mine = store.records.head(log).seq;
    const target = head[0];
    while (mine < target) {
      const got = link.ask('sync.rows', { log, after: mine, limit: 5000 });
      const rows = (got.rows || []).map(([seq, key, body, chain]) => ({ seq, key, body, chain }));
      if (!rows.length) break;
      const n = takeRows(store, log, rows);
      out.rows += n;
      out.logs[log] = (out.logs[log] || 0) + n;
      mine = store.records.head(log).seq;
    }
    if (mine < target) fail('STALE', `the server stopped sending the log "${log}" at row ${mine} of ${target}; fetch again`);
  }
  const maps = link.ask('sync.maps', {});
  for (const map of REPLICA_MAPS) {
    const rows = ((maps.maps || {})[map] || []).map(([key, value]) => ({ key, value }));
    out.maps += takeMap(store, map, rows);
  }
  out.wiped = opts.hidden === false ? 0 : applyHiddenList(store, link).wiped;
  return out;
}

// ── The kind of the store, as the server says it ────────────────────
//
// A clone holds no ledger log, so it cannot read the store's own mark of the kind (the log
// "stores"). The server says the kind with every fetch of the records (sync.heads), and the
// clone keeps the word in its folder (server-kind.json, a setting of this machine like
// remote.json, not a record). A link keeps nothing: it asks once per command (sync.kind).
// truth/stores.mjs (serverKind) reads it through the source that followServer sets.
export const KIND_FILE = 'server-kind.json';
const kindWord = (v) => (typeof v === 'string' && /^[a-z]{1,20}$/.test(v) ? v : null);

// The kind this clone was told: a word, null (the server names none), undefined (never told).
export function keptKind(store) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(store.dir, KIND_FILE), 'utf8'));
    return j && Object.hasOwn(j, 'kind') ? kindWord(j.kind) : undefined;
  } catch {
    return undefined;
  }
}

// Keeps what the server said (written only when it differs). A server of an older version
// says nothing (undefined): nothing is kept.
function keepKind(store, said) {
  if (said === undefined || store.link || store.readOnly) return;
  const kind = kindWord(said);
  if (keptKind(store) === kind) return;
  const file = path.join(store.dir, KIND_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ kind })}\n`);
  fs.renameSync(tmp, file);
}

// ── The hidden list on a clone ───────────────────────────────────────────────
//
// A content that was hidden or purged on the server must leave every copy. A
// plain clone gets no log of what was hidden (the log "gray" goes to the admin side only),
// so a content that was hidden later would stay readable on a clone that
// had fetched it. So a clone takes the server's hidden list with every fetch of the
// records (and so after every request it hands on), wipes what is on it, and keeps the
// list in its folder (hidden-list.bin, as a cache does). When the clone is opened to follow
// its server, what is on the kept list is wiped again: a checkout or a "file show" on a
// clone never shows a content that is on the list it holds.
// The list is taken as the server sent it: its signature is what a cache or a seed needs to
// SERVE others; a clone only takes contents OUT by it, which can never open anything.
export const CLONE_HIDDEN_FILE = 'hidden-list.bin';

const listIdsOf = (store, signed) => readHiddenList(signed, { storeId: store.id, register: registerOf(store), serverKey: null, now: 0, maxAge: 0, after: 0 });

// The list this clone holds: { number, ids } (number -1 and no ids when it holds none).
export function keptHiddenList(store) {
  const file = path.join(store.dir, CLONE_HIDDEN_FILE);
  if (!fs.existsSync(file)) return { number: -1, ids: [] };
  try {
    const v = listIdsOf(store, decodeSigned(fs.readFileSync(file)));
    return { number: v.number, ids: v.ids };
  } catch {
    return { number: -1, ids: [] }; // a kept list that does not read is no list; the next fetch brings one
  }
}

// Takes out of this clone what is on the list it holds. Returns how many contents left.
export function wipeKeptHidden(store) {
  if (store.readOnly) return 0;
  const kept = keptHiddenList(store);
  return kept.ids.length ? wipeListed(store, kept.ids) : 0;
}

// Fetches the server's hidden list, wipes what is on it and keeps it. Returns { number, wiped }.
export function applyHiddenList(store, link) {
  const answer = link.ask('hidden.list', {});
  const v = listIdsOf(store, answer.list);
  const wiped = v.ids.length && !store.readOnly ? wipeListed(store, v.ids) : 0;
  if (!store.readOnly && v.number > keptHiddenList(store).number) {
    const file = path.join(store.dir, CLONE_HIDDEN_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, encodeSigned(answer.list));
    fs.renameSync(tmp, file);
  }
  return { number: v.number, wiped };
}

// ── Contents: fetch ──────────────────────────────────────────────────────────

// Brings contents onto this machine. ids: content ids the clone lacks. Everything is asked
// for in one batch; the server sends what fits into one answer and names the rest, which
// is asked for again. A content in pieces comes as its list first; its pieces follow in
// the next batch. Returns { fetched, bytes, hidden: [ids], absent: [ids] }.
// where (optional): Map content id -> { change, path }, the place the caller found a content
// at. Such a content is asked for as [content, change, path], as a link asks (fileFromServer,
// "link pull"): the server looks itself whether it stands there, and judges it at that path.
// A content asked for by its bare id is judged with no folder, and then a share on a
// restricted folder is not found: "fill" and "checkout" fetched nothing for a builder who
// reads such a folder through a share.
export function fetchContents(store, link, ids, where = null) {
  const out = { fetched: 0, bytes: 0, hidden: [], absent: [], calls: 0 };
  let want = [...new Set(ids)].filter((id) => store.content.missingParts(id).length).map((id) => idToBytes(id, 'content'));
  let pieces = [];
  const hexOf = (raw) => Buffer.from(raw).toString('hex');
  const places = new Map(); // the raw id as hex -> [raw, change, path]
  if (where instanceof Map) {
    for (const raw of want) {
      const at = where.get(idFromBytes(raw, 'content'));
      if (at && isId(at.change, 'change') && typeof at.path === 'string' && at.path) places.set(hexOf(raw), [raw, idToBytes(at.change, 'change'), at.path]);
    }
  }
  const placed = (raw) => places.get(hexOf(raw)) || raw;
  // A content that is here as a list only: its pieces are what is missing.
  const piecesOf = (id) => store.content.missingParts(id).filter((part) => part.startsWith('k_')).map((part) => Buffer.from(part.slice(2), 'hex'));
  want = want.filter((raw) => {
    const id = idFromBytes(raw, 'content');
    if (!store.content.manifestOf(id)) return true;
    pieces.push([raw, piecesOf(id)]);
    return false;
  });
  for (let round = 0; want.length || pieces.length; round += 1) {
    if (round > 100000) fail('FAULT', 'fetching contents did not end');
    const got = link.ask('objects.want', { want: want.map(placed), pieces });
    out.calls += 1;
    const nextWant = [];
    const nextPieces = [];
    for (const [raw, bytes] of got.whole || []) {
      // The file store works the id out from the bytes and refuses bytes that do not fit.
      store.files.put(idFromBytes(raw, 'content'), bytes);
      out.fetched += 1;
      out.bytes += bytes.length;
    }
    for (const [raw, list] of got.lists || []) {
      const id = idFromBytes(raw, 'content');
      const m = decodeManifest(list);
      store.content.putManifest(id, m.size, m.pieces);
      const lack = piecesOf(id);
      if (lack.length) nextPieces.push([raw, lack]);
      else out.fetched += 1;
    }
    const touched = new Set();
    for (const [hash, bytes] of got.pieces || []) {
      store.files.put(chunkId(hash), bytes);
      out.bytes += bytes.length;
      touched.add(Buffer.from(hash).toString('hex'));
    }
    for (const [raw, asked] of pieces) {
      const id = idFromBytes(raw, 'content');
      const lack = piecesOf(id);
      if (!lack.length) {
        if (asked.some((h) => touched.has(Buffer.from(h).toString('hex')))) out.fetched += 1;
        continue;
      }
      const absent = (got.absent || []).some((a) => Buffer.compare(a, raw) === 0);
      if (absent) out.absent.push(id);
      else nextPieces.push([raw, lack]);
    }
    for (const raw of got.hidden || []) out.hidden.push(idFromBytes(raw, 'content'));
    for (const raw of got.absent || []) {
      const id = idFromBytes(raw, 'content');
      if (!out.absent.includes(id)) out.absent.push(id);
    }
    for (const item of got.rest || []) {
      if (item instanceof Uint8Array) nextWant.push(item);
    }
    // Nothing came and nothing more is promised: stop, do not ask for ever.
    const progress = (got.whole || []).length + (got.lists || []).length + (got.pieces || []).length;
    if (!progress && !nextWant.length) break;
    want = nextWant;
    pieces = nextPieces;
  }
  store.files.flush();
  return out;
}

// ── Contents: send ───────────────────────────────────────────────────────────

// Sends to the server the contents of `ids` that it asks for (what it lacks, and what this
// key must show that it holds), the vouches for the others, and the sealed records of masked
// secrets. paths: Map content id -> the path it stands at (for the server's own look).
// vouchFor: the contents that need a vouch (those a change names; null: all of them).
// Returns { sent, bytes, held: [{ id, path, why }] }. A held content was refused by the
// intake of the server; the change that names it will not land.
export function sendContents(store, link, ids, paths = new Map(), secrets = [], vouchFor = null) {
  const out = { sent: 0, bytes: 0, held: [] };
  const all = [...new Set(ids)].filter((id) => isId(id, 'content'));
  if (!all.length && !secrets.length) return out;
  const lackRaw = all.length ? link.ask('objects.lack', { ids: all.map((id) => idToBytes(id, 'content')) }).lack || [] : [];
  const lack = lackRaw.map((raw) => idFromBytes(raw, 'content'));
  // Proof of possession (door/intake.mjs): what the server asks for is sent (the bytes show
  // that this key holds them). The others it holds already and this key may read them by
  // their ids: the key vouches for them ("known"), so that the door of the server takes a
  // change that names them. They go with the first batch.
  const lacking = new Set(lack);
  let knownLeft = all.filter((id) => !lacking.has(id) && (!vouchFor || vouchFor.has(id))).map((id) => [idToBytes(id, 'content'), null, null]);
  let batch = [];
  let batchIds = [];
  let size = 0;
  let secretsLeft = secrets;
  const flush = () => {
    if (!batch.length && !secretsLeft.length && !knownLeft.length) return;
    const got = link.ask('objects.put', { items: batch, secrets: secretsLeft, known: knownLeft });
    secretsLeft = [];
    knownLeft = [];
    (got.ids || []).forEach((raw, i) => {
      const mine = batchIds[i];
      if (raw === null) {
        const h = (got.held || []).shift();
        out.held.push({ id: mine, path: paths.get(mine) || '', why: h ? h.why : 'held' });
      } else if (idFromBytes(raw, 'content') !== mine) {
        // The server's intake changed the bytes: it found a secret this machine did not.
        out.held.push({ id: mine, path: paths.get(mine) || '', why: 'secret' });
      } else out.sent += 1;
    });
    batch = [];
    batchIds = [];
    size = 0;
  };
  for (const id of lack) {
    // Not on this machine (a thin clone names a content it never fetched): nothing to send.
    // The door of the server says what is wrong with a change that names it.
    if (!store.content.has(id)) continue;
    const len = store.content.sizeOf(id);
    if (len === null) fail('NOT_LOCAL', `the content ${id} named by the change is not on this machine`);
    if (len >= WHOLE_LIMIT || store.content.manifestOf(id)) {
      flush();
      sendLarge(store, link, id, paths.get(id) || '', out);
      continue;
    }
    const bytes = store.content.get(id);
    if (size + bytes.length > PUT_BATCH_BYTES) flush();
    batch.push([paths.get(id) || '', bytes]);
    batchIds.push(id);
    size += bytes.length;
    out.bytes += bytes.length;
  }
  flush();
  return out;
}

// A large content goes piece by piece, then its list of pieces; the server puts it together
// and looks at the whole.
function sendLarge(store, link, id, filePath, out) {
  const m = store.content.manifestOf(id);
  if (!m) fail('FAULT', `the large content ${id} has no list of pieces on this machine`);
  let batch = [];
  let size = 0;
  const flush = () => {
    if (!batch.length) return;
    link.ask('objects.pieces', { pieces: batch });
    batch = [];
    size = 0;
  };
  for (const p of m.pieces) {
    const piece = store.files.get(chunkId(p.raw));
    if (!piece) fail('NOT_LOCAL', `a piece of ${id} is not on this machine`);
    if (size + piece.length > PUT_BATCH_BYTES) flush();
    batch.push(piece);
    size += piece.length;
    out.bytes += piece.length;
  }
  flush();
  const got = link.ask('objects.list', { content: idToBytes(id, 'content'), list: store.files.get(manifestId(id)), path: filePath });
  if (got.held) out.held.push({ id, path: filePath, why: got.held });
  else out.sent += 1;
}

// ── The forward: the door of a clone ─────────────────────────────────────────

// The content ids a signed request names: the files and the reason of a packet, and every
// id of a content anywhere in its payload (a typed reason, the words of an item, a card).
function contentsNamed(request) {
  const ids = new Set();
  const paths = new Map();
  let parts;
  try {
    parts = decode(request.body);
  } catch {
    return { ids: [], paths };
  }
  const walk = (v, depth) => {
    if (depth > 12 || v === null || typeof v !== 'object') return;
    if (v instanceof Uint8Array) {
      if (v.length === 33 && v[0] === 1) ids.add(idFromBytes(v, 'content'));
      return;
    }
    for (const inner of Array.isArray(v) ? v : Object.values(v)) walk(inner, depth + 1);
  };
  const payload = Array.isArray(parts) ? parts[3] : null;
  walk(payload, 0);
  // ofChange: the contents a change names (its reason, its files, its Git head). The door
  // of the server asks for each of them who sent it or who may read it (proof of
  // possession), so each is asked about, also one this thin clone does not hold.
  const ofChange = new Set();
  if (payload && payload.packet instanceof Uint8Array) {
    try {
      const packet = decodePacket(payload.packet);
      if (packet.reason) ofChange.add(packet.reason);
      if (packet.extra && packet.extra.g) ofChange.add(packet.extra.g);
      for (const e of packet.entries || []) {
        if (e.hash) {
          ofChange.add(e.hash);
          paths.set(e.hash, e.path);
        }
      }
      for (const id of ofChange) ids.add(id);
    } catch {
      // the server will say what is wrong with the packet
    }
  }
  return { ids: [...ids], paths, ofChange };
}

// Makes `store` (a clone) hand its door on to the server, and fill on demand.
// Returns the link.
//
// The retry. A call refused with CAS ("something changed, read the newest
// state and try again") is tried again after a fetch; one refused with OVERLOAD or BUSY
// after a short wait. Only asks and the act "propose" are tried again: an ask reads, and a
// propose is repeat-safe (the same request sent twice lands once). At most three tries in
// all, with a growing wait that sleeps (Atomics.wait on a private array), never spins.
// Every other refusal, and every refusal of any other act, is passed on at once.
export function followServer(store, remote, signerOrNull, clock, opts = {}) {
  const TRIES = 3;
  const WAITS_MS = [250, 750];
  const AGAIN = new Set(['CAS', 'OVERLOAD', 'BUSY']);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const kindOf = (request) => {
    try {
      const parts = decode(request.body);
      return Array.isArray(parts) ? parts[1] : null;
    } catch {
      return null;
    }
  };
  const again = (raw, repeatSafe, call) => {
    for (let n = 1; ; n += 1) {
      try {
        return call();
      } catch (err) {
        const code = err !== null && typeof err === 'object' ? err.code : null;
        if (!repeatSafe || n >= TRIES || !AGAIN.has(code)) throw err;
        if (code === 'CAS') {
          try {
            fetchRecords(store, raw);
          } catch {
            throw err;
          }
        }
        Atomics.wait(pause, 0, 0, WAITS_MS[n - 1] * (code === 'CAS' ? 0.2 : 1));
      }
    }
  };
  // The link with the retry: an ask is signed anew on every try (link.ask makes a new one).
  const steady = (raw) =>
    Object.freeze({
      remote: raw.remote,
      storeId: raw.storeId,
      signer: raw.signer,
      ask: (q, args) => again(raw, true, () => raw.ask(q, args)),
      send: (op, arg) => again(raw, op === 'ask' || (op === 'act' && kindOf(arg) === 'propose'), () => raw.send(op, arg)),
    });
  // The key is asked for only when the server is: a command that reads what is here needs none.
  let link = null;
  const linkNow = () => (link ||= steady(linkOf(store.id, remote, typeof signerOrNull === 'function' ? signerOrNull() : signerOrNull, clock, opts)));
  const forward = (op, arg, now) => {
    const l = linkNow();
    if (op === 'ask') return l.send('ask', arg);
    // An outside call: the signed "send" request goes to the outside door of the
    // server as it is. Nothing of the answer is kept here, and no record is fetched after it
    // (an outside key is handed no record).
    if (op === 'door') return l.send('door', arg);
    if (op === 'act') {
      const { ids, paths, ofChange } = contentsNamed(arg);
      const secrets = forward.pending.splice(0);
      // What is asked about: the contents this clone holds (as before), and every content a
      // change names, also one this thin clone does not hold: the server may hold it, and
      // then this key vouches for it (sendContents).
      const asked = ids.filter((id) => (ofChange && ofChange.has(id)) || store.content.has(id));
      const sent = sendContents(store, l, asked, paths, secrets, ofChange || new Set());
      if (sent.held.length) {
        const first = sent.held[0];
        fail(first.why === 'hidden-content' ? 'HIDDEN_CONTENT' : first.why === 'too-large' ? 'TOO_BIG' : 'SECRET', `the server did not take ${sent.held.length === 1 ? 'one content' : `${sent.held.length} contents`} of this change (${first.path || first.id}: ${first.why}). Nothing was changed on the server`, sent.held);
      }
    }
    const answer = l.send(op, op === 'act' ? { body: arg.body, sigs: arg.sigs } : arg);
    // What the server wrote is brought here at once, so that the next look shows it.
    // (A link holds no record: nothing is fetched.)
    try {
      if (!store.link) fetchRecords(store, l);
    } catch (err) {
      if (!opts.quietFetch) throw err;
    }
    void now;
    return answer;
  };
  setForward(store, forward);
  // The kind of the store: a clone reads the word it kept at its last fetch; a
  // clone that was never told (made before this was kept) and a link ask the server, once
  // per command. A server that cannot be asked leaves it unknown.
  let told;
  let asked = false;
  setServerKind(store, () => {
    if (!store.link) {
      const kept = keptKind(store);
      if (kept !== undefined) return kept;
    }
    if (!asked) {
      asked = true;
      try {
        const said = linkNow().ask('sync.kind', {}).kind;
        told = said === null || typeof said === 'string' ? said : undefined;
        keepKind(store, told);
      } catch {
        told = undefined;
      }
    }
    return told;
  });
  if (store.link) {
    return { get link() {
      return linkNow();
    } };
  }
  // What is on the hidden list this clone holds is not here to be shown (see above).
  wipeKeptHidden(store);
  setFetcher(store, (ids, where) => {
    const got = fetchContents(store, linkNow(), ids, where);
    return got;
  });
  return { get link() {
    return linkNow();
  } };
}

// ── A link: the way to a server for a key that makes no clone ───────
//
// A clone holds the records of the whole store, and the records name every path of every
// change, so a clone needs the right to read the whole store (door/remote.mjs, wholeStore).
// A builder with a right to one folder, or with a share only, and an outside asker (a CI
// machine) make a LINK instead: a small folder that holds the id of the store, the address
// of the server and the pinned certificate (link.json), and no record and no content.
//
// A command run with --store LINK-FOLDER gets a store object that can only forward
// (openLink): every ask and every act goes to the server through the same forward as on a
// clone (followServer above), and the texts a command sends with an act are held in memory
// until they are sent. Whatever needs the records of the store refuses with LINK_SAYS.
export const LINK_FILE = 'link.json';
export const LINK_SAYS = 'this folder is a link to a server: it holds no copy of the store; this command needs a clone, and a clone needs the right to read the whole store';

// The link a folder holds: { store, url, pin, name } | null (a folder that is a store, or
// holds no link).
export function linkOfFolder(dir) {
  const file = path.join(dir, LINK_FILE);
  if (!fs.existsSync(file) || fs.existsSync(path.join(dir, 'store.json'))) return null;
  let l;
  try {
    l = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('DAMAGED', `${file} is not readable; make the link again with "orchard server link"`);
  }
  if (!l || typeof l.url !== 'string' || !isId(l.store, 'record')) fail('DAMAGED', `${file} names no server and no store; make the link again with "orchard server link"`);
  return { store: l.store, url: l.url, pin: typeof l.pin === 'string' ? l.pin : null, name: typeof l.name === 'string' ? l.name : 'origin' };
}

// Makes the link folder. Only "hello" is asked (which stores the server serves): no key is
// needed, and nothing of the store comes back. Returns { folder, store, server }.
export function makeLink(dir, remote, opts = {}) {
  checkUrl(remote.url);
  const hi = hello(remote, opts);
  const served = Array.isArray(hi.stores) ? hi.stores : [];
  let storeId = opts.storeId || null;
  if (!storeId) {
    if (served.length !== 1) fail('USAGE', served.length ? `the server serves ${served.length} stores; say which one: --id STORE-ID (${served.join(', ')})` : 'the server serves no store');
    [storeId] = served;
  } else if (!served.includes(storeId)) fail('UNKNOWN', 'the server serves no store with that id');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, LINK_FILE), `${JSON.stringify({ store: storeId, name: remote.name || 'origin', url: remote.url, pin: remote.pin || null }, null, 2)}\n`, { flag: 'wx' });
  return { folder: dir, store: storeId, server: remote.url };
}

// The store object of a link: its id, and nothing of the store. Follow it with
// followServer(store, link, signer, clock).
export function openLink(dir, l) {
  const held = new Map(); // content id -> the bytes of a text this command is about to send
  const no = () => fail('NOT_LOCAL', LINK_SAYS);
  // Every method of a part that reads or writes records refuses with the one sentence.
  const guard = new Proxy(Object.freeze({}), { get: (target, name) => (typeof name === 'symbol' || name === 'then' || name === 'toJSON' ? undefined : no) });
  const content = Object.freeze({
    putBytes(bytes) {
      const id = idOf('content', bytes);
      held.set(id, Buffer.from(bytes));
      return id;
    },
    has: (id) => held.has(id),
    sizeOf: (id) => (held.has(id) ? held.get(id).length : null),
    get: (id) => held.get(id) || null,
    manifestOf: () => null,
    missingParts: (id) => (held.has(id) ? [] : [id]),
  });
  return Object.freeze({ id: l.store, dir, link: true, replica: true, readOnly: false, damaged: null, genesis: Object.freeze({ name: l.name, cls: null }), records: guard, derived: guard, trees: guard, files: guard, content, change: no, rootOf: no, fill: no, flush() {}, close() {} });
}

// One file through a link (or a clone): the server says which content stands at the path
// for a reader of that path (the ask objects.at), and hands its bytes through the object
// side, named with its change and its path (objects.want judges it at that path).
// Returns { at, change, content, mode, state, bytes } (bytes null for hidden content).
export function fileFromServer(link, filePath, at) {
  const f = link.ask('objects.at', { path: filePath, at });
  if (f.state !== 'ok') return { ...f, content: idFromBytes(f.content, 'content'), bytes: null };
  const got = link.ask('objects.want', { want: [[f.content, idToBytes(f.change, 'change'), filePath]], pieces: [] });
  const whole = (got.whole || [])[0];
  if (!whole) fail('NOT_LOCAL', (got.lists || []).length ? `"${filePath}" is a large file that travels in pieces, and the pieces of a content are handed out only to a key that may read it by its id. This file needs a clone` : `the server did not hand out the bytes of "${filePath}"`);
  const bytes = Buffer.from(whole[1]);
  const id = idFromBytes(f.content, 'content');
  if (idOf('content', bytes) !== id) fail('DAMAGED', `the bytes the server sent for "${filePath}" do not hash to their id`);
  return { ...f, content: id, bytes };
}

// ── Making a clone ───────────────────────────────────────────────────────────

// Makes a clone of the store `storeId` (or of the only store the server serves) in `dir`.
// Returns the open store (follow it with followServer).
export function cloneStore(dir, remote, signer, clock, opts = {}) {
  checkUrl(remote.url);
  const hi = hello(remote, opts);
  const served = Array.isArray(hi.stores) ? hi.stores : [];
  let storeId = opts.storeId || null;
  if (!storeId) {
    if (served.length !== 1) fail('USAGE', served.length ? `the server serves ${served.length} stores; say which one: --id STORE-ID (${served.join(', ')})` : 'the server serves no store');
    [storeId] = served;
  } else if (!served.includes(storeId)) fail('UNKNOWN', 'the server serves no store with that id');
  const link = linkOf(storeId, remote, signer, clock, opts);
  // The first record comes with the heads; its hash must be the id that was asked for.
  const heads = link.ask('sync.heads', {});
  const store = initReplica(dir, { id: storeId, genesis: heads.genesis });
  try {
    writeRemote(dir, remote);
    fetchRecords(store, link);
  } catch (err) {
    store.close();
    throw err;
  }
  return store;
}

// ── Contents: fetch again ─────────────────────────────────────

// A bad copy on this machine: the contents of `ids` whose bytes here fail
// their check are set aside (door/repair.mjs: the pack files that held them, copied whole,
// in <store>/damaged) and taken out, then fetched again from the server. Only asks go to the
// server ("objects.want"): nothing is ever written there, and fetchContents puts only bytes
// that hash right. Hidden content is not fetched (the server does not send it).
// Returns { ids: taken out and fetched again, stuck: [{ id, why }], folder, fetched, bytes,
// hidden, absent }.
export function refetch(store, link, ids, now = Date.now()) {
  const out = setAsideBad(store, ids, now);
  const got = out.ids.length ? fetchContents(store, link, out.ids) : { fetched: 0, bytes: 0, hidden: [], absent: [] };
  return { ids: out.ids, stuck: out.stuck, folder: out.folder, fetched: got.fetched, bytes: got.bytes, hidden: got.hidden, absent: got.absent };
}

import { setAsideBad } from '../door/repair.mjs';
