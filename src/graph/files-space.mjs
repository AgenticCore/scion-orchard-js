// The Files space: one view for each builder of everything they can
// open, across the stores of the company.
//
// IT IS A VIEW AND HOLDS NOTHING OF ITS OWN. This file keeps no record, no log,
// no map of the derived store and no cache: an answer is worked out when it is asked for,
// from what each store holds (door/files-space.mjs candidatesOf), and it is gone when it
// was handed out. Every file lives once, in its store.
//
// HOW AN ANSWER IS MADE (the ask is sent to the home store; truth/company.mjs):
//   1. for each open store of the company: the asker's key AS IT IS REGISTERED THERE. A
//      store that does not know the key, or where it is revoked, answers nothing and is
//      told nothing about;
//   2. what that store holds for this person, by kind (candidatesOf): unfiltered, never
//      shown or counted;
//   3. each candidate goes through THE ONE READ CHECK OF THE STORE IT IS IN (openReader of
//      that store; reader.filter), as the point { kind: 'file', id: its path }: what the
//      asker may not read is not there for them, and what is listed is a row of that
//      store's access log;
//   4. the entries of all stores, each with its kind, its store, its label, who made it and,
//      for an artifact, its piece, item and phase.
// An archived store is listed only when it is asked for by name (truth/company.mjs
// searchable).
//
// Asks:
//   files.list  { line, store, all, limit }   the view
//   files.open  { store, path, line, change, raw }   one file of the view: the read is
//               checked and logged in the store the file is in, then its bytes are handed out

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { defineAsk } from '../door/asks.mjs';
import { FILES_KINDS, MAX_WALK, candidatesOf } from '../door/files-space.mjs';
import { changeOpenTo } from '../door/lines.mjs';
import { openReader } from '../door/reading.mjs';
import { labelOfChange } from '../truth/artifacts.mjs';
import { memberOf, searchable } from '../truth/company.mjs';
import { show } from '../truth/gate.mjs';
import { idOut, isWord } from '../truth/ledger.mjs';
import { showPerson } from '../truth/persons.mjs';
import { readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { cleanPath } from '../truth/rights.mjs';
import { isText } from '../truth/secrets.mjs';
import { lineReadable } from './graph.mjs';

export const FILES_SPACE_FORMAT = 1; // of the answers; nothing of the view is stored
export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 1000;
export const MAX_OPEN_BYTES = 8 * 1024 * 1024;
const CHUNK = 50;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

const lineIn = (v) => (v === undefined || v === null ? 'main' : typeof v === 'string' && REF.test(v) ? v : fail('USAGE', 'a line is named by its name, such as main'));

// The stores this ask goes through: [{ store, name, kind, cls }], the home store first.
function storesFor(ctx, name) {
  if (name !== undefined && name !== null && !isWord(name)) fail('USAGE', 'a store is named by its name on the list of stores (orchard store list)');
  const rows = searchable(ctx.store, name ? [name] : []).filter((r) => !name || r.name === name);
  const list = rows.map((r) => ({ store: r.store, name: r.name, kind: r.kind, cls: r.cls }));
  // A store that is on no list (a store opened alone) is a company of one.
  if (!list.length && !name && !memberOf(ctx.store)) list.push({ store: ctx.store, name: null, kind: null, cls: ctx.store.genesis.cls });
  return list;
}

// The reader of the store a thing is in: the ask's own for the home store, else one opened
// with the asker's key as that store registers it; null when it does not know the key.
function readerIn(ctx, store) {
  if (store === ctx.store) return { reader: ctx.reader, person: ctx.who.person, own: false };
  const key = registerOf(store).get(ctx.who.id);
  if (!key || key.revoked) return null;
  return { reader: openReader(store, key, ctx.now), person: key.person, own: true };
}

defineAsk('files.list', {
  by: 'any',
  run(ctx, args) {
    const line = lineIn(args.line);
    const all = args.all === true;
    const limit = Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, MAX_LIMIT) : DEFAULT_LIMIT;
    const entries = [];
    const stores = [];
    let left = 0;
    let more = false;
    for (const row of storesFor(ctx, args.store)) {
      const r = readerIn(ctx, row.store);
      if (!r) {
        left += 1;
        continue;
      }
      try {
        const got = candidatesOf(row.store, r.person, ctx.now, { line, all });
        // The line is judged before its files are looked at (graph/graph.mjs lineReadable):
        // a line the asker may not read (the shelf of another builder) is a line that is
        // not there. Then the store answers with what does not hang on a line: the artifacts.
        const found = lineReadable(r.reader.may, line) ? got : { entries: got.entries.filter((e) => e.kind === 'artifact'), cut: false };
        if (found.cut) more = true;
        stores.push(row.name || row.store.id);
        // The filter runs before anything is shown or counted, a chunk at a time, so that a
        // limit that is reached leaves no row in the access log for what was not listed.
        for (let i = 0; i < found.entries.length; i += CHUNK) {
          if (entries.length >= limit) {
            more = true;
            break;
          }
          const chunk = found.entries.slice(i, i + CHUNK).slice(0, limit - entries.length);
          if (chunk.length < Math.min(CHUNK, found.entries.length - i)) more = true;
          const kept = new Set(r.reader.filter(chunk.map((e) => e.point)));
          for (const e of chunk) {
            if (!kept.has(e.point)) continue;
            entries.push({
              kind: e.kind,
              store: row.name,
              storeId: row.store.id,
              storeKind: row.kind,
              path: e.path,
              label: e.label,
              made: e.made,
              by: e.by ? showPerson(row.store, e.by) : null,
              actor: e.actor,
              at: e.at,
              change: e.change,
              content: e.content,
              team: e.team,
              share: e.share,
              artifact: e.artifact,
              run: e.run,
              piece: e.piece,
              phase: e.phase,
              item: e.item,
              try: e.try,
            });
          }
        }
      } finally {
        if (r.own) r.reader.close();
      }
    }
    return { line, kinds: [...FILES_KINDS], entries, stores, left, more };
  },
});

