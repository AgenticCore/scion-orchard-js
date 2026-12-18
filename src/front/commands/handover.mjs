// The commands of the owner's key: a spare, and a hand-over that waits.
//   key handover          (the row is in front/commands.mjs; its work is startHandover here)
//   handover accept       the new owner key takes a hand-over that waited
//   handover stop         the owner key, the spare key or one admin stops one
//   handover list         the spare and the hand-overs, with their states
//   (The list of commands names the first "key handover accept". A row of the one table
//   has one or two words (defineTable), so the three are "handover accept", "handover
//   stop" and "handover list".)
//   key spare             register the first spare at once, or replace it (that waits)
//   key revoke-owner      run with the spare key: revoke the owner key at once
// A command that writes a key event in the same step (spare, replacement, two admins, accept,
// revoke-owner) signs that event here, with the same keys and the same time as its request
// (door/handover.mjs makes the same body and checks the signatures).

import { fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { eventSigs, ownerBody, ownerRevokeRaw, refuseNoRoute, routeOf, sortSigners, spareBody, spareRevokeRaw } from '../../door/handover.mjs';
import { makeKeyEvent } from '../../door/request.mjs';
import { SPARE_KEY_RIGHT, registerOf } from '../../truth/registry.mjs';

export { NO_SPARE_WARNING } from '../../truth/handover.mjs';
import { REASON, WHO, arg, day, idBytes, opt, textId } from './kit.mjs';

const MIN_REASON = 8;
const NEED_REASON = { ...REASON, need: true };
const ALL = ['the owner', 'the auditor', 'every admin'].join(', ');

function hexKey(text, what) {
  if (typeof text !== 'string' || !/^[0-9a-f]{64}$/i.test(text)) fail('USAGE', `${what} is 64 hex letters, as "orchard key make" prints it`);
  return Buffer.from(text, 'hex');
}

// A date the user typed as the start of misuse: 2026-11-01 is the start of that day (UTC).
function sinceOf(text) {
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(String(text)) ? `${text}T00:00:00Z` : String(text));
  if (!Number.isSafeInteger(t)) fail('USAGE', 'the date of suspected misuse is a date such as 2026-11-01');
  return t;
}

const signersOfInput = (input, env) => [env.needSigner(), ...(input.also || []).map((n) => env.signerOf(n))];

// ── key handover (the row of front/commands.mjs): start a hand-over that waits ──

export function startHandover(input, env) {
  const register = registerOf(env.store);
  const key = hexKey(input.public, 'the public key of the new owner');
  const signers = signersOfInput(input, env);
  const route = routeOf(sortSigners(register, signers.map((s) => s.keyId))) || refuseNoRoute(sortSigners(register, signers.map((s) => s.keyId)));
  const why = textId(env, input.reason, 'the reason of the hand-over', { min: MIN_REASON });
  const payload = { key, why, owner: idToBytes(register.owner, 'key'), route };
  // Two admins revoke the spare as they start: they sign that key event too.
  const spare = route === 'admins' ? register.spare() : null;
  if (spare) payload.event = eventSigs(makeKeyEvent(env.store, signers, 'revoke', spareRevokeRaw(spare.id), env.now));
  return env.act('handover-start', payload, { also: input.also || [] });
}

const ROUTE_WORDS = { owner: 'the owner key', spare: 'the spare owner key', both: 'the owner key and the spare owner key', admins: 'two admins' };

export function startHandoverText(d) {
  return [
    `Started the hand-over ${d.id} of the store to the key ${d.key}, by ${ROUTE_WORDS[d.route] || d.route}.`,
    `It waits ${d.wait} days: it can take effect from ${day(d.earliest)}, and only when the new key accepts it (orchard handover accept ${d.id}). It lapses on ${day(d.lapses)}.`,
    ...(d.spareRevoked ? [`The spare owner key ${d.spareRevoked} was revoked.`] : []),
    `${ALL} are told. Until it takes effect it can be stopped: orchard handover stop ${d.id} --reason "…"`,
  ].join('\n');
}

// ── The rows ─────────────────────────────────────────────────────────────────

