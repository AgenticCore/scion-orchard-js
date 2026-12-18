// The wire format between a client and a server ("wire", format 1).
//
// One call is one HTTP POST to WIRE_PATH with a body in the fixed encoding (base/enc.mjs);
// the answer is one body in the same encoding. Nothing else is spoken: no cookie, no
// session, no state on the connection. Who asks is said by the signatures inside the call,
// never by the connection.
//
//   call    = encode([1, store id (33 bytes) | null, op, arg])
//   answer  = encode([1, true, value])                         the call was answered
//           = encode([1, false, { code, message, detail? }])   a refusal, with its code
//
//   op 'hello'      arg: null. Needs no key. The answer says which format the server
//                   speaks and the ids of the stores it serves: { format, stores: [ids], time }.
//                   It names no store by its name and hands out no content.
//   op 'act'        arg: { body, sigs }  a signed request that changes records
//                   (door/request.mjs; the basic kinds and the acts of door/acts.mjs)
//   op 'ask'        arg: { body, sigs }  a signed request of the kind "ask" (door/asks.mjs)
//   op 'key-event'  arg: a key event (makeKeyEvent)
//   op 'rules'      arg: a version of the rule book (makeRules)
//   op 'door'       arg: { door: 'git' | 'ci', send: { body, sigs } (a signed "send" request
//                   of the outside asker's own key), what: { kind, … } }. An OUTSIDE call,
//                   answered through the outbound check, with
//                   { door, bytes, refused } (table.mjs, answerDoor)
//
// A value of an answer is plain data: null, true, false, whole numbers, bytes, text, lists
// and maps. plain() turns what the program hands out into that (see below); a number that
// is not a whole number becomes text, because the encoding has no fractions.

import { decode, encode } from '../base/enc.mjs';
import { CODES, OrchardError, fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';

export const WIRE_FORMAT = 1;
export const WIRE_PATH = '/orchard/1';
export const WIRE_TYPE = 'application/x-orchard';
export const OPS = Object.freeze(['hello', 'act', 'ask', 'key-event', 'rules', 'door']);
// The largest call and the largest answer (limits.mjs). (A signed request is at most 32 MiB by itself.)
export { MAX_ANSWER_BYTES, MAX_CALL_BYTES } from './limits.mjs';

export function plain(value, depth = 0) {
  if (depth > 40) fail('FAULT', 'an answer is nested too deep to be sent');
  if (value === null || value === undefined) return null;
  if (value === true || value === false) return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : String(value);
  if (typeof value === 'bigint') return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : String(value);
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (Array.isArray(value)) return value.map((v) => plain(v, depth + 1));
  if (value instanceof Set) return [...value].map((v) => plain(v, depth + 1));
  if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [String(k), plain(v, depth + 1)]));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined && typeof v !== 'function') out[k] = plain(v, depth + 1);
    return out;
  }
  return null;
}

export function encodeCall({ store = null, op, arg = null }) {
  if (!OPS.includes(op)) fail('FAULT', `"${op}" is not a call of the wire format`);
  return encode([WIRE_FORMAT, store ? idToBytes(store, 'record') : null, op, plain(arg)]);
}

export function decodeCall(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    fail('USAGE', 'the call is not readable');
  }
  if (!Array.isArray(v) || v.length !== 4) fail('USAGE', 'the call is not readable');
  if (v[0] !== WIRE_FORMAT) fail('BAD_FORMAT', `the call has wire format ${v[0]}; this server speaks format ${WIRE_FORMAT}`);
  if (!OPS.includes(v[2])) fail('USAGE', 'the server does not know this kind of call');
  let store = null;
  if (v[1] !== null) {
    try {
      store = idFromBytes(v[1], 'record');
    } catch {
      fail('USAGE', 'the call does not name its store');
    }
  }
  return { store, op: v[2], arg: v[3] };
}

export function encodeAnswer(value) {
  return encode([WIRE_FORMAT, true, plain(value)]);
}

// A refusal travels with its code. A fault that is not a refusal of the program is told as
// FAULT, without the inner words of the server.
export function encodeRefusal(err) {
  const known = err instanceof OrchardError;
  const body = known ? { code: err.code, message: err.message } : { code: 'FAULT', message: 'a fault inside the server; its log holds the detail' };
  if (known && err.detail !== undefined) {
    try {
      body.detail = plain(err.detail);
      encode(body.detail);
    } catch {
      delete body.detail;
    }
  }
  return encode([WIRE_FORMAT, false, body]);
}

// The value of an answer; a refusal is thrown again, with the code the server gave.
export function decodeAnswer(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    fail('DAMAGED', 'the answer of the server is not readable');
  }
  if (!Array.isArray(v) || v.length !== 3) fail('DAMAGED', 'the answer of the server is not readable');
  if (v[0] !== WIRE_FORMAT) fail('BAD_FORMAT', `the answer has wire format ${v[0]}; this program speaks format ${WIRE_FORMAT}`);
  if (v[1] === true) return v[2];
  const r = v[2] && typeof v[2] === 'object' ? v[2] : {};
  const code = typeof r.code === 'string' && Object.hasOwn(CODES, r.code) ? r.code : 'FAULT';
  throw new OrchardError(code, typeof r.message === 'string' ? r.message : 'the server refused the call', r.detail === null ? undefined : r.detail);
}
