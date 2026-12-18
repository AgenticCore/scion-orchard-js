// Lines of work: who made, removed and brought back a line, and why.
//
// What is kept for a line and its moves (the place a line points to may not be a signed
// record):
//   - The map "refs" (truth/refs.mjs): for each line its target (the change it points to,
//     or nothing for a removed line) and the number of its moves. It is a map, changed in
//     place by compare-and-swap. It is NOT signed and NOT chained: it is the newest state.
//   - The log "moves": one row per move of a line, in the hash chain of the records store:
//     [1, line, to, kind, who, time]. kind: land, import, forward, undo, redo, create, drop.
//     For a landing (land, import) who and when are not stored: they are the author and the
//     time of the change that landed, and that change record is signed by its author (its
//     request is checked by the door). For a plain move (create, drop, forward, undo, redo)
//     who is the key id the door acted for and time is the door's time; the move row itself
//     carries NO signature and NO reason. Where the line came from is not stored either: it
//     is where the move before left it (movesOf works it out).
//   So the history of a line can be replayed and checked against the chain, and every
//   landing points to a signed change; but a plain move says who and when, never
//   why, and is not signed by the mover.
//
// This area adds the signed part for the moves it makes: each "line make", "line remove" and
// "line restore" is a record of the ledger (log "lines": the signed request whole, with its
// signer and the id of its reason), written in ONE step with the move it asked for
// (door/lines.mjs: moveRef with also). A move of this area is known again in the log "moves"
// by its kind (create or drop), its key and its time (the door's time of the act).
//
// Payloads (ids are 33 bytes; the name of a line is a line name of refs.mjs):
//   line-make     { name, from: change, why: content }
//   line-remove   { name, why }
//   line-restore  { name, why }
//
// This file only reads. The door writes (door/lines.mjs).

import { idFromBytes } from '../base/hash.mjs';
import { ledgerMemory } from './ledger.mjs';
import { listRefs, movesOf } from './refs.mjs';

// A CHANGE NAMED BY ITS ID. A line name is judged by the rules of the door; a change
// id is no line, so by its id a change that stands only on the private line of another
// person (a shelf change, an automatic save, the work of another builder's AI actor) was
// read past the name of its line. An ask that takes a change id asks this first, and
// answers a "no" exactly as for a change that is not there.
//   may: the read check of the store, asked without a read (ctx.may, reader.may)
// Open: the change stands on (is the head of, or lies behind the head of) at least one line
// the asker may read; or it stands on no line at all (as before: the id of a change of a
// removed line). Not open: it is found only behind the heads of lines the asker may not
// read. When the history is longer than the walk may go and such lines exist, the answer is
// "no": the careful side.
// A private line of another person that was removed (a dropped shelf) still hides its
// work: the change it pointed to last counts as the head of a line the asker may not read.
// (It stands here, below the door, because the door's checks ask it too: in door/lines.mjs
// it made a loop of imports, and the program did not start when the door was loaded first.)
const MAX_BEHIND = 200000;
export function changeOpenTo(store, may, change) {
  const open = [];
  const closed = [];
  for (const ref of listRefs(store)) {
    const mayRead = may({ kind: 'line', id: ref.name }) === true;
    if (ref.target) (mayRead ? open : closed).push(ref.target);
    else if (!mayRead && privateOwner(ref.name) !== null) {
      let last = null;
      for (const m of movesOf(store, ref.name)) if (m.to) last = m.to;
      if (last) closed.push(last);
    }
  }
  if (!closed.length) return true;
  if (open.includes(change)) return true;
  // Is `change` one of `heads` or behind one of them? true, false, or null (the walk ended
  // early). The walk goes out from all heads at once, one step at a time, so that a change
  // near the head of a line is found after a few steps.
  const behind = (heads) => {
    const seen = new Set();
    const todo = [...heads];
    for (let at = 0; at < todo.length; at += 1) {
      if (at > MAX_BEHIND) return null;
      const cur = todo[at];
      if (cur === change) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const c = store.change(cur);
      if (c) for (const p of c.parents) if (!seen.has(p)) todo.push(p);
    }
    return false;
  };
  const onOpen = behind(open);
  if (onOpen === true) return true;
  if (onOpen === null) return false;
  return behind(closed) === false;
}

