// THE ONE DOOR. Every change to the truth of a store passes through this file:
// a change to the files, a vote, a new key, a new rule book. Nothing lands another way:
// only files in src/door may import the landing step (the layering test enforces it).
//
// Every call is a signed request (see request.mjs). The door checks who asks, checks the
// change against the rules of the store (checks.mjs), and then either lands it in one step,
// or holds it for the votes of other persons, or refuses it with a code and a next step.
//
// A change that lands at once leaves no proposal behind: the change record says everything.
// A change that is held is a proposal with its own events until it lands or is closed.

import { encode } from '../base/enc.mjs';
import { OrchardError, fail, isCode } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { isArchived } from '../truth/company.mjs';
import { keyIdOf } from '../truth/keys.mjs';
import { readLabel, sourceText } from '../truth/labels.mjs';
import { landChange, moveRef } from '../truth/landing.mjs';
import { privateOwner } from '../truth/lines.mjs';
import { holdsHiddenText } from '../truth/marks.mjs';
import { decodePacket, encodeEvent, packetOfChange, proposalOf, tally } from '../truth/proposals.mjs';
import { checkRefName, decodeMove, movesOf, readRef } from '../truth/refs.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { SPARE_KEY_RIGHT, cleanBody, encodeKeyEvent, goodSigners, registerOf, signedBytes } from '../truth/registry.mjs';
import { CODE_RIGHT, addWorkingDays, landingMode, overdueOf, reviewOf } from '../truth/reviews.mjs';
import { trustOf } from '../truth/cycles.mjs';
import { actorGate, offerRoute, sideVotes, signatureOf } from '../truth/offers.mjs';
import { encodeRules, isGuarded, judgeRules, rulesOf } from '../truth/rulebook.mjs';
import { scanSecrets } from '../truth/secrets.mjs';
import { logAct } from './admin-log.mjs';
import { checkOnto, checkPacket } from './checks.mjs';
import { scanOptions } from './intake.mjs';
import { checkWrite } from './reading.mjs';
import { rebase } from './rebase.mjs';
import { SIGNED_WINDOW_MS, openRequest, refuseSwitchedOff } from './request.mjs';

// what: 'read' for a read that only writes its row of the access log (an ask). Everything
// else is a write, and an archived store takes none: the mark is a
// record of the store's own log (truth/company.mjs, isArchived).
export function writable(store, what = null) {
  if (store.damaged) fail('DAMAGED', `the store did not verify after a writer died, so it is read-only: ${store.damaged[0]}`);
  if (store.readOnly) fail('READ_ONLY', 'the store is open read-only');
  if (what !== 'read' && isArchived(store)) fail('READ_ONLY', 'this store is archived: it is read-only, and nothing in it is removed. Its owner brings it back with "orchard store restore"');
}

function event(store, id, kind, time, who, data) {
  return writerOf(store).append('proposals', id, encodeEvent({ kind, time, who, data }));
}

const summary = (p, extra = {}) => ({ proposal: p.id, state: p.state, change: p.change, why: p.why, version: p.version, round: p.round, deadline: p.deadline, ...(p.state === 'conflict' ? { conflicts: p.conflicts, head: p.head } : {}), ...extra });

// The change record a packet becomes when it lands.
// (The other parents of an imported merge, packet extra "m", become parents of the
// change; the change record itself has no such extra.)
export function changeOf(packet, voteIds, now) {
  const { m: more = [], ...extra } = packet.extra;
  if (voteIds.length) extra.a = [...voteIds].sort();
  return { parents: packet.base ? [packet.base, ...more] : [], author: packet.author, time: now, reason: packet.reason, entries: packet.entries, extra };
}

// Lands a packet on its line. The line must still be where the change was built.
// proposalId: set for a proposal that was held; its "land" event is written in the same step.
// alsoDo: more records of the door that belong to this landing (the review list); same step.
// expect: where the line must stand (the change the packet was built on; or nothing, for a
// new line that starts at an existing change).
function land(store, packet, voteIds, now, proposalId = null, alsoDo = null, expect = packet.base) {
  // (Whether the line is still where the change was built is checked by the checks before,
  // and once more by the landing step itself, inside its one step.)
  const out = landChange(store, {
    change: changeOf(packet, voteIds, now),
    ref: packet.ref,
    expect,
    who: packet.author,
    time: now,
    proposal: proposalId,
    also:
      proposalId || alsoDo
        ? (changeId) => {
            if (proposalId) {
              event(store, proposalId, 'land', now, packet.author, { change: idToBytes(changeId, 'change') });
              writerOf(store).del('open', proposalId);
            }
            if (alsoDo) alsoDo(changeId);
          }
        : null,
  });
  return out.changeId;
}

