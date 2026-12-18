// The commands of the hold and of the emergency path:
//   hold set, hold end, hold narrow, hold list          (the owner, the admins; the list also
//                                                        for the auditor)
//   key take         one admin, or the owner, takes the admin role or rights from another
//                    admin's key at once (the list of commands names it "key change
//                    --break-glass"; a row has one or two words, so it is "key take")
//   key restore      the "no" to an emergency use: gives back exactly what it took
//   key take-allow   the owner lets a person use the emergency path again after a "no"
//   key takes        the emergency uses, with what is late
// The "yes" to an emergency use and the decision of the end of a hold are "orchard approval
// decide". A command that writes a key event in the same step signs that event here,
// with the same key and the same time as its request (door/emergency.mjs makes the same body).

import { fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { backBody, takeBody, takeNumber } from '../../door/emergency.mjs';
import { eventSigs } from '../../door/handover.mjs';
import { makeKeyEvent } from '../../door/request.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { REASON, WHO, arg, dateOf, day, idBytes, needId, opt, short, table, textId } from './kit.mjs';

const NEED_REASON = { ...REASON, need: true };
const LIST_ALL = opt('all', 'flag', 'also what was ended or decided');
const CASE = opt('case', 'text', 'the case name: one word (small letters, digits, dot, dash), never the details of the case', { need: true });
const FROM = opt('from', 'text', 'keep only what was made from this date on, such as 2026-01-01');
const TO = opt('to', 'text', 'keep only what was made up to this date, such as 2026-06-30');
const TO_TOP = 'The owner and the auditor are told.';

// The start of a typed day (from) and its end (to), as milliseconds.
function fromOf(text) {
  if (text === undefined || text === null) return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(String(text)) ? `${text}T00:00:00Z` : String(text));
  if (!Number.isSafeInteger(t)) fail('USAGE', 'the start of the time span is a date such as 2026-01-01');
  return t;
}
const toOf = (text) => (text === undefined || text === null ? null : dateOf(text, 'the end of the time span'));

function scopeText(h) {
  const where = h.on === 'store' ? 'the whole store' : h.on === 'folder' ? `the folder ${h.name}/` : `the builder ${h.name}`;
  const span = h.from !== null || h.to !== null ? `, made ${h.from !== null ? `from ${day(h.from)} ` : ''}${h.to !== null ? `to ${day(h.to)}` : ''}`.trimEnd() : '';
  return `${where}${span}`;
}

const scopeArgs = (input) => {
  if (!['store', 'folder', 'builder'].includes(input.on)) fail('USAGE', 'a hold is on: store, folder or builder');
  if (input.on !== 'store' && !input.name) fail('USAGE', `a hold on a ${input.on} names it: ${input.on === 'folder' ? 'the folder, such as legal/contracts' : 'the person word of the builder'}`);
  return { on: input.on, name: input.on === 'store' ? null : input.name, from: fromOf(input.from), to: toOf(input.to) };
};

const signedEvent = (env, body, keyId) => eventSigs(makeKeyEvent(env.store, [env.needSigner()], 'set', { ...body, id: keyId }, env.now));

