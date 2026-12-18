// The signed hidden list: what a cache or a seed on another machine
// needs to know so that it never hands out a content that was hidden or purged.
//
// The server signs this list for the caches.
//
// The list ("hidden-list", format 1) is the list of the content ids that are hidden or
// purged in the store, with
//   number  the number of rows of the log "gray" it was made from. It only grows: a list with
//           a smaller number than one a part already holds is older, and is refused;
//   time    when the server made it (the server's clock);
// signed by the server's own key: a registered key of the kind "machine" that the owner named
// in the register of parts (the act "server-key", truth/parts.mjs). A list that is signed by
// nobody (a server started without --server-key) can be read, and a part serves nothing
// with it.
//
//   body = encode(['hidden-list', 1, store id (33 bytes), number, time, [content id (33 bytes), …]])
//   signed list = { body, key: the key id of the signer | null, sig: 64 bytes | null }
//
// The ids are sorted, so the same state of the gray log gives the same body at the same time.
//
// A part that holds a list older than the setting "cache.hidden_list_max_age_minutes" of the
// rule book serves NOTHING (readHiddenList says fresh: false).
//
// This file only reads and judges. The server makes and signs the list (door/parts.mjs).

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { grayQueue } from './gray.mjs';
import { verifySignature } from './keys.mjs';

export const HIDDEN_LIST_FORMAT = 1;
export const MAX_AGE_RULE = 'cache.hidden_list_max_age_minutes';
const MINUTE = 60 * 1000;

// What the store's own gray log says now: { number, ids: sorted content ids }.
export function hiddenNow(store) {
  const number = store.records.head('gray').seq;
  if (number === 0) return { number: 0, ids: [] };
  const ids = grayQueue(store).map((e) => e.content).sort();
  return { number, ids };
}

// The bytes that are signed.
export function hiddenListBody({ storeId, number, time, ids }) {
  if (!Number.isSafeInteger(number) || number < 0) fail('FAULT', 'the number of a hidden list is a whole number');
  if (!Number.isSafeInteger(time)) fail('FAULT', 'a hidden list needs the time it was made');
  return encode(['hidden-list', HIDDEN_LIST_FORMAT, idToBytes(storeId, 'record'), number, time, [...ids].sort().map((id) => idToBytes(id, 'content'))]);
}

// The longest a list may be old, in milliseconds, by the rule book of the store.
export function maxAgeMs(rules) {
  const minutes = rules && Number.isSafeInteger(rules[MAX_AGE_RULE]) ? rules[MAX_AGE_RULE] : 10;
  return minutes * MINUTE;
}

// Reads a signed list and judges it.
//   signed     { body, key, sig } as the server sent it (or as a seed holds it)
//   opts       { storeId, register (of the part's copy), serverKey (the key id the register of
//                parts names, or null), now, maxAge (ms), after (the number the part holds, or 0) }
// Returns { number, time, ids, signed: true|false, fresh: true|false, why: words | null }.
// Refuses (DAMAGED) a list that is not readable or is of another store; one with a bad
// signature, or a number below `after`, comes back with fresh false and the reason.
export function readHiddenList(signed, opts) {
  if (!signed || !(signed.body instanceof Uint8Array)) fail('DAMAGED', 'the hidden list is not readable');
  let v;
  try {
    v = decode(signed.body);
  } catch {
    fail('DAMAGED', 'the hidden list is not readable');
  }
  if (!Array.isArray(v) || v.length !== 6 || v[0] !== 'hidden-list' || !Array.isArray(v[5])) fail('DAMAGED', 'the hidden list is not readable');
  if (v[1] > HIDDEN_LIST_FORMAT) fail('BAD_FORMAT', `the hidden list has format ${v[1]}; this program reads up to ${HIDDEN_LIST_FORMAT}`);
  let storeId;
  try {
    storeId = idFromBytes(v[2], 'record');
  } catch {
    fail('DAMAGED', 'the hidden list does not name its store');
  }
  if (storeId !== opts.storeId) fail('DAMAGED', 'the hidden list is of another store');
  const number = v[3];
  const time = v[4];
  if (!Number.isSafeInteger(number) || number < 0 || !Number.isSafeInteger(time)) fail('DAMAGED', 'the hidden list is not readable');
  const ids = v[5].map((raw) => {
    try {
      return idFromBytes(raw, 'content');
    } catch {
      return fail('DAMAGED', 'the hidden list holds something that is not the id of a content');
    }
  });
  const out = { number, time, ids, signed: false, fresh: false, why: null };
  if (!signed.key || !(signed.sig instanceof Uint8Array)) {
    out.why = 'the list is signed by nobody: the server was started without its own key (orchard server start --server-key NAME)';
    return out;
  }
  if (!opts.serverKey) {
    out.why = 'no key of the server is named in the register of parts (orchard server key)';
    return out;
  }
  if (signed.key !== opts.serverKey) {
    out.why = 'the list is signed by another key than the one the register of parts names for the server';
    return out;
  }
  const key = opts.register ? opts.register.get(signed.key) : null;
  if (!key || key.revoked || key.kind !== 'machine') {
    out.why = 'the key that signed the list is not a live machine key of this store';
    return out;
  }
  if (!verifySignature(key.publicKey, signed.body, signed.sig)) {
    out.why = 'the signature of the list does not verify';
    return out;
  }
  out.signed = true;
  if (Number.isSafeInteger(opts.after) && number < opts.after) {
    out.why = `the list has the number ${number}, and a list with the number ${opts.after} was taken before: it is an older list`;
    return out;
  }
  const age = opts.now - time;
  if (!Number.isSafeInteger(opts.now) || age > opts.maxAge) {
    out.why = `the list is ${Math.round(age / MINUTE)} minutes old; the rule book allows ${Math.round(opts.maxAge / MINUTE)}`;
    return out;
  }
  out.fresh = true;
  return out;
}

// The signed list as plain data for a file (a seed, the file of a cache) and back.
export function encodeSigned(signed) {
  return encode([Buffer.from(signed.body), signed.key ? idToBytes(signed.key, 'key') : null, signed.sig ? Buffer.from(signed.sig) : null]);
}

export function decodeSigned(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    fail('DAMAGED', 'the kept hidden list is not readable');
  }
  if (!Array.isArray(v) || v.length !== 3 || !(v[0] instanceof Uint8Array)) fail('DAMAGED', 'the kept hidden list is not readable');
  let key = null;
  if (v[1] !== null) {
    try {
      key = idFromBytes(v[1], 'key');
    } catch {
      fail('DAMAGED', 'the kept hidden list names no key');
    }
  }
  return { body: Buffer.from(v[0]), key, sig: v[2] instanceof Uint8Array ? Buffer.from(v[2]) : null };
}