// Lands a packet on its line as the line is now. When the line holds newer work than the
// change was built on, the two are put together (rebase.mjs).
//   strict: a file that had to be merged by lines makes the result something nobody
//           approved; the change is then not landed (the code store).
// Returns { state: 'landed', change, merged?, already? }
//      or { state: 'conflict', head, conflicts }  or  { state: 'stale', why }.
const RETRIES = 4; // how often it is put onto a line that keeps moving, before it is a "busy" conflict
function landOnHead(store, packet, rules, voteIds, now, proposalId, alsoDo, strict) {
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    const ref = readRef(store, packet.ref);
    const head = ref ? ref.target : null;
    // A change with flags has an id that its change record alone does not give again: it
    // names its packet, so that it is known again when its request comes a second time, and
    // stays undone when it was undone. (Fixed: an undone
    // change of a scheduled run landed again from its old request.)
    // (A change with a label names its packet too: its release is kept under that id.)
    // (So does an imported merge: its other parents are not in its change record's extras.)
    let landing = Object.keys(packet.flags).length || packet.extra.c !== undefined || packet.extra.m !== undefined ? { ...packet, extra: { ...packet.extra, p: packet.id } } : packet;
    let merged = null;
    // A new line that starts at a change the store holds: a branch. Nothing is put
    // together; the first change of the line is built on that change.
    // (That the store holds that change was looked at by the checks of the packet.)
    if (head === null && packet.base !== null) {
      try {
        return { state: 'landed', change: land(store, landing, voteIds, now, proposalId, alsoDo, null), branched: true };
      } catch (err) {
        if (!isCode(err, 'CAS')) throw err;
        continue; // another writer made the line in this very moment: once more
      }
    }
    if (head !== packet.base) {
      // A change that came from Git stands for one commit, with exactly its parents. Put
      // onto another head it would be a change that no Git commit stands for, still
      // carrying the head of one. It lands on the change it was built on, or not at all.
      // (A history that merged the line in "the other way round", with the line as its
      // second parent, is such a case: the history of a line is its first parents.)
      if (packet.extra.g !== undefined) fail('CAS', `the line "${packet.ref}" is not at the change this Git commit is built on; a change that came from Git lands only there. Fetch the line and put the commits on top of it`);
      // A revert and a break-glass change were checked for the head they were made on (a
      // revert is "clean" only there). They are never put onto another head: not when the
      // line had moved before, and not when it moves in the moment between the checks and
      // the landing.
      if (packet.extra.k !== undefined) fail('CAS', `the line "${packet.ref}" moved since this change was made; a change that lands as "${packet.extra.k}" lands only on the head it was made for. Read the line again and offer the change on its new head`);
      const r = rebase(store, packet, head, scanOptions(store, rules));
      if (!r.clean) return { state: 'conflict', head, conflicts: r.conflicts };
      if (strict && r.merged.length) return { state: 'stale', why: `the line moved, and ${r.merged.length === 1 ? `"${r.merged[0]}" was` : `${r.merged.length} files were`} changed on both sides; the merged text is one nobody approved. Offer the change again on the new head` };
      if (!r.entries.length) return { state: 'landed', change: head, already: true }; // everything of it is in the line already
      checkOnto(store, head, r.entries, packet.ref, rules);
      const extra = { ...packet.extra, p: packet.id };
      if (packet.base) extra.o = packet.base;
      landing = { ...packet, base: head, entries: r.entries, extra };
      merged = r.merged;
    }
    try {
      const change = land(store, landing, voteIds, now, proposalId, alsoDo);
      return merged ? { state: 'landed', change, merged } : { state: 'landed', change };
    } catch (err) {
      if (!isCode(err, 'CAS')) throw err; // another writer landed in this very moment: once more, on the new head
    }
  }
  const ref = readRef(store, packet.ref);
  return { state: 'conflict', head: ref ? ref.target : null, conflicts: [{ path: '', kind: 'busy', base: null, ours: null, theirs: null, why: 'other writers kept landing on this line; offer the change again' }] };
}

// The change this packet landed as, when it landed at once some time ago and the same
// request now comes again. It is looked for on the line, back to the change it was built on.
function landedBefore(store, packet) {
  const head = readRef(store, packet.ref);
  let cur = head ? head.target : null;
  for (let steps = 0; cur && cur !== packet.base && steps < 500; steps++) {
    const c = store.change(cur);
    if (!c) return null;
    if (c.parents.length <= 1 && (c.extra.p ? c.extra.p === packet.id : (c.parents[0] || null) === packet.base && packetOfChange(store.id, packet.ref, c).id === packet.id)) return c.id;
    cur = c.parents[0] || null;
  }
  return null;
}

// How a change by this key reaches this line: at once, or after votes (the three modes
// of a store are explained in truth/reviews.mjs).
//   typed: the reason the person typed for a break-glass landing (only then)
// Returns { land: true, mode, review?: { why, note }, alerts? }
//      or { land: false, mode, needed, right, lostRight? }, or throws the refusal.
function routeOf(store, rules, register, who, packet, check, typed, now) {
  const mode = landingMode(store, register);
  const kind = packet.extra.k || null;
  if (typed !== undefined && kind !== 'break-glass') fail('USAGE', 'a typed reason belongs to a break-glass change only');
  // The key of an AI actor: its change lands
  // at once only on the actor's own side line; on every other line, guarded or not, it is
  // held for the signature of the builder behind it (truth/offers.mjs says the whole rule).
  if (who.kind === 'actor') return offerRoute(store, rules, who, packet, mode, now);
  if (!isGuarded(rules, packet.ref)) {
    if (kind === 'break-glass') fail('USAGE', `break-glass is for a guarded line; "${packet.ref}" is a side line, where a change lands without votes`);
    return { land: true, mode: 'side-line' }; // a side line is the builder's own; the rules of the guarded lines do not apply
  }
  const own = who.kind === 'person'; // an AI actor or a machine never lands alone on a guarded line
  const late = own ? overdueOf(store, register, who.person, now) : [];
  const lateText = () => `${late.length} review${late.length === 1 ? ' of your earlier landing is' : 's of your earlier landings are'} overdue (${late.slice(0, 3).map((r) => r.change).join(', ')}); ask another person to review ${late.length === 1 ? 'it' : 'them'}`;

  if (mode.mode === 'second-person') {
    const holder = own && register.holders(CODE_RIGHT).has(who.person);
    if (kind === 'break-glass') {
      if (!holder) fail('NOT_ALLOWED', 'break-glass is open only to a person who holds the code right, signing with their own key');
      const min = rules['breakglass.min_chars'];
      if (typeof typed !== 'string' || [...typed.trim()].length < min) fail('NEEDS_REASON', `break-glass needs a typed reason of at least ${min} characters: say what the emergency is`);
      if (typed.length > 1000) fail('TOO_BIG', 'the typed reason of a break-glass change is at most 1000 characters');
      plainWords(typed, 'the typed reason of the break-glass change', store);
      if (check.deletesMany) fail('NEVER_AUTOMATIC', `this change deletes more than ${rules['guard.shrink_percent']}% of the files of "${packet.ref}"; such a change never lands without votes, also not by break-glass`);
      if (late.length) fail('NOT_ALLOWED', `break-glass is closed to you for now: ${lateText()}`);
      return { land: true, mode: mode.mode, review: { why: 'break-glass', note: typed.trim() }, alerts: [{ kind: 'break-glass', to: ['owner', 'auditor'], person: who.person, ref: packet.ref, why: typed.trim() }] };
    }
    // A machine-checked revert carries nothing but the files that go back (no new tag,
    // label, link or Git head), and it goes back to a state that another person had looked
    // at: one that landed with an approval, was itself such a revert, or was reviewed.
    if (kind === 'revert' && holder && rules['land.machine_checked'].includes('revert') && !check.deletesMany && Object.keys(packet.extra).length === 1 && lookedAt(store, check.revertsTo)) {
      return { land: true, mode: mode.mode };
    }
    return { land: false, mode: mode.mode, needed: rules['code.approvals'], right: CODE_RIGHT };
  }

  // The weaker mode of a code store, and every other store: trusted sources, reviewed afterwards.
  if (kind === 'break-glass') fail('NOT_ALLOWED', `break-glass exists only in a code store where a second person with the code right must approve. This store does not run that way: ${mode.says}`);
  // A trusted source of the rule book whose regular review is still open on day 28 is paused,
  // and one whose review answered "remove" is not trusted any more: its changes wait for votes, and it is told whom to ask. Not removed from
  // the rule book: a "keep" ends the pause.
  const trust = own && rules.trusted.includes(who.person) ? trustOf(store, who.person, now) : null;
  const trustStops = Boolean(trust && (trust.paused || trust.removed));
  const trusted = own && ((rules.trusted.includes(who.person) && !trustStops) || (mode.mode === 'weaker' && register.holders(CODE_RIGHT).has(who.person)));
  if (trusted && !check.deletesMany && !late.length) return { land: true, mode: mode.mode, review: { why: mode.mode === 'weaker' ? 'weaker' : 'trusted', note: '' } };
  const out = { land: false, mode: mode.mode, needed: rules['votes.required'], right: null };
  if (trusted && late.length) out.lostRight = `your changes wait for votes for now: ${lateText()}`;
  else if (trustStops) out.lostRight = trust.removed ? 'your changes wait for votes: the review of trusted sources answered "remove"' : `your changes wait for votes for now: the review of your place as a trusted source is late; ask ${trust.reviewer || 'the owner'} to keep it`;
  return out;
}

