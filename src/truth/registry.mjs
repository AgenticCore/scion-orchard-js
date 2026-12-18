// The key register: every key that may act in a store, and what it is.
// This file only reads and judges. Key events are written by the door.
//
// The register is the log "keys". Each row is one signed event ("key-event", format 1):
//   encode([1, kind, body, signatures, time])      signatures: [[key id, 64 bytes], …]
//   add     { key, name, kind, person, roles, rights, vault }   a new key
//   set     { id, roles, rights }                                change what a key may do
//   revoke  { id, why }                                          the key is dead from now on
//   owner   { key }                                              the owner hands the store over
// What is signed: encode(['key-event', store id, chain of the "keys" log before this row,
// kind, body, time]). So an event cannot be replayed, re-ordered or moved to another store.
//
// A key is of one kind:
//   person   a builder's own key. It belongs to a person (a short handle such as "ann").
//            A person may have several keys; they are one person, one voter.
//   actor    an AI actor's key. Its "person" is its sponsor, the builder it works for.
//            It has no access of its own and its vote is advice only.
//   machine  a server, a CI job, a cache. Its "person" is the person who answers for it.
//            It never votes, and that person's vote never counts on what the machine proposed.
// Roles (only on a person's key): owner, admin, auditor. Rights: short words such as "code".
//
// Who may sign what:
//   - a key for a new person (a new voter): the owner, or two different admins.
//   - a further key for a person who is in the register already, and an AI actor or a
//     machine for such a person: the owner, or an admin together with a key of that person.
//     (So nobody gets a key, an AI actor or a machine in another person's name without that
//     person or the owner. Otherwise one admin alone could register an AI actor or a
//     machine for any person: she could register a machine in the name of another holder of the
//     code right, and her own vote would then land its change on the guarded line. A row of
//     that old kind in a store written before no longer checks: the store says so.)
//     The register remembers who signed for each key ("by": the person words). A machine
//     that was registered without a signature of its own person: the vote of who registered
//     it never counts on what that machine proposed (truth/proposals.mjs, tally).
//   - a machine with a NEW person word of its own (the key of a cache, a seed or the server,
//     the company's machine, nobody's): the owner key, and nobody else.
//   - giving or taking a right (such as "code"), and revoking a key that holds one: the
//     owner, or two different admins.
//   - anything that makes, changes or revokes an admin or the auditor: two different admins.
//     While fewer than two admins exist, the owner alone may do it (bootstrap). The owner
//     together with one admin who is another person is the emergency path. Both raise an alert.
//   - the auditor never holds an admin key: a person with an admin key cannot be auditor,
//     and a person who is the auditor cannot hold an admin key.
//   - the store is handed over only to a live key of a person.
// Every accepted event raises an alert for the auditor and the owner.
// Besides: a holder narrows or revokes their own key alone; one
// admin alone takes a right from a key that holds no admin or auditor role; and the
// "set" of one signer of SET_ROUTES below (the emergency path, its give-back, the removal by
// the owner's review). The rest above stands as it was.
//
// The spare owner key and the hand-over that waits:
//   - The spare owner key is a key of the kind person, in the owner's person word, with no
//     role and the one right "spare-owner" (SPARE_KEY_RIGHT; the same word as SPARE_RIGHT in
//     door/kinds.mjs). It is registered by the owner key alone. A store has one: when a new
//     spare is registered (a replacement, which the door lets through only after its wait),
//     the spare before it is revoked in the same event. It is the spare of the owner key
//     that registered it: when a hand-over takes effect, it is revoked in that same event
//     (apply, "owner"), and the new owner registers a spare of their own.
//   - The spare signs no key event but one: the revoke of the owner key, alone, at once.
//     Nobody else revokes the owner key.
//     After that revoke the old owner key is dead: it signs no rule book and no key event.
//     What it signed before stays valid: a revoke counts from its place in the log.
//   - The right spare-owner is never given or taken by "set". The spare is revoked by two
//     admins, neither using the owner key, and not by the owner key.
//   - The "owner" event has two forms. The old form: "the owner hands the store over at once", body
//     { key }, signed by the owner. Such rows still read and judge as before (an old store
//     keeps verifying), but the door no longer takes a new one (door/door.mjs, keyEvent).
//     The new form: body { key, handover: [the signed bytes of the record "handover-start",
//     its signatures] }, signed by the NEW owner key alone, which must be a live registered
//     key of a person (neither the spare nor the auditor). The start record carries the
//     consent of the old owner side: judge checks its signatures against the register (the
//     owner key, the spare key, both, or two admins who are not the owner key, each still
//     live), that it names this new key and the owner key of now, and that the acceptance
//     comes after the wait (7 days; 14 for two admins) and before the lapse (30 days),
//     counted from the time the start was signed. That a hand-over was not stopped is in
//     the log "handover", which a clone does not hold: the door checks it in the same step
//     (door/handover.mjs), and the event is written only there.
//     The stored format of a key event did not change (KEY_EVENT_FORMAT stays 1): a row is
//     still [1, kind, body, signatures, time]; only the body of "owner" may hold one more
//     field. A program that knows only the old form refuses such a row as not signed by the owner (DAMAGED),
//     it never reads it wrongly.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { keyIdOf, verifySignature } from './keys.mjs';
import { headMemory } from './log-cache.mjs';

export const KEY_EVENT_FORMAT = 1;
export const KEY_KINDS = Object.freeze(['person', 'actor', 'machine']);
export const ROLES = Object.freeze(['owner', 'admin', 'auditor']);
const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const WORD_RE = /^[a-z][a-z0-9-]{0,29}$/;

