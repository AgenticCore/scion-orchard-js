// The acts and asks of the imports from Git (truth/imports.mjs says what
// the records hold).
//
//   import-record   { source, tip, line, head, count, authors, sigs, odd, tags }
//       written once at the end of every import (doors/git/import.mjs), signed by the
//       importer. Only a key that holds the right "door-git" writes one. Nothing changes it.
//   author-match    { author, person, why }
//       the importer of a history that holds this name, or an admin, proposes that the name
//       as written is a registered person. It waits for that person (approval kind
//       "author-match", on their board).
//   author-confirm  { match }
//       that person says yes, with their own key (never the key of an AI actor or a machine).
//       "approval-decide" with "yes" on the match does the same.
//   author-unmatch  { match, why }
//       a match is taken back by a new record: by whom proposed it, by the person it names,
//       or by an admin. The old records stay readable.
//
//   imports.list    every import record: who ran it and when
//   imports.show    one import record in full: source, tip, count, the old authors (and
//                   what name each shows), the old signatures checked
//
// A match changes only the name shown. It gives no right, no access and no vote.

import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { idOut, isWord } from '../truth/ledger.mjs';
import { show } from '../truth/gate.mjs';
import { allMatches, importRecord, importRecords, matchOf, matchesOf, shownPersonOf } from '../truth/imports.mjs';
import { checkRefName } from '../truth/refs.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';

export const DOOR_GIT = 'door-git';
const MAX_NAME = 300; // the longest old Git name as written that a match takes
const MAX_AUTHORS_SHOWN = 2000; // the most old authors one answer of imports.show names

const count = (v, what) => {
  if (!Number.isSafeInteger(v) || v < 0) fail('USAGE', `${what} is a whole number, 0 or more`);
  return v;
};

// The lines of a content, read through the gate (a hidden one shows the placeholder).
function linesOf(store, id) {
  if (!id) return [];
  const s = show(store, id);
  if (!s.bytes) return [];
  return Buffer.from(s.bytes).toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean);
}

function textOf(store, id) {
  if (!id) return null;
  const s = show(store, id);
  return s.bytes ? Buffer.from(s.bytes).toString('utf8') : null;
}

export const recordImport = defineAct('import-record', {
  log: 'imports',
  fields: ['source', 'tip', 'line', 'head', 'count', 'authors', 'sigs', 'odd', 'tags'],
  // The key that imports may be a person's or a machine's; what counts is the right.
  by: 'any',
  run(ctx) {
    const { store, who, payload: p } = ctx;
    if (!who.rights.includes(DOOR_GIT)) fail('NOT_ALLOWED', `the key "${who.name}" does not hold the right "${DOOR_GIT}"; only a key with that right imports from Git (an admin gives it)`);
    ctx.contentId(p.source, 'the source of the import');
    if (!(p.tip instanceof Uint8Array) || (p.tip.length !== 20 && p.tip.length !== 32)) fail('USAGE', 'the tip of an import is the id of a Git commit (20 or 32 bytes)');
    if (typeof p.line !== 'string' || !p.line.startsWith('git/')) fail('USAGE', 'an import lands on a line of its own, "git/<name>"');
    checkRefName(p.line);
    if (p.head !== null && p.head !== undefined) {
      const head = idOut(p.head, 'change', 'the head of the line');
      if (!store.change(head)) fail('UNKNOWN', `there is no change ${head} in this store`);
    }
    count(p.count, 'the number of changes that came in');
    if (p.authors !== null && p.authors !== undefined) ctx.contentId(p.authors, 'the old Git authors');
    if (!Array.isArray(p.sigs) || p.sigs.length !== 3) fail('USAGE', 'the old signatures are three numbers: checked, failed, not checked');
    for (const n of p.sigs) count(n, 'a number of old signatures');
    count(p.odd, 'the number of commits that will not come out the same');
    count(p.tags, 'the number of tags that came in');
    return { result: { line: p.line, count: p.count } };
  },
});