// Did another person look at this change before or after it landed? (Its approvals, a
// finished review, or it was itself a machine-checked revert to such a state.)
function lookedAt(store, changeId) {
  const c = changeId ? store.change(changeId) : null;
  if (!c) return false;
  if (c.extra.a && c.extra.a.length) return true;
  if (c.extra.k === 'revert') return true;
  const r = reviewOf(store, changeId);
  return Boolean(r && r.state === 'done');
}

// Words that are kept in the records in the clear, for ever: they hold no secret and no
// character that is not text.
// store: when given, the words are also looked at for text that was hidden in this store.
// (Fixed: a note or a reason could repeat a hidden
// line, and a row of a log is never taken away again.)
export function plainWords(text, what, store = null) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) fail('USAGE', `${what} holds a character that is not text`);
  if (scanSecrets(Buffer.from(text, 'utf8'), { force: true }).length) fail('SECRET', `${what} holds a secret; write it without the secret`);
  if (store && holdsHiddenText(store, Buffer.from(text, 'utf8'), undefined, true)) fail('HIDDEN_CONTENT', `${what} holds text that was hidden in this store; say it in other words`);
}

// The votes of a held proposal, counted by the rules of the store as they are now.
export function countVotes(store, register, rules, p) {
  const guarded = isGuarded(rules, p.packet.ref);
  const strict = landingMode(store, register).mode === 'second-person' && guarded;
  // An AI actor's change that is held on a side line: one other person in a code
  // store, none elsewhere; the builder's signature is asked for beside the votes (settle).
  const author = guarded ? null : register.get(p.packet.author);
  if (author && author.kind === 'actor') return tally(register, p, sideVotes(store));
  return strict ? tally(register, p, rules['code.approvals'], CODE_RIGHT) : tally(register, p, rules['votes.required']);
}

// ── A change ────────────────────────────────────────────────────────────────

// Offers a change. request: makeRequest(signer, 'propose', store.id, { packet }), and for a
// break-glass change { packet, why: the typed reason }.
// Returns { proposal, state: 'landed' | 'held', mode, change?, review?, alerts?, needed?, deadline? }.
// The same request sent twice gives the same answer and lands once.
export function propose(store, request, now) {
  writable(store);
  const { payload, who, register } = openRequest(store, request, 'propose');
  const packet = decodePacket(payload.packet);
  if (packet.storeId !== store.id) fail('NOT_ALLOWED', 'the change was made for another store');
  if (packet.author !== who.id) fail('NOT_ALLOWED', 'a change is offered by the key that made it; acting under another name is refused');
  const id = packet.id;
  // The person word of the one person of the store, when there is only one: nobody else can
  // vote or review, and the answer says what that person can do (answerLines in the front).
  const alone = who.kind === 'person' && register.personsWith(() => true).size < 2 ? { alone: who.person } : {};
  const known = proposalOf(store, id);
  // The very same change was offered before: its old answer, with what it waits for counted
  // by the rules of now (the number of yes votes was missing here, and the message said
  // "undefined"), and marked as the earlier proposal.
  if (known) {
    const now_ = rulesOf(store);
    const held = known.state === 'held' ? { needed: countVotes(store, register, now_, known).needed, ref: known.packet.ref, guarded: isGuarded(now_, known.packet.ref), trustedNow: who.kind === 'person' && now_.trusted.includes(who.person) } : {};
    return summary(known, { again: true, ...held, ...alone });
  }
  const before = landedBefore(store, packet);
  if (before) return { proposal: id, state: 'landed', change: before, replay: true };
  // A change that was landed and then undone is not landed again by sending its old request.
  const undone = store.records.get('undone', id);
  if (undone) return { proposal: id, state: 'undone', change: idFromBytes(undone.value, 'change'), why: 'this change landed and was undone afterwards; the owner can bring it back with a redo, or it is offered anew with a reason of its own' };
  const rules = rulesOf(store);
  // Everything that could keep the change from landing is checked now, before anything is
  // stored: a change that is held for votes must be one that can land when it has them.
  const check = checkPacket(store, packet, who, rules, now, { allowStale: true });
  const route = routeOf(store, rules, register, who, packet, check, payload.why, now);
  const says = route.mode === 'weaker' ? { says: landingMode(store, register).says } : {};
  if (route.land) {
    let due = null;
    const landed = landOnHead(
      store,
      packet,
      rules,
      [],
      now,
      null,
      route.review
        ? (changeId) => {
            // A landing without votes on a guarded line is owed a review by another person.
            due = addWorkingDays(now, rules['review.window_days']);
            writerOf(store).append('reviews', changeId, encodeEvent({ kind: 'need', time: now, who: who.id, data: { why: route.review.why, ref: packet.ref, due, note: route.review.note } }));
            // A break-glass landing is on the short list of the admin log.
            if (route.alerts) logAct(store, 'break-glass', now, [who.id], { change: changeId, ref: packet.ref }, route.alerts);
          }
        : null,
      false,
    );
    if (landed.state === 'conflict') {
      // Both sides are kept: the line as it is, and this change as it was offered.
      writerOf(store).transaction(() => {
        event(store, id, 'open', now, who.id, { packet: Buffer.from(payload.packet), deadline: 0 });
        event(store, id, 'conflict', now, null, { head: landed.head ? idToBytes(landed.head, 'change') : null, conflicts: landed.conflicts });
      });
      return { proposal: id, state: 'conflict', conflicts: landed.conflicts, head: landed.head, mode: route.mode, ...says };
    }
    const change = landed.change;
    const out = { proposal: id, state: 'landed', change, ref: packet.ref, mode: route.mode, ...says, ...alone };
    // A new line started with this change, on top of the change it was built on.
    if (landed.branched) out.startsAt = packet.base;
    if (landed.merged) out.merged = landed.merged;
    if (landed.already) out.already = true;
    if (route.review && due !== null) out.review = { why: route.review.why, due };
    if (route.alerts) out.alerts = route.alerts.map((a) => ({ ...a, change }));
    return out;
  }
  const deadline = now + rules['votes.deadline_ms'];
  writerOf(store).transaction(() => {
    event(store, id, 'open', now, who.id, { packet: Buffer.from(payload.packet), deadline });
    writerOf(store).set('open', id, Buffer.alloc(0));
  });
  const out = { proposal: id, state: 'held', needed: route.needed, version: 1, round: 1, deadline, mode: route.mode, ref: packet.ref, guarded: isGuarded(rules, packet.ref), ...says, ...alone };
  // Why a person's change waits on a guarded line in a store that lets trusted persons land
  // at once: this person is not one of them (the rule book's "trusted").
  if (route.mode !== 'second-person' && who.kind === 'person' && isGuarded(rules, packet.ref) && !rules.trusted.includes(who.person)) out.notTrusted = who.person;
  if (route.right) out.right = route.right;
  if (route.lostRight) out.lostRight = route.lostRight;
  if (route.signature) out.signature = route.signature; // an AI actor's change: who must sign it
  return out;
}

