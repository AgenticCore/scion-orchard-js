// The person card: the one place where a person's name, e-mail address
// and handle are kept. It is ONE content, stored through the intake like every content (so
// it is scanned, and it can be hidden), and named by the builder record by its content id
// ("card"). No signed record, approval record or log row holds what is in it.
//
//   card bytes = encode([1, name, email, handle])          format 1
//     name     text of 1 to 100 characters (the name the person goes by)
//     email    text, an e-mail address, or null
//     handle   text, a handle in a chat or a code host, or null
//
//   encodeCard({ name, email, handle }) -> bytes          refuses what does not fit
//   decodeCard(bytes) -> { name, email, handle }           refuses what is not a card
//   cardOf(store, id) -> { state, name, email, handle }
//       state 'shown'    the card's words
//             'removed'  the card was hidden (a forgotten person): every
//                        command shows the key id and the words "name removed"
//             'missing'  the store does not hold the card (a clone that did not fetch it)
//             'bad'      the content is not a person card
//
// Who may read a card is the one read check's (door/reading.mjs) with the point
// { kind: 'card', id: <content id>, owner: <person word> }: the person themselves, and
// whatever the read rules of the store open (a recorded HR process). Showing a builder
// shows the card's words when the asker may read the card, else the person word only.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { grayOf } from './gray.mjs';

export const CARD_FORMAT = 1;
export const NAME_REMOVED = 'name removed';

const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

function textIn(value, what, min, max) {
  if (value === null || value === undefined) {
    if (min > 0) fail('USAGE', `${what} is needed`);
    return null;
  }
  if (typeof value !== 'string') fail('USAGE', `${what} is a text`);
  const t = value.trim();
  if ([...t].length < Math.max(min, 1) || [...t].length > max) fail('USAGE', `${what} is ${min > 0 ? min : 1} to ${max} characters`);
  if (CONTROL.test(t)) fail('USAGE', `${what} is one line, with no control characters`);
  return t;
}

export function encodeCard({ name, email = null, handle = null }) {
  const n = textIn(name, 'the name on the person card', 1, 100);
  const e = textIn(email, 'the e-mail address on the person card', 0, 254);
  if (e !== null && !EMAIL.test(e)) fail('USAGE', 'the e-mail address on the person card is written like name@example.com');
  const h = textIn(handle, 'the handle on the person card', 0, 64);
  if (h !== null && /\s/.test(h)) fail('USAGE', 'the handle on the person card has no spaces');
  return encode([CARD_FORMAT, n, e, h]);
}

export function decodeCard(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    fail('USAGE', 'this content is not a person card');
  }
  if (!Array.isArray(v) || v.length !== 4 || !Number.isSafeInteger(v[0])) fail('USAGE', 'this content is not a person card');
  if (v[0] > CARD_FORMAT) fail('BAD_FORMAT', `a person card has format ${v[0]}; this program reads up to ${CARD_FORMAT}`);
  const [, name, email, handle] = v;
  const ok = (x) => x === null || typeof x === 'string';
  if (typeof name !== 'string' || !name || !ok(email) || !ok(handle)) fail('USAGE', 'this content is not a person card');
  return { name, email, handle };
}

export function isCard(bytes) {
  try {
    decodeCard(bytes);
    return true;
  } catch {
    return false;
  }
}

export function cardOf(store, id) {
  const none = { name: null, email: null, handle: null };
  if (typeof id !== 'string') return { state: 'missing', ...none };
  if (grayOf(store, id)) return { state: 'removed', ...none, name: NAME_REMOVED };
  const bytes = store.content.has(id) ? store.content.get(id) : null;
  if (!bytes) return { state: 'missing', ...none };
  try {
    return { state: 'shown', ...decodeCard(bytes) };
  } catch {
    return { state: 'bad', ...none };
  }
}
