// The acts of the named versions: add, move, remove.
//
//   named-add     { name, change, why }   added by the owner, or in a code store by a person
//                                         who holds the right "code" (the reading of 2.2c)
//   named-move    { name, change, why }   only the owner
//   named-remove  { name, why }           only the owner; the change it pointed to stays
//   named-import  { name, change, why, tagger, object }
//                 a tag that is already in a Git history, brought in by an import of that
//                 history: the importer (a key with the right "door-git", also a machine's)
//                 writes it, on a change that came from a Git commit. It is not a new
//                 decision: the person who made the tag in Git made it, and that name is kept
//                 as written (tagger: the content of the tagger line of an annotated tag, or
//                 null for a plain tag), shown "imported, not proved". It gives a machine no
//                 right to name versions: a NEW name is still the owner's or a code person's
//                 (named-add), and an imported name is moved or removed only by the owner.
//                 object: the content that keeps the tag object of an annotated tag byte for
//                 byte (doors/git/origin.mjs encodeGitTag), so that it goes out again as the
//                 same tag object; null (or left out) for a plain tag.
//                 The act is taken ONLY inside an import that runs on this machine (the pass
//                 below), signed by the key of that import, and only for a change that this
//                 import found on its lines (git/<name> and its side lines) or brought in.
//                 Sent by itself (through the server, or by a program that signs it), it is
//                 refused: a machine never names its own work.
//
// A name that was used once and removed is given again only by the owner: giving it again
// would move it. A name never takes the name of a line (so "--at v1.2" means one thing),
// and a line is never started with the name of a named version (truth/landing.mjs).
// A new name passes the one check of truth/named.mjs (checkTagName): Git's rules for a tag,
// no name Git keeps for itself (HEAD …), no name that reads as an id, nothing in the
// private area of a person.

import { fail } from '../base/errors.mjs';
import { idOut } from '../truth/ledger.mjs';
import { checkTagName, namedHistory, namedOf } from '../truth/named.mjs';
import { readRef } from '../truth/refs.mjs';
import { CODE_RIGHT } from '../truth/reviews.mjs';
import { defineAct } from './acts.mjs';
import { plainWords } from './door.mjs';
import { DOOR_GIT } from './imports.mjs';
import { changeOpenTo } from './lines.mjs';
import { openReader } from './reading.mjs';

// opts.given: the name of a version that is there (move, remove): only Git's rules.
function nameOf(ctx, opts = {}) {
  const name = checkTagName(ctx.payload.name, opts);
  plainWords(name, 'the name of the version', ctx.store);
  return name;
}

// THE PASS OF AN IMPORT. The tags of a Git history come in while its import runs, and at no
// other time. doors/git/import.mjs takes the pass once, when it is loaded (a second taker
// is a fault of the program, found when it starts), and runs the tags of one import inside
// duringImport: the store, the key that imports, and the changes the import found on its
// lines or brought in. An import runs in one go, without a pause in which another request
// could come in, so a named-import that comes from anywhere else finds no import running.
const IMPORT_PASS = Object.freeze({ pass: 'tags-of-an-import' });
let importPassTaken = false;
let running = null; // { store, key, changes: Set of change ids } while the tags of an import come in
export function takeImportPass() {
  if (importPassTaken) fail('FAULT', 'the pass for the tags of an import was taken already; only doors/git/import.mjs takes it, once');
  importPassTaken = true;
  return IMPORT_PASS;
}
export function duringImport(pass, { store, key, changes }, fn) {
  if (pass !== IMPORT_PASS) fail('FAULT', 'the tags of an import come in only with the pass of the import');
  if (running) fail('FAULT', 'an import is running already');
  running = { store, key, changes: new Set(changes) };
  try {
    return fn();
  } finally {
    running = null;
  }
}

const isOwner = (who) => who.roles.includes('owner');

function changeOf(ctx) {
  const change = idOut(ctx.payload.change, 'change', 'the change the name points to');
  if (!ctx.store.change(change)) fail('UNKNOWN', `there is no change ${change} in this store`);
  return change;
}