// One signed vote.
// request: makeRequest(signer, 'vote', store.id, { proposal, packet, version, round, verdict, note }).
// Returns { proposal, state, tally }.
export function vote(store, request, now) {
  writable(store);
  const { payload, who, register } = openRequest(store, request, 'vote');
  const id = idFromBytes(payload.proposal, 'proposal');
  const p = proposalOf(store, id);
  if (!p) fail('UNKNOWN', `there is no proposal ${id}`);
  if (p.state !== 'held') fail('STALE', `the proposal is ${p.state}; it takes no more votes`);
  // A round of voting ends at its deadline, whatever the request says and whenever it was
  // signed: a vote that comes later is refused. (Found by the cross-check: a vote was
  // recorded 299 days after the deadline of its round, because only "tick" looked at it.)
  if (!Number.isSafeInteger(now)) fail('USAGE', 'a vote is handed to the door with the time of the door');
  if (p.deadline && now >= p.deadline) fail('STALE', `the voting time of round ${p.round} of this proposal ended on ${new Date(p.deadline).toISOString().slice(0, 16).replace('T', ' ')} (UTC). ${p.round === 1 ? 'Let time pass (orchard proposal tick): a second round opens, and you vote in that' : 'Let time pass (orchard proposal tick): the proposal is closed, and the change is offered anew'}`);
  if (idFromBytes(payload.packet, 'proposal') !== p.packetId || payload.version !== p.version) fail('STALE', 'the proposal was changed since you looked at it; look at the new version and vote on that');
  if (payload.round !== p.round) fail('STALE', `voting is in round ${p.round} now`);
  if (payload.verdict !== 'yes' && payload.verdict !== 'no') fail('USAGE', 'a vote is "yes" or "no"');
  if (payload.note !== undefined && (typeof payload.note !== 'string' || payload.note.length > 200)) fail('USAGE', 'the note of a vote is at most 200 characters');
  if (payload.note) plainWords(payload.note, 'the note of the vote', store);
  if (who.kind === 'machine') fail('NOT_ALLOWED', 'a machine key cannot vote');
  const current = p.votes.filter((v) => v.version === p.version && v.round === p.round);
  if (current.some((v) => v.voter === who.id)) fail('NOT_ALLOWED', 'this key has voted on this version already');
  if (who.kind === 'person') {
    const author = register.get(p.packet.author);
    if (who.person === register.personOf(p.packet.author)) {
      // One person alone cannot get a yes from anyone: the way on is said with the refusal.
      const alone = register.personsWith(() => true).size < 2 ? `. You are the only person in this store, so nobody can vote on it: take it back (orchard proposal withdraw ${id}) and work on a side line, or, if this store is yours alone, run "orchard rules set trusted=${who.person}" and offer it again with another --reason` : '';
      fail('NOT_ALLOWED', author.kind === 'person' ? `you cannot approve your own change${alone}` : `this change was made by your own ${author.kind === 'actor' ? 'AI actor' : 'machine'}; another person must approve it`);
    }
    // Nor the change of a machine one registered oneself in another person's name, without
    // that person's signature (the cross-check; Register.registrarsOf, tally).
    if (register.registrarsOf(p.packet.author).includes(who.person)) {
      fail('NOT_ALLOWED', 'this change was made by a machine whose key you registered yourself, without a signature of the person it is named for; another person must approve it');
    }
    // One vote per person, whatever key signs it. A vote of a key that was revoked since
    // counts nothing, so it does not stand in the way of the person's other key.
    const voted = current.some((v) => {
      const k = register.get(v.voter);
      return k && !k.revoked && k.kind === 'person' && k.person === who.person;
    });
    if (voted) fail('NOT_ALLOWED', 'you have voted on this version already; a person has one vote, whatever key signs it');
  }
  writerOf(store).transaction(() => {
    event(store, id, 'vote', now, who.id, { packet: payload.packet, version: payload.version, round: payload.round, verdict: payload.verdict, note: payload.note || '', request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) });
  });
  return settle(store, id, now);
}

function close(store, id, now, why) {
  writerOf(store).transaction(() => {
    event(store, id, 'reject', now, null, { why });
    writerOf(store).del('open', id);
  });
}

