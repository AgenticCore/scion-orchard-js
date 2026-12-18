// Opens the storage of one store by the names of its backends. This is the one place that
// knows which backends exist; everything above uses only the two contracts.
//
// Built in: records "sqlite" (the SQLite built into Node), files "packs" (a folder of pack files).
// A backend for big installs (PostgreSQL, S3-style storage) is added here when it exists.

import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { FILES_METHODS, RECORDS_METHODS, assertBackend } from './contract.mjs';
import { PackFiles } from './files-packs.mjs';
import { SqliteRecords } from './records-sqlite.mjs';

export const DEFAULT_BACKENDS = Object.freeze({ records: 'sqlite', files: 'packs' });

const RECORDS = {
  sqlite: (dir, name, opts) => new SqliteRecords(name === ':memory:' ? name : path.join(dir, `${name}.sqlite`), opts),
};

const FILES = {
  packs: (dir, opts) => new PackFiles(path.join(dir, 'files'), opts),
};

export function openRecords(backend, dir, name, opts = {}) {
  const make = RECORDS[backend];
  if (!make) fail('BAD_FORMAT', `this program has no records backend named "${backend}"`);
  return assertBackend(make(dir, name, opts), RECORDS_METHODS, 'records');
}

export function openFiles(backend, dir, opts = {}) {
  const make = FILES[backend];
  if (!make) fail('BAD_FORMAT', `this program has no file backend named "${backend}"`);
  return assertBackend(make(dir, opts), FILES_METHODS, 'file store');
}
