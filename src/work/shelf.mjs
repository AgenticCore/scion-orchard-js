// Work put aside and brought back: a shelf.
//
//   shelf put    the changed files of the folder are saved as one change on a private side
//                line of this folder, "shelf/<person word>/<folder mark>/<n>" (a side line
//                lands by itself, through the door like every change); then the folder is
//                checked out clean: it equals its last checkout again and shows no change.
//   shelf list   the shelves of this folder (or of every folder of this builder)
//   shelf bring  the files come back byte for byte as they were: the shelf change is checked
//                out over the folder, and the folder takes its files as its own changes to
//                the version they were put aside from. Nothing lands.
//   shelf drop   the shelf line is removed with "line-remove" (door/lines.mjs): its change and
//                its moves stay; no history is erased.
//
// The folder mark is a short random word the folder keeps in .orchard/shelf.json, with what
// each shelf of the folder came from (the line it followed); a path on disk is never put in
// a change or a line name. A shelf is read by its own builder only: the read rule of
// door/lines.mjs refuses others, and these functions take only shelves of the person of the
// key that asks.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { scanOptions } from '../door/intake.mjs';
import { listRefs, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { inspectSecrets } from '../truth/secrets.mjs';
import { checkout } from './checkout.mjs';
import { inScope, isSame, loadState, saveState, stateFileOf } from './folder-state.mjs';
import { linkText, readFolder, walk } from './read.mjs';

const SHELF_FILE = 'shelf.json';
const MARK = /^[0-9a-f]{8}$/;
const WHOLE = 4 * 1024 * 1024;

function shelfFileOf(root) {
  return path.join(root, '.orchard', SHELF_FILE);
}

// What the folder keeps about its shelves: { store, mark, shelves: { n: { line, base, time } } }.
function loadShelves(root, storeId) {
  try {
    const v = JSON.parse(fs.readFileSync(shelfFileOf(root), 'utf8'));
    if (v && v.store === storeId && MARK.test(v.mark) && v.shelves && typeof v.shelves === 'object') return v;
  } catch {
    // none yet, or not readable: a new mark
  }
  return { store: storeId, mark: randomBytes(4).toString('hex'), shelves: {} };
}

function saveShelves(root, v) {
  const file = shelfFileOf(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

const personOf = (store, signer) => registerOf(store).live(signer.keyId).person;
export const shelfLine = (person, mark, n) => `shelf/${person}/${mark}/${n}`;

// The paths of the folder that differ from what it was built on: changed, new, or gone.
// (What a read would offer; ignored files do not count.)
export function folderChanges(store, folder) {
  const root = path.resolve(folder);
  const state = loadState(stateFileOf(root), store.id);
  const base = new Map();
  if (state.base) for (const f of store.trees.list(store.rootOf(state.base))) if (inScope(state.scope, f.path)) base.set(f.path, f);
  const absent = new Set(state.absent || []);
  const scan = scanOptions(store, rulesOf(store));
  const found = walk(root, true);
  const out = [];
  const seen = new Set();
  for (const item of found.items) {
    seen.add(item.rel);
    const b = base.get(item.rel);
    const c = state.files.get(item.rel);
    if (b && c && isSame(c, item.stat) && c.hash === b.hash) continue;
    let id;
    try {
      if (item.kind === 'link') id = idOf('content', linkText(item.full));
      else if (Number(item.stat.size) < WHOLE) {
        const bytes = fs.readFileSync(item.full);
        const look = inspectSecrets(bytes, scan);
        id = look.findings.length ? idOf('content', look.mask().bytes) : idOf('content', bytes);
      } else id = null;
    } catch {
      id = null;
    }
    if (b && id && id === b.hash) continue;
    if (absent.has(item.rel) && c && c.landed) continue;
    out.push(item.rel);
  }
  for (const rel of base.keys()) if (!seen.has(rel) && !absent.has(rel)) out.push(rel);
  return out.sort();
}

// Puts the changed files of the folder aside. opts: { signer, reason, now }.
// Returns { line, change, n, files, kept: [paths that stayed in the folder], checkout }.
export function shelfPut(store, folder, opts) {
  const root = path.resolve(folder);
  const { signer, now } = opts;
  const stateFile = stateFileOf(root);
  const state = loadState(stateFile, store.id);
  if (!state.known || !state.base || !store.change(state.base)) fail('USAGE', `${root} was never checked out from this store, so it has no last checkout to go back to; check it out first (orchard checkout)`);
  if (state.pending) fail('DIRTY', `a checkout of ${root} was cut short; run the checkout again first`);
  // An AI actor has no shelf (the door refuses its offer on a shelf line too: truth/offers.mjs,
  // offerRoute). Said here first, so that nothing of the folder is read or written.
  if (registerOf(store).live(signer.keyId).kind === 'actor') fail('NOT_ALLOWED', 'an AI actor has no shelf: its work is saved on its own side line (actor/<builder>/<actor>). A shelf is put aside by the builder, with their own key');
  const person = personOf(store, signer);
  const shelves = loadShelves(root, store.id);
  const prefix = `shelf/${person}/${shelves.mark}/`;
  let n = 1;
  for (const r of listRefs(store, prefix)) {
    const k = Number(r.name.slice(prefix.length));
    if (Number.isSafeInteger(k) && k >= n) n = k + 1;
  }
  for (const k of Object.keys(shelves.shelves)) if (Number(k) >= n) n = Number(k) + 1;
  const line = shelfLine(person, shelves.mark, n);
  const followed = state.line;
  const base = state.base;
  const words = typeof opts.reason === 'string' && opts.reason.trim() ? opts.reason : `Put aside the work of a folder (shelf ${n})`;
  let report;
  try {
    report = readFolder(store, root, { signer, ref: line, reason: words, now });
  } catch (err) {
    // A read that was refused on its way (a reason that is too short, a rule of the door)
    // has already noted the shelf line in the folder. The folder keeps following its own
    // line: nothing was put aside.
    const now_ = loadState(stateFile, store.id);
    if (now_.known && now_.line === line) saveState(stateFile, store.id, { ...now_, line: followed, base });
    throw err;
  }
  if (report.state === 'nothing-to-do') fail('NO_CHANGE', 'the folder holds no change; there is nothing to put aside');
  const answer = report.changes[report.changes.length - 1];
  if (!answer || answer.state !== 'landed') {
    // The folder keeps following its own line; nothing was put aside.
    const now_ = loadState(stateFile, store.id);
    saveState(stateFile, store.id, { ...now_, line: followed, base });
    fail('STALE', `the shelf did not land (${answer ? answer.state : 'nothing was offered'}); the folder is as it was`);
  }
  shelves.shelves[String(n)] = { line: followed, base, time: now };
  saveShelves(root, shelves);
  // Back to the last checkout: the folder equals it again.
  const back = checkout(store, root, { at: base });
  const after = loadState(stateFile, store.id);
  saveState(stateFile, store.id, { ...after, line: followed });
  return { line, change: answer.change, n, files: report.counts.added + report.counts.changed + report.counts.deleted, held: report.held.map((h) => h.path), kept: back.kept.map((k) => k.path), checkout: { written: back.written, removed: back.removed } };
}

// The shelves of this builder: of this folder, or (all) of every folder.
// Returns [{ n, line, change, time, from, here, removed }].
export function shelfList(store, folder, signer, opts = {}) {
  const root = path.resolve(folder);
  const person = personOf(store, signer);
  const shelves = loadShelves(root, store.id);
  const prefix = opts.all ? `shelf/${person}/` : `shelf/${person}/${shelves.mark}/`;
  const out = [];
  for (const r of listRefs(store, prefix)) {
    if (!r.target && !opts.removed) continue;
    const parts = r.name.split('/');
    const n = Number(parts[3]);
    const here = parts[2] === shelves.mark;
    const c = r.target ? store.change(r.target) : null;
    const kept = here ? shelves.shelves[String(n)] : null;
    out.push({ n, line: r.name, change: r.target, time: c ? c.time : null, files: c ? c.entries.length : 0, from: kept ? kept.line : null, base: c ? c.parents[0] || null : null, here, removed: !r.target });
  }
  return out.sort((a, b) => (a.line < b.line ? -1 : a.line > b.line ? 1 : 0));
}

// The line of shelf n of this folder (refused for a shelf of another builder or folder).
export function shelfOf(store, folder, signer, n) {
  const root = path.resolve(folder);
  if (!Number.isSafeInteger(n) || n < 1) fail('USAGE', 'a shelf is named by its number, as "orchard shelf list" prints it');
  const person = personOf(store, signer);
  const shelves = loadShelves(root, store.id);
  const line = shelfLine(person, shelves.mark, n);
  const ref = readRef(store, line);
  if (!ref) fail('UNKNOWN', `this folder has no shelf ${n}; see "orchard shelf list"`);
  return { line, ref, root, shelves };
}

// Brings shelf n back into the folder, byte for byte. The folder must hold no change.
// Returns { line, change, base, files, written, removed }.
export function shelfBring(store, folder, signer, n) {
  const { line, ref, root, shelves } = shelfOf(store, folder, signer, n);
  if (!ref.target) fail('UNKNOWN', `the shelf ${n} was dropped; "orchard line restore ${line}" brings it back, then bring it`);
  const c = store.change(ref.target);
  const base = c.parents[0] || null;
  const changes = folderChanges(store, root);
  if (changes.length) fail('DIRTY', `the folder holds changes (${changes.slice(0, 10).join(', ')}${changes.length > 10 ? ', …' : ''}); put them aside or read them in first, then bring the shelf`);
  const stateFile = stateFileOf(root);
  const before = loadState(stateFile, store.id);
  const kept = shelves.shelves[String(n)];
  const done = checkout(store, root, { at: ref.target });
  // The files of the shelf are the folder's own changes to the version they were put aside
  // from. So the folder remembers each of them as that version has it, not as the shelf
  // has it: a changed file is remembered with the content of that version (and a stamp that
  // is never trusted, so it is looked at again), a new file is not remembered at all, and a
  // removed file is remembered as a file the folder had. Then "status" shows them as
  // changed, new and gone, a read offers them, and a checkout never takes them away (their
  // bytes are not what the folder was built on). (They must not be
  // remembered with the content of the shelf, or "status" says nothing has changed.)
  const after = loadState(stateFile, store.id);
  const files = new Map(after.files);
  const baseRoot = base ? store.rootOf(base) : null;
  const NEVER_SAME = { size: 0, mtime: '0', ctime: '0', ino: '0', seen: '0' };
  for (const e of c.entries) {
    const row = files.get(e.path);
    const was = baseRoot ? store.trees.get(baseRoot, e.path) : null;
    if (row && row.asFile) {
      // A link this system could not make, written as a plain file: it keeps standing for
      // the link (the status does not show this one as changed).
      files.set(e.path, { ...row, landed: false });
    } else if (!inScope(after.scope, e.path) || (after.absent || []).includes(e.path)) {
      continue; // not in the part of the project this folder holds, or not written here
    } else if (was) {
      files.set(e.path, { ...NEVER_SAME, mode: was.mode, hash: was.hash, asFile: false, landed: true, masked: false });
    } else files.delete(e.path);
  }
  saveState(stateFile, store.id, { ...after, line: (kept && kept.line) || before.line, base, files });
  return { line, change: ref.target, base, files: c.entries.length, written: done.written, removed: done.removed };
}

// Forgets what the folder kept about shelf n (after the line was removed).
export function shelfForget(store, folder, n) {
  const root = path.resolve(folder);
  const shelves = loadShelves(root, store.id);
  if (shelves.shelves[String(n)]) {
    delete shelves.shelves[String(n)];
    saveShelves(root, shelves);
  }
}