// Looks at a held proposal again: lands it when it has its votes, closes it when a person
// said no or when it can no longer land. Safe to call at any time (it finishes what a kill
// interrupted). It never throws for a reason that lies in the proposal itself.
export function settle(store, id, now) {
  writable(store);
  const p = proposalOf(store, id);
  if (!p) fail('UNKNOWN', `there is no proposal ${id}`);
  if (p.state !== 'held') return summary(p);
  const register = registerOf(store);
  const count = countVotes(store, register, rulesOf(store), p);
  const author = register.get(p.packet.author);
  // An AI actor's change lands only with the signature of the builder behind it, on exactly
  // this version; a "no" of the builder (or, in a code store, of a second person) closes it
  // Without either it stays held, whatever the votes say.
  const sign = author && author.kind === 'actor' ? signatureOf(store, p) : null;
  if (!author || author.revoked) close(store, id, now, 'the key that offered this change was revoked');
  else if (sign && sign.state === 'refused') close(store, id, now, sign.why);
  else if (count.state === 'rejected') close(store, id, now, `rejected by ${count.no.join(', ')}`);
  else if (count.state === 'approved' && (!sign || sign.state === 'signed')) {
    try {
      // The rules may have changed while the change waited (a path denied, a limit lowered):
      // it is checked again, against the rules as they are now, before it lands.
      const rules = rulesOf(store);
      checkPacket(store, p.packet, author, rules, now, { allowStale: true });
      // The line may have moved while the change waited. Then it is put onto the line as it
      // is now. Where a second person must approve the final version (the code store), a
      // text that had to be merged by lines is not that version: the change is closed.
      const strict = landingMode(store, register).mode === 'second-person' && isGuarded(rules, p.packet.ref);
      const landed = landOnHead(store, p.packet, rules, count.voteIds, now, id, null, strict);
      if (landed.state === 'stale') close(store, id, now, landed.why);
      else if (landed.state === 'conflict') {
        writerOf(store).transaction(() => {
          event(store, id, 'conflict', now, null, { head: landed.head ? idToBytes(landed.head, 'change') : null, conflicts: landed.conflicts });
          writerOf(store).del('open', id);
        });
      } else if (landed.already) close(store, id, now, 'everything of this change is in the line already');
    } catch (err) {
      if (!(err instanceof OrchardError) || ['FAULT', 'DAMAGED', 'READ_ONLY', 'BUSY'].includes(err.code)) throw err;
      close(store, id, now, err.code === 'CAS' ? 'the line moved before the votes were complete; offer the change again on the new head' : `it cannot land (${err.code}): ${err.message}`);
    }
  }
  const mode = landingMode(store, register);
  return summary(proposalOf(store, id), { tally: count, mode: mode.mode, ...(mode.mode === 'weaker' ? { says: mode.says } : {}), ...(sign ? { signature: sign.state } : {}) });
}

// The proposer changes a held proposal. The earlier votes are gone, also when the
// proposal is changed back to what it was. The deadline of the round stays as it is.
// request: makeRequest(signer, 'revise', store.id, { proposal, packet, at: now }).
// (at: when it was signed; see SIGNED_AT_KINDS in request.mjs. The same for withdraw and review.)
export function revise(store, request, now) {
  writable(store);
  const { payload, who, register } = openRequest(store, request, 'revise', now);
  const id = idFromBytes(payload.proposal, 'proposal');
  const p = proposalOf(store, id);
  if (!p) fail('UNKNOWN', `there is no proposal ${id}`);
  if (p.state !== 'held') fail('STALE', `the proposal is ${p.state}; it cannot be changed`);
  const packet = decodePacket(payload.packet);
  if (packet.storeId !== store.id || packet.ref !== p.packet.ref) fail('NOT_ALLOWED', 'a proposal stays in its store and on its line');
  if (packet.author !== who.id || register.personOf(who.id) !== register.personOf(p.packet.author)) fail('NOT_ALLOWED', 'only the proposer changes a proposal');
  if (packet.id === p.packetId) return summary(p);
  if (packet.extra.k === 'break-glass') fail('NOT_ALLOWED', 'a held proposal cannot be turned into a break-glass change; take it back and offer the break-glass change by itself');
  // A label is never made smaller by changing the proposal: the new version names
  // every source the version before it named. (Fixed: a
  // released, labelled proposal was changed to the same file without the label, and landed
  // as if it had been made from nothing.)
  if (p.packet.extra.c !== undefined) {
    const was = readLabel(p.packet.extra.c).sources.map(sourceText);
    const has = new Set(packet.extra.c !== undefined ? readLabel(packet.extra.c).sources.map(sourceText) : []);
    const lost = was.filter((s) => !has.has(s));
    if (lost.length) fail('NOT_ALLOWED', `this proposal was made from labelled material, and the new version leaves out ${lost.length} of its ${was.length} source${was.length === 1 ? '' : 's'}; the label of a proposal is not made smaller by changing it. Keep the label; the new version then needs its own release`);
  }
  checkPacket(store, packet, who, rulesOf(store), now);
  if (who.kind === 'actor') actorGate(store, who, packet, now); // the new version too: a live grant, inside its scope
  writerOf(store).transaction(() => event(store, id, 'revise', now, who.id, { packet: Buffer.from(payload.packet) }));
  return summary(proposalOf(store, id), { votesRemoved: p.votes.filter((v) => v.version === p.version).length });
}

// The proposer (or an admin) takes a held proposal back.
// request: makeRequest(signer, 'withdraw', store.id, { proposal }).
export function withdraw(store, request, now) {
  writable(store);
  const { payload, who, register } = openRequest(store, request, 'withdraw', now);
  const id = idFromBytes(payload.proposal, 'proposal');
  const p = proposalOf(store, id);
  if (!p) fail('UNKNOWN', `there is no proposal ${id}`);
  // A stored conflict waits for its proposer too: when the person has solved it (made the
  // file on the line and read it in), this closes it, and nothing of it waits any more.
  if (p.state !== 'held' && p.state !== 'conflict') fail('STALE', `the proposal is ${p.state}; there is nothing to take back`);
  // Its proposer: the very key that offered it (so an AI actor can take back what it offered
  // itself: less than its builder may do), or the person that key belongs to.
  const own = who.id === p.packet.author || (who.kind === 'person' && who.person === register.personOf(p.packet.author));
  if (!own && !who.roles.includes('admin')) fail('NOT_ALLOWED', 'a proposal is taken back by its proposer or by an admin');
  // An admin who takes back the proposal of another person acts as an admin: that is one
  // row of the admin log, and the owner and the auditor are told. (Fixed: it was written nowhere but in the proposal itself.)
  const alerts = own ? [] : [{ kind: 'withdraw-by-admin', to: ['owner', 'auditor'], proposal: id, by: who.person, of: register.personOf(p.packet.author) }];
  // A conflict that was solved on the line is remembered as put together (rebase.mjs).
  const solved = p.state === 'conflict' ? solvedOnLine(store, register, p) : null;
  writerOf(store).transaction(() => {
    event(store, id, 'withdraw', now, who.id, solved ? { together: solved.record } : {});
    writerOf(store).del('open', id);
    if (!own) logAct(store, 'withdraw-by-admin', now, [who.id], { proposal: id, of: p.packet.author }, alerts);
  });
  const said = p.state === 'conflict' ? { together: solved ? { line: p.packet.ref, head: solved.head, files: solved.files } : null, conflictFiles: (p.conflicts || []).filter((c) => c.path).map((c) => c.path), line: p.packet.ref } : {};
  return own ? summary(proposalOf(store, id), { was: p.state, ...said }) : summary(proposalOf(store, id), { alerts, was: p.state, ...said });
}

