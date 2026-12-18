// The design asset store.
//
// A design asset store is a store of class "internal" that holds large design files. The intake
// stores a large file by hash, in pieces, and a clone fetches its bytes when it is opened.
// What this area adds, in the log "assets" of the ledger:
//
//   asset-state  { path, content, state, why, team }   the state of one version of an asset
//                (a content at that path): working, approved or archived. The first state of
//                a path names the team that holds the asset ("team"); later ones name the
//                same team or none.
//   asset-lock   { path, minutes, why }   the edit lock of a path, held by the person who
//                signed, for that many minutes from the door's time
//   asset-unlock { path, why }            the lock is released before its time
//   asset-end    { path, until, why }     the end date of an asset (until: ms; null takes it
//                off)
// (path: text; content: a 33-byte content id; why: the 33-byte content id of the typed
// reason; team: a word; minutes, until: whole numbers.)
//
// What is worked out when it is read (time is handed in, never written by a timer):
//   - A version that has no state record is "working".
//   - An asset past its end date counts as archived, every version of it, and
//     drops out of the normal list; nothing is deleted.
//   - A lock stands from its record for its minutes, but never longer than the setting
//     "assets.lock_minutes" of the rule book as it is now; after that it is gone. Nothing is
//     written when it ends.
//
// Who may do what is judged by the door (door/assets.mjs). This file only reads.

import { fail } from '../base/errors.mjs';
import { idFromBytes } from '../base/hash.mjs';
import { isPath } from '../base/paths.mjs';
import { isWord, ledgerMemory } from './ledger.mjs';
import { listRefs, readRef } from './refs.mjs';
import { registerOf } from './registry.mjs';
import { rulesOf } from './rulebook.mjs';

export const ASSETS_LOG = 'assets';
export const ASSET_STATES = Object.freeze(['working', 'approved', 'archived']);
export const ASSET_KINDS = Object.freeze(['asset-state', 'asset-lock', 'asset-unlock', 'asset-end']);
export const ASSET_CLASS = 'internal';
const MINUTE = 60 * 1000;

// The key of a path: the store holds no two paths that differ only in upper and lower case.
export const pathKey = (path) => path.toLowerCase();

export function assetPathIn(text, what = 'the path of the asset') {
  if (typeof text !== 'string' || !isPath(text)) fail('USAGE', `${what} is a path of a file in the store, such as brand/logo.psd (no leading or trailing "/", no "." or ".." part)`);
  return text;
}

const optId = (bytes, domain) => {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    return idFromBytes(bytes, domain);
  } catch {
    return null;
  }
};

const fresh = () => new Map(); // path key -> asset
// Beside each state: content id -> the path keys whose state records name it (built by the
// same fold, so the read rule looks a content up without a walk of the history).
const contentIndex = new WeakMap();

function assetOf(state, path) {
  const key = pathKey(path);
  let a = state.get(key);
  if (!a) {
    a = { path, team: null, versions: new Map(), lock: null, end: null, events: [] };
    state.set(key, a);
  }
  return a;
}

const stateOf = ledgerMemory(ASSETS_LOG, fresh, (state, entry) => {
  if (!ASSET_KINDS.includes(entry.kind)) return;
  const p = entry.payload;
  if (typeof p.path !== 'string' || !isPath(p.path)) return;
  const a = assetOf(state, p.path);
  const why = optId(p.why, 'content');
  a.events.push(Object.freeze({ id: entry.id, kind: entry.kind, who: entry.who, time: entry.time, why }));
  if (entry.kind === 'asset-state') {
    const content = optId(p.content, 'content');
    if (!content || !ASSET_STATES.includes(p.state)) return;
    if (!a.team && isWord(p.team)) a.team = p.team;
    a.versions.set(content, { content, state: p.state, id: entry.id, who: entry.who, time: entry.time, why });
    let index = contentIndex.get(state);
    if (!index) {
      index = new Map();
      contentIndex.set(state, index);
    }
    if (!index.has(content)) index.set(content, new Set());
    index.get(content).add(pathKey(p.path));
  } else if (entry.kind === 'asset-lock') {
    if (!Number.isSafeInteger(p.minutes) || p.minutes < 1) return;
    a.lock = { id: entry.id, key: entry.who, since: entry.time, minutes: p.minutes, why };
  } else if (entry.kind === 'asset-unlock') {
    a.lock = null;
  } else if (entry.kind === 'asset-end') {
    a.end = Number.isSafeInteger(p.until) ? { until: p.until, id: entry.id, who: entry.who, time: entry.time, why } : null;
  }
});

// ── Reading ─────────────────────────────────────────────────────────────────

const personOf = (store, key) => (key ? registerOf(store).personOf(key) : null);

// The lock that stands on a path now, or null: { id, path, holder (person word), key, since,
// until, why }.
function lockNow(store, a, now) {
  if (!a || !a.lock) return null;
  const most = rulesOf(store)['assets.lock_minutes'];
  const until = a.lock.since + Math.min(a.lock.minutes, most) * MINUTE;
  if (now >= until) return null;
  return { id: a.lock.id, path: a.path, holder: personOf(store, a.lock.key), key: a.lock.key, since: a.lock.since, until, why: a.lock.why };
}

export const isEnded = (a, now) => Boolean(a && a.end && now >= a.end.until);

// The state of one version as it counts now: past the end date every version is archived.
function versionState(a, content, now) {
  if (isEnded(a, now)) return 'archived';
  const v = a ? a.versions.get(content) : null;
  return v ? v.state : 'working';
}

