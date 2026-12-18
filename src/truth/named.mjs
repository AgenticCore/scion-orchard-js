// Named versions: a name such as "v1.2" that points to one change.
//
// A named version is guarded like every forced move of a guarded line: once it is set, only
// the owner moves it or removes it, and it never moves by itself. It is added by the owner,
// or by a person who holds the right "code" in a code store (in
// a store of another class only the owner adds one).
//
// The records are in the log "named" of the ledger (truth/ledger.mjs), one per act, each the
// signed request whole:
//   named-add     { name, change, why }
//   named-move    { name, change, why }
//   named-remove  { name, why }
//   named-import  { name, change, why, tagger, object }  a tag of a Git history, brought in
//                 by its import; tagger: the content of who made the tag in Git as written, or
//                 null; object: the content that keeps the Git tag object of an annotated tag
//                 (doors/git/origin.mjs), or null / left out (a plain tag, or a record written
//                 before the tag object was kept: it goes out as a plain tag)
// (ids are 33 bytes; "why" is the content id of the typed reason.)
//
// The name follows Git's rules for the name of a tag (git check-ref-format), so that it goes
// out and comes in as a Git tag with the same name (the Git door builds that
// on namedVersions and namedOf below).
//
// This file only reads. The door writes (door/named.mjs).

import { fail } from '../base/errors.mjs';
import { idFromBytes } from '../base/hash.mjs';
import { ledgerMemory } from './ledger.mjs';
import { privateOwner } from './lines.mjs';
import { readRef, resolve } from './refs.mjs';
import { registerOf } from './registry.mjs';

export const NAMED_KINDS = Object.freeze(['named-add', 'named-move', 'named-remove', 'named-import']);

const optId = (bytes, domain) => {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    return idFromBytes(bytes, domain);
  } catch {
    return null;
  }
};

