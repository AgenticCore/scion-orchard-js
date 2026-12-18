// The acts of the lines of work: make a line from a version, remove
// one, bring a removed one back. And the read rule of the private lines (the shelves, the
// automatic saves, the lines of the AI actors).
//
//   line-make     { name, from, why }   a new line that starts at the change "from"
//   line-remove   { name, why }         the line ends (its target is nothing from now on)
//   line-restore  { name, why }         a removed line comes back at the change it pointed to
//
// Each moves the line with the landing step's own moveRef (kinds "create" and "drop"), and
// hands it the writing of the record as its "also": the signed record (who and why) and the
// move are one step. Removing a line erases nothing: the changes stay, the moves stay (the
// log "moves"), and "line restore" brings the line back where it pointed.
//
// Who may make, remove or bring back a line: once a right was set in the store (package
// 2.3), only a builder who holds a write right somewhere in it, or the owner (checkWrite);
// until then every live registered key, as by default.
// Who may (truth/lines.mjs whyNotEnd): a guarded line is made, removed and brought back only
// by the owner; a shelf ("shelf/<person>/…") only by its own builder (and the owner); any
// other line is removed or brought back by the person who made it, or by the owner. Lines
// have no owner: this is the careful reading.

import { fail } from '../base/errors.mjs';
import { idOut } from '../truth/ledger.mjs';
import { moveRef } from '../truth/landing.mjs';
import { changeOpenTo, privateOwner, shelfOwner, whyNotEnd } from '../truth/lines.mjs';
import { checkRefName, movesOf, readRef } from '../truth/refs.mjs';
import { isGuarded } from '../truth/rulebook.mjs';
import { defineAct } from './acts.mjs';
import { plainWords } from './door.mjs';
import { addRule, checkSender, checkWrite, openReader } from './reading.mjs';

function nameOf(ctx) {
  const name = ctx.payload.name;
  if (typeof name !== 'string') fail('USAGE', 'the name of the line is missing');
  checkRefName(name);
  plainWords(name, 'the name of the line', ctx.store);
  return name;
}

defineAct('line-make', {
  log: 'lines',
  fields: ['name', 'from', 'why'],
  run(ctx) {
    const { store, who, now, rules, register } = ctx;
    const name = nameOf(ctx);
    const from = idOut(ctx.payload.from, 'change', 'the change the line starts at');
    const owner = who.roles.includes('owner');
    // A new line is a write into the store: once a right was set, a builder
    // who holds no write right in this store makes no line; until then, as by default.
    // (Asked first: a key that may not write at all is told so, whatever change it names.
    // That answer says nothing about the change.)
    if (!owner) checkWrite(store, who, '', now);
    // A change that stands only on the private line of another person is not there for this
    // key: the very same answer as for a change the store does not hold.
    if (!store.change(from) || !changeOpenTo(store, openReader(store, who, now).may, from)) fail('UNKNOWN', `there is no change ${from} in this store`);
    ctx.contentId(ctx.payload.why, 'the reason');
    if (isGuarded(rules, name) && !owner) fail('NOT_ALLOWED', `"${name}" is a guarded line; only the owner makes a guarded line by hand (work reaches it through the door)`);
    const shelf = shelfOwner(name);
    if (shelf !== null && shelf !== who.person) fail('NOT_ALLOWED', 'a shelf line is made by its own builder only (orchard shelf put)');
    const now_ = readRef(store, name);
    if (now_ && now_.target) fail('EXISTS', `there is a line "${name}" already; give another name`);
    if (now_) fail('EXISTS', `the line "${name}" was removed; its history stays under that name. Bring it back with "orchard line restore ${name}", or give another name`);
    return {
      result: { name, change: from, person: register.personOf(who.id) },
      commit: (write) => moveRef(store, { ref: name, expect: null, to: from, who: who.id, time: now, kind: 'create', also: write }),
    };
  },
});

