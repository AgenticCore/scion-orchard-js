// Goals and items: work given down the reporting line.
//
// The state of the log "items", worked out from its records each time they changed. Nothing
// of it is stored. The door writes the records (door/items.mjs); this file only reads.
//
// An item is a goal or a piece of work:
//   what is wanted   the words: a content, named by its id (a correction is a new version: a
//                    new content; the old one stays readable), and beside it the title: the
//                    first line of the words, at most 80 characters, kept as text in the
//                    record (it is what a builder in the chain reads; it is not content)
//   who gave it      the giver, a person word
//   for whom         the receiver, a person word (for a goal and an item of one's own: the
//                    same person as the giver)
//   above            the item it came from, or none: a goal (kind 'goal') has none; an item
//                    of one's own may have none too, and is still not called a goal
//   state, result, every event with who and when, the reasons (contents, by id)
//   about            a map of words and ids: {} or, for an item that stands for a piece of
//                    work of a run, { playbook, version, phase, piece, run }
//
// The records of the log (each the signed request itself, truth/ledger.mjs):
//   goal-set      { text, title, about }
//   goal-close    { goal, how: 'met' | 'dropped', why, yes, list }
//   goal-replace  { goal, text, title, why }
//   item-add      { text, title, above, about }
//   item-give     { text, title, to, above, again, about }
//   item-ask      { text, title, to, above, about }
//   item-agree    { item, answer: 'yes' | 'no', correction }
//   item-plan     { item }      item-start { item }      item-accept { item }
//   item-hand     { item, result: { contents: [content ids], change, paths: [paths] } }
//   item-return   { item, changes }
//   item-end      { item, why, yes, list }
//   item-decline  { item, why }
//   item-correct  { item, text, title, why }
// (ids: 33 bytes; text, why, changes: content ids; list: the ids of the open items below that
// were shown and end in the same step.)
//
// The states of an item:
//   asked     a team-mate asked; nothing happens until the receiver says yes
//   given     in the receiver's Backlog          planned   To Do
//   started   In Progress                        returned  sent back with changes: In Progress
//   handed    In Review with the giver           done      accepted by its giver: Done
//   declined  handed back with a reason: in the giver's Backlog
//   ended     taken back (never Done)            refused   the team-mate said no
//   again     declined, then given again as a new item (linked)
// The states of a goal: open, met, dropped, replaced.
//
// When a builder leaves, nothing is written: when an item is read, the
// receiver and the giver who are switched off are stood in for by their manager ("the
// holder"). Each open item of the leaver is in the manager's Backlog until the manager moves
// it; the items the leaver gave come to the manager for review.
//
//   itemOf(store, id, now)        -> the view of one item, or null
//   itemsFor(store, person, now)  -> the views of the items this person gave, received or
//                                    holds for a leaver
//   chainOf(store, id)            -> { up: [ids up to the goal], down: [{ id, depth }] }
//   openBelow(store, id)          -> [ids] the open items below (not Done, not ended)
//   chainPeople(store, id, now)   -> Set of the person words in the chain of the item
//   columnOf(view, person)        -> the column of the item on this person's board, or null

import { ledgerMemory, safeId } from './ledger.mjs';
import { managerOf, ownerPersonOf, peopleState } from './people.mjs';
import { registerOf } from './registry.mjs';

export const ITEMS_LOG = 'items';
export const TITLE_MAX = 80;
export const MAX_RESULT = 50;

// Not yet finished: these end with an item above them.
export const OPEN_STATES = Object.freeze(['asked', 'given', 'planned', 'started', 'returned', 'handed', 'declined', 'open']);
// Work has started: a correction then waits for the receiver's yes.
export const STARTED_STATES = Object.freeze(['started', 'returned', 'handed']);
// An item below which new items may be put.
export const LIVE_STATES = Object.freeze(['given', 'planned', 'started', 'returned', 'handed', 'open']);

// The title: the first line of the words, at most 80 characters.
export function titleFrom(text) {
  const first = String(text ?? '').trim().split(/\r?\n/)[0] || '';
  return [...first.trim()].slice(0, TITLE_MAX).join('');
}

// ── The fold ─────────────────────────────────────────────────────────────────

const rawOf = ledgerMemory(ITEMS_LOG, () => ({ entries: [] }), (raw, e) => {
  raw.entries.push({ id: e.id, kind: e.kind, payload: e.payload, who: e.who, time: e.time });
});

const idList = (list, domain) => (Array.isArray(list) ? list.map((b) => safeId(b, domain)).filter(Boolean) : []);
const textOr = (t) => (typeof t === 'string' ? t : '');

