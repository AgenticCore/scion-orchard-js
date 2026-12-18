// THE ONE READ CHECK.
//
// Every read that the server answers passes through checkRead: the contents of the object
// side, the rows a clone fetches, the To-do board, the HR view, an item, and
// every read of the knowledge graph. There is exactly one such function. It decides, and it
// writes the row of the access log in the same breath: a read that is not logged does not
// happen, and a refusal is logged too.
//
//   const reader = openReader(store, who, now)     who: the key row of the asker (register)
//   reader.read(point)        -> { via, share }    or it refuses with NOT_ALLOWED
//   reader.may(point)         -> true / false      asks without reading: nothing is logged
//   reader.refuse(point)      writes the refusal row of a point the asker is turned away
//                             from without read() (an "absent" answer, a refusal of the ask)
//   reader.filter(points)     -> the points that may be read (each logged as a read)
//   reader.close()            writes the rows of this request into the access log, in one
//                             step. The answer is handed out only after close() came back.
//
// A point: { kind, id, store?, folder?, owner?, team?, restricted?, label? }
//   kind      a word: 'store' (the whole store), 'folder' (id: its path), 'file' (id: its
//             path), 'content' (id: a content id; folder: the path it stands at, when known),
//             'log' (id: its name), 'board' (id: the person whose board), 'hr', 'item'
//             (id: the item), 'share', 'node' (a node of the knowledge graph), …
//   owner     the person word the thing belongs to (their own things are always readable
//             to them)
//   The other fields are what the rules (door/rights.mjs, door/shares.mjs, door/items.mjs) look at.
//
// Who the read is counted for: the builder of the key. A key of an AI actor reads for the
// builder it works for and never reaches more than that builder; the row names both.
//
// The rules themselves are added by the areas that own them, through addRule: each rule
// is asked in turn, and the first that says yes opens the read. With no rule saying yes the
// read is refused. A rule may also say no for good (deny), which ends the asking: a hold, a
// restricted point, a switched-off builder.
//
//   addRule(name, (ctx, point) => null | { via, share? } | { deny: 'why' })
//   ctx: { store, who, person, builder, actor, now, register, rules }

import { fail } from '../base/errors.mjs';
import { ACCESS_LOG, MAX_POINT, encodeAccess } from '../truth/access-rows.mjs';
import { builderOfKey } from '../truth/people.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { registerOf } from '../truth/registry.mjs';
import { rulesOf } from '../truth/rulebook.mjs';

const rulesList = []; // [{ name, order, fn }] asked in order
let fallback = null; // the starting rule, used until the access rules are set

// order: lower is asked first. Denying rules (holds, restricted, switched off) use 10 to 30;
// opening rules 50 to 90.
export function addRule(name, fn, order = 50) {
  if (rulesList.some((r) => r.name === name)) fail('FAULT', `the read rule "${name}" is defined twice`);
  rulesList.push({ name, order, fn });
  rulesList.sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : 1));
}

// The rule that holds while a store has no access records at all (the starting rights):
// every live registered key reads the store it is registered in. door/rights.mjs sets a rule
// that says when this no longer holds.
export function setFallbackRule(fn) {
  fallback = fn;
}

const pointText = (point) => {
  const text = String(point.id ?? '');
  return Buffer.byteLength(text) > MAX_POINT ? `${text.slice(0, 200)}…` : text || '-';
};

function decide(ctx, point) {
  if (!point || typeof point.kind !== 'string') fail('FAULT', 'a read names its point');
  if (ctx.builder && ctx.builder.off) return { deny: 'this builder is switched off' };
  for (const rule of rulesList) {
    const out = rule.fn(ctx, point);
    if (out && (out.via || out.deny)) return out;
  }
  if (fallback) {
    const out = fallback(ctx, point);
    if (out) return out;
    return { deny: 'no rule of this store lets this key read it' };
  }
  // The base rule: a live registered key reads its store. The things of one person stay theirs.
  if (point.owner && point.owner !== ctx.person) return { deny: 'this belongs to another builder' };
  return { via: 'registered' };
}

