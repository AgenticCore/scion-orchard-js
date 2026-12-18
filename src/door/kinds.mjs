// The kinds of signed request, in one list.
//
// The kinds are not one fixed table in request.mjs: every area of the
// program (the approval record, the builders, the shares, the items, …) adds its own kinds,
// each in its own file. They all meet here: a kind is known to the door only when it was
// registered, with the exact fields its payload may hold. A kind is registered once; a second
// registration with other fields is a fault of the program, found when it starts.
//
//   registerKind('share-give', ['to', 'point', 'until', 'pass', 'why', 'at'])
//
// opts.auditor: true when the key of the auditor may send this kind (it reads and anchors,
// and changes nothing).
// opts.spare: true when the spare owner key may send this kind.

import { fail } from '../base/errors.mjs';

const kinds = new Map(); // kind -> { fields: frozen list, auditor: boolean }
const NAME = /^[a-z][a-z0-9-]{0,39}$/;

export function registerKind(kind, fields, opts = {}) {
  if (typeof kind !== 'string' || !NAME.test(kind)) fail('FAULT', `"${kind}" is not the name of a kind of request`);
  if (!Array.isArray(fields) || fields.some((f) => typeof f !== 'string' || !f)) fail('FAULT', `the kind "${kind}" must list the fields of its payload`);
  const row = { fields: Object.freeze([...fields]), auditor: Boolean(opts.auditor), spare: Boolean(opts.spare) };
  const old = kinds.get(kind);
  if (old) {
    if (old.auditor !== row.auditor || old.spare !== row.spare || old.fields.join('\n') !== row.fields.join('\n')) fail('FAULT', `the kind of request "${kind}" is defined twice, in two ways`);
    return old.fields;
  }
  kinds.set(kind, Object.freeze(row));
  return row.fields;
}

// The fields a payload of this kind may hold, or null when the kind is not known.
export function fieldsOf(kind) {
  const row = typeof kind === 'string' ? kinds.get(kind) : null;
  return row ? row.fields : null;
}

export function auditorMaySend(kind) {
  const row = typeof kind === 'string' ? kinds.get(kind) : null;
  return Boolean(row && row.auditor);
}

// The spare owner key is a registered key that holds the right
// SPARE_RIGHT and nothing else. It may send only the kinds that say so: it starts a
// hand-over, stops one, and revokes the owner key. Every other request from it is refused.
export const SPARE_RIGHT = 'spare-owner';
export function spareMaySend(kind) {
  const row = typeof kind === 'string' ? kinds.get(kind) : null;
  return Boolean(row && row.spare);
}

export function kindNames() {
  return [...kinds.keys()].sort();
}