// "about" of an item that stands for a piece of work of a run (the door checks it
// against the run when the item is written): { playbook, version, phase, piece, run }, or {}.
function aboutOf(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v) || v instanceof Uint8Array) return {};
  const run = safeId(v.run, 'record');
  if (!run || typeof v.playbook !== 'string' || !Number.isSafeInteger(v.version) || typeof v.phase !== 'string' || typeof v.piece !== 'string') return {};
  return { playbook: v.playbook, version: v.version, phase: v.phase, piece: v.piece, run };
}

function newItem(e, by, kind, how, giver, receiver, above) {
  const p = e.payload;
  return {
    id: e.id,
    kind,
    how,
    giver,
    receiver,
    above,
    firstAbove: above,
    movedFrom: null,
    versions: [{ id: e.id, content: safeId(p.text, 'content'), title: textOr(p.title), by, at: e.time, state: 'counts', why: null }],
    state: kind === 'goal' ? 'open' : how === 'ask' ? 'asked' : 'given',
    created: e.time,
    moved: e.time,
    result: null,
    results: [],
    returns: [],
    ended: null,
    declined: null,
    closed: null,
    agreed: null,
    replaces: null,
    replacedBy: null,
    again: null,
    againBy: null,
    about: aboutOf(p.about),
    events: [{ id: e.id, what: e.kind, by, at: e.time }],
  };
}

const isOpen = (rec) => Boolean(rec) && OPEN_STATES.includes(rec.state);

function move(rec, e, by, state) {
  rec.state = state;
  rec.moved = e.time;
  rec.events.push({ id: e.id, what: e.kind, by, at: e.time });
}

function endOne(rec, e, by, from) {
  if (!isOpen(rec) || rec.kind === 'goal') return;
  rec.ended = { id: e.id, why: safeId(e.payload.why, 'content'), by, at: e.time, from, result: Boolean(rec.result) };
  move(rec, e, by, 'ended');
}

const STEPS = {
  'goal-set'(s, e, by) {
    s.items.set(e.id, newItem(e, by, 'goal', 'goal', by, by, null));
  },
  'item-add'(s, e, by) {
    s.items.set(e.id, newItem(e, by, 'item', 'add', by, by, safeId(e.payload.above, 'record')));
  },
  'item-give'(s, e, by) {
    const rec = newItem(e, by, 'item', 'give', by, textOr(e.payload.to), safeId(e.payload.above, 'record'));
    const old = s.items.get(safeId(e.payload.again, 'record'));
    if (old && old.state === 'declined') {
      rec.again = old.id;
      old.againBy = e.id;
      move(old, e, by, 'again');
    }
    s.items.set(e.id, rec);
  },
  'item-ask'(s, e, by) {
    s.items.set(e.id, newItem(e, by, 'item', 'ask', by, textOr(e.payload.to), safeId(e.payload.above, 'record')));
  },
  'item-agree'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (!rec) return;
    const yes = e.payload.answer === 'yes';
    const vid = safeId(e.payload.correction, 'record');
    if (!vid) {
      if (rec.state !== 'asked') return;
      rec.agreed = { id: e.id, answer: yes ? 'yes' : 'no', by, at: e.time };
      move(rec, e, by, yes ? 'given' : 'refused');
      return;
    }
    const v = rec.versions.find((x) => x.id === vid && x.state === 'waits');
    if (!v) return;
    if (yes) {
      for (const x of rec.versions) if (x.state === 'counts') x.state = 'old';
      v.state = 'counts';
    } else v.state = 'refused';
    v.answer = { id: e.id, answer: yes ? 'yes' : 'no', by, at: e.time };
    rec.events.push({ id: e.id, what: e.kind, by, at: e.time });
  },
  'item-plan'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (rec) move(rec, e, by, 'planned');
  },
  'item-start'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (rec) move(rec, e, by, 'started');
  },
  'item-hand'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (!rec) return;
    const r = e.payload.result && typeof e.payload.result === 'object' ? e.payload.result : {};
    const result = {
      id: e.id,
      by,
      at: e.time,
      contents: idList(r.contents, 'content'),
      change: safeId(r.change, 'change'),
      paths: Array.isArray(r.paths) ? r.paths.filter((x) => typeof x === 'string') : [],
    };
    rec.result = result;
    rec.results.push(result);
    move(rec, e, by, 'handed');
  },
  'item-accept'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (rec) move(rec, e, by, 'done');
  },
  'item-return'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (!rec) return;
    rec.returns.push({ id: e.id, changes: safeId(e.payload.changes, 'content'), by, at: e.time });
    move(rec, e, by, 'returned');
  },
  'item-decline'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (!rec) return;
    rec.declined = { id: e.id, why: safeId(e.payload.why, 'content'), by, at: e.time };
    move(rec, e, by, 'declined');
  },
  'item-correct'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (!rec) return;
    // (An item of one's own has no other receiver to say yes: its correction counts at once.)
    const waits = STARTED_STATES.includes(rec.state) && rec.giver !== rec.receiver;
    for (const x of rec.versions) {
      if (x.state === 'waits') x.state = 'dropped';
      if (!waits && x.state === 'counts') x.state = 'old';
    }
    rec.versions.push({ id: e.id, content: safeId(e.payload.text, 'content'), title: textOr(e.payload.title), by, at: e.time, state: waits ? 'waits' : 'counts', why: safeId(e.payload.why, 'content') });
    rec.events.push({ id: e.id, what: e.kind, by, at: e.time });
  },
  'item-end'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.item, 'record'));
    if (!rec) return;
    endOne(rec, e, by, rec.id);
    for (const id of idList(e.payload.list, 'record')) endOne(s.items.get(id), e, by, rec.id);
  },
  'goal-close'(s, e, by) {
    const rec = s.items.get(safeId(e.payload.goal, 'record'));
    if (!rec || rec.kind !== 'goal' || rec.state !== 'open') return;
    const how = e.payload.how === 'dropped' ? 'dropped' : 'met';
    rec.closed = { id: e.id, how, why: safeId(e.payload.why, 'content'), by, at: e.time };
    move(rec, e, by, how);
    if (how === 'dropped') for (const id of idList(e.payload.list, 'record')) endOne(s.items.get(id), e, by, rec.id);
  },
  'goal-replace'(s, e, by) {
    const old = s.items.get(safeId(e.payload.goal, 'record'));
    if (!old || old.kind !== 'goal' || old.state !== 'open') return;
    const goal = newItem(e, by, 'goal', 'replace', by, by, null);
    goal.replaces = old.id;
    s.items.set(e.id, goal);
    old.closed = { id: e.id, how: 'replaced', why: safeId(e.payload.why, 'content'), by, at: e.time };
    old.replacedBy = e.id;
    move(old, e, by, 'replaced');
    // The open items directly under the old goal move under the new one.
    for (const child of s.items.values()) {
      if (child.above === old.id && isOpen(child)) {
        child.movedFrom = old.id;
        child.above = e.id;
      }
    }
  },
};