// The names Git keeps for itself: HEAD and its other names of the same kind (FETCH_HEAD,
// ORIG_HEAD, MERGE_HEAD, …, AUTO_MERGE). These are looked at without regard to upper and
// lower case, because a file system that does not tell them apart takes "head" for "HEAD";
// and every name of capitals that ends in "_HEAD" is one too.
const GIT_OWN_NAME = /^(?:head|fetch_head|orig_head|merge_head|cherry_pick_head|revert_head|bisect_head|rebase_head|auto_merge)$/i;
const GIT_OWN_FORM = /^[A-Z][A-Z_]*_HEAD$/;
// A name that reads as an id: an id of this store (c_…, r_…, y_…, f_…, p_…) or a Git object id.
const ID_SHAPED = /^(?:[a-z]_[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{64})$/i;

// Why a text is not a name for a NEW named version, or null when it is one: the rules of Git
// for the name of a tag, and three of this store, so that a name means one thing:
//   - not a name Git keeps for itself (HEAD …), and not a full Git ref ("refs/…");
//   - not a name that reads as an id (a word with the form of a change id is always that
//     change, so the name could never be used);
//   - not inside the private area of a person (shelf/<person>/…, auto/<person>/…,
//     actor/<person>/…): those names belong to the lines of that person.
// (A name is never the name of a line either: door/named.mjs asks that, and a line is never
// started with the name of a named version: truth/landing.mjs.)
export function tagNameProblem(name) {
  const git = gitTagNameProblem(name);
  if (git) return git;
  if (GIT_OWN_NAME.test(name) || GIT_OWN_FORM.test(name)) return `"${name}" is a name Git keeps for itself`;
  if (name.startsWith('refs/')) return 'a name does not start with "refs/": Git would read it as the full name of a branch or a tag';
  if (ID_SHAPED.test(name)) return 'the name reads as an id (of a change, a record, a key, a content, or a Git commit); give it a name made of words or numbers, such as v1.2';
  if (privateOwner(name) !== null) return 'the name stands in the private area of a person (shelf/…, auto/…, actor/…); those names belong to that person\'s own lines';
  return null;
}

// Why a text is not a name Git takes for a tag, or null when it is one.
export function gitTagNameProblem(name) {
  if (typeof name !== 'string' || name.length === 0) return 'a name is needed';
  if (name.length > 200) return 'a name is at most 200 characters';
  if (!name.isWellFormed()) return 'the name is not well-formed text';
  if (name === '@') return 'the name "@" alone is not allowed';
  // ASCII control characters, space, and ~ ^ : ? * [ \ are not allowed anywhere.
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return 'a name holds no space, no control character and none of ~ ^ : ? * [ \\';
  if (name.includes('..')) return 'a name holds no ".."';
  if (name.includes('@{')) return 'a name holds no "@{"';
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return 'a name does not start or end with "/", and holds no "//"';
  if (name.endsWith('.')) return 'a name does not end with "."';
  for (const part of name.split('/')) {
    if (part.startsWith('.')) return 'no part of a name starts with "."';
    if (part.endsWith('.lock')) return 'no part of a name ends with ".lock"';
  }
  if (name.startsWith('-')) return 'a name does not start with "-"';
  return null;
}

// The one check of the name of a new named version (named add, and the tags an import of a
// Git history brings in): tagNameProblem. opts.given: the name of a version that may be
// there already (named move, named remove): only Git's rules, so that a name given before
// these rules can still be moved or removed by the owner.
export function checkTagName(name, opts = {}) {
  const git = gitTagNameProblem(name);
  if (git) fail('USAGE', `"${String(name).slice(0, 80)}" is not a name for a version: ${git} (the rules of Git for a tag)`);
  const why = opts.given ? null : tagNameProblem(name);
  if (why) fail('USAGE', `"${String(name).slice(0, 80)}" is not a name for a version: ${why}`);
  return name;
}

const stateOf = ledgerMemory('named', () => new Map(), (state, entry) => {
  if (!NAMED_KINDS.includes(entry.kind)) return;
  const name = entry.payload.name;
  if (typeof name !== 'string') return;
  let n = state.get(name);
  if (!n) {
    n = { name, live: false, change: null, key: null, time: null, imported: null, events: [] };
    state.set(name, n);
  }
  const change = optId(entry.payload.change, 'change');
  if (entry.kind === 'named-add' || entry.kind === 'named-import') {
    n.live = true;
    n.change = change;
    n.key = entry.who;
    n.time = entry.time;
    n.imported = entry.kind === 'named-import' ? Object.freeze({ tagger: optId(entry.payload.tagger, 'content'), object: optId(entry.payload.object, 'content') }) : null;
  } else if (entry.kind === 'named-move') {
    n.change = change;
    // The tag object of an imported annotated tag names the commit it was made on: on
    // another change it would be another tag object, so a moved name goes out as a plain tag.
    if (n.imported && n.imported.object) n.imported = Object.freeze({ ...n.imported, object: null });
  } else n.live = false;
  n.events.push(Object.freeze({ id: entry.id, kind: entry.kind, who: entry.who, time: entry.time, change, why: optId(entry.payload.why, 'content') }));
});

// The named versions that are there now: [{ name, change, by: person word, key, time,
// imported }], sorted by name. by and key: who added it (for an imported tag: the
// importer); time: when (the door's time). imported: null, or { tagger: the content id of
// who made the tag in Git as written, or null for a plain tag; object: the content id that
// keeps its Git tag object, or null } for a tag brought in by an import of a Git history
// ("imported, not proved").
export function namedVersions(store) {
  const register = registerOf(store);
  return [...stateOf(store).values()]
    .filter((n) => n.live)
    .map((n) => ({ name: n.name, change: n.change, by: register.personOf(n.key), key: n.key, time: n.time, imported: n.imported }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// One named version that is there now, or null: { name, change, by, key, time, imported }.
export function namedOf(store, name) {
  const n = stateOf(store).get(name);
  if (!n || !n.live) return null;
  return { name: n.name, change: n.change, by: registerOf(store).personOf(n.key), key: n.key, time: n.time, imported: n.imported };
}

// Every record of a name, also after it was removed: [{ id, kind, who, time, change, why }].
export function namedHistory(store, name) {
  const n = stateOf(store).get(name);
  return n ? [...n.events] : [];
}

// THE ONE LOOKUP OF A VERSION that a person names (--at, --from, --to, or a version given as
// an argument): a line name, a named version or a change id. Every command that takes a
// version asks this function, so a word means the same in all of them.
// A word with the full form of a change id is that change (no name can have that form:
// tagNameProblem above); else a line of that name; else a named version of that name (a
// named version never takes the name of a line, and a line is never started with the name
// of a named version, so the two cannot both answer).
export function resolveAny(store, word) {
  if (typeof word !== 'string' || word === '') fail('USAGE', 'name a version: a line, a named version or a change id');
  if (/^c_[0-9a-f]{64}$/.test(word)) return resolve(store, word);
  let ref = null;
  try {
    ref = readRef(store, word);
  } catch {
    ref = null;
  }
  if (ref && ref.target) return ref.target;
  const n = namedOf(store, word);
  if (n) {
    if (!store.change(n.change)) fail('UNKNOWN', `the named version "${word}" points to ${n.change}, which is not in this store`);
    return n.change;
  }
  if (ref) fail('UNKNOWN', `the line "${word}" was removed; "orchard line restore ${word}" brings it back`);
  fail('UNKNOWN', `there is no line, named version or change "${String(word).slice(0, 80)}"`);
}
