// What a server answers to a clone: the control side hands out the
// rows of the records, the object side hands out and takes in contents.
//
// Every answer here is an ask (asks.mjs): signed by a registered key, taken once, read
// through the one read check, written into the access log. Knowing a hash is never enough:
// a content is handed out only to a key that may read the store it is in (and, when
// folders have their own rules, the folder it stands in), and never when it is hidden.
//
//   sync.heads     {}                          -> { genesis, logs: { name: [seq, chain] }, admin, kind }
//   sync.kind      {}                          -> { kind }   the kind of the store (for a link)
//   sync.rows      { log, after, limit }       -> { rows: [[seq, key, body, chain], …], head: [seq, chain] }
//   sync.maps      {}                          -> { maps: { name: [[key, value], …] } }
//   objects.want   { want: [[content, change|null, path|null], …], pieces: [[content, [piece hash, …]], …] }
//                                              -> { whole, lists, pieces, hidden, absent, rest }
//         ONE batched "what am I missing": the clone names every content it lacks, and the
//         server sends exactly those. A content that is cut into pieces comes as its list;
//         the clone then names the pieces it lacks (in the next batch).
//   objects.at     { path, at }                -> the content at one path of a line head (a link)
//   objects.paths  { at }                      -> the files of a line head this key may read
//   objects.lack   { ids: [content, …] }        -> { lack: [content, …] }   what must be sent: what
//         the server does not hold, and what it holds but this key neither sent nor may read
//         by its id (proof of possession, door/intake.mjs)
//   objects.may    { ids: [content, …] }        -> { may: [content, …] }    what of it the asker
//         may read by its id right now (the judgment of objects.want; nothing is sent)
//   objects.put    { items: [[path, bytes], …], secrets: […], known: [[content, change|null, path|null], …] }
//                                              -> { ids: [content | null, …], held: […] }
//         contents on their way in, before the change that names them: looked at by the
//         intake of the server like every content (scanned, masked, refused when hidden),
//         and remembered as staged by this key. known: contents the server holds already,
//         which the key vouches for instead of sending them.
//   By its id alone the object side hands out only FILE contents (truth/used.mjs): never the
//   words of an item, a person card or another content that only a ledger record names.
//   objects.pieces { pieces: [bytes, …] }      -> { stored }            pieces of a large content
//   objects.list   { content, list, path }     -> { id } | { held }     its list of pieces; the
//         whole is then scanned on the server, and taken out again when it may not stay.

import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { chunkId, decodeManifest, manifestId } from '../storage/content.mjs';
import { memberOf } from '../truth/company.mjs';
import { grayOf } from '../truth/gray.mjs';
import { removerOf } from '../truth/record-writer.mjs';
import { isPartKey } from '../truth/parts.mjs';
import { readRef } from '../truth/refs.mjs';
import { ADMIN_LOGS, PART_LOGS, READER_LOGS, REPLICA_MAPS } from '../truth/replica.mjs';
import { ownKind } from '../truth/stores.mjs';
import { isFileContent } from '../truth/used.mjs';
import { defineAsk } from './asks.mjs';
import { keepStaged, knownTo, markScanned, noteStaged, scanOptions, scanStored, stageBytes, storedHoldsHidden, storedOfficeSecret, takeSecrets, usedUp, vouch, wasScanned } from './intake.mjs';
import { MAX_TEXT } from './acts.mjs';
import { checkSender, checkWrite } from './reading.mjs';

// THE TEXTS OF AN ACT. Sending the bytes of a typed text (the words of an item, a
// reason, a notice) is not a write of files: every live registered key that may send acts
// to this store may stage the texts of its own acts, also a key that holds no write right.
// The bound for such a key: a content with no path, at most the size of a typed text
// (MAX_TEXT of door/acts.mjs), at most TEXTS_PER_CALL of them in one call (and so many ids,
// vouches and sealed secrets). They are remembered as staged by that key, as every content;
// the door of the act itself still judges the act. A content WITH a path is a file of a
// change and is judged as before (checkWrite of its path). The limits of the server on calls
// per key bound how often it may ask.
const TEXTS_PER_CALL = 32;
// true: the key holds a write right in this store; false: it may send only texts of acts.
// A key that is revoked, or whose builder is switched off, is refused here.
function writesFiles(ctx) {
  checkSender(ctx.store, ctx.who);
  try {
    checkWrite(ctx.store, ctx.who, '', ctx.now);
    return true;
  } catch (err) {
    if (err === null || typeof err !== 'object' || err.code !== 'NOT_ALLOWED') throw err;
    return false;
  }
}
const textsOnly = (n) => {
  if (n > TEXTS_PER_CALL) fail('NOT_ALLOWED', `this key holds no write right in this store: it may send the texts of its own acts only, at most ${TEXTS_PER_CALL} in one call`);
};

