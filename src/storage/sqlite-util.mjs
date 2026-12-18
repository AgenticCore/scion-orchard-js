// Small helpers shared by the two default backends, which both keep a SQLite file.

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

// Opens a SQLite file.
//
// readOnly: the handle cannot change any data. It still sees what writers in other processes
// commit while it is open. For that, SQLite keeps two small side files beside the data file
// (-shm and -wal); they hold no data of their own.
//
// immutable (only together with readOnly): for a store that nobody can be writing to: a
// backup, a copy on read-only media. Nothing at all is written into the folder, not even the
// side files. It must never be used beside a live writer: the handle would not see new rows
// and could read half-written pages. It is refused
// when a write-ahead file with content is waiting, because that content would be ignored.
export function openSqlite(file, { readOnly = false, immutable = false } = {}) {
  if (!readOnly) return new DatabaseSync(file);
  if (!immutable) return new DatabaseSync(file, { readOnly: true });
  const wal = `${file}-wal`;
  if (fs.existsSync(wal) && fs.statSync(wal).size > 0) return new DatabaseSync(file, { readOnly: true });
  return new DatabaseSync(`${pathToFileURL(file).href}?immutable=1`, { readOnly: true });
}

export function isBusy(err) {
  return Boolean(err) && (err.errcode === 5 || err.errcode === 6 || /database is locked|SQLITE_BUSY/i.test(String(err.message)));
}

// Makes a new file name in a folder safe against power loss, where the system allows it.
export function syncDir(dir) {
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
