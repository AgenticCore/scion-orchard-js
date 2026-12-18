// Small helpers of the upkeep for the files of a store folder: walking a folder, sizes on
// disk by part, the marks of writers that are gone, copying a file in blocks.
//
// A folder is walked with a list of its own, never by calling a function in itself, so no
// depth of folders can overflow the stack. Links are never followed: a link inside a store
// folder is counted as what it is and never read through.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';

// Every file under dir: [{ rel ("/"-separated), full, size, link }], sorted by rel.
export function walkFiles(dir) {
  const out = [];
  const todo = [''];
  while (todo.length) {
    const rel = todo.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') continue; // gone meanwhile
      throw err;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(dir, ...r.split('/'));
      if (e.isDirectory()) todo.push(r);
      else {
        let size = 0;
        try {
          size = fs.lstatSync(full).size;
        } catch {
          continue; // gone meanwhile
        }
        out.push({ rel: r, full, size, link: e.isSymbolicLink() });
      }
    }
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

// Which part of a store a file belongs to, by its place in the folder.
export function partOf(rel) {
  if (rel === 'store.json') return 'store';
  if (/^records\.sqlite(-wal|-shm|-journal)?$/.test(rel)) return 'records';
  if (/^derived\.sqlite(-wal|-shm|-journal)?$/.test(rel)) return 'derived';
  if (/^files\/packs\/p\d{6}\.pack$/.test(rel)) return 'packs';
  if (/^files\/packs\/p\d{6}\.gone$/.test(rel)) return 'packs-leaving';
  if (/^files\/index\.sqlite(-wal|-shm|-journal)?$/.test(rel)) return 'pack-index';
  if (rel === 'files/packs/removed.list' || rel === 'files/packs/next') return 'pack-lists';
  if (rel.startsWith('vault/')) return 'vault';
  if (rel.startsWith('open/')) return 'open';
  return 'other';
}

// Bytes on disk by part: { total, parts: { part: { files, bytes } }, other: [rel] (at most 50) }.
export function diskUse(dir) {
  const parts = {};
  const other = [];
  let total = 0;
  for (const f of walkFiles(dir)) {
    const p = partOf(f.rel);
    parts[p] ||= { files: 0, bytes: 0 };
    parts[p].files += 1;
    parts[p].bytes += f.size;
    total += f.size;
    if (p === 'other' && other.length < 50) other.push(f.rel);
  }
  return { total, parts, other };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// The marks of writers that are gone: a writer leaves a mark in <store>/open while it has the
// store open (truth/store.mjs). A mark whose process is gone says that a writer died there;
// the next writer that opens the store verifies the records first. The marks of this very
// process are counted as live (this process cannot tell its own open handles apart here).
export function staleMarkers(dir) {
  let names;
  try {
    names = fs.readdirSync(path.join(dir, 'open'));
  } catch {
    return [];
  }
  return names.filter((name) => {
    const pid = Number(name.split('-')[0]);
    return Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && !alive(pid);
  }).sort();
}

// Is the process that wrote a half-written file gone?
export function processGone(pid) {
  return Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && !alive(pid);
}

const BLOCK = 1024 * 1024;
// SQLite keeps its locks on the bytes from 1 GiB on (the "pending byte" and the 510 bytes
// after it). That place never holds data; on Windows a read of it can be refused while
// another program holds a lock. A copy of a SQLite file writes zeros there instead.
const LOCK_FROM = 0x40000000;
const LOCK_TO = LOCK_FROM + 512;

// Copies one file in blocks, from beginning to end as it is at the time of reading, into a
// new file (never over one), and makes it durable. deadline: a time after which it stops
// (USAGE is never right here: BUSY says "try again later"). Returns the bytes copied.
export function copyFile(from, to, { deadline = Infinity, sqlite = false } = {}) {
  const src = fs.openSync(from, 'r');
  let dst;
  try {
    dst = fs.openSync(to, 'wx');
    const block = Buffer.allocUnsafe(BLOCK);
    let pos = 0;
    for (;;) {
      if (Date.now() > deadline) fail('BUSY', 'the copy took longer than its time limit; try again when the machine is less busy, or give a longer time limit');
      let want = BLOCK;
      if (sqlite && pos < LOCK_TO && pos + want > LOCK_FROM) {
        if (pos < LOCK_FROM) want = LOCK_FROM - pos;
        else {
          // the lock bytes: zeros, if the file reaches that far
          const size = fs.fstatSync(src).size;
          if (size <= pos) break;
          const n = Math.min(LOCK_TO, size) - pos;
          fs.writeSync(dst, Buffer.alloc(n), 0, n, pos);
          pos += n;
          continue;
        }
      }
      const n = fs.readSync(src, block, 0, want, pos);
      if (n === 0) break;
      let off = 0;
      while (off < n) off += fs.writeSync(dst, block, off, n - off, pos + off);
      pos += n;
    }
    fs.fsyncSync(dst);
    return pos;
  } finally {
    fs.closeSync(src);
    if (dst !== undefined) fs.closeSync(dst);
  }
}

// The sha256 of a file, read in blocks: { size, sha256 (hex) }.
export function hashFile(file) {
  const h = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const block = Buffer.allocUnsafe(BLOCK);
    let size = 0;
    for (;;) {
      const n = fs.readSync(fd, block, 0, BLOCK, size);
      if (n === 0) break;
      h.update(block.subarray(0, n));
      size += n;
    }
    return { size, sha256: h.digest('hex') };
  } finally {
    fs.closeSync(fd);
  }
}

// Makes a new name in a folder durable, where the system allows it.
export function syncFolder(dir) {
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // Windows cannot sync a folder; there the file system does it by itself.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Waits a short time without a timer (for a rename that another program holds up for a moment).
export function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Renames a folder. On Windows a folder that another program (a virus scanner, the search
// index) has just looked into can refuse a rename for a moment: tried again for up to 5 s.
export function renameFolder(from, to) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (i >= 50 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      pause(100);
    }
  }
}

// Removes a folder of the upkeep's own making (a half-written backup or restore).
export function removeFolder(dir) {
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      return;
    } catch {
      pause(100);
    }
  }
}

// A folder that may receive a backup or a restore: it does not exist, or it is empty.
// Returns true when it exists (empty).
export function emptyOrAbsent(dir, what) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    if (err.code === 'ENOTDIR') fail('EXISTS', `${dir} is a file; ${what} goes into a new or empty folder`);
    throw err;
  }
  if (names.includes('store.json')) fail('EXISTS', `a store is in ${dir} already; ${what} never writes over a store. Give a new or empty folder`);
  if (names.length) fail('EXISTS', `${dir} is not empty; ${what} goes into a new or empty folder only`);
  return true;
}