// The right of the spare owner key, the ways a hand-over is started, and
// its days (the values the owner can change, in one place: truth/handover.mjs reads them).
export const SPARE_KEY_RIGHT = 'spare-owner';
export const HANDOVER_ROUTES = Object.freeze(['owner', 'spare', 'both', 'admins']);
export const HANDOVER_DAYS = Object.freeze({ wait: 7, admins: 14, lapse: 30 });
const DAY = 24 * 60 * 60 * 1000;
const MAX_START_BYTES = 64 * 1024;

const sorted = (list) => [...new Set(list)].sort();

// The ways of a "set" that ONE person signs. Each is written only by the
// act of its area, in one step with its record (door/emergency.mjs, door/cycles.mjs):
//   emergency  one admin, or the owner key, takes the admin role or rights from the key of
//              ANOTHER admin. It only takes; never the auditor role, never the
//              owner key. This is the only way for one admin alone to narrow an admin.
//   give-back  after a "no", another admin or the owner key gives back exactly what the
//              emergency use number "take" took, and nothing more.
//   review     the owner key alone takes the admin or the auditor role from a key, when the
//              owner's regular review answers "remove".
// The register remembers every emergency use (its number, what it took, by whom), so that a
// give-back is judged against exactly that, also when the whole log is read again.
// The role "reviewer" (a reviewer of the register of Skills,
// Connectors and Plugins) has two ways. They change the rule of roles for this one role:
//   reviewer-give  the owner key alone gives the role to a key of a person; two different
//                  admins may sign it too (the act of door/register.mjs lets them only where
//                  the rule book says so). It gives this one role and nothing else.
//   reviewer-take  one admin alone, or the owner key, takes the role away at once.
// A "set" without a way never gives the role, and takes it only as the holder's own narrowing.
// The key of an AI actor or of a machine never holds it.
export const REVIEWER_ROLE = 'reviewer';
export const SET_ROUTES = Object.freeze(['emergency', 'give-back', 'review', 'reviewer-give', 'reviewer-take']);

// The exact body of an event, in its one form. Refuses what is not allowed to be in it.
export function cleanBody(kind, body) {
  if (kind === 'add') {
    if (!(body.key instanceof Uint8Array) || body.key.length !== 32) fail('USAGE', 'a new key needs its 32-byte public key');
    if (typeof body.name !== 'string' || body.name.length < 1 || body.name.length > 100) fail('USAGE', 'a key needs a name of 1 to 100 characters');
    if (!KEY_KINDS.includes(body.kind)) fail('USAGE', `a key is of kind ${KEY_KINDS.join(', ')}`);
    const person = body.person ?? null;
    if (typeof person !== 'string' || !HANDLE_RE.test(person)) fail('USAGE', 'every key names a person by a short handle (small letters, digits, dot, dash, underscore): its holder, or for an AI actor or a machine the person who answers for it');
    const roles = sorted(body.roles || []);
    const rights = sorted(body.rights || []);
    if (roles.some((r) => r !== 'admin' && r !== 'auditor')) fail('USAGE', 'the roles a key can be given are admin and auditor');
    if (roles.length && body.kind !== 'person') fail('NOT_ALLOWED', 'only a person\'s own key can hold a role');
    if (rights.some((r) => !WORD_RE.test(r))) fail('USAGE', 'a right is a short word');
    const vault = body.vault ?? null;
    if (vault !== null && (!(vault instanceof Uint8Array) || vault.length !== 32)) fail('USAGE', 'a vault key is 32 bytes');
    return { key: Buffer.from(body.key), name: body.name, kind: body.kind, person, roles, rights, vault: vault ? Buffer.from(vault) : null };
  }
  if (kind === 'set') {
    const roles = sorted(body.roles || []);
    const rights = sorted(body.rights || []);
    if (roles.some((r) => r !== 'admin' && r !== 'auditor' && r !== REVIEWER_ROLE)) fail('USAGE', 'the roles a key can hold are admin, auditor and reviewer');
    if (rights.some((r) => !WORD_RE.test(r))) fail('USAGE', 'a right is a short word');
    const out = { id: idToBytes(body.id, 'key'), roles, rights };
    // The way of a "set" that one person signs: see SET_ROUTES. A "set"
    // without it is judged by the plain rules.
    const route = body.route ?? null;
    const take = body.take ?? null;
    if (route === null) {
      if (take !== null) fail('USAGE', 'only a give-back names an emergency use');
      return out;
    }
    if (!SET_ROUTES.includes(route)) fail('USAGE', `the way of a key change is one of: ${SET_ROUTES.join(', ')}`);
    out.route = route;
    if (route === 'give-back') {
      if (!Number.isSafeInteger(take) || take < 0) fail('USAGE', 'a give-back names the emergency use it undoes by its number');
      out.take = take;
    } else if (take !== null) fail('USAGE', 'only a give-back names an emergency use');
    return out;
  }
  if (kind === 'revoke') {
    if (typeof body.why !== 'string' || body.why.length < 3 || body.why.length > 200) fail('USAGE', 'revoking a key needs a short reason');
    return { id: idToBytes(body.id, 'key'), why: body.why };
  }
  if (kind === 'owner') {
    if (!(body.key instanceof Uint8Array) || body.key.length !== 32) fail('USAGE', 'the new owner is named by a 32-byte public key');
    // Old form: { key }. New form: { key, handover: [start bytes, signatures] }.
    if (body.handover === undefined || body.handover === null) return { key: Buffer.from(body.key) };
    const h = body.handover;
    const goodSig = (s) => Array.isArray(s) && s.length === 2 && s[0] instanceof Uint8Array && s[0].length === 33 && s[1] instanceof Uint8Array && s[1].length === 64;
    if (!Array.isArray(h) || h.length !== 2 || !(h[0] instanceof Uint8Array) || h[0].length > MAX_START_BYTES || !Array.isArray(h[1]) || !h[1].length || h[1].length > 20 || !h[1].every(goodSig)) {
      fail('USAGE', 'a hand-over names its start: the signed bytes of the record "handover-start" and its signatures');
    }
    return { key: Buffer.from(body.key), handover: [Buffer.from(h[0]), h[1].map(([id, sig]) => [Buffer.from(id), Buffer.from(sig)])] };
  }
  fail('USAGE', `unknown kind of key event: ${kind}`);
}