// WHEN A CONFLICT IS CLOSED AS SOLVED. The proposer solved a conflict the way "conflict
// write" says: made the file on the line and read it in. Then the line holds, for each such
// file, the version that was put together out of both sides. That is remembered with the
// closing (the "withdraw" event names the line, the head of the line now, and for each
// solved file the version the proposal brought): a later change that brings the very same
// version of such a file again (the next proposal from the same side line, which still holds
// it) keeps the line's version and is no conflict (rebase.mjs, putTogether). As a merge
// remembers in Git that one side was put together with the other.
// A file counts as solved when a change of the proposer's own on the line, after the change
// the conflict was found at, changed it. Nothing is remembered when the line was moved back
// or elsewhere since, or when no such change touched a file in conflict (the conflict was
// closed without being solved: a later proposal meets it again, which loses nothing).
// Returns { head, files: [paths], record } or null.
const SOLVE_STEPS = 1000;
function solvedOnLine(store, register, p) {
  const ref = readRef(store, p.packet.ref);
  const head = ref ? ref.target : null;
  if (!head || !p.head || head === p.head) return null;
  const inConflict = new Set((p.conflicts || []).filter((c) => c.path).map((c) => c.path));
  if (!inConflict.size) return null;
  const person = register.personOf(p.packet.author);
  const touched = new Set();
  let cur = head;
  for (let steps = 0; cur && cur !== p.head && steps < SOLVE_STEPS; steps += 1) {
    const c = store.change(cur);
    if (!c) return null;
    if (person && register.personOf(c.author) === person) for (const e of c.entries) if (inConflict.has(e.path)) touched.add(e.path);
    cur = c.parents[0] || null;
  }
  if (cur !== p.head || !touched.size) return null;
  const files = [...touched].sort();
  const brought = new Map(p.packet.entries.map((e) => [e.path, e]));
  const rows = files.map((path) => {
    const e = brought.get(path);
    return e && e.hash ? [path, idToBytes(e.hash, 'content'), e.mode || 'file'] : [path, null, null];
  });
  return { head, files, record: { ref: p.packet.ref, head: idToBytes(head, 'change'), files: rows } };
}

// Lets time pass. The system never waits for ever: a round that ran out opens one second
// round; when that runs out too, the proposal is rejected. One proposal that cannot be
// settled never stops the others.
// Returns the proposals whose state changed: [{ proposal, state, round }].
export function tick(store, now) {
  writable(store);
  const rules = rulesOf(store);
  const out = [];
  for (const row of store.records.keys('open')) {
    const p = proposalOf(store, row.key);
    if (!p || p.state !== 'held') {
      writerOf(store).del('open', row.key);
      continue;
    }
    const settled = settle(store, p.id, now); // a kill may have left votes uncounted
    if (settled.state !== 'held') {
      out.push({ proposal: p.id, state: settled.state, round: p.round });
      continue;
    }
    if (p.deadline === null || now < p.deadline) continue;
    if (p.round === 1) {
      const deadline = now + rules['votes.deadline_ms'];
      writerOf(store).transaction(() => event(store, p.id, 'round', now, null, { round: 2, deadline }));
      out.push({ proposal: p.id, state: 'held', round: 2, deadline });
    } else {
      close(store, p.id, now, 'vote-timeout: no decision in two rounds');
      out.push({ proposal: p.id, state: 'rejected', round: p.round });
    }
  }
  return out;
}

// ── Undo and redo ───────────────────────────────────────────────────────────
// An undo moves a line back one step: to the change its newest change was built on. Nothing
// is erased: the change that was undone stays in the store, and the move is in the history
// of the line. A redo brings back what the newest undo took away, while nothing new has
// landed since.
//   - On a guarded line an undo needs the owner's signature.
//   - More than "undo.per_hour" undos and redos in one hour need the owner's signature.
//   - A redo always needs the owner's signature, and a guarded line is never redone
//     (the change is offered again instead, and goes through the rules of the line).
//   - A change that was undone is not landed again by sending its old request (see propose).

const HOUR = 3600000;

// How many undos and redos are left in this hour. The moves of the last hour are read back
// from the newest, however many they are. (Fixed: only the
// last 500 moves were looked at, so a busy hour hid the undos before it.)
function undoBudgetLeft(store, rules, now) {
  let used = 0;
  for (let end = store.records.head('moves').seq; end > 0; end -= 500) {
    const after = Math.max(0, end - 500);
    let older = false;
    for (const row of store.records.range('moves', after, end - after)) {
      const m = decodeMove(row.body);
      if (m.time === null) continue;
      if (m.time <= now - HOUR) older = true;
      else if (m.kind === 'undo' || m.kind === 'redo') used += 1;
    }
    if (older) break; // everything before is older still
  }
  return rules['undo.per_hour'] - used;
}

function lineRequest(store, request, kind) {
  const { payload, who, register } = openRequest(store, request, kind);
  if (typeof payload.ref !== 'string') fail('USAGE', `a "${kind}" names its line`);
  checkRefName(payload.ref);
  if (who.kind !== 'person') fail('NOT_ALLOWED', `a line is moved back or forward by a person, signing with their own key`);
  const isOwner = who.id === register.owner;
  // The private line of another person (a shelf, an automatic save, the line of an AI actor:
  // truth/lines.mjs) is moved by its own builder only, and for anyone else it is not there:
  // the same answer as for a line that does not exist, before anything of it is read.
  const belongsTo = privateOwner(payload.ref);
  if (belongsTo !== null && belongsTo !== who.person && !isOwner) fail('UNKNOWN', `there is no line named "${payload.ref}"`);
  const ref = readRef(store, payload.ref);
  const head = ref ? ref.target : null;
  if (!head) fail('UNKNOWN', `there is no line named "${payload.ref}"`);
  const expect = payload.expect ? idFromBytes(payload.expect, 'change') : null;
  if (expect !== head) fail('CAS', `the line "${payload.ref}" moved since you looked at it; look again and repeat the action`);
  return { name: payload.ref, head, who, isOwner };
}