function fold(entries, register) {
  const s = { items: new Map(), children: new Map() };
  for (const e of entries) {
    const step = Object.hasOwn(STEPS, e.kind) ? STEPS[e.kind] : null;
    if (step) step(s, e, register.personOf(e.who));
  }
  for (const rec of s.items.values()) {
    if (!rec.above) continue;
    if (!s.children.has(rec.above)) s.children.set(rec.above, []);
    s.children.get(rec.above).push(rec.id);
  }
  return s;
}

const built = new WeakMap(); // raw -> { n, register, state }

function stateOf(store) {
  const raw = rawOf(store);
  const register = registerOf(store);
  const m = built.get(raw);
  if (m && m.n === raw.entries.length && m.register === register) return m.state;
  const state = fold(raw.entries, register);
  built.set(raw, { n: raw.entries.length, register, state });
  return state;
}

// ── Who holds an item now ─────────────────────────

// The person who stands for this person: they themselves, or, when switched off, their
// manager (and so on up, when that one left too). since: when the first of them left.
export function holderOf(store, person) {
  const s = peopleState(store);
  let cur = person;
  let since = null;
  for (let i = 0; i < 16; i += 1) {
    const b = s.builders.get(cur);
    if (!b || !b.off) break;
    if (since === null) since = Number.isSafeInteger(b.offAt) ? b.offAt : 0;
    const up = managerOf(store, cur) ?? ownerPersonOf(store);
    if (!up || up === cur) break;
    cur = up;
  }
  return { person: cur, since };
}

// ── Views ────────────────────────────────────────────────────────────────────

const copy = (x) => (x ? { ...x } : null);