function handoverLines(v) {
  const lines = [`${v.id}  ${v.what === 'owner' ? 'hand-over to' : 'new spare'} ${v.key}  ${v.state}${v.ended ? ` (${v.ended})` : ''}`];
  lines.push(`  started by ${ROUTE_WORDS[v.route] || v.route} on ${day(v.started)}; waits ${v.wait} days, until ${day(v.earliest)}; lapses on ${day(v.lapses)}`);
  if (v.stopped) lines.push(`  stopped on ${day(v.stopped.at)} by the key ${v.stopped.key}`);
  if (v.accepted) lines.push(`  took effect on ${day(v.accepted.at)}`);
  if (v.mayStop.length) lines.push(`  may stop it now: ${v.mayStop.join(', ')}`);
  return lines;
}

export const ROWS = [
  {
    name: 'handover accept',
    group: 'keys',
    summary: 'As the holder of the new owner key, accept a hand-over of the store after its days of waiting. Only then does it take effect.',
    who: 'the holder of the new owner key',
    store: 'write',
    key: true,
    args: [arg('handover', 'the id of the hand-over (r_…), as "orchard handover list" shows it')],
    options: [],
    run(input, env) {
      const handover = idBytes(input.handover, 'record', 'the id of a hand-over');
      const signer = env.needSigner();
      const v = env.ask('handover.show', { handover });
      if (!v || v.what !== 'owner' || !v.start) fail('UNKNOWN', `there is no hand-over ${input.handover} of the store`);
      if (signer.keyId !== v.key) fail('NOT_ALLOWED', `this hand-over is to the key ${v.key}; accept it with that key (--key)`);
      const ev = makeKeyEvent(env.store, [signer], 'owner', ownerBody(Buffer.from(v.public, 'hex'), v.start), env.now);
      return env.act('handover-accept', { handover, event: eventSigs(ev) });
    },
    text: (d) => `The store now belongs to the key ${d.owner} (hand-over ${d.handover}). The key ${d.from} is no longer the owner key; everything it signed stays valid.${d.spareRevoked ? ` The spare owner key of the owner before (${d.spareRevoked}) was revoked: register a spare of your own (orchard key spare --public …).` : ''} ${ALL} are told.`,
  },
  {
    name: 'handover stop',
    group: 'keys',
    summary: 'Stop a hand-over of the store, or a replacement of the spare, while it waits. One person is enough: stopping only narrows.',
    who: 'the owner key, the spare owner key or one admin (not the auditor)',
    store: 'write',
    key: true,
    args: [arg('handover', 'the id of the hand-over or replacement (r_…)')],
    options: [NEED_REASON],
    run(input, env) {
      const handover = idBytes(input.handover, 'record', 'the id of a hand-over');
      const why = textId(env, input.reason, 'the reason of the stop', { min: MIN_REASON });
      return env.act('handover-stop', { handover, why });
    },
    text: (d) => `Stopped ${d.handover}: it never takes effect. ${ALL} are told.`,
  },
  {
    name: 'handover list',
    group: 'keys',
    summary: 'List the spare owner key and the hand-overs that wait, with when each can take effect, when it lapses and who may stop it.',
    who: 'the owner, an admin or the auditor (the holder of a new key sees its own)',
    store: 'write',
    key: true,
    args: [],
    options: [opt('all', 'flag', 'also the hand-overs that took effect, were stopped or lapsed')],
    run(input, env) {
      const out = env.ask('handover.list', input.all ? { all: true } : {});
      // A lapse writes nothing by itself: the first command that sees it and
      // may write puts its row into the admin log, once. (The plain list shows only what
      // waits, so the lapsed ones are asked for here.)
      const seen = input.all ? out.handovers : env.ask('handover.list', { all: true }).handovers;
      for (const v of seen) {
        if (v.state !== 'lapsed' || v.lapseTold) continue;
        try {
          env.act('handover-lapse', { handover: idToBytes(v.id, 'record') });
        } catch {
          // (the auditor's key or the holder of a new key, or another command wrote it a moment before)
        }
      }
      return out;
    },
    text: (d) => {
      const lines = [];
      if (d.spare) lines.push(`The spare owner key: ${d.spare.key}${d.spare.since ? ` (since ${day(d.spare.since)})` : ''}.`);
      else lines.push('No spare owner key is registered. Make one on another computer (orchard key make) and register it: orchard key spare --public …');
      if (!d.handovers.length) lines.push('No hand-over waits.');
      for (const v of d.handovers) lines.push(...handoverLines(v));
      return lines.join('\n');
    },
  },
  {
    name: 'key spare',
    group: 'keys',
    summary: 'Register the spare owner key (the first one takes effect at once), or replace it (that waits 7 days, and the current spare can stop it).',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [],
    options: [
      opt('public', 'text', 'the public key, 64 hex letters, as "orchard key make" printed it on the other computer'),
      { ...REASON, about: 'why the spare is replaced (needed for a replacement)' },
      opt('finish', 'text', 'the id (r_…) of a replacement that waited its 7 days: the new spare takes effect now'),
    ],
    run(input, env) {
      const register = registerOf(env.store);
      const signer = env.needSigner();
      if (input.finish) {
        if (input.public || input.reason) fail('USAGE', 'give --finish alone: the replacement names its key and its reason already');
        const replace = idBytes(input.finish, 'record', 'the id of a replacement');
        const v = env.ask('handover.show', { handover: replace });
        if (!v || v.what !== 'spare') fail('UNKNOWN', `there is no replacement of the spare ${input.finish}`);
        const ev = makeKeyEvent(env.store, [signer], 'add', spareBody(register, Buffer.from(v.public, 'hex')), env.now);
        return { step: 'replaced', ...env.act('spare-replace', { replace, event: eventSigs(ev) }) };
      }
      if (!input.public) fail('USAGE', 'give the public key of the spare: --public HEX (or --finish ID to take a replacement that waited)');
      const key = hexKey(input.public, 'the public key of the spare');
      if (!register.hadSpare()) {
        if (input.reason) fail('USAGE', 'the first spare is registered at once and needs no reason');
        const ev = makeKeyEvent(env.store, [signer], 'add', spareBody(register, key), env.now);
        return { step: 'set', ...env.act('spare-set', { key, event: eventSigs(ev) }) };
      }
      const why = textId(env, input.reason, 'the reason of the replacement', { min: MIN_REASON });
      return { step: 'started', ...env.act('spare-replace', { key, why }) };
    },
    text: (d) => {
      if (d.step === 'set') return `Registered the spare owner key ${d.spare}. Keep it away from your daily computer: in a safe, or with one person you trust. ${ALL} are told.`;
      if (d.step === 'replaced') return `The spare owner key is now ${d.spare}${d.old ? `; the spare ${d.old} was revoked` : ''}. ${ALL} are told.`;
      return [
        `Started the replacement ${d.replace} of the spare by the key ${d.key}.`,
        `It waits 7 days, until ${day(d.earliest)}; the current spare can stop it (orchard handover stop ${d.replace} --reason "…"). Then take it: orchard key spare --finish ${d.replace}. It lapses on ${day(d.lapses)}.`,
        `${ALL} are told.`,
      ].join('\n');
    },
  },
  {
    name: 'key revoke-owner',
    group: 'keys',
    summary: 'With the spare owner key: revoke the owner key at once, when it is lost or stolen. Everything it signed before stays valid.',
    who: 'the spare owner key',
    store: 'write',
    key: true,
    args: [],
    options: [NEED_REASON, opt('since', 'text', 'the date from which the owner key was likely misused, such as 2026-11-01 (the auditor reviews what it signed from then)')],
    run(input, env) {
      const register = registerOf(env.store);
      const signer = env.needSigner();
      const k = register.get(signer.keyId);
      if (!k || k.revoked || !k.rights.includes(SPARE_KEY_RIGHT)) fail('NOT_ALLOWED', 'run this with the spare owner key (--key); no other key revokes the owner key');
      const why = textId(env, input.reason, 'the reason of the revoke', { min: MIN_REASON });
      const since = input.since ? sinceOf(input.since) : null;
      if (since !== null && since > env.now) fail('USAGE', 'the date of suspected misuse is not in the future');
      const ev = makeKeyEvent(env.store, [signer], 'revoke', ownerRevokeRaw(register.owner), env.now);
      return env.act('owner-revoke', { why, since, event: eventSigs(ev) });
    },
    text: (d) =>
      [
        `Revoked the owner key ${d.key}. From now on it signs nothing (it can still stop a hand-over that the spare starts). Everything it signed before stays valid.`,
        ...(d.since !== null ? [`Misuse is suspected from ${day(d.since)}: the auditor reviews what it signed from then (orchard audit read).`] : []),
        `${ALL} are told. Next, start a hand-over to a new owner key with this spare key: orchard key handover --public … --reason "…"`,
      ].join('\n'),
  },
];