defineAsk('files.open', {
  by: 'any',
  run(ctx, args) {
    const path = cleanPath(args.path);
    if (!path) fail('USAGE', 'name the file by its path in the store, as "orchard myfiles" shows it');
    const rows = storesFor(ctx, args.store);
    const row = args.store ? rows[0] : rows.find((x) => x.store === ctx.store) || rows[0];
    if (!row) fail('UNKNOWN', 'no open store of the company has that name (orchard store list)');
    const r = readerIn(ctx, row.store);
    if (!r) fail('NOT_ALLOWED', 'your key is not registered in that store');
    try {
      const s = row.store;
      // Checked and written into the access log of the store the file is in, before
      // anything about the file is said (also that it is not there).
      r.reader.read({ kind: 'file', id: path });
      let change = null;
      if (args.change !== undefined && args.change !== null) change = idOut(args.change, 'change', 'the change');
      else {
        // A line the asker may not read is a line that is not there (graph/graph.mjs).
        const line = lineIn(args.line);
        const ref = lineReadable(r.reader.may, line) ? readRef(s, line) : null;
        change = ref && ref.target ? ref.target : null;
      }
      // By its id: a change that stands only on the private line of another person is a
      // change that is not there (door/lines.mjs, changeOpenTo).
      if (change && args.change !== undefined && args.change !== null && isId(change, 'change') && s.change(change) && !changeOpenTo(s, r.reader.may, change)) change = null;
      if (!change || !isId(change, 'change') || !s.change(change)) fail('UNKNOWN', 'there is no such line or change in that store');
      const e = s.trees.get(s.rootOf(change), path);
      if (!e || e.mode === 'dir' || typeof e.hash !== 'string') fail('UNKNOWN', `there is no file "${path.slice(0, 200)}" at that point of the store`);
      const shown = show(s, e.hash);
      if (shown.state !== 'ok' || !shown.bytes) fail(shown.state === 'missing' ? 'NOT_LOCAL' : 'HIDDEN_CONTENT', shown.state === 'missing' ? 'the content of this file is not in this store' : 'the content of this file was hidden; it is not shown');
      if (shown.bytes.length > MAX_OPEN_BYTES) fail('TOO_BIG', `this file has ${shown.bytes.length} bytes; a file opened from the view is at most ${MAX_OPEN_BYTES}. Write it into a working folder instead: orchard checkout --only PATH`);
      // The label is that of the change that wrote this version of the file.
      let wrote = change;
      for (let cur = change, steps = 0; cur && steps < MAX_WALK; steps += 1) {
        const c = s.change(cur);
        if (!c) break;
        if (c.entries.some((x) => x.path === path && x.hash === e.hash)) {
          wrote = c.id;
          break;
        }
        cur = c.parents[0] || null;
      }
      const label = labelOfChange(s, wrote);
      const text = isText(shown.bytes);
      return {
        store: row.name,
        storeId: s.id,
        path,
        change,
        content: e.hash,
        size: shown.bytes.length,
        label: label.cls,
        text: text ? shown.bytes.toString('utf8') : null,
        bytes: args.raw === true ? new Uint8Array(shown.bytes) : null,
      };
    } finally {
      if (r.own) r.reader.close();
    }
  },
});
