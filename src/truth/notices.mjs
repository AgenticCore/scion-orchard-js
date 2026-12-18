// Notices: how a builder is told. A notice is an entry on the builder's
// own To-do board, worked out from the records each time it is read. Nothing of it is
// stored but the builder's own marks (below).
//
// Two kinds:
//   to-do     stays until the thing itself is handled (an approval, a vote or a review that
//             waits for the builder: every card of the column "todo" of the board is one).
//             Marking it seen changes nothing.
//   to-know   goes when the builder marked it seen, or 30 days after its date.
//
//   registerNoticeSource(name, (store, person, now) => [notice])   for other areas
//   noticesOf(store, person, now) -> [notice]   with the seen marks and the 30 days applied
//
//   notice = {
//     id      stable (r_…): the same thing gives the same id
//     kind    'to-do' | 'to-know'
//     what    a word: what happened, or the kind of thing ('approval-decided', 'change-landed')
//     name    the id or word of the thing
//     date    when (milliseconds)
//     ask     [person words] whom to ask
//     point   the point the one read check is asked for (as a card of board.mjs)
//   }
// A notice never holds content: no text of a reason, no name of a person, no path.
//
// The log "notices" holds the builder's own marks, as records (signed by the builder's own
// key; door/board.mjs writes them):
//   notice-seen  { notice }   the builder saw this notice (a 33-byte record id)
//   notice-line  { on }       the count line after every command: on (true) or off (false)
// The marks belong to the person of the key that signed them. Nobody marks another
// builder's notices and nobody switches another builder's line.
//
// The sources of this file:
//   board       every card in the column "todo" of the board -> a to-do notice (same id)
//   approvals   an approval this person asked for that was decided -> to-know
//   changes     a held change this person offered that landed or was rejected -> to-know

import { encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { approvalOf, subjectKinds, subjectOf } from './approvals.mjs';
import { boardOf, boardPoint } from './board.mjs';
import { DAY_MS, ledgerMemory, safeId } from './ledger.mjs';
import { logMemory } from './log-cache.mjs';
import { decodeEvent, decodePacket } from './proposals.mjs';
import { registerOf } from './registry.mjs';

export const NOTICE_KINDS = Object.freeze(['to-do', 'to-know']);
export const TO_KNOW_DAYS = 30;

const sources = []; // [{ name, fn }]

export function registerNoticeSource(name, fn) {
  if (typeof name !== 'string' || !name) fail('FAULT', 'a source of notices has a name');
  if (typeof fn !== 'function') fail('FAULT', `the source of notices "${name}" has no function`);
  if (sources.some((s) => s.name === name)) fail('FAULT', `the source of notices "${name}" is defined twice`);
  sources.push({ name, fn });
}

// The stable id of a notice: the same thing that happened gives the same id.
export function noticeId(what, name) {
  return idOf('record', encode(['orchard-notice', String(what), String(name)]));
}

// ── The marks of the log "notices" ───────────────────────────────────────────

// Kept by the key that signed them; the person of a key is looked up when it is read.
const fresh = () => ({ seen: new Map(), line: new Map() });
function apply(state, e) {
  if (e.kind === 'notice-seen') {
    const id = e.payload.notice instanceof Uint8Array ? safeId(e.payload.notice, 'record') : null;
    if (!id) return;
    if (!state.seen.has(e.who)) state.seen.set(e.who, new Map());
    const mine = state.seen.get(e.who);
    if (!mine.has(id)) mine.set(id, e.time);
  } else if (e.kind === 'notice-line') {
    if (typeof e.payload.on !== 'boolean') return;
    state.line.set(e.who, { on: e.payload.on, seq: e.seq });
  }
}
const marksOf = ledgerMemory('notices', fresh, apply);

// The keys of this person (a person's own keys: the marks are signed with them).
function keysOf(store, person) {
  return registerOf(store)
    .list()
    .filter((k) => k.kind === 'person' && k.person === person)
    .map((k) => k.id);
}

// The notice ids this person marked as seen: Map id -> when.
export function seenOf(store, person) {
  const state = marksOf(store);
  const out = new Map();
  for (const key of keysOf(store, person)) {
    const mine = state.seen.get(key);
    if (mine) for (const [id, time] of mine) if (!out.has(id) || out.get(id) > time) out.set(id, time);
  }
  return out;
}

// Is the count line on for this person? On, until they switched it off themselves; the last
// switch counts.
export function lineIsOn(store, person) {
  const state = marksOf(store);
  let last = null;
  for (const key of keysOf(store, person)) {
    const s = state.line.get(key);
    if (s && (!last || s.seq > last.seq)) last = s;
  }
  return last ? last.on : true;
}

// ── The notices of one builder ───────────────────────────────────────────────

const whole = (n) => (Number.isSafeInteger(n) ? n : 0);
const words = (list) => [...new Set((list || []).filter((w) => typeof w === 'string' && w))].sort();

function noticeOf(n, person) {
  if (!n || !NOTICE_KINDS.includes(n.kind) || typeof n.what !== 'string' || typeof n.name !== 'string') return null;
  return {
    id: typeof n.id === 'string' ? n.id : noticeId(n.what, n.name),
    kind: n.kind,
    what: n.what,
    name: n.name,
    date: whole(n.date),
    ask: words(n.ask),
    point: n.point && typeof n.point === 'object' ? { ...n.point, kind: 'board', id: n.name, owner: person } : boardPoint(person, n.name),
  };
}

// Every notice of this person at `now`, oldest first: a to-do notice always; a to-know
// notice until it was marked seen, and for 30 days after its date.
export function noticesOf(store, person, now) {
  if (!Number.isSafeInteger(now)) fail('USAGE', 'the notices are worked out at a time that is handed in');
  if (typeof person !== 'string' || !person) return [];
  const seen = seenOf(store, person);
  const out = [];
  const ids = new Set();
  for (const s of sources) {
    for (const raw of s.fn(store, person, now) || []) {
      const n = noticeOf(raw, person);
      if (!n || ids.has(n.id)) continue;
      if (n.kind === 'to-know' && (seen.has(n.id) || now >= n.date + TO_KNOW_DAYS * DAY_MS)) continue;
      ids.add(n.id);
      out.push(n);
    }
  }
  return out.sort((a, b) => a.date - b.date || (a.id < b.id ? -1 : 1));
}

// ── The sources of this file ──────────────────────────────────────────────

// Every card the builder has to do is a to-do notice, with the id of its card.
registerNoticeSource('board', (store, person, now) =>
  boardOf(store, person, now).todo.map((c) => ({ id: c.id, kind: 'to-do', what: c.kind, name: c.thing.id, date: c.date, ask: c.ask, point: { ...c.point } })),
);

// The decisions in the log of each kind of approval: [{ approval id, log }] in the order
// they were written. One memory for each log, made when it is first needed.
const decisionMemories = new Map(); // log -> stateOf
function decisionsIn(store, log) {
  if (!decisionMemories.has(log)) {
    decisionMemories.set(
      log,
      ledgerMemory(log, () => [], (list, e) => {
        if (e.kind !== 'approval-decide') return;
        const id = e.payload.approval instanceof Uint8Array ? safeId(e.payload.approval, 'record') : null;
        if (id) list.push(id);
      }),
    );
  }
  return decisionMemories.get(log)(store);
}

registerNoticeSource('approvals', (store, person, now) => {
  const logs = new Set(subjectKinds().map((k) => subjectOf(k).log));
  const out = [];
  for (const log of logs) {
    for (const id of new Set(decisionsIn(store, log))) {
      const a = approvalOf(store, id, log, now);
      if (!a || a.by !== person || !a.decided || a.state === 'open') continue;
      out.push({ kind: 'to-know', what: 'approval-decided', name: a.id, date: a.decided.at, ask: a.decided.by ? [a.decided.by] : [], point: boardPoint(person, a.id) });
    }
  }
  return out;
});

// The held changes that ended: who offered each (its first packet's author key), and how it
// ended (landed or rejected), with when and the key that ended it.
const endedChanges = logMemory('proposals', () => new Map(), (state, row) => {
  let ev;
  try {
    ev = decodeEvent(row.body);
  } catch {
    return;
  }
  if (ev.kind === 'open') {
    if (state.has(row.key)) return;
    let author = null;
    try {
      author = decodePacket(ev.data.packet).author;
    } catch {
      author = null;
    }
    state.set(row.key, { author, ended: null });
  } else if (ev.kind === 'land' || ev.kind === 'reject') {
    const p = state.get(row.key);
    if (p && !p.ended) p.ended = { how: ev.kind === 'land' ? 'change-landed' : 'change-rejected', time: ev.time, who: ev.who };
  }
});

registerNoticeSource('changes', (store, person) => {
  const register = registerOf(store);
  const out = [];
  for (const [id, p] of endedChanges(store)) {
    if (!p.ended || !p.author || register.personOf(p.author) !== person) continue;
    const by = p.ended.who ? register.personOf(p.ended.who) : null;
    out.push({ kind: 'to-know', what: p.ended.how, name: id, date: p.ended.time, ask: by && by !== person ? [by] : [], point: boardPoint(person, id) });
  }
  return out;
});
