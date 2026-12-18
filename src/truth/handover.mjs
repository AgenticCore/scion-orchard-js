// The spare owner key and the hand-overs of the store: the state of the
// log "handover", worked out from its records. This file only reads; the door writes
// (door/handover.mjs).
//
// The records of the log (each is the signed request itself, truth/ledger.mjs):
//   spare-set       { key, event }              the first spare owner key, at once
//   spare-replace   { key, why }                starts the replacement of the spare (waits)
//   spare-replace   { replace, event }          takes a replacement that waited
//   handover-start  { key, why, owner, route, event? }   starts a hand-over (waits)
//   handover-stop   { handover, why }           stops a hand-over or a replacement
//   handover-accept { handover, event }         the new owner key takes the store over
//   owner-revoke    { why, since, event }       the spare key revokes the owner key
//   handover-lapse  { handover }                the mark that a lapse was written into the
//                                               admin log (once, by the first command that
//                                               sees the lapse and may write)
//   (key: a 32-byte public key; owner: the 33-byte id of the owner key the hand-over is for;
//   route: who started it, a word of HANDOVER_ROUTES; why: a typed reason, a content;
//   event: the signatures of the key event that is written in the same step; since: the
//   time from which misuse of the owner key is suspected, or null.)
//
// Who is the spare is read from the key register (it is the live key with the right
// spare-owner), so that a clone, which holds the register but not this log, knows it too.
//
// A hand-over or a replacement, as handed out (a "view"; every reader takes now):
//   { id, what: 'owner' | 'spare', key: the new key id, public: its 64 hex letters,
//     owner: the owner key id it was started for, route, by: [the key ids that started it],
//     started: the time of the door, at: the time it was signed, why: content id,
//     state: 'waiting' | 'ready' | 'accepted' | 'stopped' | 'lapsed',
//     ended: why it no longer counts although nobody stopped it (a key that started it was
//            revoked, the owner key changed), or null,
//     wait: days, earliest: when it can take effect, lapses: when it lapses,
//     stopped: { id, key, at, why } | null, accepted: { id, key, at } | null,
//     lapseTold: true when its lapse has its row of the admin log,
//     mayStop: words of who may stop it now: 'owner' (the live owner key), 'revoked-owner'
//              (the owner key, also when it was revoked), 'spare', 'admins' }
// The states are worked out from the time handed in, never written by a timer: "waiting"
// until its wait (7 days; 14 for two admins) is over, then "ready" until the new key takes
// it or 30 days after its start, when it has "lapsed".
//
// A hand-over is also an approval record of the kind "handover", on the
// boards of the owner, the spare holder (the owner's person word) and every admin. It is
// never decided by a yes or a no: it is stopped (handover-stop) or taken (handover-accept).

import { fail } from '../base/errors.mjs';
import { idToBytes } from '../base/hash.mjs';
import { registerSubject } from './approvals.mjs';
import { keyIdOf } from './keys.mjs';
import { DAY_MS, entryOf, ledgerMemory, safeId } from './ledger.mjs';
import { HANDOVER_DAYS, HANDOVER_ROUTES, registerOf } from './registry.mjs';

export const HANDOVER_LOG = 'handover';

const keyOf = (bytes) => (bytes instanceof Uint8Array && bytes.length === 32 ? keyIdOf(bytes) : null);

const fresh = () => ({ items: new Map(), spares: [], revokes: [] });

