// Things marked "restricted".
//
// A builder or an admin marks an item, a folder or a file "restricted". A restricted thing is
// read only by those it was shared with by name (the rule "named-share" of truth/shares.mjs),
// at every height, also by the owner and the top of the tree. The read rule that says so is
// in door/rights.mjs ("restricted"); this file holds the state of the log "restricted" and
// answers whether a point is restricted.
//
// The records (each the signed request itself, truth/ledger.mjs):
//   restricted-add    { kind, id, why }   kind: 'item' (id: the 33-byte id of the item),
//                                         'folder' or 'file' (id: its path, as text)
//   restricted-remove { mark, why }       mark: the 33-byte id of the restricted-add record
// (why: the 33-byte id of the typed reason.) Nothing is erased: a removed mark stays in the
// list with its removal.
//
//   restrictedOf(store, point) -> the mark or null
//       A point is restricted when it names a marked item; when a path it names (its id for a
//       folder or a file; its "folder"; its "file") is a marked file, or lies in a marked
//       folder (compared without letter case, so that "Secret/" does not pass "secret/"); or,
//       for a content, when that content stands at such a path at the head of a line.
//   marksOf(store, { all })    -> [mark] the marks that stand (all: also the removed ones)
//   markOf(store, id)          -> mark | null
//   mark = { id, kind, item, path, at, by (person word), key, why, removed: null |
//            { id, at, by, key, why } }

import { ledgerMemory, safeId } from './ledger.mjs';
import { listRefs } from './refs.mjs';
import { registerOf } from './registry.mjs';
import { cleanPath } from './rights.mjs';

export const RESTRICTED_LOG = 'restricted';
export const MARK_KINDS = Object.freeze(['item', 'folder', 'file']);


const stateOf = ledgerMemory(RESTRICTED_LOG, () => ({ marks: new Map() }), (s, e) => {
  const p = e.payload;
  if (e.kind === 'restricted-add') {
    if (!MARK_KINDS.includes(p.kind)) return;
    const item = p.kind === 'item' ? safeId(p.id, 'record') : null;
    const path = p.kind === 'item' ? null : cleanPath(p.id);
    if (!item && !path) return;
    s.marks.set(e.id, { id: e.id, kind: p.kind, item, path, at: e.time, key: e.who, why: safeId(p.why, 'content'), removed: null });
  } else if (e.kind === 'restricted-remove') {
    const id = safeId(p.mark, 'record');
    const m = id ? s.marks.get(id) : null;
    if (m && !m.removed) m.removed = { id: e.id, at: e.time, key: e.who, why: safeId(p.why, 'content') };
  }
});

const view = (register, m) => ({
  id: m.id,
  kind: m.kind,
  item: m.item,
  path: m.path,
  at: m.at,
  by: register.personOf(m.key),
  key: m.key,
  why: m.why,
  removed: m.removed ? { id: m.removed.id, at: m.removed.at, by: register.personOf(m.removed.key), key: m.removed.key, why: m.removed.why } : null,
});

export function marksOf(store, opts = {}) {
  const register = registerOf(store);
  return [...stateOf(store).marks.values()].filter((m) => opts.all || !m.removed).map((m) => view(register, m));
}

export function markOf(store, id) {
  const m = stateOf(store).marks.get(id);
  return m ? view(registerOf(store), m) : null;
}

// The marks that stand, sorted for the look-ups: by item, by file path, by folder path.
const looks = new WeakMap(); // state -> { n, items, files, folders }
function lookOf(state) {
  const n = [...state.marks.values()].filter((m) => !m.removed).length;
  const had = looks.get(state);
  if (had && had.n === n && had.size === state.marks.size) return had;
  const items = new Map();
  const files = new Map();
  const folders = [];
  for (const m of state.marks.values()) {
    if (m.removed) continue;
    if (m.kind === 'item') items.set(m.item, m);
    else if (m.kind === 'file') files.set(m.path.toLowerCase(), m);
    else folders.push(m);
  }
  const look = { n, size: state.marks.size, items, files, folders };
  looks.set(state, look);
  return look;
}

function markOfPath(look, path) {
  const p = cleanPath(path);
  if (!p) return null;
  const low = p.toLowerCase();
  const file = look.files.get(low);
  if (file) return file;
  for (const m of look.folders) {
    const f = m.path.toLowerCase();
    if (low === f || low.startsWith(`${f}/`)) return m;
  }
  // A folder that holds a marked file is not marked itself: only the file is.
  return null;
}

// The contents that stand at a marked path at the head of a line: content id -> mark. Worked
// out again when the marks or a line moved. (A version of such a file from before it was
// moved under the mark, fetched by its id alone, is not found here.)
const contents = new WeakMap(); // state -> { n, size, moves, refs, map }
function contentsOf(store, state, look) {
  const moves = store.records.head('moves').seq;
  const had = contents.get(state);
  if (had && had.n === look.n && had.size === look.size && had.moves === moves) return had.map;
  const map = new Map();
  const paths = [...look.files.values(), ...look.folders];
  if (paths.length) {
    for (const ref of listRefs(store)) {
      if (!ref.target || !store.change(ref.target)) continue;
      const root = store.rootOf(ref.target);
      for (const f of store.trees.list(root)) {
        const m = markOfPath(look, f.path);
        if (m && !map.has(f.hash)) map.set(f.hash, m);
      }
    }
  }
  contents.set(state, { n: look.n, size: look.size, moves, map });
  return map;
}

// Is this point restricted? Returns the mark that makes it so (as marksOf shows it), or null.
export function restrictedOf(store, point) {
  if (!point || typeof point.kind !== 'string') return null;
  const state = stateOf(store);
  if (!state.marks.size) return null;
  const look = lookOf(state);
  if (!look.n) return null;
  let m = null;
  if (point.kind === 'item' && typeof point.id === 'string') m = look.items.get(point.id) || null;
  if (!m && typeof point.item === 'string') m = look.items.get(point.item) || null;
  const paths = [];
  if ((point.kind === 'folder' || point.kind === 'file') && typeof point.id === 'string') paths.push(point.id);
  if (typeof point.folder === 'string') paths.push(point.folder);
  if (typeof point.file === 'string') paths.push(point.file);
  for (const p of paths) {
    if (m) break;
    m = markOfPath(look, p);
  }
  if (!m && point.kind === 'content' && typeof point.id === 'string' && (look.files.size || look.folders.length)) m = contentsOf(store, state, look).get(point.id) || null;
  return m ? view(registerOf(store), m) : null;
}
