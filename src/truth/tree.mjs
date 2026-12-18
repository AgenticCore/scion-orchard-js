// Folder listings ("tree", format 1). They are worked out from the change records and are
// never truth: they live in the derived store and can be deleted and built again.
//
// One listing = the names in one folder, sorted by name bytes:
//   encode([[name, mode, hash], …])     mode: 0 file, 1 executable file, 2 symbolic link,
//                                             3 link to a commit of another repository, 4 folder
// The hash of a folder entry is the id of its own listing. So two equal folders have the
// same id, and comparing two versions of a project skips every folder that did not change.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes } from '../base/hash.mjs';
import { byBytes, splitPath } from '../base/paths.mjs';
import { squeeze, unsqueeze } from '../storage/codec.mjs';
import { applyDelta, makeDelta } from '../storage/delta.mjs';
import { MODES } from './change.mjs';

export const TREE_FORMAT = 1;
const DIR = 4;
const MAX_TREE_DEPTH = 24; // longest chain of differences before a listing is stored whole again
const MODE_NAMES = ['file', 'exec', 'link', 'gitlink', 'dir'];

export function encodeTree(node) {
  const rows = [...node].sort((a, b) => byBytes(a[0], b[0])).map(([name, e]) => [name, e.mode, idToBytes(e.hash, e.mode === DIR ? 'tree' : 'content')]);
  const bytes = encode(rows);
  return { id: idOf('tree', bytes), bytes };
}

export function decodeTree(bytes) {
  const node = new Map();
  for (const [name, mode, hash] of decode(bytes)) node.set(name, { mode, hash: idFromBytes(hash, mode === DIR ? 'tree' : 'content') });
  return node;
}

// Keys and values of the derived store are kept short (a private layout): the key of a
// root is the 32 hash bytes of the change id in base64url (43 letters, not 66), and a root
// is kept as 33 bytes. The key of a folder listing is the first 20 hash bytes of its id (27
// letters): a listing is checked against its whole id whenever it is read, so a shorter
// key can never give a wrong listing, and 160 bits do not meet by chance or by work.
const shortKey = (id, domain) => idToBytes(id, domain).subarray(1).toString('base64url');
const TREE_KEY_BYTES = 20;
const treeKey = (id) => idToBytes(id, 'tree').subarray(1, 1 + TREE_KEY_BYTES).toString('base64url');

// The "root" map of the derived store: change id -> its root folder listing (none = no files).
export function readRoot(derived, changeId) {
  const row = derived.get('root', shortKey(changeId, 'change'));
  if (!row) return undefined;
  return row.value.length ? idFromBytes(row.value, 'tree') : null;
}

export function writeRoot(derived, changeId, rootId) {
  derived.set('root', shortKey(changeId, 'change'), rootId ? idToBytes(rootId, 'tree') : Buffer.alloc(0));
}

// Trees are read and written through a small holder, so that many steps share one cache.
export class Trees {
  constructor(derived) {
    this.derived = derived;
    this.cache = new Map();
  }

  // How a listing sits in the derived store (a private layout, see DERIVED_LAYOUT in store.mjs):
  //   00, codec, squeezed bytes                      the whole listing
  //   01, depth, key of the base (20 bytes), delta   a small difference from the listing
  //                                                  this folder had before
  // One change of one file rewrites the listings of the folders above it. Stored whole, that
  // was several thousand bytes per change; as differences it is about a hundred per folder.
  // What is remembered is kept under the same short key as in the store.
  load(id) {
    if (!id) return new Map();
    let node = this.cache.get(treeKey(id));
    if (!node) {
      node = decodeTree(this.bytesOf(id));
      this.remember(id, node);
    }
    return node;
  }

  // The bytes of a listing, checked against its id.
  bytesOf(id) {
    const bytes = this.rawAt(treeKey(id), id);
    if (idOf('tree', bytes) !== id) fail('DAMAGED', `folder listing ${id} does not hash to its id; build the derived store again`);
    return bytes;
  }

  // The bytes kept under a key, with every difference applied. Not checked here: the caller
  // checks the end result against the id it asked for, and a wrong base cannot give it.
  rawAt(key, id) {
    const row = this.derived.get('tree', key);
    if (!row) fail('DAMAGED', `folder listing ${id} is missing from the derived store (or a listing it is a difference from); build the derived store again`);
    const v = row.value;
    if (v[0] === 0) return unsqueeze(v[1], v.subarray(2), null);
    if (v[0] !== 1) fail('DAMAGED', `folder listing ${id} is stored in a form this program does not know; build the derived store again`);
    const baseKey = v.subarray(2, 2 + TREE_KEY_BYTES).toString('base64url');
    const cached = this.cache.get(baseKey);
    const base = cached ? encodeTree(cached).bytes : this.rawAt(baseKey, id);
    try {
      return applyDelta(base, v.subarray(2 + TREE_KEY_BYTES));
    } catch {
      fail('DAMAGED', `folder listing ${id} does not fit the listing it is kept as a difference from; build the derived store again`);
    }
  }

  remember(id, node) {
    // Evict the oldest entry when the cache is full (Map preserves insertion order).
    // Clearing the whole cache at once creates a sudden drop in hit rate; one-at-a-time
    // eviction keeps performance steady.
    if (this.cache.size >= 4000) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(treeKey(id), node);
  }

