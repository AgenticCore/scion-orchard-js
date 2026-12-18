// The working folders of a store on this machine.
//
// A store may have any number of working folders. Each follows exactly one line and keeps
// its own state (<folder>/.orchard/folder-state, folder-state.mjs). The folders a person
// named ("orchard folder add") are listed in a small file of the store folder,
// folders.json: a setting of this machine, like remote.json, not a record. Each entry:
//   { name, path, line, readOnly, at }
//   name      the short name the person gave (/^[a-z0-9][a-z0-9._-]{0,39}$/)
//   path      where the folder is on this disk. Known to this file only: no path on disk is
//             ever stored in a change, a record or a log (a change names its folder by the
//             short name, read.mjs)
//   line      the line it follows
//   readOnly  a read-only view (of a line, or of a past point: at)
// The file is written by "write a new file, then rename".
//
// One line, one editing folder per machine: a folder that would EDIT a line that another
// folder of this list already follows is refused (EXISTS: the line is taken already),
// naming that folder by its short name and offering the two ways on: a new line, or a
// read-only view. checkout.mjs and read.mjs ask it. A folder of the list whose path is gone
// from the disk gives up its claim at that moment (looked at with the file system every
// time; its entry is dropped). Only listed folders claim a line: a folder that was never
// named with "folder add" is checked against the list, and claims nothing itself.
// Between machines nothing is checked here: the built rule "the line moved, read the newest
// state and try again" (CAS) stays the safety.
//
// Also here: the look at a folder that "status" shows and that "folder remove" lists the
// unsaved files from (folderLook).

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { scanOptions } from '../door/intake.mjs';
import { readRef } from '../truth/refs.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { inspectSecrets } from '../truth/secrets.mjs';
import { viewOf } from '../door/local-view.mjs';
import { inScope, isSame, loadState, stateFileOf } from './folder-state.mjs';
import { linkText, walk } from './read.mjs';

export const FOLDERS_FILE = 'folders.json';
export const FOLDERS_FORMAT = 1;
export const FOLDER_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const FOLDS = process.platform === 'win32' || process.platform === 'darwin';
const WHOLE = 4 * 1024 * 1024;

// A path as it is compared: whole, and on a system that does not tell upper and lower case
// apart, in lower case.
const keyOf = (p) => {
  const r = path.resolve(p);
  return FOLDS ? r.toLowerCase() : r;
};
const within = (inner, outer) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : `${outer}${path.sep}`);
const fileOf = (store) => (store && typeof store.dir === 'string' ? path.join(store.dir, FOLDERS_FILE) : null);

