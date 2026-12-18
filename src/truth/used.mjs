// Which contents are FILE contents.
//
// A store holds two families of content. A FILE content is one that a change of the store
// names as a version of a file, as its reason, or as its Git head; or that a change which
// was offered at the door and waits (a proposal) names so. Everything else is named only by
// a record of the ledger: the words of an item, a person card, a workspace entry, the typed
// reason of a record, a register entry, a card. Those are read only through the ask of their
// own area, which checks who asks (the item rule, the HR rule, …).
//
// The object side (objects.want, objects.may), a cache and a seed hand out by its id only a
// FILE content: a key with a read right on the whole store would otherwise get the words of
// any item and any person card by knowing (or guessing from a record) its content id, while
// "item show" and "builder show" refuse the same key.
//
//   isFileContent(store, id) -> true | false
//       A content that is both (the same bytes are a file and the words of an item) is a
//       file content.
//
// Why a waiting proposal counts: the persons who vote on it read the files it offers, also
// on a clone. What a proposal may name is guarded where it is offered: the door takes a
// change only when the key that offers it sent each content itself or may read it
// (door/intake.mjs, proof of possession), so naming a content never opens it.
//
// THE INDEX. Worked-out data, in the derived store: the map "used" (a short key of the
// content id -> one byte) and, for each of the two logs it is made from ("changes",
// "proposals"), one row that says up to which row of that log it was brought (map "usedto",
// key: the name of the log; value: the row number as text). It is brought up row by row, a
// batch at a time, never the whole set in memory. It can be thrown away: when the derived
// store was emptied the rows are gone, and the index is built again from the first row.
//
// This file only READS. The derived store is written by the door: bringUsedUp is handed the
// door's derived writer (door/intake.mjs: usedUp). Where nobody brought the index up yet
// (a store opened for reading, a clone that just fetched), isFileContent looks at the rows
// after the mark itself, a batch at a time, and keeps nothing: the answer is the same, only
// slower.

import { decodeChange } from './change.mjs';
import { decodeEvent, decodePacket } from './proposals.mjs';

export const USED_MAP = 'used';
const AT_MAP = 'usedto';
const STEP = 500;
const MARK = Buffer.from([1]);

// 32 hex letters (128 bits) of the content hash: nobody can make a second content with the
// same key, and the rows stay short.
const keyOf = (id) => String(id).slice(2, 34);

const namesOf = (c) => {
  const out = [c.reason];
  for (const e of c.entries) if (e.hash) out.push(e.hash);
  if (c.extra && c.extra.g) out.push(c.extra.g);
  return out;
};

// The contents one row names as a file version, a reason or a Git head. A row that does not
// read names nothing here (verify reports such a row).
const SOURCES = Object.freeze([
  {
    log: 'changes',
    named(row) {
      try {
        return namesOf(decodeChange(row.body));
      } catch {
        return [];
      }
    },
  },
  {
    log: 'proposals',
    named(row) {
      try {
        const ev = decodeEvent(row.body);
        if ((ev.kind !== 'open' && ev.kind !== 'revise') || !ev.data || !(ev.data.packet instanceof Uint8Array)) return [];
        return namesOf(decodePacket(ev.data.packet));
      } catch {
        return [];
      }
    },
  },
]);

function upTo(store, log) {
  const row = store.derived.get(AT_MAP, log);
  const n = row ? Number(Buffer.from(row.value).toString('utf8')) : 0;
  const head = store.records.head(log).seq;
  // A mark beyond the log is from another life of this folder: the log is read again.
  return Number.isSafeInteger(n) && n >= 0 && n <= head ? { at: n, head } : { at: 0, head };
}

// Brings the index up to the newest rows. derived: the derived writer of the store (only
// the door holds it).
export function bringUsedUp(store, derived) {
  for (const source of SOURCES) {
    let { at, head } = upTo(store, source.log);
    while (at < head) {
      const rows = store.records.range(source.log, at, STEP);
      if (!rows.length) break;
      const last = rows[rows.length - 1].seq;
      const work = () => {
        for (const row of rows) {
          for (const id of source.named(row)) {
            const key = keyOf(id);
            if (!store.derived.get(USED_MAP, key)) derived.set(USED_MAP, key, MARK);
          }
        }
        derived.set(AT_MAP, source.log, Buffer.from(String(last), 'utf8'));
      };
      derived.transaction(work);
      at = last;
      head = store.records.head(source.log).seq;
    }
  }
}

export function isFileContent(store, id) {
  if (typeof id !== 'string' || !id.startsWith('f_')) return false;
  if (store.derived.get(USED_MAP, keyOf(id))) return true;
  // The rows the index has not seen yet.
  for (const source of SOURCES) {
    let { at, head } = upTo(store, source.log);
    while (at < head) {
      const rows = store.records.range(source.log, at, STEP);
      if (!rows.length) break;
      for (const row of rows) if (source.named(row).includes(id)) return true;
      at = rows[rows.length - 1].seq;
    }
  }
  return false;
}