export function signedBytes(storeId, prevChain, kind, body, time) {
  return encode(['key-event', idToBytes(storeId, 'record'), Buffer.from(prevChain), kind, body, time]);
}

export function encodeKeyEvent({ kind, body, signatures, time }) {
  return encode([KEY_EVENT_FORMAT, kind, body, signatures.map(([id, sig]) => [idToBytes(id, 'key'), Buffer.from(sig)]), time]);
}

export function decodeKeyEvent(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 5) fail('DAMAGED', 'a key event is not readable');
  if (v[0] > KEY_EVENT_FORMAT) fail('BAD_FORMAT', `a key event has format ${v[0]}`);
  return { kind: v[1], body: v[2], signatures: v[3].map(([id, sig]) => [idFromBytes(id, 'key'), sig]), time: v[4] };
}

// The register as it is after some events. A plain object that judges and applies events.
export class Register {
  #keys = new Map();
  #owner;
  #sealed = false;
  #takes = []; // the emergency uses, by number: { n, key, roles, rights, by, time, back }

  constructor(storeId, ownerPublicKey) {
    this.storeId = storeId;
    this.#owner = keyIdOf(ownerPublicKey);
    this.#keys.set(this.owner, { id: this.owner, publicKey: Buffer.from(ownerPublicKey), name: 'owner', kind: 'person', person: 'owner', roles: ['owner'], rights: [], vault: null, revoked: false });
  }

  // The key of the owner (its id).
  get owner() {
    return this.#owner;
  }

  // From here on the register changes no more: no event is applied to it, and what it
  // hands out cannot be changed by the one who got it (a role added to a key, a public key
  // put in the place of another). The register of a store is sealed before anyone gets it.
  // (Otherwise the register the door works with could be changed by any code that asked
  // for it.)
  seal() {
    if (this.#sealed) return this;
    for (const [id, k] of this.#keys) {
      const publicKey = Buffer.from(k.publicKey);
      const vault = k.vault ? Buffer.from(k.vault) : null;
      this.#keys.set(
        id,
        Object.freeze({
          id: k.id,
          name: k.name,
          kind: k.kind,
          person: k.person,
          roles: Object.freeze([...k.roles]),
          rights: Object.freeze([...k.rights]),
          revoked: k.revoked,
          by: Object.freeze([...(k.by || [])]),
          // The owner key this key was made the spare of (hadSpare reads it): without it a
          // sealed register forgets that a spare was ever registered.
          spareFor: k.spareFor || null,
          get publicKey() {
            return Buffer.from(publicKey);
          },
          get vault() {
            return vault ? Buffer.from(vault) : null;
          },
        }),
      );
    }
    this.#sealed = true;
    return Object.freeze(this);
  }

  get(id) {
    return this.#keys.get(id) || null;
  }

  // The live key with this id, or a refusal.
  live(id) {
    const k = this.#keys.get(id);
    if (!k) fail('NOT_ALLOWED', `the key ${id} is not registered in this store`);
    if (k.revoked) fail('NOT_ALLOWED', `the key ${id} (${k.name}) was revoked`);
    return k;
  }