export function openReader(store, who, now) {
  if (!who || !who.id) fail('NOT_ALLOWED', 'a read is asked with a registered key');
  if (!Number.isSafeInteger(now)) fail('USAGE', 'a read is handed the time of the server');
  const builder = builderOfKey(store, who.id);
  const ctx = Object.freeze({ store, who, person: who.person, builder, actor: who.kind === 'actor' ? who.id : null, now, register: registerOf(store), rules: rulesOf(store) });
  const rows = [];
  let closed = false;
  let refusals = 0;
  const note = (point, via, share, ok) => {
    if (!ok) refusals += 1;
    rows.push(encodeAccess({ time: now, key: who.id, person: who.person, actor: ctx.actor, kind: point.kind, point: pointText(point), via, share: share || null, ok }));
  };
  const flush = () => {
    if (!rows.length) return;
    const w = writerOf(store);
    const batch = rows.splice(0);
    w.transaction(() => {
      for (const row of batch) w.append(ACCESS_LOG, who.person, row);
    });
  };
  return Object.freeze({
    ctx,
    may(point) {
      const out = decide(ctx, point);
      return Boolean(out.via);
    },
    read(point) {
      if (closed) fail('FAULT', 'this read was closed already');
      const out = decide(ctx, point);
      if (!out.via) {
        note(point, 'refused', null, false);
        // The refusal is written down before it is told.
        flush();
        fail('NOT_ALLOWED', `the key "${who.name}" may not read this: ${out.deny}`);
      }
      note(point, out.via, out.share, true);
      return { via: out.via, share: out.share || null };
    },
    // A refusal that an ask makes without read(): an "absent" answer for what the key may
    // not read, a NOT_ALLOWED of the ask's own. It writes the refusal row and returns (the
    // ask then answers or refuses as it does). A refusal is logged too.
    refuse(point) {
      if (closed) fail('FAULT', 'this read was closed already');
      if (!point || typeof point.kind !== 'string') fail('FAULT', 'a refusal names its point');
      note(point, 'refused', null, false);
      flush();
    },
    // How many refusal rows this reader wrote (asks.mjs: an ask that refuses writes one).
    refusals: () => refusals,
    filter(points, opts = {}) {
      if (closed) fail('FAULT', 'this read was closed already');
      const kept = [];
      const each = () => {
        for (const point of points) {
          const out = decide(ctx, point);
          // A point that is cut out of a list on this computer is a refusal row as well
          // (opts.noteCut, door/local-view.mjs). The rows are written when the reader closes.
          if (!out.via && opts.noteCut === true) note(point, 'refused', null, false);
          if (!out.via) continue; // what the asker may not read is not there for them: not shown, not counted
          note(point, out.via, out.share, true);
          kept.push(point);
        }
      };
      // The whole list is decided in one steady stretch of the records (storage/records-
      // sqlite.mjs steady): the rules read the same few rows for every point (the rights,
      // the shares, the holds, the register), and those rows are read once for the list,
      // not once for each point. The rows of the access log are written at close, not here;
      // and should a rule write, the stretch forgets what it kept. So every decision is the
      // one it would be on its own.
      const records = store.records;
      if (records && typeof records.steady === 'function') records.steady(each);
      else each();
      return kept;
    },
    close() {
      closed = true;
      flush();
    },
  });
}

// "Could this builder read this point?", asked without a read: nothing is logged. For the
// areas that must judge a builder who is not the asker: a share may not be wider than its
// giver reaches, the list of who can read what, a notice that is worked out for
// a builder. person: a person word. The builder is judged by their own person key, never by
// the key of one of their AI actors.
export function couldRead(store, person, point, now) {
  const register = registerOf(store);
  const key = register.list().find((k) => !k.revoked && k.kind === 'person' && k.person === person);
  if (!key) return false;
  const ctx = Object.freeze({ store, who: key, person, builder: builderOfKey(store, key.id), actor: null, now, register, rules: rulesOf(store) });
  return Boolean(decide(ctx, point).via);
}

// The same, with the reason: { via, share } or { deny }.
export function howRead(store, person, point, now) {
  const register = registerOf(store);
  const key = register.list().find((k) => !k.revoked && k.kind === 'person' && k.person === person);
  if (!key) return { deny: 'this person has no live key in this store' };
  const ctx = Object.freeze({ store, who: key, person, builder: builderOfKey(store, key.id), actor: null, now, register, rules: rulesOf(store) });
  return decide(ctx, point);
}

// ── Writing ──────────────────────────────────────────────────────────────────
// Who may WRITE where is asked in one place too: the door asks it for every path of a change
// (door/checks.mjs) and for every content that is sent to a server (door/remote.mjs).
// door/rights.mjs sets the rule; until then the rule book's own path policy decides
// alone, and this says yes to every live registered key.
//
//   setWriteRule((ctx, path) => null | { deny: 'why' })     path: a path in the store, or
//                                                           '' for the store as a whole
let writeRule = null;
export function setWriteRule(fn) {
  writeRule = fn;
}

// "May this key send anything at all?": a live registered key of a builder who is not
// switched off. The first half of checkWrite, alone for the one place that takes the TEXT of
// an act from a key that may not write files (door/remote.mjs): sending the words of
// one's own act is not a write of files. Returns the builder row (or null).
export function checkSender(store, who) {
  if (!who || !who.id || who.revoked) fail('NOT_ALLOWED', 'a write is asked with a live registered key');
  const builder = builderOfKey(store, who.id);
  if (builder && builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
  return builder;
}

// Refuses with NOT_ALLOWED when the key may not write there. Nothing is logged for a yes:
// what was written is in the records, signed.
export function checkWrite(store, who, path, now) {
  const builder = checkSender(store, who);
  if (!writeRule) return true;
  const out = writeRule(Object.freeze({ store, who, person: who.person, builder, actor: who.kind === 'actor' ? who.id : null, now, register: registerOf(store), rules: rulesOf(store) }), path || '');
  if (out && out.deny) fail('NOT_ALLOWED', `the key "${who.name}" may not write ${path ? `"${path}"` : 'into this store'}: ${out.deny}`);
  return true;
}

// One read, checked and logged, for code that reads a single point.
export function checkRead(store, who, point, now) {
  const reader = openReader(store, who, now);
  const out = reader.read(point);
  reader.close();
  return out;
}
