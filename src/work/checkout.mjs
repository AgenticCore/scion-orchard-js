// The working copy: writing a version of a project into a folder, byte for byte.
//
//   - What is written is exactly what was stored: every byte, the executable mark, links.
//   - The whole project, or one folder of it (prefix), or a list of files (only). The folder
//     remembers which part it holds; what is outside is "not here", never "deleted".
//   - A folder that holds a version already is brought to another version by writing only
//     the files that differ, and taking away the files that left, but only where the file on
//     disk is still what the line holds or held. A file you changed, or a file of yours that
//     is in the way, is never overwritten or removed: the checkout refuses with DIRTY and
//     writes nothing (unless asked plainly to force it). A file you changed that is the same
//     in both versions simply stays as you have it. A file of yours that the project does
//     not know is never touched, forced or not.
//   - A file that became a folder, and a folder that became a file, are followed: what left
//     is taken away first, then what came is written.
//   - Nothing is ever written or removed through a link: where the project has a folder and
//     the disk has a link (or a Windows junction) of yours, the checkout refuses.
//   - A working file that holds a real secret (which the store keeps masked) is the only
//     place with that value. It is not replaced or removed unless asked plainly.
//   - Where this system cannot make a link (or the link would point out of the folder), the
//     place it points to is written as a plain file, and the report lists it.
//   - What this system cannot hold as a file name is not written and is listed, never
//     written under another name. That includes, on a file system that does not tell upper
//     and lower case apart, the second of two names that differ only in case.
//   - Every file is written under a temporary name and then renamed, so a checkout that is
//     cut short leaves each file either as it was or complete. The folder remembers that a
//     checkout was under way: until it was run again and finished, a read refuses (the
//     folder is part old, part new), and the run that finishes it knows which files are new.
//
// Not built here: filling files on demand from a server (the thin copy).

import fs from 'node:fs';
import path from 'node:path';
import { OrchardError, fail } from '../base/errors.mjs';
import { hasher, idFromRaw, idOf } from '../base/hash.mjs';
import { byBytes } from '../base/paths.mjs';
import { pathProblem } from '../door/checks.mjs';
import { scanOptions } from '../door/intake.mjs';
import { grayOf } from '../truth/gray.mjs';
import { namedOf, resolveAny } from '../truth/named.mjs';
import { readRef, resolve } from '../truth/refs.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { inspectSecrets } from '../truth/secrets.mjs';
import { inScope, isSame, loadState, nowNs, saveState, stampOf, stateFileOf } from './folder-state.mjs';
import { viewOf } from '../door/local-view.mjs';
import { claimLine, noteFolder } from './folders.mjs';
import { linkText, tmpNameOf } from './read.mjs';

// Is this word a line of the store (also one that was removed)? (A named version or a
// change id is not; a word that cannot be a line name is not either.)
function isLine(store, word) {
  try {
    return Boolean(readRef(store, word));
  } catch {
    return false;
  }
}

const WHOLE = 4 * 1024 * 1024;
const HAS_EXEC_MARK = process.platform !== 'win32';

// What the content of a file on disk is in the store, as the intake would store it, without
// storing anything: { id, masked }. masked: the file holds a secret-looking value, which
// the store keeps masked (so the id is not the id of the bytes on disk).
function onDisk(full, stat, scan) {
  if (stat.isSymbolicLink()) return { id: idOf('content', linkText(full)), masked: false };
  if (Number(stat.size) < WHOLE) {
    const bytes = fs.readFileSync(full);
    const look = inspectSecrets(bytes, scan);
    return look.findings.length ? { id: idOf('content', look.mask().bytes), masked: true } : { id: idOf('content', bytes), masked: false };
  }
  const h = hasher('content');
  const fd = fs.openSync(full, 'r');
  try {
    const block = Buffer.allocUnsafe(1024 * 1024);
    for (let pos = 0; ; ) {
      const n = fs.readSync(fd, block, 0, block.length, pos);
      if (n === 0) break;
      h.update(block.subarray(0, n));
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { id: idFromRaw('content', h.digest()), masked: false };
}

function lstat(full) {
  try {
    return fs.lstatSync(full, { bigint: true });
  } catch {
    return null;
  }
}

// Takes one file or link away. A link is taken away itself, never what it points to.
function removeEntry(full) {
  const stat = lstat(full);
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    try {
      fs.unlinkSync(full);
    } catch {
      fs.rmdirSync(full); // Windows: a link to a folder, or a junction
    }
  } else fs.rmSync(full, { force: true });
}

// Takes a folder away that holds nothing but empty folders.
function removeEmptyFolder(full) {
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) removeEmptyFolder(path.join(full, entry.name));
  fs.rmdirSync(full);
}