export const LINE_KINDS = Object.freeze(['line-make', 'line-remove', 'line-restore']);
const SHELF = /^shelf\/([^/]+)\/./;

const optId = (bytes, domain) => {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    return idFromBytes(bytes, domain);
  } catch {
    return null;
  }
};

const stateOf = ledgerMemory('lines', () => new Map(), (state, entry) => {
  if (!LINE_KINDS.includes(entry.kind)) return;
  const name = entry.payload.name;
  if (typeof name !== 'string') return;
  let line = state.get(name);
  if (!line) {
    line = { name, events: [] };
    state.set(name, line);
  }
  line.events.push(
    Object.freeze({
      id: entry.id,
      kind: entry.kind,
      who: entry.who,
      time: entry.time,
      at: entry.at,
      change: entry.kind === 'line-make' ? optId(entry.payload.from, 'change') : null,
      why: optId(entry.payload.why, 'content'),
    }),
  );
});

// The records of one line, oldest first: [{ id, kind, who, time, at, change, why }].
export function lineRecords(store, name) {
  const line = stateOf(store).get(name);
  return line ? [...line.events] : [];
}

// The person word a shelf line belongs to ("shelf/<person>/<folder mark>/<n>"), or null
// for a line that is not a shelf.
export function shelfOwner(name) {
  const m = SHELF.exec(String(name));
  return m ? m[1] : null;
}

// The person who made a line: the signer of its last "line make" record; for a line that
// was not made by this area (a read into a new side line, an import), the person of the key
// of its first move. null when nothing is known.
export function makerOf(store, register, name) {
  const made = lineRecords(store, name).filter((e) => e.kind === 'line-make');
  if (made.length) return register.personOf(made[made.length - 1].who);
  const moves = movesOf(store, name);
  if (moves.length && moves[0].who) return register.personOf(moves[0].who);
  return null;
}

// THE PRIVATE LINES. Three kinds of line belong to one person: a shelf ("shelf/<person>/…"),
// an automatic save ("auto/<person>/…") and the own line of an
// AI actor ("actor/<person>/…": the actor works for the builder behind it, so its
// person is that builder). The person word a private line belongs to, or null for a line
// that is not private.
const PRIVATE_LINE = /^(auto|actor)\/([^/]+)\/./;
export function privateOwner(name) {
  const shelf = shelfOwner(name);
  if (shelf !== null) return shelf;
  const m = PRIVATE_LINE.exec(String(name));
  return m ? m[2] : null;
}

// Why this key may not remove or bring back this line, or null when it may.
//   A guarded line: only the owner. A shelf: only its own builder (and the owner).
//   Any other line: the person who made it, or the owner.
// (Lines have no owner; this is the careful reading.)
export function whyNotEnd(store, register, rules, who, name, guarded) {
  if (who.roles && who.roles.includes('owner')) return null;
  if (guarded) return `"${name}" is a guarded line; only the owner removes or brings back a guarded line`;
  const shelf = shelfOwner(name);
  if (shelf !== null) return shelf === who.person ? null : 'a shelf is read and dropped by its own builder only';
  const maker = makerOf(store, register, name);
  if (maker && maker === who.person) return null;
  return maker ? `the line "${name}" was made by the builder ${maker}; only that person, or the owner, removes it or brings it back` : `nobody is known to have made the line "${name}"; only the owner removes it or brings it back`;
}

// The moves of a line with who and why: movesOf joined with the records of this area.
// [{ seq, from, to, kind, who, person, time, record, why }] oldest first. record and why are
// null for a move (a landing, an undo, …): no reason is kept for a move.
export function lineMoves(store, register, name) {
  const records = lineRecords(store, name);
  const used = new Set();
  return movesOf(store, name).map((m) => {
    const want = m.kind === 'create' ? ['line-make', 'line-restore'] : m.kind === 'drop' ? ['line-remove'] : [];
    const r = records.find((e) => !used.has(e.id) && want.includes(e.kind) && e.who === m.who && e.time === m.time);
    if (r) used.add(r.id);
    return { seq: m.seq, from: m.from, to: m.to, kind: m.kind, who: m.who, person: m.who ? register.personOf(m.who) : null, time: m.time, record: r ? r.id : null, act: r ? r.kind : null, why: r ? r.why : null };
  });
}