function apply(state, e) {
  const p = e.payload;
  if (e.kind === 'handover-start' || (e.kind === 'spare-replace' && !(p.replace instanceof Uint8Array))) {
    const key = keyOf(p.key);
    if (!key) return;
    state.items.set(e.id, {
      id: e.id,
      what: e.kind === 'handover-start' ? 'owner' : 'spare',
      key,
      public: Buffer.from(p.key).toString('hex'),
      // A replacement of the spare is started by the owner key: it is for that owner key.
      owner: e.kind === 'handover-start' ? safeId(p.owner, 'key') : e.who,
      route: e.kind === 'handover-start' && HANDOVER_ROUTES.includes(p.route) ? p.route : 'owner',
      by: [...e.by],
      started: e.time,
      at: e.at,
      why: safeId(p.why, 'content'),
      stopped: null,
      accepted: null,
      lapseTold: null,
    });
    return;
  }
  if (e.kind === 'spare-replace' || e.kind === 'handover-accept') {
    const item = state.items.get(safeId(e.kind === 'spare-replace' ? p.replace : p.handover, 'record'));
    if (item && !item.accepted && !item.stopped) item.accepted = { id: e.id, key: e.who, at: e.time };
    if (item && e.kind === 'spare-replace') state.spares.push({ id: e.id, key: item.key, at: e.time, by: e.who });
    return;
  }
  if (e.kind === 'handover-stop') {
    const item = state.items.get(safeId(p.handover, 'record'));
    if (item && !item.accepted && !item.stopped) item.stopped = { id: e.id, key: e.who, at: e.time, why: safeId(p.why, 'content') };
    return;
  }
  if (e.kind === 'handover-lapse') {
    // The mark that a lapse was written into the admin log (once; door/handover.mjs).
    const item = state.items.get(safeId(p.handover, 'record'));
    if (item && !item.lapseTold) item.lapseTold = { id: e.id, key: e.who, at: e.time };
    return;
  }
  if (e.kind === 'spare-set') {
    const key = keyOf(p.key);
    if (key) state.spares.push({ id: e.id, key, at: e.time, by: e.who });
    return;
  }
  if (e.kind === 'owner-revoke') {
    state.revokes.push({ id: e.id, by: e.who, at: e.time, since: Number.isSafeInteger(p.since) ? p.since : null, why: safeId(p.why, 'content') });
  }
  // A record "approval-decide" in this log cannot exist: the act refuses it (decide below).
}

const stateOf = ledgerMemory(HANDOVER_LOG, fresh, apply);

// Who may stop a hand-over of this route, in words.
function stoppersOf(item) {
  if (item.what === 'spare') return ['owner', 'spare', 'admins'];
  if (item.route === 'both') return ['owner', 'spare'];
  if (item.route === 'spare') return ['owner', 'revoked-owner', 'spare', 'admins'];
  if (item.route === 'admins') return ['owner', 'admins'];
  return ['owner', 'spare', 'admins'];
}

// Why a hand-over no longer counts although nobody stopped it, or null.
function endedWhy(item, register) {
  if (item.owner !== register.owner) return 'the owner key changed since it was started';
  for (const id of item.by) {
    const k = register.get(id);
    if (!k || k.revoked) return 'a key that started it was revoked since';
  }
  return null;
}

function viewOf(item, register, now) {
  const wait = item.route === 'admins' ? HANDOVER_DAYS.admins : HANDOVER_DAYS.wait;
  const earliest = item.started + wait * DAY_MS;
  const lapses = item.started + HANDOVER_DAYS.lapse * DAY_MS;
  let state;
  let ended = null;
  if (item.accepted) state = 'accepted';
  else if (item.stopped) state = 'stopped';
  else if (Number.isSafeInteger(now) && now >= lapses) state = 'lapsed';
  else {
    ended = endedWhy(item, register);
    if (ended) state = 'lapsed';
    else state = Number.isSafeInteger(now) && now >= earliest ? 'ready' : 'waiting';
  }
  const open = state === 'waiting' || state === 'ready';
  return {
    id: item.id,
    what: item.what,
    key: item.key,
    public: item.public,
    owner: item.owner,
    route: item.route,
    by: [...item.by],
    started: item.started,
    at: item.at,
    why: item.why,
    state,
    ended,
    wait,
    earliest,
    lapses,
    stopped: item.stopped ? { ...item.stopped } : null,
    accepted: item.accepted ? { ...item.accepted } : null,
    lapseTold: Boolean(item.lapseTold),
    mayStop: open ? stoppersOf(item) : [],
  };
}

// The spare owner key of now: { key, person, since } or null. since: when it was set (the
// record of this log), or null when the log does not say (a clone does not hold the log).
export function spareOf(store) {
  const spare = registerOf(store).spare();
  if (!spare) return null;
  let since = null;
  try {
    for (const s of stateOf(store).spares) if (s.key === spare.id) since = s.at;
  } catch {
    since = null;
  }
  return { key: spare.id, person: spare.person, since };
}