export const matchAuthor = defineAct('author-match', {
  log: 'imports',
  fields: ['author', 'person', 'why'],
  run(ctx) {
    const { store, who, register, payload: p } = ctx;
    const author = ctx.contentId(p.author, 'the old Git name');
    const name = (ctx.textOf(author) || '').trim();
    if (!name || name.includes('\n') || [...name].length > MAX_NAME) fail('USAGE', `the old Git name is one line as written in the history, at most ${MAX_NAME} characters`);
    if (!isWord(p.person)) fail('USAGE', 'the person is named by their person word');
    if (!register.personsWith(() => true).has(p.person)) fail('UNKNOWN', `there is no person "${p.person}" with a live key in this store`);
    ctx.contentId(p.why, 'the reason');
    const admin = who.roles.includes('admin');
    const importer = importRecords(store).some((r) => r.key === who.id && linesOf(store, r.authors).includes(name));
    if (!admin && !importer) fail('NOT_ALLOWED', 'an old Git name is matched to a person by the one who imported a history that holds it, or by an admin');
    for (const m of matchesOf(store, author)) {
      if (m.state === 'confirmed' && m.person !== p.person) fail('EXISTS', `this name is matched to "${m.person}" already (${m.id}); take that back first (orchard author unmatch)`);
      if ((m.state === 'open' || m.state === 'confirmed') && m.person === p.person) fail('EXISTS', `this name is matched to "${p.person}" already (${m.id}, ${m.state})`);
    }
    return { result: { match: ctx.id, author, person: p.person, state: 'open' } };
  },
});

export const confirmAuthor = defineAct('author-confirm', {
  log: 'imports',
  fields: ['match'],
  // by 'person' (the default): the key of an AI actor or of a machine never confirms.
  run(ctx) {
    const { store, who } = ctx;
    const id = idOut(ctx.payload.match, 'record', 'the match');
    const m = matchOf(store, id);
    if (!m) fail('UNKNOWN', `there is no match ${id} of an old Git name`);
    if (m.state !== 'open') fail('STALE', `the match ${id} is ${m.state}; there is nothing to confirm`);
    if (who.person !== m.person) fail('NOT_ALLOWED', `only "${m.person}" confirms that this old Git name is theirs, with their own key`);
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    return { result: { match: id, person: m.person, state: 'confirmed' } };
  },
});

export const unmatchAuthor = defineAct('author-unmatch', {
  log: 'imports',
  fields: ['match', 'why'],
  run(ctx) {
    const { store, who, register } = ctx;
    const id = idOut(ctx.payload.match, 'record', 'the match');
    const m = matchOf(store, id);
    if (!m) fail('UNKNOWN', `there is no match ${id} of an old Git name`);
    if (m.state !== 'open' && m.state !== 'confirmed') fail('STALE', `the match ${id} is ${m.state} already`);
    ctx.contentId(ctx.payload.why, 'the reason');
    const mayEnd = who.roles.includes('admin') || who.person === m.person || register.personOf(m.key) === who.person;
    if (!mayEnd) fail('NOT_ALLOWED', 'a match is taken back by the one who proposed it, by the person it names, or by an admin');
    return { result: { match: id, was: m.state, state: 'taken-back' } };
  },
});

// ── Asks ─────────────────────────────────────────────────────────────────────

const LOG_POINT = { kind: 'log', id: 'imports' };

const recordRow = (r) => ({ id: r.id, by: r.by, key: r.key, time: r.time, line: r.line, head: r.head, tip: r.tip, count: r.count, sigs: { ...r.sigs }, odd: r.odd, tags: r.tags });
const matchRow = (m) => ({ id: m.id, author: m.author, person: m.person, state: m.state, by: m.by, time: m.time, confirmed: m.confirmed ? { by: m.confirmed.by, time: m.confirmed.time, answer: m.confirmed.answer } : null, ended: m.ended ? { by: m.ended.by, time: m.ended.time } : null });

defineAsk('imports.list', {
  run(ctx) {
    ctx.read(LOG_POINT);
    const records = importRecords(ctx.store).reverse().map(recordRow);
    const matches = allMatches(ctx.store).map(matchRow);
    return { imports: records, matches };
  },
});

defineAsk('imports.show', {
  run(ctx, args) {
    const id = idOut(args.id, 'record', 'the import record');
    ctx.read(LOG_POINT);
    const r = importRecord(ctx.store, id);
    if (!r) fail('UNKNOWN', `there is no import record ${id}`);
    const out = { ...recordRow(r), at: r.at, source: null, authors: [], authorsAll: 0, authorsContent: r.authors };
    if (r.source) {
      ctx.read({ kind: 'content', id: r.source });
      out.source = textOf(ctx.store, r.source);
    }
    if (r.authors) {
      ctx.read({ kind: 'content', id: r.authors });
      const names = linesOf(ctx.store, r.authors);
      out.authorsAll = names.length;
      out.authors = names.slice(0, MAX_AUTHORS_SHOWN).map((name) => {
        const author = idOfName(name);
        return { name, shown: shownPersonOf(ctx.store, author), matches: matchesOf(ctx.store, author).map(matchRow) };
      });
    }
    return out;
  },
});

// The content id of an old Git name as written (the bytes of the name, as a match names it).
function idOfName(name) {
  return idOf('content', Buffer.from(name, 'utf8'));
}
