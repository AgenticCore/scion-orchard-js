// The register of caches and seeds, and the signed hidden list.
// (What a part is and what the records hold: truth/parts.mjs. The list: truth/hidden-list.mjs.)
//
// Acts:
//   cache-add    { key, why }           the owner or an admin. An alert to the owner and the
//                                       auditor; a row of the admin log ("cache-add")
//   cache-remove { part, why }          the owner or an admin; alert, row ("cache-remove")
//   seed-make    { key, store, why }    the owner or an admin; a seed of a store whose class is
//                                       not "code" only by the owner, who names this store by
//                                       its id in "store"; alert, row ("seed-make")
//   seed-remove  { part, why }          the owner or an admin; from then on the seed serves
//                                       nothing (seed use asks the server); alert, row
//   server-key   { key, why }           the owner names the machine key that signs the hidden
//                                       list; alert, row ("server-key")
//   part-report  { list, count, held }  the key of a registered part, alone: what it holds
// Asks:
//   hidden.list  {}           -> { list: { body, key, sig }, number, signed, maxAgeMinutes }
//                              the signed hidden list. For a key that may read the whole store
//                              (a part with its read right, a builder who starts a machine from
//                              a seed) and the owner, an admin, the auditor.
//   parts.list   { kind? }    -> { parts, hidden, number, maxAgeMinutes } every part with its
//                              newest report, and for every hidden content the copies that
//                              still hold it. The owner, an admin, the auditor.
//   parts.check  { part }     -> { part, kind, key, registered, removed, serverKey, number,
//                                  maxAgeMinutes }
//                              is this seed (or cache) still registered? For a key that may
//                              read the whole store.
//
// The key the server signs with lives in the server's process only: the command
// "server start --server-key NAME" hands it to setServerKey. Without it the list is signed by
// nobody, and every cache and seed serves nothing with such a list (truth/hidden-list.mjs).
//
// Wiping: a cache is a store folder of its own, opened by the cache's process, and a seed is
// one too. The smallest way to wipe a content there is the door of that store: wipeListed
// takes every content of the list out of its file store (the same hand of the door that the
// intake uses to take out a content that may not stay). It writes no record: a cache holds no
// gray log, and the list itself is what says why.

import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { grayQueue } from '../truth/gray.mjs';
import { hiddenListBody, hiddenNow, maxAgeMs } from '../truth/hidden-list.mjs';
import { idOut } from '../truth/ledger.mjs';
import { MAX_HELD, PART_KINDS, isPartKey, livePartOfKey, partOf, partsOf, serverKeyOf, stillHolding } from '../truth/parts.mjs';
import { builders } from '../truth/people.mjs';
import { removerOf } from '../truth/record-writer.mjs';
import { registerOf } from '../truth/registry.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';

const MIN_REASON = 3;
const TO_TOP = Object.freeze(['owner', 'auditor']);
const MINUTE = 60 * 1000;

// ── The server's own key ─────────────────────────────────────────────────────

const serverSigners = new WeakMap(); // store -> signer

// signer: the signer of the machine key the owner named (act server-key), or null to forget it.
export function setServerKey(store, signer) {
  if (!signer) return void serverSigners.delete(store);
  if (typeof signer.sign !== 'function' || typeof signer.keyId !== 'string') fail('USAGE', 'the key of the server is a signer');
  const key = registerOf(store).get(signer.keyId);
  if (!key || key.revoked) fail('NOT_ALLOWED', 'the key of the server is not a live registered key of this store');
  if (key.kind !== 'machine') fail('NOT_ALLOWED', `"${key.name}" is not a machine key; the server signs the hidden list with a key of the kind machine`);
  const named = serverKeyOf(store);
  if (!named) fail('NOT_ALLOWED', 'no key of the server is named in the register of parts yet; the owner names it first: orchard server key KEY --reason "…"');
  if (named !== signer.keyId) fail('NOT_ALLOWED', `the register of parts names another key for the server (${named}); start the server with that key`);
  serverSigners.set(store, signer);
}

// ── Wiping a content in a cache or a seed ────────────────────────────────────

