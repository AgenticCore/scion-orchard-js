// Removing from the working folder the files the project does not know
// ("tidy plan" and "tidy"). This is the folder of one person only; the "cleanup"
// is an admin's act on the store.
//
// A file the project does not know: in the folder, not in the version the folder was built
// on, and not a file the folder read in (offered or landed). Never:
//   - a file an ignore rule protects (the reading skips it: work/ignore.mjs, read.mjs walk);
//   - anything in ".orchard" or ".git" (never read);
//   - anything through a link: a link is never followed; a link the project does not know
//     is removed itself, never what it points to; and a file is removed only when the folder
//     it lies in is, on disk, the very folder under the working folder (no link or junction
//     on the way).
// "tidy plan" lists them and removes nothing. "tidy" with "yes" removes exactly what a
// fresh plan lists; without it, it only lists. Folders are not removed.

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { loadState, stateFileOf } from './folder-state.mjs';
import { walk } from './read.mjs';

// Returns { folder, base, files: [{ path, kind, size }], ignored: number }.
export function tidyPlan(store, folder) {
  const root = path.resolve(folder);
  const state = loadState(stateFileOf(root), store.id);
  if (!state.known) fail('USAGE', `${root} is not a working folder of this store (it was never checked out or read from it); nothing is listed`);
  if (state.pending) fail('DIRTY', `a checkout of ${root} was cut short; run the checkout again first`);
  const known = new Set(state.files.keys());
  if (state.base) for (const f of store.trees.list(store.rootOf(state.base))) known.add(f.path);
  for (const rel of state.absent || []) known.add(rel);
  const found = walk(root, true);
  const files = found.items.filter((i) => !known.has(i.rel)).map((i) => ({ path: i.rel, kind: i.kind, size: Number(i.stat.size) }));
  return { folder: root, base: state.base, files, ignored: found.ignored.length };
}

const sameDir = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

// Removes what a fresh plan lists. Returns { folder, removed: [paths], notRemoved: [{ path, why }] }.
export function tidyFolder(store, folder) {
  const plan = tidyPlan(store, folder);
  const root = plan.folder;
  const realRoot = fs.realpathSync.native(root);
  const removed = [];
  const notRemoved = [];
  for (const f of plan.files) {
    const parts = f.path.split('/');
    const full = path.join(root, ...parts);
    let dir;
    try {
      dir = fs.realpathSync.native(path.dirname(full));
    } catch {
      notRemoved.push({ path: f.path, why: 'its folder is gone' });
      continue;
    }
    if (!sameDir(dir, path.join(realRoot, ...parts.slice(0, -1)))) {
      notRemoved.push({ path: f.path, why: 'a link or a junction stands on the way to it; nothing is removed through a link' });
      continue;
    }
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      notRemoved.push({ path: f.path, why: 'it is gone already' });
      continue;
    }
    if (stat.isDirectory()) {
      notRemoved.push({ path: f.path, why: 'it is a folder now' });
      continue;
    }
    try {
      if (stat.isSymbolicLink()) {
        try {
          fs.unlinkSync(full);
        } catch {
          // Windows: a link to a folder is taken away as a folder (the link itself only)
          fs.rmdirSync(full);
        }
      } else fs.unlinkSync(full);
      removed.push(f.path);
    } catch (err) {
      notRemoved.push({ path: f.path, why: `the system did not let it be removed (${err.code || err.message})` });
    }
  }
  return { folder: root, removed, notRemoved };
}
