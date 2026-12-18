// Imports from Git and the matches of old Git authors.
//
// The records are in the log "imports" of the ledger (truth/ledger.mjs), one per act, each
// the signed request whole (the door writes them: door/imports.mjs):
//
//   import-record   { source, tip, line, head, count, authors, sigs, odd, tags }
//       ONE record per import, never changed (there is no act that changes one).
//       source   the content id of the typed words: where the history came from and the
//                branch, kept as one content (a typed text is a content)
//       tip      the id of the last commit that was imported, as its bytes (20 or 32)
//       line     the line it landed on ("git/<name>")
//       head     the change the line points to after the import (or null)
//       count    how many changes came in
//       authors  the content id of the original Git authors, as written ("Name <mail>", one
//                per line), or null when no commit came in. Names and e-mail addresses live
//                in this content only, never in a record
//       sigs     [checked, failed, not checked]: the old Git signatures of the commits that
//                came in (doors/git/oldsig.mjs). A fact to read: it gives no trust, no right
//                and no vote, anywhere
//       odd      how many commits will not come out with the same id on export (a secret
//                kept masked, a message withheld, a file that did not come in)
//       tags     how many tags of the repository came in as named versions
//       The signer of the record is the importer; its time is when.
//
//   author-match    { author, person, why }   the importer or an admin proposes that an old
//                   Git name (author: the content id of the name as written) is the person
//   author-confirm  { match }                 that person confirms it, with their own key
//   author-unmatch  { match, why }            a match is taken back; the old record stays
//   approval-decide (door/approvals.mjs) on a match: "yes" confirms it, "no" refuses it
//
// A match does nothing until it is confirmed. It changes only the name shown next to an
// imported change: no right, no access and no vote, also after a match. Nothing in the
// program derives a vote from a Git author: votes are records of their own.
//
// This file only reads. The door writes (door/imports.mjs).

import { idFromBytes } from '../base/hash.mjs';
import { registerSubject } from './approvals.mjs';
import { ledgerMemory } from './ledger.mjs';
import { registerOf } from './registry.mjs';

export const IMPORT_KINDS = Object.freeze(['import-record', 'author-match', 'author-confirm', 'author-unmatch']);

const optId = (bytes, domain) => {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    return idFromBytes(bytes, domain);
  } catch {
    return null;
  }
};
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);

const fresh = () => ({ imports: new Map(), matches: new Map() });

function apply(state, e) {
  const p = e.payload;
  if (e.kind === 'import-record') {
    const sigs = Array.isArray(p.sigs) ? p.sigs : [];
    state.imports.set(e.id, {
      id: e.id,
      key: e.who,
      time: e.time,
      at: e.at,
      source: optId(p.source, 'content'),
      tip: p.tip instanceof Uint8Array ? Buffer.from(p.tip).toString('hex') : null,
      line: typeof p.line === 'string' ? p.line : null,
      head: optId(p.head, 'change'),
      count: count(p.count),
      authors: optId(p.authors, 'content'),
      sigs: { checked: count(sigs[0]), failed: count(sigs[1]), notChecked: count(sigs[2]) },
      odd: count(p.odd),
      tags: count(p.tags),
    });
  } else if (e.kind === 'author-match') {
    const author = optId(p.author, 'content');
    if (!author || typeof p.person !== 'string') return;
    state.matches.set(e.id, { id: e.id, author, person: p.person, why: optId(p.why, 'content'), key: e.who, time: e.time, state: 'open', confirmed: null, ended: null });
  } else if (e.kind === 'author-confirm' || (e.kind === 'approval-decide' && p.log === 'imports')) {
    const m = state.matches.get(optId(e.kind === 'author-confirm' ? p.match : p.approval, 'record'));
    if (!m || m.state !== 'open') return;
    const yes = e.kind === 'author-confirm' || p.answer === 'yes';
    m.state = yes ? 'confirmed' : 'refused';
    m.confirmed = { key: e.who, time: e.time, via: e.id, answer: yes ? 'yes' : 'no', why: e.kind === 'approval-decide' ? optId(p.why, 'content') : null };
  } else if (e.kind === 'author-unmatch') {
    const m = state.matches.get(optId(p.match, 'record'));
    if (!m || (m.state !== 'open' && m.state !== 'confirmed')) return;
    m.state = 'taken-back';
    m.ended = { key: e.who, time: e.time, via: e.id, why: optId(p.why, 'content') };
  }
}