function view(store, a, now) {
  const versions = [...a.versions.values()].sort((x, y) => x.time - y.time || (x.id < y.id ? -1 : 1));
  let approved = null;
  if (!isEnded(a, now)) {
    for (const v of versions) if (v.state === 'approved' && (!approved || v.time >= approved.time)) approved = v;
  }
  return {
    path: a.path,
    team: a.team,
    end: a.end ? { until: a.end.until, by: personOf(store, a.end.who), at: a.end.time, why: a.end.why } : null,
    ended: isEnded(a, now),
    lock: lockNow(store, a, now),
    approved: approved ? approved.content : null,
    versions: versions.map((v) => ({ content: v.content, state: versionState(a, v.content, now), set: v.state, by: personOf(store, v.who), at: v.time, why: v.why })),
  };
}

// One asset as it stands now, or null.
//   { path, team, end, ended, lock, approved (content id of the newest approved version, or
//     null), versions: [{ content, state (as it counts now), set (as recorded), by, at, why }] }
export function assetAt(store, path, now) {
  const a = stateOf(store).get(pathKey(path));
  return a ? view(store, a, now) : null;
}

// Every asset that holds a team (a version was given a state), sorted by path.
export function assets(store, now) {
  return [...stateOf(store).values()]
    .filter((a) => a.team)
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
    .map((a) => view(store, a, now));
}

// The state of one version of an asset, as it counts now ('working' when none was set).
export function stateOfVersion(store, path, content, now) {
  return versionState(stateOf(store).get(pathKey(path)) || null, content, now);
}

// Was a state recorded for this version? (A version with none is "working" by itself.)
export function hasState(store, path, content) {
  const a = stateOf(store).get(pathKey(path));
  return Boolean(a && a.versions.has(content));
}

// The lock that stands on a path now, or null.
export function lockOn(store, path, now) {
  const a = stateOf(store).get(pathKey(path));
  return lockNow(store, a || null, now);
}

// Every lock that stands now, sorted by path.
export function locksNow(store, now) {
  const out = [];
  for (const a of stateOf(store).values()) {
    const l = lockNow(store, a, now);
    if (l) out.push(l);
  }
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

// THE EDIT LOCK AT THE DOOR (door/checks.mjs calls this for every path of a change): while
// a lock stands, a change to that path by anyone but the holder is refused. who: the key
// row of the signer. The lock is the holder's as a person: their own keys (and the AI
// actors they answer for) still write.
export function checkLock(store, who, path, now) {
  if (!store.records.head(ASSETS_LOG).seq) return;
  const l = lockOn(store, path, now);
  if (!l || (who && l.holder && who.person === l.holder)) return;
  fail('NOT_ALLOWED', `"${path}" is locked for editing by ${l.holder || 'another person'} until ${new Date(l.until).toISOString()}; a second writer is refused. Ask them to release it, or wait until the lock ends (a Lead above them or an admin can release it: orchard asset unlock)`);
}

// Did this content stand at this path on a line of the store? Looked for at the heads of
// the lines first, then back along their first parents (at most `reach` changes in all).
export function stoodAt(store, path, content, reach = 5000) {
  const refs = listRefs(store).filter((r) => r.target);
  for (const r of refs) {
    const root = store.rootOf(r.target);
    const at = root ? store.trees.get(root, path) : null;
    if (at && at.hash === content) return true;
  }
  const seen = new Set();
  let left = reach;
  for (const r of refs) {
    let cur = r.target;
    while (cur && left > 0 && !seen.has(cur)) {
      seen.add(cur);
      left -= 1;
      const c = store.change(cur);
      if (!c) break;
      if (c.entries.some((e) => e.path === path && e.hash === content)) return true;
      cur = c.parents[0] || null;
    }
  }
  return false;
}

// For the read rule "asset-working" (door/assets.mjs): the assets a point of the kind
// "file" or "content" is a version of, each with the state that version counts as now:
// [{ path, team, state }]. Worked out from the state in memory only (no walk of the history).
//   file     id: the path. The version is point.content when given; else the newest version
//            that has a state record.
//   content  id: the content id. With a folder (the path it stands at): a version of the
//            asset at that path (a version without a record there counts as "working").
//            Without one: every asset whose state records name this content.
// A path with no state record is no asset; a content no state record names, read without a
// folder, is no asset version.
export function assetVersionsOf(store, point, now) {
  if (!store.records.head(ASSETS_LOG).seq) return [];
  const state = stateOf(store);
  const one = (a, content) => (a && a.team && a.versions.size ? [{ path: a.path, team: a.team, state: versionState(a, content, now) }] : []);
  if (point.kind === 'file') {
    if (typeof point.id !== 'string') return [];
    const a = state.get(pathKey(point.id));
    if (!a || !a.team || !a.versions.size) return [];
    let content = typeof point.content === 'string' ? point.content : null;
    if (!content) {
      let newest = null;
      for (const v of a.versions.values()) if (!newest || v.time >= newest.time) newest = v;
      content = newest.content;
    }
    return one(a, content);
  }
  if (point.kind !== 'content' || typeof point.id !== 'string') return [];
  if (typeof point.folder === 'string') return one(state.get(pathKey(point.folder)), point.id);
  const keys = (contentIndex.get(state) || new Map()).get(point.id);
  if (!keys) return [];
  const out = [];
  for (const key of keys) out.push(...one(state.get(key), point.id));
  return out;
}

// The content at a path at the head of a line, or null.
export function contentAt(store, line, path) {
  const ref = readRef(store, line);
  if (!ref || !ref.target) return null;
  const root = store.rootOf(ref.target);
  const at = root ? store.trees.get(root, path) : null;
  return at && at.hash && at.mode !== 4 && at.mode !== 'dir' ? at.hash : null;
}