const MAX_ROWS = 5000;
const MAX_BATCH_BYTES = 16 * 1024 * 1024; // what one answer carries of rows or contents
const MAX_WANT = 50000; // ids in one batch

const isAdminSide = (who) => who.kind === 'person' && (who.roles.includes('owner') || who.roles.includes('admin') || who.roles.includes('auditor'));
const storePoint = (store) => ({ kind: 'store', id: store.id });

// A registered part (a cache: a machine key in the register of parts) is also
// handed the logs of the ledger that its own read check needs (PART_LOGS). It gets them by
// the same read check as everything else: only with a right on the whole store (wholeStore).
function logsFor(ctx) {
  if (isAdminSide(ctx.who)) return [...READER_LOGS, ...ADMIN_LOGS];
  if (ctx.who.kind === 'machine' && isPartKey(ctx.store, ctx.who.id)) return [...READER_LOGS, ...PART_LOGS];
  return [...READER_LOGS];
}

// The records of a store name every path of every change. So they are handed only to a
// key that may read the WHOLE store: a key with a right to one folder would learn the names
// of the other folders from them. Such a key makes no clone; it reads through the server.
// (The admin side, the owner, an admin and the auditor, reaches the records by its role.)
// "The whole store" is asked of the one read check as a content with no folder.
function wholeStore(ctx) {
  ctx.read(storePoint(ctx.store));
  if (isAdminSide(ctx.who)) return;
  if (!ctx.may({ kind: 'content', id: ctx.store.id })) {
    ctx.refuse({ kind: 'content', id: ctx.store.id });
    fail('NOT_ALLOWED', `the key "${ctx.who.name}" may read a part of this store, not the whole; a clone holds the records of the whole store. Read your folders through the server instead`);
  }
}

// MAY THIS KEY READ THIS CONTENT BY ITS ID NOW? The one judgment of the object side, asked
// by objects.want, objects.may and objects.lack alike. folder: the path it stands at, when
// the asker named a change and a path and the server found it there; undefined: by the bare id.
//   - Only a FILE content is handed out here at all (truth/used.mjs): a content that some
//     change names as a file version or as its reason. The words of an item, a person card, a
//     workspace entry, the typed reason of a record: only records of the ledger name these,
//     and they are read only through the ask of their own area. (Otherwise a
//     key with a read right on the whole store would get them by their bare ids.)
//   - Then the one read check decides (ctx.may), with the folder or without.
// Returns 'no' (not for this key: answered as "not there", and the refusal is written down),
// 'hidden', or 'yes'. Nothing is read by asking: the caller reads (ctx.read) what it hands out.
function mayById(ctx, id, folder) {
  if (!isFileContent(ctx.store, id) || !ctx.may({ kind: 'content', id, folder })) {
    ctx.refuse({ kind: 'content', id, folder });
    return 'no';
  }
  return grayOf(ctx.store, id) ? 'hidden' : 'yes';
}

// ── The control side: rows ───────────────────────────────────────────────────

defineAsk('sync.heads', {
  run(ctx) {
    wholeStore(ctx);
    const logs = {};
    for (const log of logsFor(ctx)) {
      const head = ctx.store.records.head(log);
      logs[log] = [head.seq, Buffer.from(head.chain)];
    }
    return { genesis: Buffer.from(ctx.store.records.at('genesis', 1).body), logs, admin: isAdminSide(ctx.who), time: ctx.now, kind: kindOfStore(ctx.store) };
  },
});