  // base: the id of the listing this folder had before (to store only the difference).
  save(node, base = null) {
    if (node.size === 0) return null;
    const { id, bytes } = encodeTree(node);
    if (this.cache.has(treeKey(id))) return id;
    if (!this.derived.get('tree', treeKey(id))) {
      let value = null;
      if (base && base !== id) {
        const baseRow = this.derived.get('tree', treeKey(base));
        const depth = baseRow ? (baseRow.value[0] === 1 ? baseRow.value[1] : 0) : MAX_TREE_DEPTH;
        if (depth < MAX_TREE_DEPTH) {
          const delta = makeDelta(encodeTree(this.load(base)).bytes, bytes);
          if (delta.length + 2 + TREE_KEY_BYTES < bytes.length * 0.6) value = Buffer.concat([Buffer.from([1, depth + 1]), idToBytes(base, 'tree').subarray(1, 1 + TREE_KEY_BYTES), delta]);
        }
      }
      if (!value) {
        const sq = squeeze(bytes);
        value = Buffer.concat([Buffer.from([0, sq.codec]), sq.data]);
      }
      this.derived.set('tree', treeKey(id), value);
    }
    this.remember(id, node);
    return id;
  }

  // Applies the file entries of one change to a root listing. Returns the new root id (null = no files).
  // Refuses with BAD_PATH what cannot be: deleting what is not there, a file where a folder
  // still has files, a file below a file.
  apply(rootId, entries) {
    const edits = entries.map((entry) => ({ parts: splitPath(entry.path), entry }));
    return this.applyAt(rootId, edits, 0, '');
  }

  applyAt(treeId, edits, depth, where) {
    const node = new Map(this.load(treeId));
    const byName = new Map();
    for (const edit of edits) {
      const name = edit.parts[depth];
      let group = byName.get(name);
      if (!group) byName.set(name, (group = { leaf: null, deeper: [] }));
      if (edit.parts.length === depth + 1) group.leaf = edit.entry;
      else group.deeper.push(edit);
    }
    for (const [name, group] of byName) {
      const at = `${where}${name}`;
      let have = node.get(name);
      const leaf = group.leaf;
      // 1. A delete of the file with this name comes first, so that a folder may take its place.
      if (leaf && !leaf.hash) {
        if (!have) fail('BAD_PATH', `"${at}" cannot be deleted: it is not there`);
        if (have.mode === DIR) fail('BAD_PATH', `"${at}" is a folder; delete the files in it`);
        node.delete(name);
        have = undefined;
      }
      // 2. Changes below this name.
      if (group.deeper.length) {
        if (have && have.mode !== DIR) fail('BAD_PATH', `"${at}" is a file, so nothing can be stored below it`);
        const child = this.applyAt(have ? have.hash : null, group.deeper, depth + 1, `${at}/`);
        if (child) node.set(name, { mode: DIR, hash: child });
        else node.delete(name);
        have = node.get(name);
      }
      // 3. A file with this name.
      if (leaf && leaf.hash) {
        if (have && have.mode === DIR) fail('BAD_PATH', `"${at}" is a folder with files in it, so it cannot become a file`);
        node.set(name, { mode: MODES[leaf.mode || 'file'], hash: leaf.hash });
      }
    }
    return this.save(node, treeId);
  }

  // The entry at a path: { mode, hash } with mode as a word, or null.
  get(rootId, path) {
    const parts = splitPath(path);
    let id = rootId;
    for (let i = 0; i < parts.length; i++) {
      if (!id) return null;
      const e = this.load(id).get(parts[i]);
      if (!e) return null;
      if (i === parts.length - 1) return { mode: MODE_NAMES[e.mode], hash: e.hash };
      if (e.mode !== DIR) return null;
      id = e.hash;
    }
    return null;
  }

  // Every file under a root (or under a folder of it), sorted by path bytes: { path, mode, hash }.
  *list(rootId, under = '') {
    let id = rootId;
    if (under) {
      const e = this.get(rootId, under);
      if (!e) return;
      if (e.mode !== 'dir') {
        yield { path: under, mode: e.mode, hash: e.hash };
        return;
      }
      id = e.hash;
    }
    yield* this.walk(id, under ? `${under}/` : '');
  }

  *walk(id, prefix) {
    if (!id) return;
    // A folder "a" and a file "a.txt": by path bytes "a.txt" comes before "a/x". Names are
    // sorted with the "/" a folder gets, so the whole list is sorted by path.
    const rows = [...this.load(id)].sort((x, y) => byBytes(x[1].mode === DIR ? `${x[0]}/` : x[0], y[1].mode === DIR ? `${y[0]}/` : y[0]));
    for (const [name, e] of rows) {
      if (e.mode === DIR) yield* this.walk(e.hash, `${prefix}${name}/`);
      else yield { path: `${prefix}${name}`, mode: MODE_NAMES[e.mode], hash: e.hash };
    }
  }

  // What differs between two roots: { path, before, after } (each { mode, hash } or null),
  // in no promised order. Folders that are the same are not opened at all.
  *diff(aId, bId, prefix = '') {
    if (aId === bId) return;
    const a = this.load(aId);
    const b = this.load(bId);
    const names = new Set([...a.keys(), ...b.keys()]);
    for (const name of names) {
      const x = a.get(name);
      const y = b.get(name);
      if (x && y && x.mode === y.mode && x.hash === y.hash) continue;
      const path = `${prefix}${name}`;
      const xDir = x && x.mode === DIR;
      const yDir = y && y.mode === DIR;
      if (xDir || yDir) yield* this.diff(xDir ? x.hash : null, yDir ? y.hash : null, `${path}/`);
      const before = x && !xDir ? { mode: MODE_NAMES[x.mode], hash: x.hash } : null;
      const after = y && !yDir ? { mode: MODE_NAMES[y.mode], hash: y.hash } : null;
      if (before || after) yield { path, before, after };
    }
  }

  count(rootId) {
    let n = 0;
    for (const _ of this.list(rootId)) n += 1;
    return n;
  }
}