function isThere(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readList(store) {
  const file = fileOf(store);
  if (!file) return [];
  let v;
  try {
    v = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  if (!v || v.format !== FOLDERS_FORMAT || v.store !== store.id || !Array.isArray(v.folders)) return [];
  const out = [];
  for (const e of v.folders) {
    if (!e || typeof e.name !== 'string' || !FOLDER_NAME.test(e.name) || typeof e.path !== 'string' || !path.isAbsolute(e.path)) continue;
    if (out.some((x) => x.name === e.name)) continue;
    out.push({ name: e.name, path: e.path, line: typeof e.line === 'string' ? e.line : null, readOnly: e.readOnly === true, at: typeof e.at === 'string' ? e.at : null });
  }
  return out;
}

function writeList(store, list) {
  const file = fileOf(store);
  if (!file) fail('USAGE', 'this store has no folder on this disk to keep the list of its working folders in');
  const tmp = `${file}.${process.pid}.tmp`;
  const folders = list.map((e) => ({ name: e.name, path: e.path, line: e.line, readOnly: Boolean(e.readOnly), at: e.at || null }));
  fs.writeFileSync(tmp, `${JSON.stringify({ format: FOLDERS_FORMAT, store: store.id, folders }, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

// The listed folders of this store whose folder is there: { folders, gone }. The entries of
// folders that are gone are dropped from the file at this moment (they give up their claim).
export function folderList(store) {
  const all = readList(store);
  const folders = all.filter((e) => isThere(e.path));
  const gone = all.filter((e) => !folders.includes(e));
  if (gone.length) {
    try {
      writeList(store, folders);
    } catch {
      // The list is written again at the next look; the gone folders claim nothing meanwhile.
    }
  }
  return { folders, gone };
}

// The entry of a folder of the list, or null.
export function folderAt(store, folder) {
  const k = keyOf(folder);
  return folderList(store).folders.find((e) => keyOf(e.path) === k) || null;
}

// The folder of the list (other than `folder`) that edits `line`, or null.
export function editorOf(store, line, folder) {
  if (typeof line !== 'string') return null;
  const k = keyOf(folder);
  return folderList(store).folders.find((e) => !e.readOnly && e.line === line && keyOf(e.path) !== k) || null;
}

// Refuses when another folder of this machine edits the line already.
export function claimLine(store, line, folder) {
  const other = editorOf(store, line, folder);
  if (!other) return;
  fail('EXISTS', `the working folder "${other.name}" on this computer edits the line "${line}" already; on one computer one folder edits a line. Two ways on: a new line for this folder (orchard line make <new line> --from ${line}, then orchard checkout --at <new line>), or a read-only view of the line (orchard checkout --read-only --at ${line})`, { folder: other.name, line });
}

// What a listed folder follows after a checkout or a read. Returns its short name, or null
// when the folder is not listed.
export function noteFolder(store, folder, what) {
  const { folders } = folderList(store);
  const k = keyOf(folder);
  const e = folders.find((x) => keyOf(x.path) === k);
  if (!e) return null;
  const next = { ...e };
  if (what.line !== undefined) next.line = what.line;
  if (what.readOnly !== undefined) next.readOnly = what.readOnly;
  if (what.at !== undefined) next.at = what.at;
  if (next.line !== e.line || next.readOnly !== e.readOnly || next.at !== e.at) writeList(store, folders.map((x) => (x === e ? next : x)));
  return e.name;
}

// May this folder be added under this name? Refuses, or returns nothing. (Asked before
// anything is written into the folder.)
//   opts: { name, line (the line it will edit), readOnly }
export function checkNewFolder(store, folder, opts) {
  if (typeof opts.name !== 'string' || !FOLDER_NAME.test(opts.name)) fail('USAGE', 'the short name of a working folder is small letters, digits, ".", "_" or "-", at most 40, starting with a letter or digit');
  const { folders } = folderList(store);
  if (folders.some((e) => e.name === opts.name)) fail('EXISTS', `there is a working folder named "${opts.name}" on this computer already; give another name`);
  const k = keyOf(folder);
  if (path.parse(k).root === k) fail('BAD_PATH', 'a working folder is a folder of its own, not the top of a disk');
  if (store.dir && (within(k, keyOf(store.dir)) || within(keyOf(store.dir), k))) fail('BAD_PATH', 'a working folder is not inside the store folder, and holds no store');
  for (const e of folders) {
    const ek = keyOf(e.path);
    if (ek === k) fail('EXISTS', `this folder is listed already, as "${e.name}"; remove it first (orchard folder remove ${e.name})`);
    if (within(k, ek) || within(ek, k)) fail('BAD_PATH', `this folder is inside the working folder "${e.name}", or holds it; give a folder of its own`);
  }
  if (!opts.readOnly) claimLine(store, opts.line, folder);
}

// Adds a folder to the list. opts: { name, line, readOnly, at }.
export function addFolder(store, folder, opts) {
  checkNewFolder(store, folder, opts);
  const { folders } = folderList(store);
  const entry = { name: opts.name, path: path.resolve(folder), line: opts.line || null, readOnly: Boolean(opts.readOnly), at: opts.at || null };
  writeList(store, [...folders, entry]);
  return { ...entry };
}

// ── The look at a folder ─────────────────────────────────────────────────────

// What a file on disk is in the store, as the intake would store it (a secret-looking
// value masked), without storing anything. null when it cannot be read quickly.
function idOnDisk(full, stat, scan) {
  try {
    if (stat.isSymbolicLink()) return idOf('content', linkText(full));
    if (Number(stat.size) >= WHOLE) return null;
    const bytes = fs.readFileSync(full);
    const look = inspectSecrets(bytes, scan);
    return look.findings.length ? idOf('content', look.mask().bytes) : idOf('content', bytes);
  } catch {
    return null;
  }
}

// What changed in a folder since it was last read or checked out (the look of "status"):
// { folder, name, readOnly, line, known, base, head, behind, checkoutCutShort, changed,
//   maybe, added, gone, unchanged, ignored, skipped }.
export function folderLook(store, folder) {
  const state = loadState(stateFileOf(folder), store.id);
  const line = state.line || (state.readOnly && state.base ? null : 'main');
  let head = null;
  if (line) {
    const r = readRef(store, line);
    head = r ? r.target : null;
  }
  const listed = folderAt(store, folder);
  const out = { folder, name: listed ? listed.name : null, readOnly: Boolean(state.readOnly), line, known: state.known, base: state.base, head, behind: state.known && line ? head !== state.base : null, checkoutCutShort: state.pending ? state.pending.change : null, changed: [], maybe: [], added: [], gone: [], unchanged: 0 };
  const found = walk(folder, true);
  const scan = scanOptions(store, rulesOf(store));
  const onDisk = new Set();
  for (const item of found.items) {
    onDisk.add(item.rel);
    if (!inScope(state.scope, item.rel)) continue;
    const e = state.files.get(item.rel);
    if (!e) {
      out.added.push(item.rel);
      continue;
    }
    if (isSame(e, item.stat)) {
      out.unchanged += 1;
      continue;
    }
    const id = idOnDisk(item.full, item.stat, scan);
    if (id === e.hash) out.unchanged += 1;
    else if (id === null) out.maybe.push(item.rel);
    else out.changed.push(item.rel);
  }
  for (const [rel, e] of state.files) if (e.landed && !onDisk.has(rel) && inScope(state.scope, rel) && !(state.absent || []).includes(rel)) out.gone.push(rel);
  out.gone.sort();
  // The names of files the store knows are shown to a reader of this computer only when
  // they may read them (door/local-view.mjs). A new file of the folder is the user's own.
  const view = viewOf(store);
  const self = (rel) => rel;
  out.changed = view.keep(out.changed, self);
  out.maybe = view.keep(out.maybe, self);
  out.gone = view.keep(out.gone, self);
  out.ignored = found.ignored.length;
  out.skipped = found.skipped;
  return out;
}

// Ends a working folder of the list. Without yes: removes nothing, and lists the files that
// were never saved (changed, maybe changed, or unknown to the store). With yes: the folder
// is taken off the list (its line is free for another folder) and deleted from the disk,
// with those files. A folder whose state is not of this store is only taken off the list:
// its files are not deleted. Returns { name, folder, line, readOnly, unsaved, removed,
// deleted, gone, notDeleted? }.
export function endFolder(store, name, opts = {}) {
  const { folders, gone } = folderList(store);
  const wasGone = gone.find((e) => e.name === name);
  if (wasGone) return { name, folder: wasGone.path, line: wasGone.line, readOnly: wasGone.readOnly, unsaved: [], removed: true, deleted: false, gone: true };
  const e = folders.find((x) => x.name === name);
  if (!e) fail('UNKNOWN', `there is no working folder named "${String(name).slice(0, 40)}" on this computer (orchard folder list)`);
  const look = folderLook(store, e.path);
  const unsaved = [...look.changed, ...look.maybe, ...look.added].sort();
  const out = { name, folder: e.path, line: e.line, readOnly: e.readOnly, unsaved, removed: false, deleted: false, gone: false };
  if (!opts.yes) return out;
  writeList(store, folders.filter((x) => x !== e));
  out.removed = true;
  const k = keyOf(e.path);
  const ours = loadState(stateFileOf(e.path), store.id).known;
  if (!ours || path.parse(k).root === k || (store.dir && within(keyOf(store.dir), k))) {
    out.notDeleted = 'its files were left on the disk: the folder does not hold a working folder of this store';
    return out;
  }
  try {
    fs.rmSync(e.path, { recursive: true, force: true });
    out.deleted = true;
  } catch (err) {
    out.notDeleted = `the folder could not be deleted (${err.code || err.message}); delete it by hand`;
  }
  return out;
}