// THE KIND OF THE STORE, told to a clone with every fetch (sync.heads, above) and to a link
// when it asks: the store's own mark of the kind (truth/stores.mjs, ownKind), or,
// for a store added before the own mark was written, what the list of its home store says
// when that store is open beside it. A clone holds no ledger log and cannot read the mark
// itself; it keeps this word (server/clone.mjs) so that a Playbook store is known as one.
// The word names no path and no person; it is told to a key that may read in this store.
//   sync.kind  {}  -> { kind: a kind word | null }
function kindOfStore(store) {
  const own = ownKind(store);
  if (own) return own.kind;
  const row = memberOf(store);
  return row && typeof row.kind === 'string' ? row.kind : null;
}

defineAsk('sync.kind', {
  run(ctx) {
    ctx.read(storePoint(ctx.store));
    return { kind: kindOfStore(ctx.store) };
  },
});

defineAsk('sync.rows', {
  run(ctx, args) {
    const { log } = args;
    if (typeof log !== 'string' || !logsFor(ctx).includes(log)) {
      ctx.refuse({ kind: 'log', id: typeof log === 'string' && log ? log : '-' });
      fail('NOT_ALLOWED', 'this log is not handed to this key');
    }
    wholeStore(ctx);
    ctx.read({ kind: 'log', id: log });
    const after = Number.isSafeInteger(args.after) && args.after >= 0 ? args.after : 0;
    const limit = Math.min(Number.isSafeInteger(args.limit) && args.limit > 0 ? args.limit : MAX_ROWS, MAX_ROWS);
    const rows = [];
    let bytes = 0;
    for (const row of ctx.store.records.range(log, after, limit)) {
      bytes += row.body.length + row.key.length + 48;
      if (rows.length && bytes > MAX_BATCH_BYTES) break;
      rows.push([row.seq, row.key, Buffer.from(row.body), Buffer.from(row.chain)]);
    }
    const head = ctx.store.records.head(log);
    return { rows, head: [head.seq, Buffer.from(head.chain)] };
  },
});

defineAsk('sync.maps', {
  run(ctx) {
    wholeStore(ctx);
    const maps = {};
    for (const map of REPLICA_MAPS) maps[map] = ctx.store.records.keys(map, '', 1000000).map((r) => [r.key, Buffer.from(r.value)]);
    return { maps };
  },
});

// ── The object side: contents going out ──────────────────────────────────────

function contentIdIn(bytes) {
  try {
    return idFromBytes(bytes, 'content');
  } catch {
    fail('BAD_ID', 'a content is named by its id');
  }
}

defineAsk('objects.want', {
  run(ctx, args) {
    const { store } = ctx;
    const want = Array.isArray(args.want) ? args.want : [];
    const pieces = Array.isArray(args.pieces) ? args.pieces : [];
    if (want.length + pieces.length > MAX_WANT) fail('TOO_BIG', `one batch names at most ${MAX_WANT} contents; ask in several batches`);
    const out = { whole: [], lists: [], pieces: [], hidden: [], absent: [], rest: [] };
    let bytes = 0;
    const full = () => bytes > MAX_BATCH_BYTES;
    // The store as a whole is one read; each content is its own point, checked one by one.
    ctx.read(storePoint(store));
    // The index of the file contents is brought up to the newest change (truth/used.mjs).
    usedUp(store);
    for (const item of want) {
      const raw = Array.isArray(item) ? item[0] : item;
      const id = contentIdIn(raw);
      if (full()) {
        out.rest.push(Buffer.from(raw));
        continue;
      }
      // Where it stands, when the clone says so: the server looks itself whether that is true.
      let folder;
      if (Array.isArray(item) && item[1] && typeof item[2] === 'string') {
        const change = idFromBytes(item[1], 'change');
        const at = store.change(change) ? store.trees.get(store.rootOf(change), item[2]) : null;
        if (!at || at.hash !== id) {
          // It does not stand where the asker says: turned away, and written down.
          ctx.refuse({ kind: 'content', id, folder: item[2] });
          out.absent.push(Buffer.from(raw));
          continue;
        }
        folder = item[2];
      }
      // First: may this key read it at all? What is not for this key is told as "not
      // there", so that nothing is learned from the answer, also not that it is hidden.
      // (mayById writes the refusal row.)
      const verdict = mayById(ctx, id, folder);
      if (verdict === 'no') {
        out.absent.push(Buffer.from(raw));
        continue;
      }
      if (verdict === 'hidden') {
        out.hidden.push(Buffer.from(raw));
        continue;
      }
      const whole = store.files.get(id);
      if (whole) {
        ctx.read({ kind: 'content', id, folder });
        out.whole.push([Buffer.from(raw), whole]);
        bytes += whole.length;
        continue;
      }
      const list = store.files.get(manifestId(id));
      if (list) {
        ctx.read({ kind: 'content', id, folder });
        out.lists.push([Buffer.from(raw), list]);
        bytes += list.length;
        continue;
      }
      out.absent.push(Buffer.from(raw));
    }
    for (const item of pieces) {
      if (!Array.isArray(item) || !Array.isArray(item[1])) fail('USAGE', 'pieces are asked as [content, [piece, …]]');
      const id = contentIdIn(item[0]);
      if (mayById(ctx, id, undefined) !== 'yes') {
        out.absent.push(Buffer.from(item[0]));
        continue;
      }
      const m = store.content.manifestOf(id);
      if (!m) {
        out.absent.push(Buffer.from(item[0]));
        continue;
      }
      // A piece is handed out only as a piece of a content the key may read.
      const own = new Set(m.pieces.map((p) => Buffer.from(p.raw).toString('hex')));
      ctx.read({ kind: 'content', id });
      const left = [];
      for (const hash of item[1]) {
        if (!(hash instanceof Uint8Array) || hash.length !== 32 || !own.has(Buffer.from(hash).toString('hex'))) fail('NOT_ALLOWED', 'a piece is asked for that is not a piece of that content');
        if (full()) {
          left.push(Buffer.from(hash));
          continue;
        }
        const piece = store.files.get(chunkId(hash));
        if (!piece) fail('DAMAGED', `a piece of ${id} is missing on the server`);
        out.pieces.push([Buffer.from(hash), piece]);
        bytes += piece.length;
      }
      if (left.length) out.rest.push([Buffer.from(item[0]), left]);
    }
    return out;
  },
});