// ids: content ids of the hidden list. Returns how many were here and were taken out.
export function wipeListed(store, ids) {
  if (store.readOnly) fail('READ_ONLY', 'a cache or a seed is opened for writing to take hidden contents out');
  let n = 0;
  for (const id of ids) {
    if (store.content.state(id) !== 'present') continue;
    if (removerOf(store).remove(id)) n += 1;
  }
  if (n) store.files.flush();
  return n;
}

// The contents this store holds (whole, or as a list of pieces), sorted.
export function heldContents(store) {
  const out = new Set();
  for (const o of store.files.list()) {
    if (o.id.startsWith('f_')) out.add(o.id);
    else if (o.id.startsWith('m_')) out.add(`f_${o.id.slice(2)}`);
  }
  return [...out].sort();
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const isOwner = (ctx) => ctx.who.id === ctx.register.owner;
const isAdmin = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('admin');
const onTop = (who, register) => who.id === register.owner || (who.kind === 'person' && (who.roles.includes('owner') || who.roles.includes('admin') || who.roles.includes('auditor')));

function needOwnerOrAdmin(ctx) {
  if (!isOwner(ctx) && !isAdmin(ctx)) fail('NOT_ALLOWED', 'caches and seeds are registered and taken out by the owner or an admin, with their own key');
}

function reasonOf(ctx, bytes) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', 'the reason is needed');
  const id = ctx.contentId(bytes, 'the reason');
  if ([...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `the reason is needed, in at least ${MIN_REASON} characters`);
  return id;
}

// The key of a new part: a live machine key with a person word of its own, not a part yet.
function partKeyOf(ctx, bytes) {
  const keyId = idOut(bytes, 'key', 'the key of the part');
  const key = ctx.register.get(keyId);
  if (!key) fail('UNKNOWN', `the key ${keyId} is not registered in this store; register it first as a machine key (orchard key add … --kind machine)`);
  if (key.revoked) fail('NOT_ALLOWED', `the key "${key.name}" was revoked`);
  if (key.kind !== 'machine') fail('NOT_ALLOWED', `"${key.name}" is not a machine key; a cache or a seed has a key of the kind machine of its own`);
  // A right is given to a person word. So that a right given to a part is given to that part
  // alone, its key has a word no other live key and no builder has.
  const shared = ctx.register.list().some((k) => k.id !== keyId && !k.revoked && k.person === key.person);
  if (shared || builders(ctx.store).some((b) => b.person === key.person)) fail('NOT_ALLOWED', `the machine key "${key.name}" speaks for the person word "${key.person}", which other keys or a builder share; a part has a person word of its own (such as cache-ci1), so that the read right it is given counts for it alone`);
  if (isPartKey(ctx.store, keyId)) fail('EXISTS', `the key "${key.name}" is a registered part already`);
  return { keyId, key };
}

function livePart(ctx, bytes, kind) {
  const id = idOut(bytes, 'record', 'the part');
  const p = partOf(ctx.store, id);
  if (!p || p.kind !== kind) fail('UNKNOWN', `there is no ${kind} ${id}; see "orchard ${kind} list"`);
  if (p.removed) fail('STALE', `the ${kind} ${id} was taken out already`);
  return p;
}

// The store as a whole, read through the one read check: the owner, an admin and the auditor
// by their role; anyone else only with a right that covers the whole store.
function wholeStore(ctx) {
  ctx.read({ kind: 'store', id: ctx.store.id });
  if (onTop(ctx.who, ctx.register)) return;
  if (!ctx.may({ kind: 'content', id: ctx.store.id })) fail('NOT_ALLOWED', `the key "${ctx.who.name}" may not read the whole store; the hidden list and the register of parts are for keys that may (a part is given that right with "orchard access set read --person WORD")`);
}

// ── The acts ─────────────────────────────────────────────────────────────────

defineAct('cache-add', {
  log: 'parts',
  fields: ['key', 'why'],
  by: 'person',
  admin: 'cache-add',
  run(ctx) {
    needOwnerOrAdmin(ctx);
    const { keyId, key } = partKeyOf(ctx, ctx.payload.key);
    const why = reasonOf(ctx, ctx.payload.why);
    return {
      result: { part: ctx.id, kind: 'cache', key: keyId, person: key.person, why },
      about: { part: ctx.id, key: keyId, kind: 'cache' },
      alerts: [{ kind: 'cache-add', to: [...TO_TOP] }],
    };
  },
});

defineAct('cache-remove', {
  log: 'parts',
  fields: ['part', 'why'],
  by: 'person',
  admin: 'cache-remove',
  run(ctx) {
    needOwnerOrAdmin(ctx);
    const p = livePart(ctx, ctx.payload.part, 'cache');
    const why = reasonOf(ctx, ctx.payload.why);
    return {
      result: { part: p.id, kind: 'cache', key: p.key, why },
      about: { part: p.id, key: p.key, kind: 'cache' },
      alerts: [{ kind: 'cache-remove', to: [...TO_TOP] }],
    };
  },
});

defineAct('seed-make', {
  log: 'parts',
  fields: ['key', 'store', 'why'],
  by: 'person',
  admin: 'seed-make',
  run(ctx) {
    needOwnerOrAdmin(ctx);
    const cls = ctx.store.genesis.cls;
    const named = ctx.payload.store === null || ctx.payload.store === undefined ? null : idOut(ctx.payload.store, 'record', 'the store of the seed');
    if (named && named !== ctx.store.id) fail('USAGE', 'a seed is made of the store it is registered in; the store named is another one');
    // Seeds hold code only, unless the owner names another store.
    if (cls !== 'code') {
      if (!isOwner(ctx)) fail('NOT_ALLOWED', `this is a store of class "${cls}"; seeds hold code only, unless the owner names another store: only the owner makes a seed of it`);
      if (!named) fail('USAGE', `this is a store of class "${cls}"; the owner names it by its id to make a seed of it (--of-store ${ctx.store.id})`);
    }
    const { keyId, key } = partKeyOf(ctx, ctx.payload.key);
    const why = reasonOf(ctx, ctx.payload.why);
    return {
      result: { part: ctx.id, kind: 'seed', key: keyId, person: key.person, cls, why },
      about: { part: ctx.id, key: keyId, kind: 'seed', cls },
      alerts: [{ kind: 'seed-make', to: [...TO_TOP] }],
    };
  },
});

defineAct('seed-remove', {
  log: 'parts',
  fields: ['part', 'why'],
  by: 'person',
  admin: 'seed-remove',
  run(ctx) {
    needOwnerOrAdmin(ctx);
    const p = livePart(ctx, ctx.payload.part, 'seed');
    const why = reasonOf(ctx, ctx.payload.why);
    return {
      result: { part: p.id, kind: 'seed', key: p.key, why },
      about: { part: p.id, key: p.key, kind: 'seed' },
      alerts: [{ kind: 'seed-remove', to: [...TO_TOP] }],
    };
  },
});

defineAct('server-key', {
  log: 'parts',
  fields: ['key', 'why'],
  by: 'person',
  admin: 'server-key',
  run(ctx) {
    if (!isOwner(ctx)) fail('NOT_ALLOWED', 'the key the server signs the hidden list with is named by the owner');
    const keyId = idOut(ctx.payload.key, 'key', 'the key of the server');
    const key = ctx.register.get(keyId);
    if (!key || key.revoked) fail('UNKNOWN', `the key ${keyId} is not a live registered key of this store`);
    if (key.kind !== 'machine') fail('NOT_ALLOWED', `"${key.name}" is not a machine key; the server signs with a key of the kind machine`);
    if (isPartKey(ctx.store, keyId)) fail('NOT_ALLOWED', `"${key.name}" is the key of a cache or a seed; the server has a key of its own`);
    if (serverKeyOf(ctx.store) === keyId) fail('USAGE', 'this key is named for the server already');
    const why = reasonOf(ctx, ctx.payload.why);
    return {
      result: { key: keyId, why },
      about: { key: keyId },
      alerts: [{ kind: 'server-key', to: [...TO_TOP] }],
    };
  },
});

defineAct('part-report', {
  log: 'parts',
  fields: ['list', 'count', 'held'],
  by: 'any',
  run(ctx) {
    const p = ctx.payload;
    if (ctx.who.kind !== 'machine' || ctx.signers.length !== 1) fail('NOT_ALLOWED', 'a part reports what it holds with its own machine key, alone');
    const part = livePartOfKey(ctx.store, ctx.who.id);
    if (!part) fail('NOT_ALLOWED', `the key "${ctx.who.name}" is no registered cache or seed (or it was taken out)`);
    const top = ctx.store.records.head('gray').seq;
    if (!Number.isSafeInteger(p.list) || p.list < 0 || p.list > top) fail('USAGE', `the number of the hidden list is a whole number from 0 to ${top}`);
    if (!Number.isSafeInteger(p.count) || p.count < 0) fail('USAGE', 'the count of the contents is a whole number');
    if (p.held !== null && p.held !== undefined) {
      if (!Array.isArray(p.held) || p.held.length > MAX_HELD) fail('TOO_BIG', `a report names at most ${MAX_HELD} contents`);
      for (const raw of p.held) {
        try {
          idFromBytes(raw, 'content');
        } catch {
          fail('BAD_ID', 'a report names contents by their ids');
        }
      }
    }
    return { result: { part: part.id, kind: part.kind, list: p.list, count: p.count } };
  },
});

// ── The asks ─────────────────────────────────────────────────────────────────

defineAsk('hidden.list', {
  run(ctx) {
    wholeStore(ctx);
    const { number, ids } = hiddenNow(ctx.store);
    const body = hiddenListBody({ storeId: ctx.store.id, number, time: ctx.now, ids });
    const signer = serverSigners.get(ctx.store) || null;
    const good = Boolean(signer && serverKeyOf(ctx.store) === signer.keyId);
    return {
      list: { body, key: good ? signer.keyId : null, sig: good ? signer.sign(body) : null },
      number,
      signed: good,
      maxAgeMinutes: Math.round(maxAgeMs(ctx.rules) / MINUTE),
    };
  },
});

const partOut = (p, now, maxAge, number) => ({
  id: p.id,
  kind: p.kind,
  key: p.key,
  person: p.person,
  at: p.at,
  removed: p.removed ? { id: p.removed.id, at: p.removed.at } : null,
  report: p.report ? { at: p.report.at, list: p.report.list, count: p.report.count } : null,
  held: p.held.length,
  // How fresh its hidden list is, by its newest report: when it reported, and whether the
  // list it applied is the newest one.
  fresh: Boolean(!p.removed && p.report && now - p.report.at <= maxAge && p.report.list === number),
});

defineAsk('parts.list', {
  run(ctx, args) {
    if (!onTop(ctx.who, ctx.register)) fail('NOT_ALLOWED', 'the register of caches and seeds is read by the owner, an admin and the auditor');
    ctx.read({ kind: 'store', id: ctx.store.id });
    const kind = args.kind === undefined || args.kind === null ? null : args.kind;
    if (kind !== null && !PART_KINDS.includes(kind)) fail('USAGE', `a part is one of: ${PART_KINDS.join(', ')}`);
    const maxAge = maxAgeMs(ctx.rules);
    const number = ctx.store.records.head('gray').seq;
    const parts = partsOf(ctx.store, ctx.register).filter((p) => !kind || p.kind === kind);
    // A purge reaches every copy: it is "done everywhere" only when every registered part
    // reported a list made at or after it. Until then: "copies that still hold it: n".
    const hidden = grayQueue(ctx.store)
      .map((e) => {
        const still = stillHolding(ctx.store, e.content).filter((p) => !kind || p.kind === kind);
        return { content: e.content, state: e.state, copies: still.length, parts: still.slice(0, 50).map((p) => p.id) };
      })
      .filter((h) => h.copies > 0);
    return { parts: parts.map((p) => partOut(p, ctx.now, maxAge, number)), hidden, number, maxAgeMinutes: Math.round(maxAge / MINUTE) };
  },
});

defineAsk('parts.check', {
  run(ctx, args) {
    wholeStore(ctx);
    const id = idOut(args.part, 'record', 'the part');
    const p = partOf(ctx.store, id);
    return {
      part: id,
      kind: p ? p.kind : null,
      key: p ? p.key : null,
      registered: Boolean(p && !p.removed),
      removed: p && p.removed ? { at: p.removed.at } : null,
      // The key that signs the hidden list, so that a seed (whose copy holds no register of
      // parts) can check the list it is handed.
      serverKey: serverKeyOf(ctx.store),
      number: ctx.store.records.head('gray').seq,
      maxAgeMinutes: Math.round(maxAgeMs(ctx.rules) / MINUTE),
    };
  },
});

// The ids of a report, as a payload holds them.
export const heldBytes = (ids) => ids.slice(0, MAX_HELD).map((id) => idToBytes(id, 'content'));