export const ROWS = [
  {
    name: 'hold set',
    group: 'hidden',
    summary: 'Keep a store, a folder or a builder from being destroyed while a legal case runs: purge and the clean-up stop for it. Hiding still works.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('on', 'what the hold keeps: store, folder or builder'), arg('name', 'the folder (such as legal/contracts) or the person word of the builder; nothing for the store', { need: false })],
    options: [CASE, NEED_REASON, FROM, TO],
    run(input, env) {
      const scope = scopeArgs(input);
      const why = textId(env, input.reason, 'the reason of the hold', { min: 3, max: 200 });
      return env.act('hold-set', { ...scope, case: input.case, why });
    },
    text: (d) => `Set the hold ${d.id} (case "${d.case}") on ${scopeText(d)}. Nothing it names is purged or cleaned up while it stands; ending it needs two people. ${TO_TOP}`,
  },
  {
    name: 'hold end',
    group: 'hidden',
    summary: 'Ask for the end of a hold. A second, different person decides it: another admin, or the owner.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('hold', 'the id of the hold (r_…), as "orchard hold list" shows it')],
    options: [NEED_REASON],
    run(input, env) {
      const hold = idBytes(input.hold, 'record', 'the id of a hold');
      const why = textId(env, input.reason, 'the reason of the end', { min: 3, max: 200 });
      return env.act('hold-end', { hold, why });
    },
    text: (d) => `Asked for the end of the hold ${d.hold} (case "${d.case}"): the ask is ${d.id}. It is decided by one of: ${d.deciders.join(', ')} (orchard approval decide ${d.id} yes). ${TO_TOP}`,
  },
  {
    name: 'hold narrow',
    group: 'hidden',
    summary: 'Ask to make a hold smaller: a smaller place or a shorter time span. A second, different person decides it.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('hold', 'the id of the hold (r_…)'), arg('on', 'what the hold keeps from then on: store, folder or builder'), arg('name', 'the folder or the person word of the builder', { need: false })],
    options: [NEED_REASON, FROM, TO],
    run(input, env) {
      const hold = idBytes(input.hold, 'record', 'the id of a hold');
      const scope = scopeArgs(input);
      const why = textId(env, input.reason, 'the reason of the narrowing', { min: 3, max: 200 });
      return env.act('hold-narrow', { hold, ...scope, why });
    },
    text: (d) => `Asked to narrow the hold ${d.hold} (case "${d.case}") to ${scopeText(d)}: the ask is ${d.id}. It is decided by one of: ${d.deciders.join(', ')}. ${TO_TOP}`,
  },
  {
    name: 'hold list',
    group: 'hidden',
    summary: 'See every hold that stands: what it keeps, its case, who set it and since when, and the asks to end or narrow it.',
    who: 'the owner, an admin or the auditor',
    store: 'write',
    key: true,
    args: [],
    options: [LIST_ALL],
    run(input, env) {
      return env.ask('hold.list', { all: Boolean(input.all) });
    },
    text: (d) => {
      if (!d.holds.length) return 'No hold stands.';
      const lines = table(['hold', 'case', 'keeps', 'set by', 'since', 'state'], d.holds.map((h) => [short(h.id), h.case, scopeText(h), h.by || '-', day(h.at), h.state]));
      for (const a of d.asks) lines.push(`  ask ${short(a.id)} to ${a.what} the hold ${short(a.hold)} by ${a.by}: ${a.state}${a.state === 'open' ? ` (decided by one of: ${a.deciders.join(', ') || 'nobody yet: a second admin is needed'})` : ''}`);
      return lines.join('\n');
    },
  },
  {
    name: 'key take',
    group: 'keys',
    summary: 'Emergency path: take the admin role or a right from the key of another admin, at once, while no second admin can sign. Reviewed within 7 days.',
    who: 'one admin, or the owner (never for a purge, a secret drop, giving anything, the auditor role or the owner key)',
    store: 'write',
    key: true,
    args: [arg('key', 'the key id (y_…) of the other admin'), arg('what', 'what is taken: admin (the role), and / or rights of that key', { many: true })],
    options: [NEED_REASON],
    run(input, env) {
      const key = needId(input.key, 'key', 'a key id');
      const what = [...new Set(input.what)];
      const body = takeBody(registerOf(env.store), key, what);
      const why = textId(env, input.reason, 'the reason of the emergency use', { min: 8 });
      return env.act('emergency-take', { key: idToBytes(key, 'key'), what, why, event: signedEvent(env, body, key) });
    },
    text: (d) => `Took ${d.what.join(', ')} from the key ${d.key} (${d.person}) by the emergency path: ${d.id}. ${TO_TOP} Another admin or the owner decides it by ${day(d.due)}: yes with orchard approval decide ${d.id} yes, no with orchard key restore ${d.id} --reason "…".`,
  },
  {
    name: 'key restore',
    group: 'keys',
    summary: 'Say "no" to an emergency use: give back exactly what it took, and nothing more. The one who used the path may not use it again until the owner allows it.',
    who: 'another admin or the owner (not the one who used the path, not the one it narrowed)',
    store: 'write',
    key: true,
    args: [arg('emergency', 'the id of the emergency use (r_…), as "orchard key takes" shows it')],
    options: [NEED_REASON],
    run(input, env) {
      const id = needId(input.emergency, 'record', 'the id of an emergency use');
      const list = env.ask('emergency.list', { all: true });
      const u = list.uses.find((x) => x.id === id);
      if (!u) fail('UNKNOWN', `there is no emergency use ${id} for you to see`);
      const register = registerOf(env.store);
      const n = takeNumber(register, { key: u.key, at: u.at });
      const live = register.get(u.key);
      const why = textId(env, input.reason, 'the reason of the "no"', { min: 8 });
      const payload = { emergency: idToBytes(id, 'record'), why };
      if (n !== null && live && !live.revoked) payload.event = signedEvent(env, backBody(register, n), u.key);
      return env.act('emergency-back', payload);
    },
    text: (d) => `Answered "no" to the emergency use ${d.emergency}: ${d.givenBack ? `the key ${d.key} has back exactly what was taken` : `the key ${d.key} was revoked since, so nothing was given back`}. ${TO_TOP}`,
  },
  {
    name: 'key take-allow',
    group: 'keys',
    summary: 'As the owner, let a person use the emergency path again after a "no" to their emergency use.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the one who used the path')],
    options: [NEED_REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 8 });
      return env.act('emergency-allow', { person: input.person, why });
    },
    text: (d) => `${d.person} may use the emergency path again. ${TO_TOP}`,
  },
  {
    name: 'key takes',
    group: 'keys',
    summary: 'See the uses of the emergency path: what was taken from which key, by whom, until when it is decided, and what is late.',
    who: 'the owner, an admin or the auditor',
    store: 'write',
    key: true,
    args: [],
    options: [LIST_ALL],
    run(input, env) {
      const out = env.ask('emergency.list', { all: Boolean(input.all) });
      // A use nobody decided in 7 days is shown to the owner and the auditor again, once
      // the first command that sees it and may write raises that alert.
      const told = [];
      for (const u of out.uses) {
        if (!u.late || u.lateTold) continue;
        try {
          env.act('emergency-late', { emergency: idToBytes(u.id, 'record') });
          told.push(u.id);
        } catch {
          // (an auditor's key, or another command told it a moment before: it stays as it is)
        }
      }
      return { ...out, told };
    },
    text: (d) => {
      if (!d.uses.length) return d.blocked.length ? `No emergency use waits. Kept from the path after a "no": ${d.blocked.join(', ')}.` : 'No emergency use waits.';
      const lines = table(['use', 'key', 'taken', 'by', 'decide by', 'state'], d.uses.map((u) => [short(u.id), `${short(u.key)} (${u.person})`, u.what.join(', '), u.by, day(u.due), u.state === 'open' ? (u.late ? 'late' : 'open') : u.state]));
      if (d.told.length) lines.push(`Told the owner and the auditor again of ${d.told.length} late uses.`);
      if (d.blocked.length) lines.push(`Kept from the path after a "no": ${d.blocked.join(', ')}.`);
      return lines.join('\n');
    },
  },
];