// request: makeRequest(signer, 'undo', store.id, { ref, expect: the head you see }).
// Returns { ref, from, to, alerts }.
export function undo(store, request, now) {
  writable(store);
  const { name, head, who, isOwner } = lineRequest(store, request, 'undo');
  const rules = rulesOf(store);
  // Moving a line is a write into the store (who may write a store is asked in
  // one place). Once a right was set, a builder who holds no write right in this store moves
  // no line back; until then, as by default. The owner's signature moves any line.
  if (!isOwner) checkWrite(store, who, '', now);
  if (isGuarded(rules, name) && !isOwner) fail('NEVER_AUTOMATIC', `"${name}" is a guarded line; moving it back needs the owner's signature`);
  if (!isOwner && undoBudgetLeft(store, rules, now) <= 0) fail('NEVER_AUTOMATIC', `more than ${rules['undo.per_hour']} undos and redos in one hour need the owner's signature`);
  const c = store.change(head);
  const to = c.parents[0] || null;
  if (!to) fail('NOT_ALLOWED', 'this is the first change of the line; there is nothing before it to go back to');
  moveRef(store, {
    ref: name,
    expect: head,
    to,
    who: who.id,
    time: now,
    kind: 'undo',
    also: () => {
      writerOf(store).set('undone', packetOfChange(store.id, name, c).id, idToBytes(head, 'change'));
      logAct(store, 'undo', now, [who.id], { ref: name, change: head }, [{ kind: 'undo' }]);
    },
  });
  return { ref: name, from: head, to, alerts: [{ kind: 'undo', to: ['owner', 'auditor'], ref: name, by: who.person, change: head }] };
}

// request: makeRequest(ownerSigner, 'redo', store.id, { ref, expect: the head you see }).
// Returns { ref, from, to, alerts }.
export function redo(store, request, now) {
  writable(store);
  const { name, head, who, isOwner } = lineRequest(store, request, 'redo');
  if (!isOwner) fail('NEVER_AUTOMATIC', 'a redo always needs the owner\'s signature');
  if (isGuarded(rulesOf(store), name)) fail('NOT_ALLOWED', `"${name}" is a guarded line and is never redone; offer the change again, so that it goes through the rules of the line`);
  // What the undos of this line took away and no redo has brought back, oldest first.
  // Any other move (new work landed) ends what can be redone.
  const taken = [];
  for (const m of movesOf(store, name)) {
    if (m.kind === 'undo') taken.push(m.from);
    else if (m.kind === 'redo') taken.pop();
    else taken.length = 0;
  }
  const to = taken.at(-1);
  if (!to) fail('NOT_ALLOWED', 'there is nothing to redo on this line: nothing was undone, or new work landed since');
  const c = store.change(to);
  moveRef(store, {
    ref: name,
    expect: head,
    to,
    who: who.id,
    time: now,
    kind: 'redo',
    also: () => {
      writerOf(store).del('undone', packetOfChange(store.id, name, c).id);
      logAct(store, 'redo', now, [who.id], { ref: name, change: to }, [{ kind: 'redo' }]);
    },
  });
  return { ref: name, from: head, to, alerts: [{ kind: 'redo', to: ['owner', 'auditor'], ref: name, by: who.person, change: to }] };
}

// ── Reviews afterwards ────────────────────────────────────────────────