// "Which content stands at this path, at the head of this line?", for a key that
// reads through the server and holds no records: a link (server/clone.mjs). The path is
// judged by the one read check; a path that is not there, a line that is not there and a
// path the key may not read get THE SAME answer, as for a file that is not there (the
// refusal is written down). The bytes are then asked of objects.want with
// [content, change, path], which judges the content at that path once more.
//   objects.at  { path, at: a line name (default main) }
//       -> { at, change, content, mode, state: 'ok' | 'hidden' | 'purged' }
defineAsk('objects.at', {
  run(ctx, args) {
    const { store } = ctx;
    if (typeof args.path !== 'string' || !args.path || Buffer.byteLength(args.path) > 4096) fail('USAGE', 'name the path of the file in the project (with "/")');
    const at = args.at === undefined || args.at === null ? 'main' : args.at;
    if (typeof at !== 'string' || !at || at.length > 200) fail('USAGE', 'name the line the file is read at');
    const absent = () => fail('UNKNOWN', `there is no file "${args.path.slice(0, 200)}" at ${at.slice(0, 100)}`);
    ctx.read(storePoint(store));
    let ref = null;
    try {
      ref = readRef(store, at);
    } catch {
      ref = null; // a word that is no line name: as a line that is not there
    }
    const change = ref && ref.target ? ref.target : null;
    const e = change ? store.trees.get(store.rootOf(change), args.path) : null;
    const point = { kind: 'content', id: e && e.hash ? e.hash : store.id, folder: args.path };
    if (!e || !e.hash || !ctx.may(point)) {
      // (A file that stands there and is not for this key: the refusal is written down.)
      if (e && e.hash) ctx.refuse({ kind: 'file', id: args.path });
      absent();
    }
    ctx.read(point);
    const gray = grayOf(store, e.hash);
    return { at, change, content: idToBytes(e.hash, 'content'), mode: e.mode, state: gray ? gray.state : 'ok' };
  },
});