export function hasSpare(store) {
  return Boolean(registerOf(store).spare());
}

// What init, health and verify say while a store has no spare: a warning only.
export const NO_SPARE_WARNING = 'no spare owner key is registered. Make one on another computer or a USB stick (orchard key make), keep it away from your daily computer, and register it: orchard key spare --public HEX';

// Was a spare ever registered (so that a new one is a replacement, which waits)?
export function hadSpare(store) {
  return registerOf(store).hadSpare();
}

// Every hand-over and every replacement of the spare, oldest first, with its state at now.
export function handoversOf(store, now) {
  const register = registerOf(store);
  return [...stateOf(store).items.values()].sort((a, b) => a.started - b.started || (a.id < b.id ? -1 : 1)).map((item) => viewOf(item, register, now));
}

export function handoverOf(store, id, now) {
  const item = stateOf(store).items.get(id);
  return item ? viewOf(item, registerOf(store), now) : null;
}

// The start of a hand-over as the "owner" key event carries it (truth/registry.mjs): the
// signed bytes of the record and its signatures, [[33-byte key id, signature], …].
export function startOf(store, id) {
  const e = entryOf(store, HANDOVER_LOG, id);
  if (!e || e.kind !== 'handover-start') return null;
  // The signatures of a record name their key by its id; the key event keeps the 33 bytes.
  return { body: Buffer.from(e.body), sigs: e.sigs.map(([key, sig]) => [Buffer.from(idToBytes(key, 'key')), Buffer.from(sig)]) };
}

// The revokes of the owner key by the spare, oldest first: { id, by, at, since, why }.
export function ownerRevokesOf(store) {
  return stateOf(store).revokes.map((r) => ({ ...r }));
}

// ── The approval record ──────────────────────────────────────

const APPROVAL_STATE = { waiting: 'open', ready: 'open', accepted: 'yes', stopped: 'stopped', lapsed: 'lapsed' };

function approvalOfView(register, v) {
  const owner = register.get(register.owner);
  const deciders = new Set([...(owner ? [owner.person] : []), ...register.admins()]);
  let decided = null;
  if (v.accepted) decided = { by: register.personOf(v.accepted.key), key: v.accepted.key, at: v.accepted.at, answer: 'yes', why: null };
  else if (v.stopped) decided = { by: register.personOf(v.stopped.key), key: v.stopped.key, at: v.stopped.at, answer: 'no', why: v.stopped.why };
  else if (v.state === 'lapsed') decided = { by: null, key: null, at: v.ended ? null : v.lapses, answer: 'no', why: null };
  const open = APPROVAL_STATE[v.state] === 'open';
  return {
    id: v.id,
    kind: 'handover',
    log: HANDOVER_LOG,
    subject: { id: v.key, version: null },
    title: v.what === 'owner' ? 'hand over the store' : 'replace the spare owner key',
    about: null,
    asked: v.started,
    by: register.personOf(v.by[0]),
    byKey: v.by[0],
    deciders: [...deciders].sort(),
    right: null,
    state: APPROVAL_STATE[v.state],
    decided,
    due: open ? (v.state === 'waiting' ? v.earliest : v.lapses) : null,
    // The owner, who often started it, has it on the board as well: to stop it in time.
    selfDecide: true,
  };
}

registerSubject('handover', {
  log: HANDOVER_LOG,
  open: (store, now) => {
    const register = registerOf(store);
    return handoversOf(store, now)
      .filter((v) => v.state === 'waiting' || v.state === 'ready')
      .map((v) => approvalOfView(register, v));
  },
  // (get is handed no time by truth/approvals.mjs: without one, a hand-over that lapsed
  // only by its 30 days is still shown as open. A third argument now is used when given.)
  get: (store, id, now = null) => {
    const v = handoverOf(store, id, now);
    return v ? approvalOfView(registerOf(store), v) : null;
  },
  decide: () => {
    fail('NOT_ALLOWED', 'a hand-over is not decided by yes or no: stop it with "orchard handover stop", or, holding the new owner key, take it with "orchard handover accept"');
  },
});