// One signed review of a change that landed without votes.
// request: makeRequest(signer, 'review', store.id, { change, verdict: 'ok' | 'not-ok', note }).
// Only "ok" ends the review. "not-ok" is recorded, raises an alert, and the review stays owed
// (a break-glass change stays held from leaving).
// Returns { change, state: 'done' | 'open', alerts }.
export function review(store, request, now) {
  writable(store);
  const { payload, who, register } = openRequest(store, request, 'review', now);
  const id = idFromBytes(payload.change, 'change');
  const r = reviewOf(store, id);
  if (!r) fail('UNKNOWN', `the change ${id} is not on the review list`);
  if (r.state !== 'open') fail('STALE', 'this change has been reviewed already');
  const verdict = payload.verdict;
  if (verdict !== 'ok' && verdict !== 'not-ok') fail('USAGE', 'a review says "ok" or "not-ok"');
  const note = payload.note ?? '';
  if (typeof note !== 'string' || note.length > 500) fail('USAGE', 'the note of a review is at most 500 characters');
  if (verdict === 'not-ok' && note.trim().length < 3) fail('NEEDS_REASON', 'a review that says "not-ok" needs a note: say what is wrong');
  plainWords(note, 'the note of the review', store);
  if (who.kind !== 'person') fail('NOT_ALLOWED', 'a review is given by a person, signing with their own key');
  const change = store.change(id);
  if (!change) fail('UNKNOWN', `there is no change ${id}`);
  if (who.person === register.personOf(change.author)) fail('NOT_ALLOWED', 'you cannot review your own change, or the change of your own AI actor or machine; another person must');
  if (r.why === 'break-glass' && landingMode(store, register).mode === 'second-person' && !register.holders(CODE_RIGHT).has(who.person)) {
    fail('NOT_ALLOWED', 'a break-glass change of the code store is reviewed by a person who holds the code right');
  }
  writerOf(store).transaction(() => {
    writerOf(store).append('reviews', id, encodeEvent({ kind: 'done', time: now, who: who.id, data: { verdict, note, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    if (verdict !== 'ok') logAct(store, 'review-not-ok', now, [who.id], { change: id }, [{ kind: 'review-not-ok' }]);
  });
  return { change: id, state: verdict === 'ok' ? 'done' : 'open', alerts: verdict === 'ok' ? [] : [{ kind: 'review-not-ok', to: ['owner', 'auditor'], change: id, by: who.person, why: note.trim() }] };
}

// ── Keys and the rule book ──────────────────────────────────────────────────

// The time a key event or a version of the rule book says is the time it reached the door,
// give or take ten minutes. (Fixed: the time was taken from
// the signer as it stood, so one admin could date a key event a hundred years ahead, or at
// the year 1970, and the admin log then showed that time.)
// (The value lives in door/request.mjs, which also checks the "at" of a request with it.)
export { SIGNED_WINDOW_MS };
function signedNow(time, now, what) {
  if (!Number.isSafeInteger(now)) fail('USAGE', `${what} is handed to the door with the time of the door`);
  if (!Number.isSafeInteger(time) || Math.abs(now - time) > SIGNED_WINDOW_MS) fail('STALE', `${what} was signed too long ago (or its time is not this time); sign it again`);
}

// The key events of the owner's key are written only by the acts of the
// hand-over (door/handover.mjs), each in one step with its record: the change of owner
// ("owner"), the revoke of the owner key, the registering of a spare owner key, and the
// revoke of the spare. Such an act hands keyEvent its pass as the fifth argument. The pass
// is one frozen object of this file; takeKeyPass hands it out once, to the first caller,
// and that is door/handover.mjs when it is loaded (door/areas.mjs). A second caller is a
// fault of the program, found when it starts. So a key event of these kinds that comes in
// by itself (the call "key-event" of the server, the row "key handover") is refused.
const KEY_PASS = Object.freeze({ pass: 'owner-key-events' });
let keyPassTaken = false;
export function takeKeyPass() {
  if (keyPassTaken) fail('FAULT', 'the pass for the key events of the owner key was taken already; only door/handover.mjs takes it, once');
  keyPassTaken = true;
  return KEY_PASS;
}

// The same for the key events that ONE signer may send by a special way:
// the emergency take of one admin, the "no" that gives back, the remove of
// a regular review. Each is written only by its act, in one step with the act's record, its
// reason and its approval; sent by itself (the call "key-event" of the server) it is
// refused. The two files that write them take this pass when they are loaded, each once.
const ROUTE_PASS = Object.freeze({ pass: 'one-signer-key-events' });
const routeTakers = new Set();
export function takeRoutePass(taker) {
  if (!['emergency', 'cycles', 'register'].includes(taker) || routeTakers.has(taker)) fail('FAULT', 'the pass for the key events of the emergency path, of the reviews and of the reviewer role is taken by door/emergency.mjs, door/cycles.mjs and door/register.mjs, each once');
  routeTakers.add(taker);
  return ROUTE_PASS;
}

// Which key events need the pass: what it would refuse without it, in words; else null.
function passNeeded(register, kind, body) {
  if (kind === 'set' && body.route) return 'a key change by the emergency path or by a review is made with its own command (orchard key take, orchard key restore, orchard readers review), never as a bare key event';
  if (kind === 'owner') return 'the store is handed over only by a hand-over that waited: orchard key handover starts one, and the new key takes it with orchard handover accept';
  if (kind === 'add' && body.rights.includes(SPARE_KEY_RIGHT)) return 'the spare owner key is registered with orchard key spare';
  if (kind === 'revoke') {
    const target = register.get(idFromBytes(body.id, 'key'));
    if (target && target.id === register.owner) return 'the owner key is revoked only by the spare owner key: orchard key revoke-owner, run with the spare key';
    if (target && !target.revoked && target.rights.includes(SPARE_KEY_RIGHT)) return 'the spare owner key is revoked by two admins only as they start a hand-over (orchard key handover), or replaced by the owner (orchard key spare)';
  }
  return null;
}

// Adds, changes or revokes a key, or hands the store over.
// ev: makeKeyEvent(store, signers, kind, body, time); now: the time of the door.
// Returns { key, alerts }.
// also: a function called inside the same step, for the record of an act that asked for
// this key event (door/acts.mjs, "commit").
// pass: see takeKeyPass above (only the acts of door/handover.mjs have it).
export function keyEvent(store, ev, now, also = null, pass = null) {
  writable(store);
  signedNow(ev.time, now, 'a key event');
  const body = cleanBody(ev.kind, ev.kind === 'add' || ev.kind === 'owner' ? ev.body : { ...ev.body, id: idFromBytes(ev.body.id, 'key') });
  if (!encode(body).equals(encode(ev.body))) fail('USAGE', 'the key event is not in its one strict form');
  // The words of a key event are kept in the clear: the name of the key, its person, the
  // reason of a revoke.
  for (const [what, text] of [['the name of the key', body.name], ['the person of the key', body.person], ['the reason of the revoke', body.why]]) {
    if (typeof text === 'string') plainWords(text, what, store);
  }
  return writerOf(store).transaction(() => {
    const register = registerOf(store);
    const needs = passNeeded(register, ev.kind, body);
    if (needs && pass !== (ev.kind === 'set' ? ROUTE_PASS : KEY_PASS)) fail('NOT_ALLOWED', needs);
    const signers = goodSigners(register, signedBytes(store.id, store.records.head('keys').chain, ev.kind, body, ev.time), ev.signatures);
    // A switched-off builder signs no key event, as they sign no request.
    for (const id of signers) refuseSwitchedOff(store, register.get(id));
    const { alerts } = register.judge(ev.kind, body, signers, ev.time);
    const before = landingMode(store, register).mode;
    writerOf(store).append('keys', ev.kind, encodeKeyEvent({ kind: ev.kind, body, signatures: ev.signatures, time: ev.time }));
    // A key event can change how changes reach the guarded lines. That is never silent.
    const after = landingMode(store, registerOf(store));
    if (after.mode !== before) alerts.push({ kind: 'landing-mode', to: ['owner', 'auditor'], from: before, now: after.mode, says: after.says });
    const key = ev.kind === 'add' || ev.kind === 'owner' ? keyIdOf(body.key) : idFromBytes(body.id, 'key');
    // Every key event is on the short list of the admin log: which key, by whom,
    // with which roles and rights. Never its name or the reason of a revoke.
    logAct(store, `key-${ev.kind}`, ev.time, signers, { key, kind: body.kind, roles: body.roles, rights: body.rights }, alerts);
    if (typeof also === 'function') also();
    return { key, alerts };
  });
}

// A new version of the rule book. v: makeRules(store, ownerSigner, changes, time); now: the time of the door.
export function setRules(store, v, now) {
  writable(store);
  signedNow(v.time, now, 'a version of the rule book');
  // Every word of the rule book is kept in the clear.
  const words = [];
  JSON.stringify(v.rules, (key, value) => {
    words.push(key);
    if (typeof value === 'string') words.push(value);
    return value;
  });
  plainWords(words.join('\n'), 'the rule book', store);
  if (store.genesis.cls === 'code' && Array.isArray(v.rules['lines.guarded']) && !v.rules['lines.guarded'].some((g) => g.toLowerCase() === 'main')) {
    fail('NOT_ALLOWED', 'the line "main" of a code store is always guarded: a change reaches it only after another person approved it. Other lines can be guarded as well');
  }
  return writerOf(store).transaction(() => {
    const rules = judgeRules(store, v.rules, v.time, v.signatures, v.keysSeq);
    // A switched-off builder signs no version of the rule book either: judgeRules
    // found every signature good and of a live key.
    const register = registerOf(store);
    for (const [id] of v.signatures) refuseSwitchedOff(store, register.get(id));
    writerOf(store).append('rulebook', 'version', encodeRules({ rules, time: v.time, signatures: v.signatures, keysSeq: v.keysSeq }));
    // A change of the rules is never silent: the owner and the auditor are told which settings changed.
    const alerts = [{ kind: 'rulebook', to: ['owner', 'auditor'], settings: Object.keys(rules).sort() }];
    logAct(store, 'rulebook', v.time, v.signatures.map(([id]) => id), { settings: Object.keys(rules).sort() }, alerts);
    return { rules: rulesOf(store), alerts };
  });
}