// "Which files may I read at the head of this line?" ("link pull"), for a key that
// reads through the server. EVERY path is passed through the one read check, one by one; a
// path the key may not read is not in the answer and is not counted, and nothing says that
// there are others. Each path that is handed out is a read and a row of the access log. A
// line that is not there and a line with no file for this key get THE SAME answer (no
// change, no file). The bytes are then asked of objects.want with [content, change, path].
//   objects.paths  { at: a line name (default main) }
//       -> { at, change | null, files: [[path, content, mode, state: 'ok' | 'hidden' | 'purged'], …] }
defineAsk('objects.paths', {
  run(ctx, args) {
    const { store } = ctx;
    const at = args.at === undefined || args.at === null ? 'main' : args.at;
    if (typeof at !== 'string' || !at || at.length > 200) fail('USAGE', 'name the line the files are read at');
    ctx.read(storePoint(store));
    let ref = null;
    try {
      ref = readRef(store, at);
    } catch {
      ref = null; // a word that is no line name: as a line that is not there
    }
    const change = ref && ref.target ? ref.target : null;
    const files = [];
    for (const e of change ? store.trees.list(store.rootOf(change)) : []) {
      if (!e.hash) continue;
      const point = { kind: 'content', id: e.hash, folder: e.path };
      if (!ctx.may(point)) continue;
      if (files.length >= MAX_WANT) fail('TOO_BIG', `this line holds more than ${MAX_WANT} files for your key; a folder this large needs a clone`);
      ctx.read(point);
      const gray = grayOf(store, e.hash);
      files.push([e.path, idToBytes(e.hash, 'content'), e.mode || 'file', gray ? gray.state : 'ok']);
    }
    return { at, change: files.length ? change : null, files };
  },
});

// ── The object side: contents coming in ──────────────────────────────────────

defineAsk('objects.lack', {
  run(ctx, args) {
    const ids = Array.isArray(args.ids) ? args.ids : [];
    if (ids.length > MAX_WANT) fail('TOO_BIG', `one batch names at most ${MAX_WANT} contents`);
    if (!writesFiles(ctx)) textsOnly(ids.length);
    ctx.read(storePoint(ctx.store));
    usedUp(ctx.store);
    // A content the server holds but has not looked at since the last hide counts as
    // lacking: it is sent again and looked at again.
    // PROOF OF POSSESSION (door/intake.mjs): a content the server holds that this key has
    // not sent itself and may not read by its id (or that is hidden) counts as lacking too.
    // So its bytes must be sent, which proves that the asker holds them; and the answer
    // tells nothing about what the server holds.
    return { lack: ids.filter((raw) => {
      const id = contentIdIn(raw);
      if (!ctx.store.content.has(id) || !wasScanned(ctx.store, id)) return true;
      if (grayOf(ctx.store, id)) return true;
      if (knownTo(ctx.store, ctx.who, id)) return false;
      return !(isFileContent(ctx.store, id) && ctx.may({ kind: 'content', id }));
    }).map((raw) => Buffer.from(raw)) };
  },
});

// "Which of these may I read by their ids right now?" The same judgment as objects.want,
// one by one, each a row of the access log; nothing is sent. A seed asks it before it
// copies a content to a new machine (server/seed.mjs): a seed is a store of bytes on a
// stick, it decides nothing.
//   objects.may  { ids: [content, …] }  -> { may: [content, …] }
defineAsk('objects.may', {
  run(ctx, args) {
    const ids = Array.isArray(args.ids) ? args.ids : [];
    if (ids.length > MAX_WANT) fail('TOO_BIG', `one batch names at most ${MAX_WANT} contents; ask in several batches`);
    ctx.read(storePoint(ctx.store));
    usedUp(ctx.store);
    const may = [];
    for (const raw of ids) {
      const id = contentIdIn(raw);
      if (mayById(ctx, id, undefined) !== 'yes') continue;
      if (!ctx.store.content.has(id)) continue;
      // The copy on the stick is opened to this key: that is a read, and it is logged.
      ctx.read({ kind: 'content', id });
      may.push(Buffer.from(raw));
    }
    return { may };
  },
});