defineAct('line-remove', {
  log: 'lines',
  fields: ['name', 'why'],
  run(ctx) {
    const { store, who, now, rules, register } = ctx;
    const name = nameOf(ctx);
    ctx.contentId(ctx.payload.why, 'the reason');
    const ref = readRef(store, name);
    if (!ref) fail('UNKNOWN', `there is no line named "${name}"`);
    if (!ref.target) fail('STALE', `the line "${name}" was removed already`);
    const no = whyNotEnd(store, register, rules, who, name, isGuarded(rules, name));
    if (no) fail('NOT_ALLOWED', no);
    // Removing a line is a write into the store, as making one is: once a right was set, a
    // builder who holds no write right removes no line, not even one they made before.
    // One exception: a person always drops their OWN shelf (a reader whose right was
    // narrowed after the shelf was put is not stuck with it). Nothing of anyone else's work
    // is touched by that, and the shelf's change and moves stay.
    const ownShelf = shelfOwner(name) !== null && shelfOwner(name) === who.person;
    if (ownShelf) checkSender(store, who);
    else if (!who.roles.includes('owner')) checkWrite(store, who, '', now);
    return {
      result: { name, was: ref.target },
      commit: (write) => moveRef(store, { ref: name, expect: ref.target, to: null, who: who.id, time: now, kind: 'drop', also: write }),
    };
  },
});

defineAct('line-restore', {
  log: 'lines',
  fields: ['name', 'why'],
  run(ctx) {
    const { store, who, now, rules, register } = ctx;
    const name = nameOf(ctx);
    ctx.contentId(ctx.payload.why, 'the reason');
    const ref = readRef(store, name);
    if (!ref) fail('UNKNOWN', `there is no line named "${name}", and there never was`);
    if (ref.target) fail('EXISTS', `the line "${name}" is there; it points to ${ref.target}`);
    const no = whyNotEnd(store, register, rules, who, name, isGuarded(rules, name));
    if (no) fail('NOT_ALLOWED', no);
    // Bringing a line back is a write into the store too (see line-remove).
    if (!who.roles.includes('owner')) checkWrite(store, who, '', now);
    const moves = movesOf(store, name);
    let to = null;
    for (const m of moves) if (m.to) to = m.to;
    if (!to || !store.change(to)) fail('UNKNOWN', `the line "${name}" never pointed to a change this store holds`);
    return {
      result: { name, change: to },
      commit: (write) => moveRef(store, { ref: name, expect: null, to, who: who.id, time: now, kind: 'create', also: write }),
    };
  },
});

// THE PRIVATE LINES. Three kinds of line belong to one person and are read by that person
// only: a shelf ("shelf/<person>/…"), an automatic save ("auto/<person>/…")
// and the own line of an AI actor ("actor/<person>/…": the actor reads for
// the builder behind it, so its person is that builder).
// The person word a private line belongs to, or null for a line that is not private (the
// pattern stands in truth/lines.mjs privateOwner, where the door's undo reads it too).
export function lineOwner(name) {
  return privateOwner(name);
}

// A change named by its id: the rule stands in truth/lines.mjs (changeOpenTo), below the
// door, so that the door's checks can ask it without a loop of imports.
export { changeOpenTo };

// The line a point names: the point of a line itself (kind "line"), or a point that says
// which line it stands on (a node of the graph: graph/graph.mjs pointOf). A text only: a
// point of another area may carry a number under that name (a line of a file).
const lineOfPoint = (point) => {
  const line = point.kind === 'line' ? point.id : point.line;
  return typeof line === 'string' ? line : null;
};

// A point that names a private line of another person is refused. The two rules are asked
// before every other rule (order 9: the rule "line-open" below and every rule that opens
// something, a share or a right, come after them), so that nothing opens what stands on
// the private line of another person.
addRule(
  'shelf-own',
  (ctx, point) => {
    const line = lineOfPoint(point);
    if (line === null) return null;
    const shelf = shelfOwner(line);
    if (shelf === null || shelf === ctx.person) return null;
    return { deny: 'a shelf is read by its own builder only' };
  },
  9,
);

addRule(
  'line-own',
  (ctx, point) => {
    const line = lineOfPoint(point);
    if (line === null || shelfOwner(line) !== null) return null;
    const owner = lineOwner(line);
    if (owner === null || owner === ctx.person) return null;
    return { deny: line.startsWith('auto/') ? 'an automatic save is read by its own builder only' : 'the line of an AI actor is read by the builder behind it only' };
  },
  9,
);

// The name of a line that is not the private line of another person is no secret and opens
// nothing by itself: every file, content and node that stands on the line is judged on its
// own, by the rules of its path. (So the key of an AI actor whose grant names one folder,
// and a builder who reads through a share, still ask the graph of a line.) An ask that
// takes a line asks this point first (graph/graph.mjs lineFor): a "no" comes from the two
// rules above, or from a builder who is switched off.
addRule('line-open', (ctx, point) => (point.kind === 'line' && typeof point.id === 'string' ? { via: 'line' } : null), 10);
