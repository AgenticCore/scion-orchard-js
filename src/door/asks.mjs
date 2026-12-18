// Asks: the one way something is READ through the server.
//
// An act changes the records (acts.mjs). An ask reads: the To-do board, the HR view, an
// item, the rows a clone fetches, the contents of the object side. Each area defines its
// asks here with defineAsk, and every ask is answered the same way:
//
//   ask(store, request, now) -> the answer (plain data)
//
//   1. a clone hands the request on to its server (forward.mjs);
//   2. the request is a signed request of the kind "ask": { q: the name of the ask,
//      args: what it asks for, at: when it was signed, n: 8 random bytes };
//      it is signed by a live registered key, it was signed now, and it is taken once;
//   3. the area's function runs with a reader of THE ONE READ CHECK (reading.mjs): whatever
//      it hands out, it first reads through ctx.read(point) or ctx.filter(points);
//   4. the rows of the access log are written; only then the answer leaves.
//
// spec: { by?: 'any' (default) | 'person' | 'builder', run(ctx, args) }
//   ctx: { store, who, person, builder, register, rules, now, read(point), may(point),
//          filter(points), refuse(point), reader }
//   ctx.refuse(point) writes the refusal row of something the ask turns away without
//   ctx.read: an "absent" answer for what the key may not read, a NOT_ALLOWED of its own.
//   An ask that refuses with NOT_ALLOWED and wrote no refusal row gets one from this file
//   (kind "ask", the name of the ask as the point).
//   args is what the asker sent: check every field of it; it is not trusted.
//
// An ask never writes a record of the truth. (The access log is written by the read check.)

import { randomBytes } from 'node:crypto';
import { fail } from '../base/errors.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { SIGNED_WINDOW_MS, writable } from './door.mjs';
import { forwardOf } from './forward.mjs';
import { registerKind } from './kinds.mjs';
import { takeOnce } from './once.mjs';
import { openReader } from './reading.mjs';
import { makeRequest, openRequest, requestId } from './request.mjs';

registerKind('ask', ['q', 'args', 'at', 'n'], { auditor: true });

const asks = new Map();
const NAME = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

export function defineAsk(name, spec) {
  if (typeof name !== 'string' || !NAME.test(name)) fail('FAULT', `"${name}" is not the name of an ask`);
  if (typeof spec.run !== 'function') fail('FAULT', `the ask "${name}" has no function`);
  if (asks.has(name)) fail('FAULT', `the ask "${name}" is defined twice`);
  asks.set(name, Object.freeze({ by: 'any', ...spec }));
  return (store, signer, args, now) => ask(store, makeAsk(signer, store.id, name, args, now), now);
}

export function askNames() {
  return [...asks.keys()].sort();
}

// The signed request of an ask. args: plain data (text, whole numbers, bytes, lists, maps).
export function makeAsk(signer, storeId, q, args, now) {
  return makeRequest(signer, 'ask', storeId, { q, args: args || {}, at: now, n: randomBytes(8) });
}

export function ask(store, request, now) {
  const forward = forwardOf(store);
  if (forward) return forward('ask', request, now);
  // Every read is written into the access log, so the store must be open for writing.
  // (An archived store takes no change and still answers a read: 'read'.)
  writable(store, 'read');
  if (!Number.isSafeInteger(now)) fail('USAGE', 'a request is handed to the door with the time of the door');
  const { payload, who, register } = openRequest(store, request, 'ask');
  if (!Number.isSafeInteger(payload.at) || Math.abs(now - payload.at) > SIGNED_WINDOW_MS) fail('STALE', 'the request was signed too long ago (or its time is not this time); sign it again');
  const spec = typeof payload.q === 'string' ? asks.get(payload.q) : null;
  if (!spec) fail('UNKNOWN', `the server does not know the question "${String(payload.q).slice(0, 60)}"`);
  takeOnce(store, requestId(request), payload.at + SIGNED_WINDOW_MS, now);
  const reader = openReader(store, who, now);
  // A refusal is logged too: an ask that is turned away is one row of the
  // access log, of the kind "ask", with the name of the ask as its point.
  const turnAway = (message) => {
    reader.refuse({ kind: 'ask', id: payload.q });
    reader.close();
    fail('NOT_ALLOWED', message);
  };
  if (spec.by !== 'any' && who.kind !== 'person') turnAway(`this is asked by a person, with their own key; "${who.name}" is the key of ${who.kind === 'actor' ? 'an AI actor' : 'a machine'}`);
  if (spec.by === 'builder' && (!reader.ctx.builder || reader.ctx.builder.off)) turnAway(reader.ctx.builder ? 'this builder is switched off' : `the key "${who.name}" is tied to no builder; an admin adds the builder first (orchard builder add)`);
  const args = payload.args !== null && typeof payload.args === 'object' && !Array.isArray(payload.args) && !(payload.args instanceof Uint8Array) ? payload.args : {};
  const ctx = Object.freeze({
    store,
    who,
    person: who.person,
    builder: reader.ctx.builder,
    register,
    rules: rulesOf(store),
    now,
    reader,
    read: reader.read,
    may: reader.may,
    filter: reader.filter,
    refuse: reader.refuse,
  });
  let out;
  try {
    out = spec.run(ctx, args);
  } catch (err) {
    // An ask that refused with NOT_ALLOWED and wrote no refusal row itself (through
    // ctx.read or ctx.refuse): one row is written here, so that no refusal goes unlogged.
    if (err !== null && typeof err === 'object' && err.code === 'NOT_ALLOWED' && reader.refusals() === 0) reader.refuse({ kind: 'ask', id: payload.q });
    throw err;
  } finally {
    // Also after a refusal: what was read before it is written down.
    reader.close();
  }
  return out === undefined ? null : out;
}