defineAsk('objects.put', {
  run(ctx, args) {
    const { store, who, now } = ctx;
    const items = Array.isArray(args.items) ? args.items : [];
    // A key with no write right sends only the texts of its acts (see TEXTS_PER_CALL above).
    const texts = !writesFiles(ctx);
    if (texts) {
      textsOnly(items.length);
      textsOnly(Array.isArray(args.secrets) ? args.secrets.length : 0);
      textsOnly(Array.isArray(args.known) ? args.known.length : 0);
    }
    const ids = [];
    const held = [];
    for (const item of items) {
      if (!Array.isArray(item) || typeof item[0] !== 'string' || !(item[1] instanceof Uint8Array)) fail('USAGE', 'a content is sent as [path, bytes]');
      if (item[0]) checkWrite(store, who, item[0], now);
      else if (texts && item[1].length > MAX_TEXT) fail('NOT_ALLOWED', `this key holds no write right in this store: it may send the texts of its own acts only, each at most ${MAX_TEXT} bytes`);
      const out = stageBytes(store, item[1], { path: item[0] || undefined, now, who: who.id });
      if (out.held) {
        ids.push(null);
        held.push({ path: item[0], why: out.held });
      } else ids.push(idToBytes(out.id, 'content'));
    }
    store.files.flush();
    const secrets = takeSecrets(store, Array.isArray(args.secrets) ? args.secrets : [], who.id, now);
    // The contents of the change that the server holds already and that were not sent: the
    // key vouches for each ([content, change | null, path | null]); the door checks that it
    // stands there and that the key may read it now, or (no place named) that the key may
    // read it by its id. Nothing is told about the outcome: a change that names a content
    // that was neither sent nor vouched is refused when it is offered.
    const known = Array.isArray(args.known) ? args.known : [];
    if (known.length > MAX_WANT) fail('TOO_BIG', `one batch names at most ${MAX_WANT} contents`);
    if (known.length) {
      usedUp(store);
      const items = [];
      for (const item of known) {
        if (!Array.isArray(item)) fail('USAGE', 'a known content is named as [content, change or null, path or null]');
        const id = contentIdIn(item[0]);
        let change = null;
        if (item[1] instanceof Uint8Array) {
          try {
            change = idFromBytes(item[1], 'change');
          } catch {
            fail('BAD_ID', 'a known content names its change by its id');
          }
        }
        items.push([id, change, change && typeof item[2] === 'string' ? item[2] : null]);
      }
      vouch(store, who, items, now);
    }
    // What this key staged is written down, so that the door knows it when the change comes.
    keepStaged(store);
    return { ids, held, secrets };
  },
});

defineAsk('objects.pieces', {
  run(ctx, args) {
    const { store, who, now } = ctx;
    checkWrite(store, who, '', now);
    const pieces = Array.isArray(args.pieces) ? args.pieces : [];
    let stored = 0;
    for (const piece of pieces) {
      if (!(piece instanceof Uint8Array) || !piece.length) fail('USAGE', 'a piece is sent as its bytes');
      // The file store works the id of a piece out from its bytes and refuses any other.
      store.content.putPiece(piece, []);
      stored += 1;
    }
    store.files.flush();
    return { stored };
  },
});

defineAsk('objects.list', {
  run(ctx, args) {
    const { store, who, now } = ctx;
    const id = contentIdIn(args.content);
    const path = typeof args.path === 'string' ? args.path : '';
    checkWrite(store, who, path, now);
    if (!(args.list instanceof Uint8Array)) fail('USAGE', 'the list of pieces is sent as its bytes');
    if (grayOf(store, id)) return { held: 'hidden-content' };
    const m = decodeManifest(args.list);
    if (m.size > ctx.rules['limits.file_bytes']) return { held: 'too-large' };
    const lacking = store.files.missing(m.pieces.map((p) => chunkId(p.raw)));
    if (lacking.length) fail('NOT_LOCAL', `${lacking.length} pieces of this content were not sent yet; send them first`);
    store.content.putManifest(id, m.size, m.pieces);
    store.files.flush();
    // The whole is read once: its pieces must hash to its id, and it is looked at like
    // every content. What may not stay is taken out again.
    let why = null;
    try {
      store.content.read(id, () => {});
      if (scanStored(store, id, scanOptions(store)).length) why = 'secret-in-large-file';
      else {
        // A secret inside an office file or inside the text of a media file: its reason.
        const inside = storedOfficeSecret(store, id, path);
        if (inside) why = inside;
        else if (storedHoldsHidden(store, id, path || undefined)) why = 'hidden-content';
      }
    } catch {
      why = 'damaged';
    }
    if (why) {
      removerOf(store).remove(id);
      return { held: why };
    }
    markScanned(store, id, m.size);
    // The key sent the list of its pieces (and every piece the server lacked): staged by it.
    noteStaged(store, who, id);
    keepStaged(store);
    return { id: idToBytes(id, 'content') };
  },
});