const stateOf = ledgerMemory('imports', fresh, apply);

const copyImport = (r, register) => ({ ...r, by: register.personOf(r.key), sigs: { ...r.sigs } });
const copyMatch = (m, register) => ({
  ...m,
  by: register.personOf(m.key),
  confirmed: m.confirmed ? { ...m.confirmed, by: register.personOf(m.confirmed.key) } : null,
  ended: m.ended ? { ...m.ended, by: register.personOf(m.ended.key) } : null,
});

// Every import record, oldest first: [{ id, key, by, time, at, source, tip, line, head,
// count, authors, sigs: { checked, failed, notChecked }, odd, tags }].
export function importRecords(store) {
  const register = registerOf(store);
  return [...stateOf(store).imports.values()].sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1)).map((r) => copyImport(r, register));
}

// One import record by its id, or null.
export function importRecord(store, id) {
  const r = stateOf(store).imports.get(id);
  return r ? copyImport(r, registerOf(store)) : null;
}

// One match by its id, or null: { id, author, person, why, key, by, time, state:
// 'open' | 'confirmed' | 'refused' | 'taken-back', confirmed, ended }.
export function matchOf(store, id) {
  const m = stateOf(store).matches.get(id);
  return m ? copyMatch(m, registerOf(store)) : null;
}

// Every match of an old Git name (the content id of the name as written), oldest first.
export function matchesOf(store, author) {
  const register = registerOf(store);
  return [...stateOf(store).matches.values()].filter((m) => m.author === author).sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1)).map((m) => copyMatch(m, register));
}

// Every match, oldest first.
export function allMatches(store) {
  const register = registerOf(store);
  return [...stateOf(store).matches.values()].sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1)).map((m) => copyMatch(m, register));
}

// The person word shown for an old Git name: the newest match that was confirmed and not
// taken back, or null. It changes the name shown, and nothing else.
export function shownPersonOf(store, author) {
  let found = null;
  for (const m of stateOf(store).matches.values()) if (m.author === author && m.state === 'confirmed' && (!found || m.time >= found.time)) found = m;
  return found ? found.person : null;
}

// A match as an approval (truth/approvals.mjs): the named person confirms it, on their board.
function asApproval(store, m) {
  const register = registerOf(store);
  const state = m.state === 'open' ? 'open' : m.state === 'confirmed' ? 'yes' : m.state === 'refused' ? 'no' : 'stopped';
  return {
    id: m.id,
    kind: 'author-match',
    log: 'imports',
    subject: { id: m.author, version: null },
    title: 'confirm an old Git name as yours',
    about: m.person,
    asked: m.time,
    by: register.personOf(m.key),
    byKey: m.key,
    deciders: m.state === 'open' ? [m.person] : [],
    right: null,
    // The importer may name themselves; the confirmation is then their own, with their key.
    selfDecide: true,
    state,
    decided: m.confirmed ? { by: register.personOf(m.confirmed.key), key: m.confirmed.key, at: m.confirmed.time, answer: m.confirmed.answer, why: m.confirmed.why } : m.ended && state === 'stopped' ? { by: register.personOf(m.ended.key), key: m.ended.key, at: m.ended.time, answer: 'no', why: m.ended.why } : null,
    due: null,
  };
}

registerSubject('author-match', {
  log: 'imports',
  open: (store) => [...stateOf(store).matches.values()].filter((m) => m.state === 'open').map((m) => asApproval(store, m)),
  get: (store, id) => {
    const m = stateOf(store).matches.get(id);
    return m ? asApproval(store, m) : null;
  },
  // The key of an AI actor or of a machine never confirms (whyNotDecide refuses it first).
  decide: () => ({}),
});