  list() {
    return [...this.#keys.values()];
  }

  // The person a key speaks for: its own person, or for an actor its sponsor. null for a machine.
  personOf(id) {
    const k = this.#keys.get(id);
    return k ? k.person : null;
  }

  // The live persons that hold a role or a right through one of their own keys.
  personsWith(test) {
    const out = new Set();
    for (const k of this.#keys.values()) if (!k.revoked && k.kind === 'person' && test(k)) out.add(k.person);
    return out;
  }

  admins() {
    return this.personsWith((k) => k.roles.includes('admin'));
  }

  holders(right) {
    return this.personsWith((k) => k.rights.includes(right));
  }

  // The persons whose vote never counts on what this key proposed, beside the key's own
  // person: for a machine that was registered without a signature of its own person, those
  // who registered it (they may hold the machine's key). Nothing for the key of an AI actor:
  // its change lands only with the signature of the builder behind it (truth/offers.mjs).
  registrarsOf(id) {
    const k = this.#keys.get(id);
    if (!k || k.kind !== 'machine' || !Array.isArray(k.by) || k.by.includes(k.person)) return [];
    return [...k.by];
  }

  hasRole(id, role) {
    const k = this.#keys.get(id);
    return Boolean(k && !k.revoked && k.roles.includes(role));
  }

  // The spare owner key of now: the live key that holds the right spare-owner, or null.
  spare() {
    let out = null;
    for (const k of this.#keys.values()) if (!k.revoked && k.rights.includes(SPARE_KEY_RIGHT)) out = k;
    return out;
  }

  // The emergency uses of the key register, oldest first: { n, key, roles:
  // the roles it took, rights: the rights it took, by: the person who used the path, time,
  // back: true when it was given back }. Copies.
  emergencies() {
    return this.#takes.map((t) => ({ ...t, roles: [...t.roles], rights: [...t.rights] }));
  }

  // Was a spare owner key ever registered for the owner key of now (also one that was
  // revoked or replaced since)? The spare of an owner before does not count: it ended with
  // that owner's hand-over, and the new owner's first spare is registered at once.
  hadSpare() {
    for (const k of this.#keys.values()) if (k.rights.includes(SPARE_KEY_RIGHT) && k.spareFor === this.#owner) return true;
    return false;
  }

  // Judges one event against the register as it is now. Returns { alerts } or throws.
  // signers: the ids of the keys whose signatures were checked and found good.
  // time: the time of the event (needed for a hand-over: its wait and its lapse).
  judge(kind, body, signers, time = null) {
    const people = signers.map((id) => this.live(id));
    if (!people.length) fail('NOT_ALLOWED', 'a key event must be signed');
    if (people.some((k) => k.kind !== 'person')) fail('NOT_ALLOWED', 'only a person\'s own key can sign for the key register');
    const ownerSigned = signers.includes(this.owner);
    const ownerPerson = this.#keys.get(this.owner).person;
    const adminSigners = new Set(people.filter((k) => k.roles.includes('admin')).map((k) => k.person));
    const otherAdmins = [...adminSigners].filter((p) => p !== ownerPerson).length;
    const strong = ownerSigned || adminSigners.size >= 2;
    const alerts = [{ kind: `key-${kind}` }];
    // The spare owner key signs one key event only: the revoke of the owner key,
    // alone and at once.
    const target0 = kind === 'set' || kind === 'revoke' ? this.#keys.get(idFromBytes(body.id, 'key')) || null : null;
    if (people.some((k) => k.rights.includes(SPARE_KEY_RIGHT))) {
      if (kind !== 'revoke' || !target0 || target0.id !== this.owner) fail('NOT_ALLOWED', 'the spare owner key signs no key event but the revoke of the owner key');
      if (people.length !== 1) fail('NOT_ALLOWED', 'the spare owner key revokes the owner key alone');
      if (target0.revoked) fail('NOT_ALLOWED', 'the owner key was revoked already');
      return { alerts: [...alerts, { kind: 'owner-revoked' }] };
    }
    if (kind === 'owner') {
      const nextId = keyIdOf(body.key);
      const next = this.#keys.get(nextId);
      // The old form, kept so that the rows written then still check: signed by the owner.
      if (!body.handover) {
        if (!ownerSigned) fail('NOT_ALLOWED', 'only the owner can hand the store over');
        if (next && (next.revoked || next.kind !== 'person')) fail('NOT_ALLOWED', 'the store is handed over only to a live key of a person');
        return { alerts: [{ kind: 'owner-changed' }] };
      }
      // The new form: the new key accepts a hand-over that waited.
      if (!next || next.revoked || next.kind !== 'person') fail('NOT_ALLOWED', 'a hand-over is taken by a live registered key of a person: register the new key first (orchard key add)');
      if (next.rights.includes(SPARE_KEY_RIGHT) || next.roles.includes('auditor')) fail('NOT_ALLOWED', 'the spare owner key and the key of the auditor cannot take the store over');
      if (nextId === this.owner) fail('NOT_ALLOWED', 'this key is the owner key already');
      if (signers.length !== 1 || signers[0] !== nextId) fail('NOT_ALLOWED', 'a hand-over takes effect only when the new owner key signs its acceptance, and that key alone');
      checkConsent(this, body, time);
      return { alerts: [{ kind: 'owner-changed' }] };
    }
    if (kind === 'add' && body.rights.includes(SPARE_KEY_RIGHT)) {
      // One key of a person, the owner's person word, no role, the one right.
      if (body.kind !== 'person' || body.roles.length || body.rights.length !== 1) fail('NOT_ALLOWED', 'the spare owner key is a key of a person with the one right spare-owner, no role and no other right; the key of an AI actor or of a machine is never the spare');
      if (body.person !== ownerPerson) fail('NOT_ALLOWED', `the spare owner key is registered in the person word of the owner ("${ownerPerson}")`);
      if (!ownerSigned || people.length !== 1) fail('NOT_ALLOWED', 'the spare owner key is registered by the owner key alone');
      const have = this.#keys.get(keyIdOf(body.key));
      if (have && !have.revoked) fail('EXISTS', `the key ${have.id} is registered already as "${have.name}"`);
      if (have) fail('NOT_ALLOWED', 'a revoked key is never registered again; make a new key');
      return { alerts: [...alerts, { kind: 'spare-set' }] };
    }
    if (kind === 'set' && target0 && (target0.rights.includes(SPARE_KEY_RIGHT) || body.rights.includes(SPARE_KEY_RIGHT))) {
      fail('NOT_ALLOWED', 'the right spare-owner is given only by registering a spare owner key (orchard key spare), and the spare is changed only by replacing it');
    }
    if (kind === 'revoke' && target0 && !target0.revoked && target0.rights.includes(SPARE_KEY_RIGHT)) {
      // Two admins together, neither of them using the owner key.
      // (Two different persons, neither the owner: a further key in the owner's person word
      // is the owner again, also when it holds the admin role.)
      const admins = new Set(people.filter((k) => k.id !== this.owner && k.roles.includes('admin')).map((k) => k.person));
      if (ownerSigned || admins.size < 2 || people.some((k) => k.id === this.owner || k.person === ownerPerson || !k.roles.includes('admin'))) {
        fail('NOT_ALLOWED', 'the spare owner key is revoked by two admins together, two persons who are not the owner, neither of them using a key of the owner; the owner replaces it instead (orchard key spare)');
      }
      return { alerts: [...alerts, { kind: 'spare-revoked' }] };
    }
    const target = kind === 'add' ? null : this.#keys.get(idFromBytes(body.id, 'key'));
    if (kind !== 'add' && !target) fail('UNKNOWN', 'there is no such key in the register');
    if (kind !== 'add' && target.id === this.owner && kind === 'revoke') fail('NOT_ALLOWED', 'the owner key is revoked only by the spare owner key (orchard key revoke-owner, run with the spare key)');
    // The ways of a "set" that one person signs (SET_ROUTES above).
    if (kind === 'set' && (body.route === 'reviewer-give' || body.route === 'reviewer-take')) return this.#judgeReviewer(body, people, target, alerts);
    if (kind === 'set' && body.route) return this.#judgeRoute(body, people, target, alerts);
    // A "set" without a way never gives the reviewer role, and takes it
    // only when the holder narrows their own key.
    if (kind === 'set' && body.roles.includes(REVIEWER_ROLE) !== target.roles.includes(REVIEWER_ROLE)) {
      if (body.roles.includes(REVIEWER_ROLE) || !people.every((k) => k.person === target.person)) fail('NOT_ALLOWED', 'the reviewer role is given and taken with its own commands (orchard register reviewer-give, orchard register reviewer-take), never as a bare key change');
    }
    // A holder narrows or revokes their own key alone, at once (their own key,
    // or the key of an AI actor or a machine they answer for). Not the owner key.
    if (kind !== 'add' && target.id !== this.owner && people.every((k) => k.person === target.person)) {
      const narrows = kind === 'revoke' || (body.roles.every((r) => target.roles.includes(r)) && body.rights.every((r) => target.rights.includes(r)));
      if (narrows && !target.revoked) return { alerts: [...alerts, { kind: 'own-key-narrowed' }] };
    }
    const newRoles = kind === 'revoke' ? [] : body.roles;
    const oldRoles = target ? target.roles.filter((r) => r !== 'owner') : [];
    const touchesRoles = [...newRoles, ...oldRoles].some((r) => r === 'admin' || r === 'auditor');
    if (kind === 'add') {
      const id = keyIdOf(body.key);
      const have = this.#keys.get(id);
      if (have && !have.revoked) fail('EXISTS', `the key ${id} is registered already as "${have.name}"`);
      if (have && have.revoked) fail('NOT_ALLOWED', 'a revoked key is never registered again; make a new key');
      const known = this.personsWith(() => true).has(body.person);
      // A machine with a NEW person word of its own: a cache, a seed, the server.
      // Such a part is the company's machine and nobody's: a read right given to its word
      // counts for it alone. Only the owner registers one (the owner key itself signs).
      // Every other machine, and every AI actor, names a person who is here already.
      const ownMachine = body.kind === 'machine' && !known && ownerSigned;
      if (body.kind !== 'person' && !known && !ownMachine) fail('NOT_ALLOWED', `an AI actor or a machine needs a person who answers for it: there is no person "${body.person}" in this store. (Only the owner registers a machine with a person word of its own: the key of a cache, a seed or the server)`);
      // A new person is a new voter. (Otherwise one admin alone could add persons whose keys
      // she held, and they would vote her own change onto the main line.)
      if (body.kind === 'person' && !known && !strong) fail('NOT_ALLOWED', 'a new person is added by the owner, or by two different admins');
      // A further key in the name of a person who is here already: that person, or the owner, must sign.
      if (body.kind === 'person' && known && !ownerSigned && !people.some((k) => k.person === body.person)) {
        fail('NOT_ALLOWED', `"${body.person}" is in the register already; a further key in that name needs the owner's signature, or a signature of ${body.person}`);
      }
      // The same for an AI actor or a machine: what it does counts as that person's. (Otherwise
      // one admin could register a machine in another person's name and approve its change
      // herself.)
      if (body.kind !== 'person' && !ownerSigned && !people.some((k) => k.person === body.person)) {
        fail('NOT_ALLOWED', `an AI actor or a machine in the name of "${body.person}" needs the owner's signature, or a signature of ${body.person} together with an admin (orchard key add … --also KEY-FILE)`);
      }
    }
    // Giving a right is done by the owner or by two admins. Taking one away is too, and so
    // is revoking a key that holds one. (Otherwise one admin alone could take the code right
    // from the others, and the code store would fall into its weaker mode, where a change
    // lands without a second person.)
    const oldRights = target ? target.rights : [];
    const newRights = kind === 'revoke' ? [] : body.rights;
    if (newRights.some((r) => !oldRights.includes(r)) && !strong) fail('NOT_ALLOWED', 'a right is given by the owner, or by two different admins');
    // Taking a right away from a key that holds no admin or auditor
    // role is a narrowing; one admin does it alone, at once (the alert goes to the owner and
    // the auditor like every key event). Revoking such a key still needs the owner or two admins.
    const onlyTakes = kind === 'set' && !newRights.some((r) => !oldRights.includes(r)) && !newRoles.some((r) => !oldRoles.includes(r)) && !oldRoles.some((r) => r === 'admin' || r === 'auditor');
    if (oldRights.some((r) => !newRights.includes(r)) && !strong && !(onlyTakes && adminSigners.size >= 1)) {
      fail('NOT_ALLOWED', kind === 'revoke' ? 'a key that holds a right is revoked by the owner, or by two different admins' : 'a right is taken away by the owner, or by two different admins');
    }
    if (kind === 'set' && target.kind !== 'person' && newRoles.length) fail('NOT_ALLOWED', 'only a person\'s own key can hold a role');
    // The auditor never holds an admin key.
    const person = kind === 'add' ? body.person : target.person;
    if (newRoles.includes('admin') && newRoles.includes('auditor')) fail('NOT_ALLOWED', 'one key cannot be admin and auditor');
    const others = [...this.#keys.values()].filter((k) => !k.revoked && k.kind === 'person' && k.person === person && (!target || k.id !== target.id));
    if (newRoles.includes('auditor') && others.some((k) => k.roles.includes('admin'))) fail('NOT_ALLOWED', `"${person}" holds an admin key and so cannot be the auditor`);
    if (newRoles.includes('admin') && others.some((k) => k.roles.includes('auditor'))) fail('NOT_ALLOWED', `"${person}" is the auditor and so cannot hold an admin key`);
    if (!touchesRoles) {
      if (!ownerSigned && adminSigners.size === 0) fail('NOT_ALLOWED', 'the key register is changed by the owner or an admin');
      return { alerts };
    }
    // An act on an admin or the auditor: one of the dangerous acts.
    // "Two different admins" are two admins who are not the owner. The owner, also when
    // the owner holds an admin key, together with one admin is the emergency path: it works,
    // and it is never silent.
    if (otherAdmins >= 2) return { alerts };
    if (ownerSigned && this.admins().size < 2) return { alerts: [...alerts, { kind: 'admin-bootstrap', why: 'fewer than two admins exist, so the owner acted alone' }] };
    // The emergency path needs a second person: an admin who is not the owner.
    if (ownerSigned && otherAdmins >= 1) return { alerts: [...alerts, { kind: 'admin-emergency', why: 'the owner and one admin acted without a second admin' }] };
    fail('NOT_ALLOWED', 'this act needs two different admins (or, in an emergency, the owner and one admin who is another person)');
  }

  // The two ways of the reviewer role. Returns { alerts } or throws.
  #judgeReviewer(body, people, target, alerts) {
    if (target.revoked) fail('NOT_ALLOWED', 'this key was revoked already');
    if (target.kind !== 'person') fail('NOT_ALLOWED', 'the key of an AI actor or of a machine can never hold the reviewer role');
    const oldRoles = target.roles.filter((r) => r !== 'owner');
    const has = oldRoles.includes(REVIEWER_ROLE);
    const give = body.route === 'reviewer-give';
    const want = give ? sorted([...oldRoles, REVIEWER_ROLE]) : oldRoles.filter((r) => r !== REVIEWER_ROLE);
    if (sorted(want).join('\n') !== [...body.roles].join('\n') || sorted(target.rights).join('\n') !== [...body.rights].join('\n')) fail('NOT_ALLOWED', 'this way gives or takes the reviewer role of a key and changes nothing else');
    const ownerKey = people.length === 1 && people[0].id === this.owner;
    if (give) {
      if (has) fail('EXISTS', 'this key holds the reviewer role already');
      const admins = new Set(people.filter((k) => k.roles.includes('admin')).map((k) => k.person));
      const twoAdmins = admins.size >= 2 && people.every((k) => k.roles.includes('admin'));
      if (!ownerKey && !twoAdmins) fail('NOT_ALLOWED', 'the reviewer role is given by the owner key (or, where the rule book allows it, by two different admins)');
      return { alerts: [...alerts, { kind: 'reviewer-give' }] };
    }
    if (!has) fail('USAGE', 'this key does not hold the reviewer role');
    if (people.length !== 1) fail('NOT_ALLOWED', 'the reviewer role is taken away by one admin or the owner, alone');
    if (!ownerKey && !people[0].roles.includes('admin')) fail('NOT_ALLOWED', 'the reviewer role is taken away by one admin or the owner');
    return { alerts: [...alerts, { kind: 'reviewer-take' }] };
  }

  // A "set" of one of the ways of SET_ROUTES. Returns { alerts } or throws.
  #judgeRoute(body, people, target, alerts) {
    if (people.length !== 1) fail('NOT_ALLOWED', 'an emergency use, its give-back and a removal by a review are signed by one key alone');
    const signer = people[0];
    const ownerKey = signer.id === this.owner;
    if (target.revoked) fail('NOT_ALLOWED', 'this key was revoked already');
    if (target.id === this.owner) fail('NOT_ALLOWED', 'the owner key is never narrowed this way');
    const oldRoles = target.roles.filter((r) => r !== 'owner');
    if (body.route === 'give-back') {
      const t = this.#takes[body.take];
      if (!t || t.back) fail('NOT_ALLOWED', 'there is no emergency use with this number that waits to be given back');
      if (t.key !== target.id) fail('NOT_ALLOWED', 'this emergency use narrowed another key');
      if (!ownerKey && !signer.roles.includes('admin')) fail('NOT_ALLOWED', 'what an emergency use took is given back by another admin or the owner');
      if (signer.person === t.by || signer.person === target.person) fail('NOT_ALLOWED', 'what an emergency use took is given back by another admin or the owner: not by the one who used the path, not by the one it narrowed');
      const roles = sorted([...oldRoles, ...t.roles]);
      const rights = sorted([...target.rights, ...t.rights]);
      if (roles.join('\n') !== [...body.roles].join('\n') || rights.join('\n') !== [...body.rights].join('\n')) fail('NOT_ALLOWED', 'a give-back gives back exactly what the emergency use took, and nothing more');
      // One key, and one person, is never admin and auditor. A give-back is refused
      // while it would make them both: the auditor role was given since the emergency use.
      // (The person's OTHER keys must not be the only ones looked at: the key itself would
      // come back as admin and auditor.)
      const both = `the auditor role was given to "${target.person}" since this emergency use, and nobody is admin and auditor. The emergency use cannot be given back as it is: take the auditor role away first (orchard key change … --take-role auditor), or leave it as it is and say "yes" to the emergency use`;
      if (roles.includes('admin') && roles.includes('auditor')) fail('NOT_ALLOWED', both);
      const others = [...this.#keys.values()].filter((k) => !k.revoked && k.kind === 'person' && k.person === target.person && k.id !== target.id);
      if (roles.includes('admin') && others.some((k) => k.roles.includes('auditor'))) fail('NOT_ALLOWED', both);
      if (roles.includes('auditor') && others.some((k) => k.roles.includes('admin'))) fail('NOT_ALLOWED', `"${target.person}" holds an admin key and so cannot be the auditor`);
      return { alerts: [...alerts, { kind: 'emergency-back' }] };
    }
    if (body.roles.some((r) => !oldRoles.includes(r)) || body.rights.some((r) => !target.rights.includes(r))) fail('NOT_ALLOWED', 'this way only takes away: it never gives a role or a right');
    const takenRoles = oldRoles.filter((r) => !body.roles.includes(r));
    const takenRights = target.rights.filter((r) => !body.rights.includes(r));
    if (!takenRoles.length && !takenRights.length) fail('USAGE', 'nothing would be taken away');
    if (body.route === 'emergency') {
      if (!ownerKey && !signer.roles.includes('admin')) fail('NOT_ALLOWED', 'the emergency path is used by one admin or the owner');
      if (target.kind !== 'person' || !oldRoles.includes('admin')) fail('NOT_ALLOWED', 'the emergency path takes the admin role or a right from the key of another admin; a right of any other key is taken by one admin without it');
      if (target.person === signer.person) fail('NOT_ALLOWED', 'your own key you narrow alone, without the emergency path');
      if (takenRoles.some((r) => r !== 'admin')) fail('NOT_ALLOWED', 'the emergency path never touches the auditor role');
      return { alerts: [...alerts, { kind: 'emergency-take' }] };
    }
    // review
    if (!ownerKey) fail('NOT_ALLOWED', 'a removal by a regular review of the admins or the auditor is signed by the owner key');
    if (!takenRoles.some((r) => r === 'admin' || r === 'auditor')) fail('USAGE', 'a removal by a review of the admins or the auditor takes that role');
    return { alerts: [...alerts, { kind: 'review-remove' }] };
  }

  // Applies an event that was judged. Returns the id of the key it touched.
  // signers, time: of the event (the register remembers who used the emergency path).
  apply(kind, body, signers = [], time = null) {
    if (this.#sealed) fail('FAULT', 'the register of a store is changed only by a key event through the door');
    if (kind === 'add') {
      const id = keyIdOf(body.key);
      // A store has one spare owner key: a new one replaces the one before it.
      if (body.rights.includes(SPARE_KEY_RIGHT)) for (const k of this.#keys.values()) if (k.rights.includes(SPARE_KEY_RIGHT)) k.revoked = true;
      // by: the persons whose keys signed for this key (who registered it).
      const by = sorted(signers.map((s) => this.#keys.get(s)).filter(Boolean).map((k) => k.person));
      this.#keys.set(id, { id, publicKey: Buffer.from(body.key), name: body.name, kind: body.kind, person: body.person, roles: [...body.roles], rights: [...body.rights], vault: body.vault ? Buffer.from(body.vault) : null, revoked: false, by });
      // A spare is the spare of the owner key that registered it (see the change of owner below).
      if (body.rights.includes(SPARE_KEY_RIGHT)) this.#keys.get(id).spareFor = this.#owner;
      return id;
    }
    if (kind === 'owner') {
      const id = keyIdOf(body.key);
      const old = this.#keys.get(this.owner);
      old.roles = old.roles.filter((r) => r !== 'owner');
      // The spare owner key is the spare of ONE owner key: when the
      // store changes its owner, the spare of the owner before ends in the same step. The
      // new owner registers a spare of their own, at once (hadSpare). (Otherwise,
      // after a hand-over the old spare would still stop the new owner's
      // replacement, revoke the new owner key and start a hand-over to a third key.)
      for (const k of this.#keys.values()) if (k.rights.includes(SPARE_KEY_RIGHT)) k.revoked = true;
      const have = this.#keys.get(id);
      if (have) have.roles = sorted([...have.roles, 'owner']);
      else this.#keys.set(id, { id, publicKey: Buffer.from(body.key), name: 'owner', kind: 'person', person: old.person, roles: ['owner'], rights: [], vault: null, revoked: false });
      this.#owner = id;
      return id;
    }
    const id = idFromBytes(body.id, 'key');
    const k = this.#keys.get(id);
    if (kind === 'revoke') k.revoked = true;
    else {
      if (body.route === 'emergency') {
        const signer = signers.length ? this.#keys.get(signers[0]) : null;
        this.#takes.push({ n: this.#takes.length, key: id, roles: k.roles.filter((r) => r !== 'owner' && !body.roles.includes(r)), rights: k.rights.filter((r) => !body.rights.includes(r)), by: signer ? signer.person : null, time, back: false });
      } else if (body.route === 'give-back' && this.#takes[body.take]) this.#takes[body.take].back = true;
      k.roles = sorted([...body.roles, ...(id === this.owner ? ['owner'] : [])]);
      k.rights = [...body.rights];
    }
    return id;
  }
}

// The consent of the old owner side to a hand-over, read from the start record
// that the "owner" event carries: the signed request "handover-start" (door/request.mjs:
// encode([1, kind, store id, payload]); payload { key, why, owner, route, event?, at }).
// Refuses unless it was signed as its route says, by keys that are still live, for this new
// key and this owner key, and the time of the acceptance is after the wait and before the lapse.
function checkConsent(register, body, time) {
  if (!Number.isSafeInteger(time)) fail('NOT_ALLOWED', 'a hand-over is judged with the time of its acceptance');
  const [startBody, sigs] = body.handover;
  let parts;
  try {
    parts = decode(startBody);
  } catch {
    fail('NOT_ALLOWED', 'the start of the hand-over is not readable');
  }
  if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== 1 || parts[1] !== 'handover-start') fail('NOT_ALLOWED', 'the hand-over does not name the record of its start');
  const idOrNull = (bytes, domain) => {
    try {
      return idFromBytes(bytes, domain);
    } catch {
      return null;
    }
  };
  if (idOrNull(parts[2], 'record') !== register.storeId) fail('NOT_ALLOWED', 'the start of the hand-over was made for another store');
  const p = parts[3];
  if (p === null || typeof p !== 'object' || !(p.key instanceof Uint8Array) || !Buffer.from(p.key).equals(Buffer.from(body.key))) fail('NOT_ALLOWED', 'the start of the hand-over names another new key');
  if (!(p.owner instanceof Uint8Array) || idOrNull(p.owner, 'key') !== register.owner) fail('NOT_ALLOWED', 'the hand-over was started for another owner key; it no longer counts');
  if (!HANDOVER_ROUTES.includes(p.route) || !Number.isSafeInteger(p.at)) fail('NOT_ALLOWED', 'the start of the hand-over does not say how it was started');
  const starters = [];
  for (const [idBytes, sig] of sigs) {
    const k = register.get(idOrNull(idBytes, 'key'));
    if (!k) fail('NOT_ALLOWED', 'the start of the hand-over is signed by a key that is not registered');
    if (k.revoked) fail('NOT_ALLOWED', `a key that started this hand-over (${k.id}) was revoked since; the hand-over no longer counts`);
    if (k.kind !== 'person') fail('NOT_ALLOWED', 'the key of an AI actor or of a machine starts no hand-over');
    if (!verifySignature(k.publicKey, startBody, sig)) fail('NOT_ALLOWED', 'a signature of the start of the hand-over does not verify');
    if (!starters.some((s) => s.id === k.id)) starters.push(k);
  }
  const owner = starters.some((k) => k.id === register.owner);
  const ownerPerson = register.personOf(register.owner);
  const spare = starters.some((k) => k.rights.includes(SPARE_KEY_RIGHT));
  const admins = new Set(starters.filter((k) => k.id !== register.owner && k.roles.includes('admin')).map((k) => k.person));
  const ok = {
    owner: owner && !spare && starters.length === 1,
    spare: spare && !owner && starters.length === 1,
    both: owner && spare && starters.length === 2,
    // Two different persons, neither of them the owner (not a further key of the owner).
    admins: !owner && !spare && admins.size >= 2 && starters.every((k) => k.roles.includes('admin') && k.person !== ownerPerson),
  }[p.route];
  if (!ok) fail('NOT_ALLOWED', 'the hand-over was not started by the owner key, the spare owner key, both of them, or two admins who are two persons other than the owner');
  const wait = p.route === 'admins' ? HANDOVER_DAYS.admins : HANDOVER_DAYS.wait;
  if (time < p.at + wait * DAY) fail('NOT_ALLOWED', `the hand-over waits ${wait} days from its start before it can take effect`);
  if (time >= p.at + HANDOVER_DAYS.lapse * DAY) fail('NOT_ALLOWED', `the hand-over lapsed: it was not accepted within ${HANDOVER_DAYS.lapse} days of its start`);
}

// Checks the signatures of an event against the register and returns the ids that signed well.
export function goodSigners(register, message, signatures) {
  const out = [];
  for (const [id, sig] of signatures) {
    const k = register.live(id); // a revoked key signs nothing
    if (!verifySignature(k.publicKey, message, sig)) fail('BAD_SIGNATURE', `the signature of ${k.name} does not verify`);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

// The register of a store as it is now: the owner from the first record, then every event of
// the log "keys", each one checked again as it is applied. A log that does not check is DAMAGED.
// upTo: only the first upTo events (the register as it was then); default: all of them.
// What is remembered between two events is kept where no other code can change it (see
// log-cache.mjs); checkedRegister reads everything again, whatever is remembered.
const registerNow = headMemory('keys', (store) => checkedRegister(store));

export function registerOf(store, upTo = null) {
  return upTo === null ? registerNow(store) : checkedRegister(store, upTo);
}

export function checkedRegister(store, upTo = null) {
  const register = new Register(store.id, store.genesis.owner);
  let prev = Buffer.alloc(32);
  let after = 0;
  for (;;) {
    const rows = store.records.range('keys', after, 500).filter((r) => upTo === null || r.seq <= upTo);
    if (!rows.length) break;
    for (const row of rows) {
      const ev = decodeKeyEvent(row.body);
      let signers = [];
      try {
        signers = goodSigners(register, signedBytes(store.id, prev, ev.kind, ev.body, ev.time), ev.signatures);
        register.judge(ev.kind, ev.body, signers, ev.time);
      } catch (err) {
        fail('DAMAGED', `row ${row.seq} of the key register does not check: ${err.message}`);
      }
      register.apply(ev.kind, ev.body, signers, ev.time);
      prev = row.chain;
      after = row.seq;
    }
  }
  return register.seal();
}