// Does this file system take "name" and "NAME" for the same file?
function foldsCase(root) {
  const name = `.orchard-probe-${process.pid}.tmp`;
  const probe = path.join(root, name);
  fs.writeFileSync(probe, '');
  try {
    return fs.existsSync(path.join(root, name.toUpperCase()));
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

const fold = (text) => text.normalize('NFC').toLowerCase();

// Writes the version `at` of the store into `folder`.
//   opts.at        a line name or a change id (default: the line the folder follows, or "main")
//   opts.prefix    only this folder of the project
//   opts.only      only these files (a list of paths)
//   opts.force     overwrite and remove files that were changed since they were written
//   opts.mine      paths of files you changed and want to keep as they are, as your change
//                  to this version (after you made one version by hand out of two that
//                  could not be put together)
//   opts.stateFile where the folder's state is kept (default: <folder>/.orchard/folder-state)
//   opts.readOnly  true: the folder becomes a read-only view (of a line, a named version or
//                  a past point; any number of folders may hold one); false: it edits the
//                  line it follows; not given: it stays as it is
// A folder that edits a line is refused when another folder of this computer edits that
// line already (folders.mjs claimLine).
// Returns { change, written, removed, unchanged, kept: [{ path, why }], asFiles: [paths],
//           notWritten: [{ path, why }], hidden: [paths], forced: [paths], readOnly,
//           folderName }.
export function checkout(store, folder, opts = {}) {
  const root = path.resolve(folder);
  const stateFile = opts.stateFile || stateFileOf(root);
  const state = loadState(stateFile, store.id);
  const readOnly = opts.readOnly === undefined ? Boolean(state.readOnly) : opts.readOnly === true;
  // A read-only view of a past point follows no line: it stays at its point.
  const at = opts.at || state.line || (readOnly && state.base) || 'main';
  const atLine = isLine(store, at);
  // A line or a change id; else a named version.
  const change = atLine || /^c_[0-9a-f]{64}$/.test(at) || !namedOf(store, at) ? resolve(store, at) : resolveAny(store, at);
  const follows = atLine ? at : readOnly ? null : state.line;
  if (!readOnly) claimLine(store, follows, root);
  const scope = { prefix: opts.prefix ? String(opts.prefix).replace(/\/+$/, '') : '', only: opts.only ? [...opts.only].sort(byBytes) : null };
  if (opts.prefix === undefined && opts.only === undefined && state.known) Object.assign(scope, state.scope); // the folder keeps the part it holds
  const scan = scanOptions(store, rulesOf(store));
  fs.mkdirSync(root, { recursive: true });

  const listOf = (changeId) => {
    const out = new Map();
    if (changeId && store.change(changeId)) for (const f of store.trees.list(store.rootOf(changeId))) out.set(f.path, { mode: f.mode, hash: f.hash });
    return out;
  };
  const want = new Map();
  // A file the reader of this computer may not read (door/local-view.mjs) is "not here",
  // as a hidden one is: it is not written and not named, what lies under its name is not
  // touched, and a read never takes it for deleted.
  const view = viewOf(store);
  const notForReader = [];
  for (const [rel, f] of listOf(change)) {
    if (!inScope(scope, rel)) continue;
    if (view.sees(rel)) want.set(rel, f);
    else notForReader.push(rel);
  }
  // What the folder was built on: to tell "you changed it" from "it is the old version".
  const baseFiles = listOf(state.base);
  // A clone holds only the contents it fetched. What this checkout will write
  // and the clone lacks is fetched now, in one batched request: the files of this folder's
  // part of the project that differ from what the folder was built on, and nothing else.
  // (A file that is asked for later and is not here is fetched then, one by one.)
  // (With the server not reached, the checkout goes on with what is here: after "fill"
  // that is everything.)
  // Each content is asked for with the place it stands at (this version, its path), so that
  // the server judges it at that path: a restricted folder that is read through a share is
  // found only so.
  const placeOf = new Map();
  for (const [rel, f] of want) if (f.hash && !placeOf.has(f.hash)) placeOf.set(f.hash, { change, path: rel });
  try {
    store.fill([...want].filter(([rel, f]) => !(baseFiles.get(rel) && baseFiles.get(rel).hash === f.hash)).map(([, f]) => f.hash), placeOf);
  } catch (err) {
    if (!(err instanceof OrchardError) || err.code !== 'OFFLINE') throw err;
  }
  // A checkout that was cut short: the version it was writing. Its files are in the folder
  // in part; they are the line's, not the user's.
  // Every one of them, when more than one was cut short in a row. (Otherwise the second cut-short run
  // would forget the version of the first, and the files the first had written would stay as
  // "yours", and the next read would land them again.)
  const cutShort = state.pending ? [{ change: state.pending.change, pid: state.pending.pid }, ...(state.pending.earlier || [])] : [];
  const halfDone = new Map(); // path -> [{ mode, hash }]: what the cut-short checkouts were writing there
  for (const cut of cutShort) {
    for (const [rel, f] of listOf(cut.change)) {
      if (!halfDone.has(rel)) halfDone.set(rel, []);
      halfDone.get(rel).push(f);
    }
  }

  const report = { folder: root, at, change, written: 0, removed: 0, unchanged: 0, kept: [], asFiles: [], notWritten: [], hidden: [], forced: [] };
  const fullOf = (rel) => path.join(root, ...rel.split('/'));
  // The name the folder knows a file under. It is the same name, except on a file system
  // that does not tell upper and lower case apart, for a name whose case changed between
  // the versions: there the file on disk is the one the folder knows under its old name.
  let aka = (rel) => rel;
  const seenOnDisk = (rel, stat) => {
    const e = state.files.get(aka(rel));
    return isSame(e, stat) ? { id: e.hash, masked: Boolean(e.masked) } : onDisk(fullOf(rel), stat, scan);
  };
  // Are the bytes on disk in the line's history (so that replacing the file loses nothing)?
  // They are when they are what the folder was built on, what a read landed, or what a
  // checkout that was cut short wrote.
  const isLanded = (rel, id) => {
    const b = baseFiles.get(aka(rel));
    const e = state.files.get(aka(rel));
    const h = halfDone.get(aka(rel));
    return Boolean((b && b.hash === id) || (e && e.landed && e.hash === id) || (h && h.some((x) => x.hash === id)));
  };
  // What stands where the project has a folder above this path: null, or { rel, kind }.
  // (Looked at before the path itself: a look "through" a link would see another place.)
  const kinds = new Map();
  const kindOf = (rel) => {
    let kind = kinds.get(rel);
    if (kind === undefined) {
      const stat = lstat(fullOf(rel));
      kind = !stat ? 'none' : stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'folder' : 'file';
      kinds.set(rel, kind);
    }
    return kind;
  };
  const inTheWay = (rel) => {
    const parts = rel.split('/');
    let above = '';
    for (let i = 0; i + 1 < parts.length; i++) {
      above = above ? `${above}/${parts[i]}` : parts[i];
      const kind = kindOf(above);
      if (kind === 'none') return null;
      if (kind !== 'folder') return { rel: above, kind };
    }
    return null;
  };

  // 1. Look at everything first. Nothing is written while anything is in the way.
  const mine = new Set(opts.mine || []);
  const toWrite = [];
  const toRemove = new Set();
  const toMark = []; // the right bytes with the wrong executable mark
  const dirty = [];
  const absent = [...notForReader];
  const notSeen = new Set(notForReader);
  const wasAbsent = new Set(state.absent || []);
  const files = new Map(state.files); // the folder's memory after this checkout
  const SECRET_HERE = 'it holds a secret value that the store keeps masked; the file here is the only place with the real value';

  // 1a. Files that the folder was built with and that are not in this version (or not in
  //     the part the folder holds now). A file the project never knew is not looked at.
  for (const [rel, b] of baseFiles) {
    if (want.has(rel) || notSeen.has(rel) || !inScope(state.scope, rel)) continue;
    if (inTheWay(rel)) continue; // something else is where its folder was: the file is not here
    const stat = lstat(fullOf(rel));
    if (!stat || stat.isDirectory()) continue;
    const seen = seenOnDisk(rel, stat);
    const untouched = seen.id === b.hash || isLanded(rel, seen.id);
    if (untouched && !seen.masked) toRemove.add(rel);
    else if (mine.has(rel)) report.kept.push({ path: rel, why: 'yours: kept as you have it (it is not in this version)' });
    else if (opts.force) {
      report.forced.push(rel);
      toRemove.add(rel);
    } else dirty.push(untouched ? `${rel} (it is not in this version, and ${SECRET_HERE})` : `${rel} (it is not in this version, and you changed it)`);
  }

  // What a checkout that was cut short wrote, when this version does not hold it (the line
  // moved on between the two runs, and somebody deleted the file): it goes, where nobody
  // touched it. (If it stayed, the next read would land it again, undoing the other
  // person's deletion.)
  for (const [rel, h] of halfDone) {
    if (want.has(rel) || baseFiles.has(rel) || inTheWay(rel)) continue;
    const stat = lstat(fullOf(rel));
    if (!stat || stat.isDirectory()) continue;
    const seen = seenOnDisk(rel, stat);
    if (h.some((x) => x.hash === seen.id) && !seen.masked) toRemove.add(rel);
  }

  // 1b. Names that this file system would take for one and the same.
  const prefixesOf = (rel) => {
    const out = [];
    let at_ = '';
    for (const part of rel.split('/')) out.push((at_ = at_ ? `${at_}/${part}` : part));
    return out;
  };
  const clashes = new Map(); // rel -> the name that is written in its place
  const spelled = new Map();
  for (const rel of want.keys()) {
    for (const at_ of prefixesOf(rel)) {
      const first = spelled.get(fold(at_));
      if (first === undefined) spelled.set(fold(at_), at_);
      else if (first !== at_ && !clashes.has(rel)) clashes.set(rel, first);
    }
  }
  // A file or folder that only changed the case of its name between the two versions
  // (README.md became Readme.md). On a file system that does not tell the two apart, the
  // old name and the new name are one file: it must not be taken away as "the old one",
  // and its name on disk is set right at the end. (Otherwise the file
  // would be found under its new name, counted as there, and then removed under its old
  // name. The folder would end empty, and the next read would land the deletion.)
  const oldSpelling = new Map();
  for (const rel of new Set([...baseFiles.keys(), ...halfDone.keys(), ...state.files.keys()])) {
    for (const at_ of prefixesOf(rel)) if (!oldSpelling.has(fold(at_))) oldSpelling.set(fold(at_), at_);
  }
  const respelled = [...want.keys()].filter((rel) => prefixesOf(rel).some((at_) => (oldSpelling.get(fold(at_)) ?? at_) !== at_));
  const folds = clashes.size || respelled.length ? foldsCase(root) : false;
  if (!folds) clashes.clear();
  // Is this path taken away by this checkout? (Asked with the name as this version, or
  // the folder on disk, spells it.)
  const removeFolded = new Set();
  let removing = (rel) => toRemove.has(rel);
  if (folds && respelled.length) {
    // (Not a name that cannot be written here because another spelling of its folder is in
    // this version too: that file is "not here", and its old spelling is not in this
    // version, so the old file goes. If it stayed, the next read would
    // land the old name again.)
    const sameFile = new Set(respelled.filter((rel) => !clashes.has(rel)).map(fold));
    for (const old of [...toRemove]) if (sameFile.has(fold(old))) toRemove.delete(old);
    const known = new Map();
    for (const rel of new Set([...baseFiles.keys(), ...halfDone.keys(), ...state.files.keys()])) if (!known.has(fold(rel))) known.set(fold(rel), rel);
    aka = (rel) => known.get(fold(rel)) ?? rel;
    for (const rel of toRemove) removeFolded.add(fold(rel));
    removing = (rel) => toRemove.has(rel) || removeFolded.has(fold(rel));
  }

  // 1c. The files of this version.
  // Does a folder on disk hold anything that stays (a file that is not taken away)?
  const staysIn = (rel) => {
    for (const entry of fs.readdirSync(fullOf(rel), { withFileTypes: true })) {
      const below = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        const found = staysIn(below);
        if (found) return found;
      } else if (!removing(below)) return below;
    }
    return null;
  };
  for (const [rel, w] of want) {
    const bad = pathProblem(rel, true);
    if (bad) {
      report.notWritten.push({ path: rel, why: bad });
      absent.push(rel);
      continue;
    }
    if (clashes.has(rel)) {
      report.notWritten.push({ path: rel, why: `this file system takes it for the same name as "${clashes.get(rel)}" (they differ only in upper and lower case); that one is here` });
      absent.push(rel);
      continue;
    }
    // Hidden content is never written into a folder. The file is "not here": what you may
    // still have under this name is not touched, and a read never takes the file for deleted.
    const gray = grayOf(store, w.hash);
    if (gray) {
      report.hidden.push(rel);
      absent.push(rel);
      continue;
    }
    const way = inTheWay(rel);
    if (way) {
      // A file or link where the project has a folder. One of the project's that leaves
      // with this checkout is no problem. Anything else is the user's.
      if (!removing(way.rel)) {
        if (way.kind === 'link') dirty.push(`${rel} (a link, "${way.rel}", is where the project has a folder; nothing is written through a link. Take the link away)`);
        else if (opts.force) {
          if (!report.forced.includes(way.rel)) report.forced.push(way.rel);
          toRemove.add(way.rel);
          removeFolded.add(fold(way.rel));
        } else dirty.push(`${rel} (a file of yours, "${way.rel}", is where the project has a folder)`);
      }
      toWrite.push(rel);
      continue;
    }
    const stat = lstat(fullOf(rel));
    if (!stat) {
      // A file the folder had and that is gone: you deleted it. While it is the same in
      // both versions, your deletion stays (as a change of yours stays), until a read has
      // landed it. (Not after a checkout that was cut short: then nothing is known.)
      // The folder had it when it was built on a version that holds this very file (and
      // the file was in the part the folder holds, and could be written here), or when the
      // folder remembers having exactly this file.
      const b = baseFiles.get(aka(rel));
      const e = state.files.get(aka(rel));
      const fromBase = Boolean(b && b.hash === w.hash && b.mode === w.mode && inScope(state.scope, aka(rel)) && !wasAbsent.has(aka(rel)));
      const remembered = Boolean(e && e.landed && e.hash === w.hash);
      if ((fromBase || remembered) && !state.pending && !opts.force) {
        report.kept.push({ path: rel, why: 'deleted here; the same in both versions, so it stays deleted (read the folder to land that, or force the checkout to get the file back)' });
        continue;
      }
      toWrite.push(rel);
      continue;
    }
    if (stat.isDirectory()) {
      // A folder where the project has a file. When everything in it leaves with this
      // checkout, it goes. A file that stays in it is never removed, forced or not.
      const stays = staysIn(rel);
      if (stays) dirty.push(`${rel} (a folder is where the project has a file, and it holds "${stays}", which is not taken away)`);
      else toWrite.push(rel);
      continue;
    }
    const seen = seenOnDisk(rel, stat);
    const rightKind = w.mode === 'link' || !stat.isSymbolicLink();
    if (seen.id === w.hash && rightKind) {
      // The right bytes are there already. (A link that was written as a file stays one.)
      const asFile = w.mode === 'link' && !stat.isSymbolicLink();
      const old = state.files.get(aka(rel));
      files.set(rel, { ...stampOf(stat), mode: w.mode, hash: w.hash, seen: old && isSame(old, stat) ? old.seen : null, asFile, landed: true, masked: seen.masked });
      if (asFile) report.asFiles.push(rel);
      if (HAS_EXEC_MARK && w.mode !== 'link' && Boolean(Number(stat.mode) & 0o111) !== (w.mode === 'exec')) toMark.push(rel);
      report.unchanged += 1;
      continue;
    }
    const landed = isLanded(rel, seen.id);
    if (landed && !seen.masked) {
      toWrite.push(rel); // an earlier version of the line, untouched: it is replaced
      continue;
    }
    // The file was changed here, or it is a file of the user's own in the way, or it holds
    // a real secret where the store holds the mask.
    const b = baseFiles.get(aka(rel));
    if (b && b.hash === w.hash && b.mode === w.mode) {
      report.kept.push({ path: rel, why: 'changed here; the same in both versions, so your file stays' });
      continue;
    }
    if (mine.has(rel)) {
      report.kept.push({ path: rel, why: 'yours: kept as you have it, as your change to this version' });
      continue;
    }
    if (opts.force) {
      report.forced.push(rel);
      toWrite.push(rel);
    } else dirty.push(landed ? `${rel} (${SECRET_HERE})` : rel);
  }
  if (dirty.length) {
    fail('DIRTY', `${dirty.length} file${dirty.length === 1 ? '' : 's'} in ${root} were changed since they were written, or are in the way: ${dirty.slice(0, 10).join(', ')}${dirty.length > 10 ? ', …' : ''}. Nothing was written.`, { paths: dirty });
  }

  // 2. Write. From here on the folder remembers that a checkout is under way.
  const save = (base, pending) => {
    const seen = opts.nowNs ?? nowNs();
    for (const row of files.values()) if (row.seen === null) row.seen = String(seen);
    saveState(stateFile, store.id, { line: follows, base, scope: pending ? state.scope : scope, absent: pending ? state.absent : absent, seen, files, pending, readOnly });
  };
  const pending = { change, pid: process.pid, earlier: cutShort.filter((c) => c.change !== change).slice(0, 50) };
  if (toWrite.length || toRemove.size || toMark.length || state.pending) save(state.base, pending);
  // What an earlier checkout that was cut short left of the files it was writing.
  if (state.pending) for (const rel of new Set([...want.keys(), ...halfDone.keys()])) if (!inTheWay(rel)) for (const cut of cutShort) fs.rmSync(tmpNameOf(fullOf(rel), cut.pid), { force: true });

  // 2a. First what leaves: a file that became a folder must be gone before the folder comes.
  for (const rel of [...toRemove].sort(byBytes)) {
    const full = fullOf(rel);
    removeEntry(full);
    files.delete(rel);
    report.removed += 1;
    // Folders that are empty now go too (never one that still holds something).
    for (let dir = path.dirname(full); dir !== root && dir.startsWith(root); dir = path.dirname(dir)) {
      try {
        fs.rmdirSync(dir);
      } catch {
        break;
      }
    }
  }
  // 2b. Then what comes: each file under a temporary name first, then renamed into its place.
  const made = new Set();
  const mkdirFor = (full) => {
    const dir = path.dirname(full);
    if (!made.has(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      made.add(dir);
    }
  };
  let n = 0;
  for (const rel of toWrite.sort(byBytes)) {
    const w = want.get(rel);
    const full = fullOf(rel);
    // A clone holds only the contents it fetched. A content the server did
    // not hand out (it is hidden there, or it is not for this key: a restricted folder),
    // or that could not be fetched because the server was not reached, is not written. The
    // file is "not here", as a hidden one is: what lies under its name is not touched, and
    // a read never takes it for deleted. (Otherwise the checkout would break
    // off at such a file.)
    if (store.replica && !store.content.has(w.hash)) {
      let here = false;
      try {
        store.fill([w.hash], new Map([[w.hash, { change, path: rel }]]));
        here = store.content.has(w.hash);
      } catch (err) {
        if (!(err instanceof OrchardError) || err.code !== 'OFFLINE') throw err;
      }
      if (!here) {
        report.notWritten.push({ path: rel, why: 'its content is not on this machine: the server did not hand it out (it is hidden there, or not for your key), or the server was not reached' });
        absent.push(rel);
        continue;
      }
    }
    mkdirFor(full);
    const tmp = tmpNameOf(full, process.pid);
    let asFile = false;
    if (w.mode === 'link') {
      const target = store.content.get(w.hash).toString('utf8');
      const inside = !path.isAbsolute(target) && !/^[A-Za-z]:/.test(target) && !path.relative(root, path.resolve(path.dirname(full), target)).startsWith('..');
      let linked = false;
      if (inside) {
        try {
          fs.rmSync(tmp, { force: true });
          let type = 'file';
          try {
            if (fs.statSync(path.resolve(path.dirname(full), target)).isDirectory()) type = 'dir';
          } catch {
            // the place it points to is not there (yet): a file link
          }
          fs.symlinkSync(target, tmp, type);
          linked = true;
        } catch {
          // this system, or this user, cannot make links
        }
      }
      if (!linked) {
        fs.writeFileSync(tmp, target);
        asFile = true;
        report.asFiles.push(rel);
      }
    } else {
      store.content.writeFile(w.hash, tmp);
      if (HAS_EXEC_MARK) fs.chmodSync(tmp, w.mode === 'exec' ? 0o755 : 0o644);
    }
    // What is in its place: a link, a read-only file, or a folder that is empty by now.
    const there = lstat(full);
    if (there && there.isDirectory() && !there.isSymbolicLink()) removeEmptyFolder(full);
    else removeEntry(full);
    fs.renameSync(tmp, full);
    files.set(rel, { ...stampOf(fs.lstatSync(full, { bigint: true })), mode: w.mode, hash: w.hash, seen: null, asFile, landed: true, masked: false });
    report.written += 1;
    // The memory of the folder is saved now and then, so a checkout that is cut short does
    // not have to look at everything again. (Its base stays the old one until all is written.)
    n += 1;
    if (n % 2000 === 0) save(state.base, pending);
  }
  for (const rel of toMark) {
    fs.chmodSync(fullOf(rel), want.get(rel).mode === 'exec' ? 0o755 : 0o644);
    files.set(rel, { ...files.get(rel), ...stampOf(fs.lstatSync(fullOf(rel), { bigint: true })), seen: null });
  }
  report.asFiles.sort(byBytes);
  // 2c. Names whose case changed: the name on disk is set to the name of this version.
  if (folds && respelled.length) {
    const listed = new Map();
    const namesIn = (dir) => {
      if (!listed.has(dir)) listed.set(dir, fs.readdirSync(dir));
      return listed.get(dir);
    };
    for (const rel of respelled) {
      if (clashes.has(rel) || absent.includes(rel)) continue;
      let dir = root;
      for (const part of rel.split('/')) {
        const names = namesIn(dir);
        if (!names.includes(part)) {
          const actual = names.find((name) => fold(name) === fold(part));
          if (actual === undefined) break; // not here (a file of yours was kept in its place, or it is "deleted here")
          fs.renameSync(path.join(dir, actual), path.join(dir, part));
          names[names.indexOf(actual)] = part;
          listed.delete(path.join(dir, actual));
        }
        dir = path.join(dir, part);
      }
      // What the folder remembers moves to the new name, with the stamp the file has now.
      for (const [old, row] of [...files]) {
        if (old !== rel && fold(old) === fold(rel)) {
          files.delete(old);
          if (!files.has(rel)) files.set(rel, row);
        }
      }
      const now_ = lstat(fullOf(rel));
      if (now_ && files.has(rel)) files.set(rel, { ...files.get(rel), ...stampOf(now_), seen: null });
    }
  }
  // What the folder remembered of files that are in neither this version nor the folder.
  kinds.clear(); // the folder was changed since they were looked at
  for (const rel of [...files.keys()]) if (!want.has(rel) && (inTheWay(rel) || !lstat(fullOf(rel)))) files.delete(rel);
  // 3. The folder is built on this change now. (Files of yours that stayed are your changes
  //    to it; files that could not be written here are remembered as "not here".)
  save(change, null);
  report.base = change;
  report.readOnly = readOnly;
  report.folderName = noteFolder(store, root, readOnly ? { line: follows, readOnly: true, at } : { line: follows, readOnly: false, at: null });
  return report;
}
