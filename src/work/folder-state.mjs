// What a working folder remembers about itself: <folder>/.orchard/folder-state.
//
//   store    the store this folder belongs to
//   line     the line it follows (a name), when it follows one
//   base     the change the folder was last made equal to (by a checkout, or by a read that
//            landed with nothing to merge). A read offers its changes as built on this
//            change, so that the work of other people that landed meanwhile is merged with
//            it, never overwritten.
//   scope    which part of the project is in the folder: everything, or one folder of it
//            (prefix), or a list of files (only). What is outside is "not here", never "deleted".
//   seen     when the folder was last looked at
//   absent   files of the project that could not be written into this folder (a name this
//            system cannot hold). They are "not here", never "deleted".
//   files    path -> { size, mtime, ino, mode, hash, seen, asFile, landed }: every file as it
//            was when its bytes were last read or written. A file whose size, time and file
//            number are still the same is not opened again (but one written within two
//            seconds before it was looked at is not trusted: on some file systems its time
//            could not tell a later change apart).
//            asFile: a link that this system could not make, written as a plain file.
//            landed: these bytes are in a landed change of the line (or were written by a
//            checkout), so a checkout may replace the file. A file whose bytes were only
//            offered (a change held for votes) is yours alone, and is never overwritten.
//            masked: the file on disk holds a secret-looking value that the store keeps
//            masked. The file here is the only place with the real value, so a checkout
//            does not replace it without being asked.
//   pending  { change, pid, earlier } while a checkout is writing: the version it is bringing
//            the folder to, and the process that writes. A checkout that was cut short leaves
//            it behind. Then the folder is part old, part new: a read refuses until the
//            checkout was run again, and that run knows which files are of the new version.
//            earlier: [{ change, pid }], the checkouts that were cut short before this one
//            and never finished (newest first). Their files may still be in the folder.
//   readOnly a read-only view ("checkout --read-only"): of a line, or of a past
//            point (then line is null and base is that point). Nothing is read from such a
//            folder into the store. (Layout 7; a folder state of layout 6 is read with
//            readOnly false.)
//
// The file is private to the folder. It can be deleted at any time: every file is then read
// again, and the folder is taken as built on the newest change of its line.

import fs from 'node:fs';
import path from 'node:path';
import { decode, encode } from '../base/enc.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { byBytes } from '../base/paths.mjs';

const LAYOUT = 7; // a private layout; a file of another layout is thrown away
const OLDER = [6]; // earlier layouts that are still read: the fields they lack get their defaults
const TRUST_AFTER = 2000000000n; // two seconds, in nanoseconds (the coarsest file time in use)

export function stateFileOf(folder) {
  return path.join(folder, '.orchard', 'folder-state');
}

// THE WORKING FOLDER A COMMAND RUNS IN, as Git finds its repository: from the folder the
// command was started in (or the folder it was given) up to the first folder that holds
// ".orchard". A command started in a subfolder of a working folder works on that working
// folder, never on the subfolder as if it were a folder of its own. Returns that folder, or
// null when no folder on the way up holds ".orchard".
export function workingFolderOf(start) {
  for (let cur = path.resolve(start); ; ) {
    try {
      if (fs.statSync(path.join(cur, '.orchard')).isDirectory()) return cur;
    } catch {
      // not here: one folder up
    }
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

export function emptyState() {
  return { line: null, base: null, scope: { prefix: '', only: null }, absent: [], seen: 0n, files: new Map(), pending: null, known: false, readOnly: false };
}

export function loadState(file, storeId) {
  let v;
  try {
    v = decode(fs.readFileSync(file));
  } catch {
    return emptyState(); // none, or not readable: everything is looked at again
  }
  if (!Array.isArray(v) || (v[0] !== LAYOUT && !OLDER.includes(v[0])) || v[1] !== storeId) return emptyState();
  try {
    const files = new Map();
    for (const [rel, size, mtime, ino, mode, hash, seen, flags, ctime] of v[8]) files.set(rel, { size, mtime, ctime, ino, mode, hash: idFromBytes(hash, 'content'), seen, asFile: Boolean(flags & 1), landed: Boolean(flags & 2), masked: Boolean(flags & 4) });
    const pending = v[9] ? { change: idFromBytes(v[9][0], 'change'), pid: v[9][1], earlier: v[9][2].map(([c, pid]) => ({ change: idFromBytes(c, 'change'), pid })) } : null;
    const flags = v[0] >= 7 && Number.isSafeInteger(v[10]) ? v[10] : 0;
    return { line: v[2], base: v[3] ? idFromBytes(v[3], 'change') : null, scope: { prefix: v[4], only: v[5] }, absent: v[7], seen: BigInt(v[6]), files, pending, known: true, readOnly: Boolean(flags & 1) };
  } catch {
    return emptyState();
  }
}

export function saveState(file, storeId, state) {
  const rows = [...state.files].sort((a, b) => byBytes(a[0], b[0])).map(([rel, e]) => [rel, e.size, e.mtime, e.ino, e.mode, idToBytes(e.hash, 'content'), e.seen, (e.asFile ? 1 : 0) | (e.landed ? 2 : 0) | (e.masked ? 4 : 0), e.ctime]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const pending = state.pending ? [idToBytes(state.pending.change, 'change'), state.pending.pid, (state.pending.earlier || []).map((e) => [idToBytes(e.change, 'change'), e.pid])] : null;
  fs.writeFileSync(tmp, encode([LAYOUT, storeId, state.line, state.base ? idToBytes(state.base, 'change') : null, state.scope.prefix || '', state.scope.only || null, String(state.seen), [...(state.absent || [])].sort(byBytes), rows, pending, state.readOnly ? 1 : 0]));
  fs.renameSync(tmp, file);
}

// The stamp of a file as the state keeps it.
// ctime: the time the system last changed anything about the file. A program can set the
// "written" time of a file back with the usual call. This one it cannot set that way on
// Linux and macOS; on Windows (NTFS) a program that means to can set it as well. So the
// stamp catches every usual tool, and not a program that hides its write on purpose; for
// that there is a read that opens every file (statCache: false).
export function stampOf(stat) {
  return { size: Number(stat.size), mtime: String(stat.mtimeNs), ctime: String(stat.ctimeNs), ino: String(stat.ino) };
}

// Is the file on disk still the one the state remembers? (Same size, same two times, same
// file number, and last touched at least two seconds before it was looked at.)
export function isSame(entry, stat) {
  if (!entry || entry.size !== Number(stat.size) || entry.mtime !== String(stat.mtimeNs) || entry.ctime !== String(stat.ctimeNs) || entry.ino !== String(stat.ino)) return false;
  const newest = BigInt(entry.mtime) > BigInt(entry.ctime) ? BigInt(entry.mtime) : BigInt(entry.ctime);
  return newest + TRUST_AFTER <= BigInt(entry.seen);
}

// The time "now" as the state keeps it (nanoseconds, as text or BigInt).
export function nowNs() {
  return BigInt(Date.now()) * 1000000n;
}

// Is this path inside the part of the project the folder holds?
export function inScope(scope, rel) {
  if (scope.only) return scope.only.includes(rel);
  if (scope.prefix) return rel === scope.prefix || rel.startsWith(`${scope.prefix}/`);
  return true;
}