defineAct('named-add', {
  log: 'named',
  fields: ['name', 'change', 'why'],
  run(ctx) {
    const { store, who } = ctx;
    const name = nameOf(ctx);
    const change = changeOf(ctx);
    // A change that stands only on the private line of another person is not there for this
    // key: it is answered just like a change the store does not hold.
    if (!changeOpenTo(store, openReader(store, who, ctx.now).may, change)) fail('UNKNOWN', `there is no change ${change} in this store`);
    ctx.contentId(ctx.payload.why, 'the reason');
    const mayAdd = isOwner(who) || (store.genesis.cls === 'code' && who.rights.includes(CODE_RIGHT));
    if (!mayAdd) fail('NOT_ALLOWED', store.genesis.cls === 'code' ? `a named version is added by the owner, or by a person who holds the right "${CODE_RIGHT}"` : 'in this store a named version is added by the owner');
    nameIsFree(store, who, name);
    return { result: { name, change } };
  },
});

// The checks every new name passes: not given now, not used before (only the owner gives a
// used name again), not the name of a line.
function nameIsFree(store, who, name) {
  if (namedOf(store, name)) fail('EXISTS', `the name "${name}" is given already; only the owner moves it (orchard named move)`);
  if (namedHistory(store, name).length && !isOwner(who)) fail('NOT_ALLOWED', `the name "${name}" was used before and removed; giving it again would move it, and only the owner does that`);
  let line = null;
  try {
    line = readRef(store, name);
  } catch {
    line = null;
  }
  if (line) fail('EXISTS', `there is a line named "${name}"; a named version takes another name`);
}

defineAct('named-import', {
  log: 'named',
  fields: ['name', 'change', 'why', 'tagger', 'object'],
  // The importer may be a person's key or a machine's; what counts is the right door-git,
  // that an import runs now with this key, and that the change came in with it.
  by: 'any',
  run(ctx) {
    const { store, who, payload } = ctx;
    if (!who.rights.includes(DOOR_GIT)) fail('NOT_ALLOWED', `the key "${who.name}" does not hold the right "${DOOR_GIT}"; only a key with that right brings in the tags of a Git history`);
    if (!running || running.store !== store || running.key !== who.id) fail('NOT_ALLOWED', 'the tags of a Git history come in only with its import (orchard git import), signed by the key that imports; a name for a version is added with "orchard named add"');
    const name = nameOf(ctx);
    const change = changeOf(ctx);
    // The change is one this import found on its lines or brought in, and it came from a
    // Git commit (it keeps its Git head, doors/git/origin.mjs).
    if (!running.changes.has(change) || !store.change(change).extra.g) fail('NOT_ALLOWED', `the change ${change} did not come in with this import of a Git history; a name of this store's own work is added with "orchard named add"`);
    ctx.contentId(payload.why, 'the reason');
    if (payload.tagger !== null && payload.tagger !== undefined) ctx.contentId(payload.tagger, 'who made the tag in Git');
    if (payload.object !== null && payload.object !== undefined) ctx.contentId(payload.object, 'the tag object of the Git tag');
    nameIsFree(store, who, name);
    return { result: { name, change } };
  },
});

defineAct('named-move', {
  log: 'named',
  fields: ['name', 'change', 'why'],
  run(ctx) {
    const { store, who } = ctx;
    const name = nameOf(ctx, { given: true });
    const change = changeOf(ctx);
    ctx.contentId(ctx.payload.why, 'the reason');
    if (!isOwner(who)) fail('NOT_ALLOWED', 'a named version is moved by the owner only');
    const n = namedOf(store, name);
    if (!n) fail('UNKNOWN', `there is no named version "${name}"`);
    if (n.change === change) fail('STALE', `"${name}" points to ${change} already`);
    return { result: { name, change, was: n.change } };
  },
});

defineAct('named-remove', {
  log: 'named',
  fields: ['name', 'why'],
  run(ctx) {
    const { store, who } = ctx;
    const name = nameOf(ctx, { given: true });
    ctx.contentId(ctx.payload.why, 'the reason');
    if (!isOwner(who)) fail('NOT_ALLOWED', 'a named version is removed by the owner only');
    const n = namedOf(store, name);
    if (!n) fail('UNKNOWN', `there is no named version "${name}"`);
    return { result: { name, was: n.change } };
  },
});