function viewOf(store, rec) {
  const g = holderOf(store, rec.giver);
  const r = holderOf(store, rec.receiver);
  const counts = [...rec.versions].reverse().find((v) => v.state === 'counts') || rec.versions[0];
  const waiting = rec.versions.find((v) => v.state === 'waits') || null;
  return {
    id: rec.id,
    kind: rec.kind,
    how: rec.how,
    giver: rec.giver,
    receiver: rec.receiver,
    holder: { giver: g.person, receiver: r.person },
    takenOver: { giver: g.person !== rec.giver ? g.since : null, receiver: r.person !== rec.receiver ? r.since : null },
    above: rec.above,
    firstAbove: rec.firstAbove,
    movedFrom: rec.movedFrom,
    state: rec.state,
    title: counts.title,
    words: counts.content,
    version: counts.id,
    waiting: waiting ? { ...waiting } : null,
    versions: rec.versions.map((v) => ({ ...v, answer: v.answer ? { ...v.answer } : null })),
    created: rec.created,
    moved: rec.moved,
    result: rec.result ? { ...rec.result, contents: [...rec.result.contents], paths: [...rec.result.paths] } : null,
    results: rec.results.map((x) => ({ ...x, contents: [...x.contents], paths: [...x.paths] })),
    returns: rec.returns.map(copy),
    ended: copy(rec.ended),
    declined: copy(rec.declined),
    closed: copy(rec.closed),
    agreed: copy(rec.agreed),
    replaces: rec.replaces,
    replacedBy: rec.replacedBy,
    again: rec.again,
    againBy: rec.againBy,
    about: { ...rec.about },
    events: rec.events.map(copy),
  };
}

export function itemOf(store, id, now) {
  void now;
  if (typeof id !== 'string') return null;
  const rec = stateOf(store).items.get(id);
  return rec ? viewOf(store, rec) : null;
}

// Every item this person gave, received, or holds for a leaver; oldest first.
export function itemsFor(store, person, now) {
  void now;
  if (typeof person !== 'string' || !person) return [];
  const out = [];
  for (const rec of stateOf(store).items.values()) {
    if (rec.giver === person || rec.receiver === person) {
      out.push(viewOf(store, rec));
      continue;
    }
    const v = viewOf(store, rec);
    if (v.holder.giver === person || v.holder.receiver === person) out.push(v);
  }
  return out.sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
}

// Every item (for the notices of a goal closed: who stood in its tree).
export function allItems(store) {
  return [...stateOf(store).items.values()].map((rec) => viewOf(store, rec));
}

// The chain of an item: the items above it up to the goal, and all the items below it.
export function chainOf(store, id) {
  const s = stateOf(store);
  const up = [];
  const seen = new Set([id]);
  let cur = s.items.get(id);
  while (cur && cur.above && !seen.has(cur.above)) {
    seen.add(cur.above);
    up.push(cur.above);
    cur = s.items.get(cur.above);
  }
  const down = [];
  const walk = (at, depth) => {
    for (const child of s.children.get(at) || []) {
      if (seen.has(child)) continue;
      seen.add(child);
      down.push({ id: child, depth });
      walk(child, depth + 1);
    }
  };
  walk(id, 1);
  return { up, down };
}

// The open items below an item (not Done, not ended), in the order they were made.
export function openBelow(store, id) {
  const s = stateOf(store);
  return chainOf(store, id)
    .down.map((d) => s.items.get(d.id))
    .filter((rec) => isOpen(rec) && rec.kind !== 'goal')
    .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1))
    .map((rec) => rec.id);
}

// The person words of everyone in the chain of an item: the givers, receivers and holders of
// the item itself, of the items above it and of the items below it.
export function chainPeople(store, id, now) {
  void now;
  const s = stateOf(store);
  const out = new Set();
  const { up, down } = chainOf(store, id);
  for (const x of [id, ...up, ...down.map((d) => d.id)]) {
    const rec = s.items.get(x);
    if (!rec) continue;
    const v = viewOf(store, rec);
    for (const p of [rec.giver, rec.receiver, v.holder.giver, v.holder.receiver]) if (p) out.add(p);
  }
  return out;
}

// The column of an item on one person's board, or null. An ended item is
// in no column of anyone and is never Done.
export function columnOf(view, person) {
  const g = view.holder.giver;
  const r = view.holder.receiver;
  if (view.kind === 'goal') {
    if (person !== r) return null;
    if (view.state === 'open') return 'progress';
    if (view.state === 'met') return 'done';
    return null;
  }
  // A leaver's open item is in the holder's Backlog until the holder moves it.
  const fresh = view.takenOver.receiver !== null && view.moved < view.takenOver.receiver;
  switch (view.state) {
    case 'asked':
    case 'given':
      return person === r ? 'backlog' : null;
    case 'planned':
      return person === r ? (fresh ? 'backlog' : 'todo') : null;
    case 'started':
    case 'returned':
      return person === r ? (fresh ? 'backlog' : 'progress') : null;
    case 'handed':
      return person === g || person === r ? 'review' : null;
    case 'done':
      return person === g || person === r ? 'done' : null;
    case 'declined':
      return person === g ? 'backlog' : null;
    default:
      return null;
  }
}
