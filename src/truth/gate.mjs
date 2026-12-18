// The gate: the one place that decides what a reader is shown of a content.
//
// Hidden and purged content is not in the file store at all (its plain bytes were taken out
// when it was hidden), so no reader can hand it out by mistake. The gate adds the answer a
// person sees instead: the placeholder, and why.
//
// Everything that shows content to a person or sends it anywhere reads through here:
// the history, the checkout, the outside doors.

import { PLACEHOLDER, grayOf, graysOf } from './gray.mjs';

// Returns { state, bytes }:
//   'ok'       the content
//   'hidden'   the placeholder (bytes), and info: { why, priority, time }
//   'purged'   the placeholder
//   'missing'  null (the bytes are not in this store)
export function show(store, id) {
  const gray = grayOf(store, id);
  if (gray) return { state: gray.state, bytes: Buffer.from(PLACEHOLDER, 'utf8'), info: { why: gray.why, priority: gray.priority, time: gray.time } };
  const bytes = store.content.get(id);
  return bytes ? { state: 'ok', bytes } : { state: 'missing', bytes: null };
}

// The state alone, without reading the bytes.
export function stateOf(store, id) {
  const gray = grayOf(store, id);
  if (gray) return gray.state;
  return store.content.has(id) ? 'ok' : 'missing';
}

// Returns a Map<id, {state, bytes, info?}> for every id in the array.
// Identical to calling show() for each, but performs a single bulk gray lookup
// (via graysOf) so callers that need many results at once avoid per-id overhead.
export function showMany(store, ids) {
  const placeholder = Buffer.from(PLACEHOLDER, 'utf8');
  const out = new Map();
  if (!ids || !ids.length) return out;
  const grays = graysOf(store, ids);
  for (const id of ids) {
    const gray = grays.get(id);
    if (gray) {
      out.set(id, { state: gray.state, bytes: placeholder, info: { why: gray.why, priority: gray.priority, time: gray.time } });
      continue;
    }
    const bytes = store.content.get(id);
    out.set(id, bytes ? { state: 'ok', bytes } : { state: 'missing', bytes: null });
  }
  return out;
}
