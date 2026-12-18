// A seed: a ready starter for a new machine.
//
// A seed is ONE FOLDER: a clone of the store made with the seed's own key (a registered
// machine key that is a seed in the register of parts), holding
//   - the records a reader gets (the reader logs and maps; nothing of the admin side, none of
//     the ledger logs, no access log),
//   - the live contents of one line (the files of its head and the reason of that change),
//     never a hidden one: the signed hidden list of the server was applied when it was made,
//   - the file seed.json, signed by the seed's key:
//       { format: 1, kind: 'orchard-seed', store, part, key, line, head, made, list,
//         contents: [content ids], hiddenList: hex, sig: hex }
//     signed bytes = encode(['seed', 1, store id, part id, line, head change id | null, made,
//                            list number, [content id, …]])
//
// seed make (makeSeed): the part is registered first (the act seed-make, by the owner or an
// admin; a store that is not of class code only by the owner). Then the seed's key fetches
// as any reader: it needs a read right on the whole store, given with "orchard access set".
// The seed reports what it holds (part-report). It is built in a folder of its own name and
// renamed at the end.
//
// seed use (useSeed): a new machine starts its clone from the seed instead of fetching
// everything. The seed "checks the asker": nothing of it is opened to the user until the
// server confirmed, with the user's own key, that
//   - the key may read the whole store: the records of the new clone are fetched from the
//     SERVER, as for any clone. No row of the seed is taken over;
//   - each content may be read by THIS key NOW (the ask objects.may: the same judgment as
//     objects.want, each one a row of the server's access log). Only those contents are
//     copied from the seed, each checked against its hash. A seed is a store of bytes on a
//     stick; it decides nothing. (Otherwise a folder that was marked
//     restricted after the seed was made would come out of the seed all the same.)
//   - the seed is still registered (parts.check): a seed that was taken out serves nothing;
//   - the hidden list is fresh: a fresh signed list is fetched, and nothing on it is taken
//     from the seed. (The list inside the seed is as old as the seed; it is not used to
//     serve, only its number: the server's list must not be older.)
// Until then the clone is built in a folder of its own name, and renamed at the end.
// An outside key gets nothing from a seed: the server answers it no ask (table.mjs).

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encode } from '../base/enc.mjs';
import { OrchardError, fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes, isId } from '../base/hash.mjs';
import { heldBytes, wipeListed } from '../door/parts.mjs';
import { makeRequest } from '../door/request.mjs';
import { chunkId, decodeManifest, manifestId } from '../storage/content.mjs';
import { decodeSigned, encodeSigned, maxAgeMs, readHiddenList } from '../truth/hidden-list.mjs';
import { verifySignature } from '../truth/keys.mjs';
import { readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { initReplica, openStore } from '../truth/store.mjs';
import { cloneStore, fetchContents, fetchRecords, linkOf, remoteOf, writeRemote } from './clone.mjs';

export const SEED_FILE = 'seed.json';
export const SEED_FORMAT = 1;
const MAY_BATCH = 20000; // content ids in one ask "objects.may"

const signedBytes = (m) => encode(['seed', SEED_FORMAT, idToBytes(m.store, 'record'), idToBytes(m.part, 'record'), m.line, m.head ? idToBytes(m.head, 'change') : null, m.made, m.list, m.contents.map((id) => idToBytes(id, 'content'))]);

function freshFolder(dir, what) {
  if (fs.existsSync(dir) && (!fs.statSync(dir).isDirectory() || fs.readdirSync(dir).length)) fail('EXISTS', `the folder ${dir} is not empty; ${what} goes into a new or empty folder`);
  const parent = path.dirname(dir);
  if (!fs.existsSync(parent)) fail('BAD_PATH', `the folder ${parent} is not there`);
  // A folder of its own name beside it: renamed into place only when everything was checked.
  return path.join(parent, `.${path.basename(dir)}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
}

function intoPlace(tmp, dir) {
  if (fs.existsSync(dir)) fs.rmdirSync(dir); // the empty folder that was there
  fs.renameSync(tmp, dir);
}

// Asks the server about a seed: { registered, kind, key, serverKey, number, maxAgeMinutes }.
const checkPart = (link, part) => link.ask('parts.check', { part: idToBytes(part, 'record') });

// ── seed make ────────────────────────────────────────────────────────────────

// dir: the new folder. opts: { remote, signer (the seed's key), clock, part (the id of the
// record seed-make), line (default main), timeoutMs }.
// Returns { folder, store, part, line, head, contents, list, lacking }.
export function makeSeed(dir, opts) {
  const { remote, signer, clock } = opts;
  if (!signer) fail('USAGE', 'a seed is made with its own key: --seed-key NAME');
  if (!isId(opts.part, 'record')) fail('BAD_ID', 'the part of a seed is the id of its record seed-make');
  const line = opts.line || 'main';
  const callOpts = Number.isSafeInteger(opts.timeoutMs) ? { timeoutMs: opts.timeoutMs } : {};
  const tmp = freshFolder(dir, 'a seed');
  let store = null;
  try {
    store = cloneStore(tmp, remote, signer, clock, callOpts);
    const link = linkOf(store.id, remote, signer, clock, callOpts);
    const part = checkPart(link, opts.part);
    if (!part.registered || part.kind !== 'seed' || part.key !== signer.keyId) fail('NOT_ALLOWED', 'this key is not the key of that registered seed (see "orchard seed list")');
    const ref = readRef(store, line);
    if (!ref || !ref.target) fail('UNKNOWN', `there is no line "${line}" in this store`);
    const now = clock();
    const answer = link.ask('hidden.list', {});
    const list = readHiddenList(answer.list, { storeId: store.id, register: registerOf(store), serverKey: part.serverKey, now, maxAge: maxAgeMs(rulesOf(store)), after: 0 });
    if (!list.fresh) fail('STALE', `a seed holds a signed, fresh hidden list, and the server's is not: ${list.why}`);
    const hidden = new Set(list.ids);
    // The live contents of the line: the files of its head and the reason of that change.
    const want = new Set();
    for (const f of store.trees.list(store.rootOf(ref.target))) if (f.hash && !hidden.has(f.hash)) want.add(f.hash);
    const head = store.change(ref.target);
    if (head && head.reason && !hidden.has(head.reason)) want.add(head.reason);
    fetchContents(store, link, [...want]);
    wipeListed(store, list.ids);
    const contents = [...want].filter((id) => store.content.has(id)).sort();
    const manifest = { format: SEED_FORMAT, kind: 'orchard-seed', store: store.id, part: opts.part, key: signer.keyId, line, head: ref.target, made: now, list: list.number, contents };
    const sig = signer.sign(signedBytes(manifest));
    fs.writeFileSync(path.join(tmp, SEED_FILE), `${JSON.stringify({ ...manifest, hiddenList: encodeSigned(answer.list).toString('hex'), sig: Buffer.from(sig).toString('hex') }, null, 1)}\n`);
    // What the seed holds, for the plan of a hide and for "copies that still hold it".
    const report = makeRequest(signer, 'part-report', store.id, { list: list.number, count: contents.length, held: heldBytes(contents), at: clock() });
    link.send('act', { body: report.body, sigs: report.sigs });
    store.close();
    store = null;
    intoPlace(tmp, dir);
    return { folder: dir, store: manifest.store, part: opts.part, line, head: ref.target, contents: contents.length, list: list.number, lacking: want.size - contents.length };
  } catch (err) {
    if (store) store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

// ── seed use ─────────────────────────────────────────────────────────────────

// The manifest of a seed folder, with its signature checked against the key register the
// seed holds. Returns the manifest.
export function readSeed(seedDir, seedStore) {
  const file = path.join(seedDir, SEED_FILE);
  if (!fs.existsSync(file)) fail('UNKNOWN', `${seedDir} is not a seed: it has no ${SEED_FILE}`);
  let m;
  try {
    m = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('DAMAGED', `${file} is not readable`);
  }
  if (!m || m.kind !== 'orchard-seed' || !Number.isSafeInteger(m.format)) fail('DAMAGED', `${file} is not the file of a seed`);
  if (m.format > SEED_FORMAT) fail('BAD_FORMAT', `the seed has format ${m.format}; this program reads up to ${SEED_FORMAT}`);
  const good = isId(m.store, 'record') && isId(m.part, 'record') && isId(m.key, 'key') && typeof m.line === 'string' && (m.head === null || isId(m.head, 'change')) && Number.isSafeInteger(m.made) && Number.isSafeInteger(m.list) && Array.isArray(m.contents) && m.contents.every((id) => isId(id, 'content')) && typeof m.sig === 'string';
  if (!good) fail('DAMAGED', `${file} is not the file of a seed`);
  if (seedStore.id !== m.store) fail('DAMAGED', 'the seed file names another store than the records of the seed');
  const key = registerOf(seedStore).get(m.key);
  if (!key || !verifySignature(key.publicKey, signedBytes(m), Buffer.from(m.sig, 'hex'))) fail('DAMAGED', 'the signature of the seed does not verify: it was changed, or it is no seed of this store');
  return m;
}

// Copies one content from the seed. The bytes are checked against the id: the file store
// works the id of a whole content and of a piece out from its bytes and refuses bytes that
// do not fit; a content in pieces is then read once as a whole, and taken out again when
// its pieces do not hash to its id. Returns false for a content that is not (rightly) there.
function copyContent(from, to, id) {
  try {
    const whole = from.files.get(id);
    if (whole) {
      to.files.put(id, whole);
      return true;
    }
    const list = from.files.get(manifestId(id));
    if (!list) return false;
    const m = decodeManifest(list);
    for (const p of m.pieces) {
      const piece = from.files.get(chunkId(p.raw));
      if (!piece) return false;
      to.files.put(chunkId(p.raw), piece);
    }
    to.content.putManifest(id, m.size, m.pieces);
    try {
      to.content.read(id, () => {});
    } catch (err) {
      if (!(err instanceof OrchardError)) throw err;
      wipeListed(to, [id]);
      return false;
    }
    return true;
  } catch (err) {
    if (!(err instanceof OrchardError)) throw err;
    return false;
  }
}

// seedDir: the seed folder. into: the new folder of the clone. opts: { signer (the user's own
// key), clock, remote (default: the server the seed names), timeoutMs }.
// Returns { folder, store, part, line, head, contents, left, list }.
export function useSeed(seedDir, into, opts) {
  const { signer, clock } = opts;
  if (!signer) fail('USAGE', 'a seed is used with your own key (--key NAME)');
  const callOpts = Number.isSafeInteger(opts.timeoutMs) ? { timeoutMs: opts.timeoutMs } : {};
  const seed = openStore(seedDir, { readOnly: true, immutable: true });
  let fresh = null;
  let tmp = null;
  try {
    const m = readSeed(seedDir, seed);
    const remote = opts.remote || remoteOf(seedDir);
    if (!remote) fail('USAGE', 'the seed names no server; give it: --server URL');
    tmp = freshFolder(into, 'the clone');
    fresh = initReplica(tmp, { id: seed.id, genesis: Buffer.from(seed.records.at('genesis', 1).body) });
    writeRemote(tmp, remote);
    const link = linkOf(fresh.id, remote, signer, clock, callOpts);
    // 1. The records come from the SERVER, as for any clone: the fetch proves that this key
    //    may read the whole store, and no row of the seed is believed. (A seed is a store of
    //    bytes on a stick; it decides nothing.) The signature of
    //    the seed is then checked once more, against the key register the server sent.
    fetchRecords(fresh, link);
    readSeed(seedDir, fresh);
    // 2. Is the seed still registered?
    const part = checkPart(link, m.part);
    if (!part.registered || part.kind !== 'seed' || part.key !== m.key) fail('NOT_ALLOWED', 'this seed was taken out of the register (or is no registered seed): it serves nothing. Make a clone without it (orchard clone)');
    // 3. A fresh signed hidden list; nothing on it is taken from the seed.
    const now = clock();
    const answer = link.ask('hidden.list', {});
    const list = readHiddenList(answer.list, { storeId: fresh.id, register: registerOf(fresh), serverKey: part.serverKey, now, maxAge: maxAgeMs(rulesOf(fresh)), after: m.list });
    if (!list.fresh) fail('STALE', `the seed serves nothing now: ${list.why}`);
    // The list kept in the seed is read too: it must be the seed's own (a list of this store).
    readHiddenList(decodeSigned(Buffer.from(String(m.hiddenList || ''), 'hex')), { storeId: fresh.id, register: registerOf(fresh), serverKey: part.serverKey, now, maxAge: Number.MAX_SAFE_INTEGER, after: 0 });
    const hidden = new Set(list.ids);
    // 4. Which of the seed's contents may THIS key read now? The server says (objects.may:
    //    the judgment of objects.want, one by one, each a row of its access log; nothing is
    //    sent). Only those are copied from the seed, each checked against its hash. What the
    //    server does not confirm (restricted since the seed was made, not for this key,
    //    hidden) stays on the stick.
    const asked = m.contents.filter((id) => !hidden.has(id));
    const may = new Set();
    for (let i = 0; i < asked.length; i += MAY_BATCH) {
      const got = link.ask('objects.may', { ids: asked.slice(i, i + MAY_BATCH).map((id) => idToBytes(id, 'content')) });
      for (const raw of got.may || []) may.add(idFromBytes(raw, 'content'));
    }
    let copied = 0;
    let left = 0;
    for (const id of m.contents) {
      if (!may.has(id)) {
        left += 1;
        continue;
      }
      if (copyContent(seed, fresh, id)) copied += 1;
      else left += 1;
    }
    fresh.files.flush();
    fresh.close();
    fresh = null;
    intoPlace(tmp, into);
    tmp = null;
    return { folder: into, store: m.store, part: m.part, line: m.line, head: m.head, contents: copied, left, list: list.number };
  } catch (err) {
    if (fresh) fresh.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  } finally {
    seed.close();
  }
}
