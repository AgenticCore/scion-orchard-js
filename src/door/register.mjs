// The door of the register of Skills, Connectors and Plugins. The state is worked out in truth/register.mjs (the logs
// "register" and "deny"); who may sign which key event of the reviewer role is judged in
// truth/registry.mjs (the ways "reviewer-give" and "reviewer-take").
//
// Acts (log "register"):
//   reviewer-give    { key, why, event }   the owner key gives the role "reviewer" to a key of
//                    a person; two different admins only where the rule book says so (the
//                    setting register.admins_give). The key event is written in the same step.
//   reviewer-take    { key, why, event }   one admin alone, or the owner key, takes the role
//                    away at once, with a reason. What that person signed before stays.
//   register-propose { kind, name, version, content, tools, members, wrote, fix, why }
//                    proposes one exact version of a Skill, a Connector or a Plugin. content:
//                    the manifest (truth/register.mjs), whose content id is the hash the
//                    entry is pinned to. Every file it names must be in the store, scanned;
//                    the definition file is read here and must say the same as the manifest.
//                    A tool of a Connector with no "reads" or "changes" mark is refused.
//                    A person's key of a builder, or the key of an AI actor with a live
//                    grant (the proposer is then its builder); never a machine.
//   register-remove  { entry, why }   the owner or an admin takes an entry out; its proposer
//                    takes back one that still waits. Refused with the list of its users
//                    while something uses it.
//   register-pick    { entry, on, why }   a Director gives or takes away an entry for the AI
//                    actors under them: only an entry that is in the register, so it can
//                    only narrow.
//   (the review itself is approval-decide on the approval kind "register-entry":
//   door/approvals.mjs; its checks are in truth/register.mjs)
// Acts (log "deny"):
//   deny-block       { entry, why }   any admin, any reviewer of the register or the owner
//                    blocks one exact version at once, alone, with a reason
//   deny-lift        { block, why }   two different people in one request: an admin or the
//                    owner, and a second admin, the owner or a reviewer. Never one alone.
// The key of an AI actor or of a machine sends none of these but register-propose.
//
// Asks:
//   register.list      { kind?, state? }      the entries the asker may read
//   register.show      { entry } | { kind?, name, version }   one entry in full
//   register.file      { entry, path }        the text of one file of an entry (a review
//                                             reads the code and the descriptions)
//   register.waiting                          the entries that wait for a reviewer
//   register.reviewers                        the pool, its number, the givings and takings
//   register.denied                           every block and every lift, as the list grew
//   register.picks     { person? }            what a Director picked
//   register.usable    { entry, actor?, hash? }   the answer of usable (truth/register.mjs)
// (register.users, "who uses this?", needs the graph: graph/register-nodes.mjs.)
//
// THE READ RULE "register" (order 55): a point { kind: 'register', id } is read by the
// owner, the admins and the auditor (role) and by every builder who is switched on
// (registered). The key of an AI actor reads it as its builder does, inside its grant.
//
// NOTICES (the source "register"), each a "to know" notice that names the entry only:
//   entry-blocked    for the two reviewers who signed the entry, and for each builder whose
//                    AI actor used it or a Plugin that holds it (the tool log)
//   entry-unblocked  for the same people, and for the person who set the block
//   entry-newer      a newer version entered the register: for the builders whose AI actors
//                    may use the old one, and for the proposers of the Plugins that bundle it
// The owner and the auditor get an alert at each block and each lift, at each giving and
// taking of the role; the owner and the admins when the pool is below the number wanted.

import { fail } from '../base/errors.mjs';
import { idToBytes, isId } from '../base/hash.mjs';
import { actorOf, actorsOf } from '../truth/actors.mjs';
import { boardPoint } from '../truth/board.mjs';
import { DAY_MS, addWorkingDays, idOut } from '../truth/ledger.mjs';
import { TO_KNOW_DAYS, noticeId, registerNoticeSource } from '../truth/notices.mjs';
import { actorStanding } from '../truth/offers.mjs';
import { isPerson, wordOf } from '../truth/people.mjs';
import {
  DEFINITION_FILE,
  ENTRY_KINDS,
  ENTRY_NAME,
  ENTRY_VERSION,
  MAX_DEFINITION_BYTES,
  MAX_WROTE,
  adminsMayGive,
  blockById,
  blockOf,
  blocksOfEntry,
  blocksOfOthers,
  definitionOf,
  denyLines,
  directorOf,
  entriesOf,
  entryNamed,
  entryOf,
  manifestOf,
  olderOf,
  pickedBy,
  poolOf,
  poolState,
  readManifest,
  registerSetting,
  reviewerEvents,
  signersOf,
  toldAbout,
  usable,
  usersOf,
} from '../truth/register.mjs';
import { REVIEWER_ROLE, cleanBody } from '../truth/registry.mjs';
import { pathIn } from '../truth/rights.mjs';
import { grantToActWith } from '../truth/sessions.mjs';
import { usedBy } from '../truth/tool-log.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { keyEvent, plainWords, takeRoutePass } from './door.mjs';
import { eventFrom } from './emergency.mjs';
import { addRule } from './reading.mjs';

// A key event of the reviewer role is written only by the two acts of this file, each in
// one step with its record (door/door.mjs, takeRoutePass): sent by itself it is refused.
const ROUTE_PASS = takeRoutePass('register');

const MIN_REASON = 3;
const TO_TOP = Object.freeze(['owner', 'auditor']);
const none = (v) => v === undefined || v === null;

const isOwnerKey = (ctx, k = ctx.who) => k.id === ctx.register.owner;
const isAdminKey = (k) => k.kind === 'person' && k.roles.includes('admin');
const isReviewerKey = (k) => k.kind === 'person' && k.roles.includes(REVIEWER_ROLE);
const onTop = (ctx) => isOwnerKey(ctx) || isAdminKey(ctx.who) || (ctx.who.kind === 'person' && ctx.who.roles.includes('auditor'));

function reasonOf(ctx, bytes, what, need) {
  if (none(bytes)) {
    if (need) fail('NEEDS_REASON', `${what} is needed`);
    return null;
  }
  const id = ctx.contentId(bytes, what);
  if (need && [...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

const label = (e) => `the ${e.kind} "${e.name}" ${e.version}`;

// Every signer of a request is a person's own key (never an AI actor, never a machine).
function personsOnly(ctx, what) {
  const keys = ctx.signers.map((id) => ctx.register.live(id));
  if (keys.some((k) => k.kind !== 'person')) fail('NOT_ALLOWED', `${what} is signed by persons with their own keys; the key of an AI actor or of a machine never signs it`);
  return keys;
}

// ── The read rule ────────────────────────────────────────────────────────────

addRule(
  'register',
  (ctx, point) => {
    if (point.kind !== 'register') return null;
    if (ctx.who.kind !== 'person') return null;
    if (isOwnerKey(ctx) || isAdminKey(ctx.who) || ctx.who.roles.includes('auditor')) return { via: 'role' };
    return ctx.builder && !ctx.builder.off ? { via: 'registered' } : null;
  },
  55,
);

const pointOf = (id) => ({ kind: 'register', id });

// ── The reviewer role ─────────────────────────────────────

// The body of the key event that gives or takes the role (the command signs the same bytes).
export function reviewerBody(register, keyId, give) {
  const k = register.get(keyId);
  if (!k || k.revoked) fail('UNKNOWN', `there is no live key ${keyId} in this store`);
  if (k.kind !== 'person') fail('NOT_ALLOWED', 'the key of an AI actor or of a machine can never hold the reviewer role');
  const has = k.roles.includes(REVIEWER_ROLE);
  if (give && has) fail('EXISTS', `the key ${keyId} holds the reviewer role already`);
  if (!give && !has) fail('USAGE', `the key ${keyId} does not hold the reviewer role`);
  const old = k.roles.filter((r) => r !== 'owner' && r !== REVIEWER_ROLE);
  return cleanBody('set', { id: keyId, roles: give ? [...old, REVIEWER_ROLE] : old, rights: [...k.rights], route: give ? 'reviewer-give' : 'reviewer-take' });
}

// The alert for the owner and the admins when the pool will stand below the number wanted.
function lowAlert(ctx, have) {
  const want = registerSetting(ctx.store, 'register.reviewers_min');
  return have < want ? [{ kind: 'reviewers-low', to: ['owner', 'admins'], have, want }] : [];
}

function poolAfter(ctx, person, give) {
  const pool = new Set(poolOf(ctx.store));
  if (give) pool.add(person);
  else {
    // The person stays in the pool while another live key of theirs holds the role.
    const others = ctx.register.list().some((k) => !k.revoked && k.kind === 'person' && k.person === person && k.roles.includes(REVIEWER_ROLE) && k.id !== idOut(ctx.payload.key, 'key', 'the key'));
    if (!others) pool.delete(person);
  }
  return pool.size;
}

defineAct('reviewer-give', {
  log: 'register',
  fields: ['key', 'why', 'event'],
  by: 'person',
  admin: 'reviewer-give',
  run(ctx) {
    const keys = personsOnly(ctx, 'the giving of the reviewer role');
    const key = idOut(ctx.payload.key, 'key', 'the key');
    const ownerAlone = keys.length === 1 && isOwnerKey(ctx, keys[0]);
    if (!ownerAlone) {
      const admins = new Set(keys.filter(isAdminKey).map((k) => k.person));
      if (admins.size < 2 || !keys.every(isAdminKey)) fail('NOT_ALLOWED', 'the reviewer role is given by the owner, with the owner key alone');
      if (!adminsMayGive(ctx.store)) fail('NOT_ALLOWED', 'two admins give the reviewer role only where the rule book allows it (the setting register.admins_give); in this store the owner gives it');
    }
    const body = reviewerBody(ctx.register, key, true);
    const target = ctx.register.get(key);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason', false);
    const ev = eventFrom(ctx, 'set', body);
    const have = poolAfter(ctx, target.person, true);
    return {
      result: { key, person: target.person, role: REVIEWER_ROLE, given: true, pool: have, want: registerSetting(ctx.store, 'register.reviewers_min'), why },
      about: { key, person: target.person, pool: have },
      alerts: [{ kind: 'reviewer-give', to: [...TO_TOP], key, by: ctx.who.person }, ...lowAlert(ctx, have)],
      commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, ROUTE_PASS),
    };
  },
});

defineAct('reviewer-take', {
  log: 'register',
  fields: ['key', 'why', 'event'],
  by: 'person',
  admin: 'reviewer-take',
  run(ctx) {
    const keys = personsOnly(ctx, 'the taking of the reviewer role');
    if (keys.length !== 1 || (!isOwnerKey(ctx) && !isAdminKey(ctx.who))) fail('NOT_ALLOWED', 'the reviewer role is taken away by one admin or the owner, alone');
    const key = idOut(ctx.payload.key, 'key', 'the key');
    const body = reviewerBody(ctx.register, key, false);
    const target = ctx.register.get(key);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason', true);
    const ev = eventFrom(ctx, 'set', body);
    const have = poolAfter(ctx, target.person, false);
    return {
      result: { key, person: target.person, role: REVIEWER_ROLE, given: false, pool: have, want: registerSetting(ctx.store, 'register.reviewers_min'), why },
      about: { key, person: target.person, pool: have },
      alerts: [{ kind: 'reviewer-take', to: [...TO_TOP], key, by: ctx.who.person }, ...lowAlert(ctx, have)],
      commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, ROUTE_PASS),
    };
  },
});

// ── register-propose ─────────────────────────────────────────────────────────

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

defineAct('register-propose', {
  log: 'register',
  fields: ['kind', 'name', 'version', 'content', 'tools', 'members', 'wrote', 'fix', 'why'],
  by: 'any',
  run(ctx) {
    const p = ctx.payload;
    // Who proposes: a builder with their own key, or their AI actor with a live grant.
    if (ctx.who.kind === 'machine') fail('NOT_ALLOWED', 'an entry of the register is proposed by a builder, or by the AI actor of a builder; never by the key of a machine');
    if (!ctx.builder || ctx.builder.off) fail('NOT_ALLOWED', ctx.builder ? 'this builder is switched off' : `the key "${ctx.who.name}" is tied to no builder`);
    if (ctx.who.kind === 'actor') {
      const s = actorStanding(ctx.store, ctx.who.id, ctx.now);
      if (!s.ok) fail('NOT_ALLOWED', s.why);
      // The live grant, and not one that a session used up (truth/sessions.mjs).
      const g = grantToActWith(ctx.store, ctx.who.id, ctx.now);
      if (!g.grant) fail('NOT_ALLOWED', `it proposes nothing for the register: ${g.why}`);
    }
    if (!ENTRY_KINDS.includes(p.kind)) fail('USAGE', `an entry of the register is one of: ${ENTRY_KINDS.join(', ')}`);
    if (typeof p.name !== 'string' || !ENTRY_NAME.test(p.name)) fail('USAGE', 'the name of an entry is a short word: small letters, digits and dashes, at most 40');
    if (typeof p.version !== 'string' || !ENTRY_VERSION.test(p.version)) fail('USAGE', 'an entry is pinned to one exact version, such as 1.0.0');
    if (entryNamed(ctx.store, p.kind, p.name, p.version)) fail('EXISTS', `${label(p)} was proposed already; a changed entry is a new version with its own review`);
    // The manifest: the one content the entry is pinned to.
    const hash = ctx.contentId(p.content, 'the manifest of the entry');
    const m = readManifest(ctx.store.content.get(hash));
    if (!m) fail('USAGE', 'the content named is not the manifest of an entry in its one strict form (orchard register add makes it)');
    if (m.kind !== p.kind || m.name !== p.name || m.version !== p.version) fail('USAGE', 'the manifest names another kind, name or version than the proposal');
    const paths = new Set();
    for (const f of m.files) {
      if (pathIn(f.path, 'a path of the entry') !== f.path) fail('BAD_PATH', `"${f.path.slice(0, 80)}" is not a path in its plain form`);
      if (paths.has(f.path)) fail('USAGE', `the path "${f.path}" stands twice in the manifest`);
      paths.add(f.path);
      plainWords(f.path, 'a path of the entry', ctx.store);
      // In the store, looked at for secrets and hidden text, not hidden.
      ctx.contentId(idToBytes(f.id, 'content'), `the file ${f.path} of the entry`);
    }
    // The definition file says the same as the manifest.
    const file = DEFINITION_FILE[p.kind];
    const main = m.files.find((f) => f.path === file);
    if (!main) fail('USAGE', `a ${p.kind} holds the file ${file} at its top`);
    const size = ctx.store.content.sizeOf(main.id);
    if (size === null || size > MAX_DEFINITION_BYTES) fail('TOO_BIG', `${file} is at most ${MAX_DEFINITION_BYTES} bytes`);
    const def = definitionOf(p.kind, Buffer.from(ctx.store.content.get(main.id)).toString('utf8'));
    if (def.name !== p.name || def.version !== p.version) fail('USAGE', `${file} names "${def.name}" ${def.version}; the proposal names "${p.name}" ${p.version}`);
    // Tools: each marked "reads" or "changes".
    const tools = [...def.tools].sort((a, b) => (a.name < b.name ? -1 : 1));
    if (p.kind === 'connector') {
      if (!tools.length) fail('USAGE', `${file} lists the tools of the Connector under the key "tools", each as "tool: reads" or "tool: changes"`);
      const bare = tools.find((t) => !t.mark);
      if (bare) fail('USAGE', `the tool "${bare.name}" of this Connector has no "reads" or "changes" mark; a tool with no mark is refused`);
    }
    const toolText = (list) => list.map((t) => `${t.name}=${t.mark}`).sort();
    if (!sameList(toolText(tools), toolText(m.tools))) fail('USAGE', `the tools of the manifest are not the tools ${file} lists`);
    const sentTools = (Array.isArray(p.tools) ? p.tools : []).map((t) => (Array.isArray(t) && t.length === 2 ? `${t[0]}=${t[1]}` : '?')).sort();
    if (!sameList(sentTools, toolText(tools))) fail('USAGE', `the tools of the proposal are not the tools ${file} lists`);
    // Members: each an entry of the register, by its exact version (by pointing).
    const members = [];
    for (const x of def.members) {
      const e = entryNamed(ctx.store, x.kind, x.name, x.version);
      if (!e) fail('UNKNOWN', `${label(x)} is not in the register and was not proposed; propose it first, a Plugin points to its members`);
      members.push(e.id);
    }
    members.sort();
    if (p.kind === 'plugin' && !members.length) fail('USAGE', `${file} lists the members of the Plugin under the keys "skills" and "connectors", each as name@version`);
    if (!sameList(members, [...m.members].sort())) fail('USAGE', `the members of the manifest are not the members ${file} lists`);
    const sentMembers = (Array.isArray(p.members) ? p.members : []).map((b) => idOut(b, 'record', 'a member')).sort();
    if (!sameList(sentMembers, members)) fail('USAGE', `the members of the proposal are not the members ${file} lists`);
    // Who wrote it: they never sign it as reviewers.
    const wrote = none(p.wrote) ? [] : p.wrote;
    if (!Array.isArray(wrote) || wrote.length > MAX_WROTE || wrote.some((w) => !isPerson(w)) || new Set(wrote).size !== wrote.length) fail('USAGE', `the builders who wrote the entry are named by their person words, each once, at most ${MAX_WROTE}`);
    const known = ctx.register.personsWith(() => true);
    for (const w of wrote) if (!known.has(w)) fail('UNKNOWN', `there is no person "${w}" with a live key in this store`);
    if (!none(p.fix) && typeof p.fix !== 'boolean') fail('USAGE', 'a security fix is marked with true');
    const why = reasonOf(ctx, p.why, 'the reason', false);
    const pool = poolState(ctx.store);
    const shownBlocks = blocksOfOthers(ctx.store, { id: ctx.id, kind: p.kind, name: p.name });
    return {
      result: {
        entry: ctx.id,
        kind: p.kind,
        name: p.name,
        version: p.version,
        hash,
        state: 'waiting',
        proposer: ctx.who.person,
        files: m.files.length,
        tools: tools.map((t) => ({ name: t.name, mark: t.mark })),
        members,
        pool: pool.have,
        stopped: pool.stopped,
        blockedVersions: shownBlocks.filter((b) => !b.lift).map((b) => b.version),
        why,
      },
    };
  },
});

// ── register-remove ───────────────────────────────────────────────────

defineAct('register-remove', {
  log: 'register',
  fields: ['entry', 'why'],
  by: 'person',
  admin: 'register-remove',
  run(ctx) {
    const id = idOut(ctx.payload.entry, 'record', 'the entry');
    const e = entryOf(ctx.store, id);
    if (!e) fail('UNKNOWN', `there is no entry ${id} in the register`);
    if (e.state === 'removed') fail('STALE', 'this entry was taken out already');
    const own = e.proposer === ctx.who.person && e.state !== 'in';
    if (!isOwnerKey(ctx) && !isAdminKey(ctx.who) && !own) fail('NOT_ALLOWED', 'an entry is taken out of the register by the owner or an admin; its proposer takes back one that is not in the register yet');
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    // Who uses this? A thing in use is never removed.
    const u = usersOf(ctx.store, id);
    const direct = u.actors.filter((a) => a.via === id);
    if (u.plugins.length || direct.length || u.pickers.length) {
      const parts = [];
      if (u.plugins.length) parts.push(`the Plugins ${u.plugins.map((p) => `"${p.name}" ${p.version} (${p.id})`).join(', ')}`);
      if (u.pickers.length) parts.push(`the pick of ${u.pickers.join(', ')}`);
      if (direct.length) parts.push(`the AI actors ${direct.map((a) => `${a.name} of ${a.person}`).join(', ')}`);
      fail('NOT_ALLOWED', `${label(e)} is used and is not removed: ${parts.join('; ')}. Take it out of them first (orchard uses ${id})`, {
        users: { plugins: u.plugins.map((p) => p.id), pickers: u.pickers, actors: direct.map((a) => ({ actor: a.actor, person: a.person })) },
      });
    }
    const why = reasonOf(ctx, ctx.payload.why, 'the reason', true);
    return {
      result: { entry: id, kind: e.kind, name: e.name, version: e.version, was: e.state, why },
      about: { entry: id, name: e.name, version: e.version },
      alerts: [{ kind: 'register-remove', to: [...TO_TOP], entry: id, by: ctx.who.person }],
    };
  },
});

// ── register-pick ───────────────────────────────────────────────

// The AI actors under a Director: those whose builder's Director they are.
function actorsUnder(store, director) {
  return actorsOf(store).filter((a) => !a.off && !a.revoked && a.person && directorOf(store, a.person) === director);
}

defineAct('register-pick', {
  log: 'register',
  fields: ['entry', 'on', 'why'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const me = ctx.who.person;
    if (wordOf(ctx.store, me) !== 'director') fail('NOT_ALLOWED', 'the pick from the register is made by the Director of a part of the tree: the builder who reports to the top (or the top itself), for the AI actors under them');
    const id = idOut(p.entry, 'record', 'the entry');
    const e = entryOf(ctx.store, id);
    if (!e) fail('UNKNOWN', `there is no entry ${id} in the register; a Director picks only from the register`);
    if (typeof p.on !== 'boolean') fail('USAGE', 'a pick gives an entry (true) or takes it away (false)');
    const has = pickedBy(ctx.store, me).includes(id);
    if (p.on) {
      if (e.state !== 'in') fail('NOT_ALLOWED', `${label(e)} is not in the register (${e.state}); a Director cannot add what is not in the register`);
      if (blockOf(ctx.store, id)) fail('NOT_ALLOWED', `${label(e)} is on the deny list; it is not picked while the block stands`);
      if (has) fail('STALE', 'you picked this entry already');
    } else if (!has) fail('STALE', 'this entry is not among your picks');
    const why = reasonOf(ctx, p.why, 'the reason', false);
    return { result: { entry: id, kind: e.kind, name: e.name, version: e.version, on: p.on, director: me, actors: actorsUnder(ctx.store, me).length, why } };
  },
});

// ── The deny list ──────────────────────────────────────────────────────

// Who is told about a block or a lift beside the owner and the auditor: the two reviewers
// who signed the entry and the person who set the block (the builders who used it get
// their notice from the tool log).
const toldOfBlock = (e, blocker) => [...new Set([...e.signs.map((g) => g.person), blocker].filter(Boolean))].sort();

// The Plugins that stop with a blocked entry.
const pluginsHolding = (store, id) => entriesOf(store).filter((x) => x.kind === 'plugin' && x.state === 'in' && x.members.includes(id));

defineAct('deny-block', {
  log: 'deny',
  fields: ['entry', 'why'],
  by: 'person',
  admin: 'register-block',
  run(ctx) {
    const keys = personsOnly(ctx, 'a block');
    if (!keys.some((k) => isOwnerKey(ctx, k) || isAdminKey(k) || isReviewerKey(k))) fail('NOT_ALLOWED', 'an entry is blocked by an admin, a reviewer of the register or the owner; a Director narrows with their pick instead (orchard register take)');
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    const id = idOut(ctx.payload.entry, 'record', 'the entry');
    const e = entryOf(ctx.store, id);
    if (!e) fail('UNKNOWN', `there is no entry ${id} in the register; a block names one exact version of an entry`);
    if (blockOf(ctx.store, id)) fail('STALE', 'this exact version is blocked already');
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the block', true);
    return {
      result: { block: ctx.id, entry: id, kind: e.kind, name: e.name, version: e.version, plugins: pluginsHolding(ctx.store, id).map((x) => x.id), told: toldOfBlock(e, ctx.who.person), why },
      about: { block: ctx.id, entry: id, name: e.name, version: e.version },
      alerts: [{ kind: 'register-block', to: [...TO_TOP], entry: id, by: ctx.who.person }],
    };
  },
});

defineAct('deny-lift', {
  log: 'deny',
  fields: ['block', 'why'],
  by: 'person',
  admin: 'register-lift',
  run(ctx) {
    const keys = personsOnly(ctx, 'the lift of a block');
    const id = idOut(ctx.payload.block, 'record', 'the block');
    const b = blockById(ctx.store, id);
    if (!b) fail('UNKNOWN', `there is no block ${id} on the deny list`);
    if (b.lift) fail('STALE', 'this block was lifted already');
    // Two different people: an admin or the owner, and a second admin, the owner or a reviewer.
    const strong = new Set();
    const any = new Set();
    for (const k of keys) {
      const top = isOwnerKey(ctx, k) || isAdminKey(k);
      if (!top && !isReviewerKey(k)) fail('NOT_ALLOWED', `the key "${k.name}" is neither of an admin, of the owner nor of a reviewer of the register: it lifts no block`);
      if (top) strong.add(k.person);
      any.add(k.person);
    }
    if (any.size < 2) fail('NOT_ALLOWED', 'one person alone can never lift a block, also not the owner: two different people sign the lift (add the second key with --also)');
    if (!strong.size) fail('NOT_ALLOWED', 'one of the two who lift a block is an admin or the owner');
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the lift', true);
    const e = entryOf(ctx.store, b.entry);
    const by = [...any].sort();
    return {
      result: { lift: ctx.id, block: id, entry: b.entry, kind: e ? e.kind : null, name: e ? e.name : null, version: e ? e.version : null, by, told: e ? toldOfBlock(e, b.by) : [], why },
      about: { block: id, entry: b.entry },
      alerts: [{ kind: 'register-lift', to: [...TO_TOP], entry: b.entry, block: id }],
    };
  },
});

// ── Notices ────────────────────────────────────────────────────────────

registerNoticeSource('register', (store, person, now) => {
  const out = [];
  const fresh = (t) => Number.isSafeInteger(t) && now < t + TO_KNOW_DAYS * DAY_MS;
  const used = usedBy(store, person);
  for (const line of denyLines(store)) {
    const b = line.block;
    if (line.what !== 'block' || !(fresh(b.at) || (b.lift && fresh(b.lift.at)))) continue;
    const e = entryOf(store, b.entry);
    if (!e) continue;
    const signed = e.signs.some((g) => g.person === person);
    const usedIt = used.has(e.id) || [...used.keys()].some((id) => {
      const x = entryOf(store, id);
      return Boolean(x && x.kind === 'plugin' && x.members.includes(e.id));
    });
    if ((signed || usedIt) && b.by !== person) out.push({ id: noticeId('entry-blocked', b.id), kind: 'to-know', what: 'entry-blocked', name: e.id, date: b.at, ask: b.by ? [b.by] : [], point: boardPoint(person, e.id) });
    if (b.lift && (signed || usedIt || b.by === person) && !b.lift.by.includes(person)) out.push({ id: noticeId('entry-unblocked', b.lift.id), kind: 'to-know', what: 'entry-unblocked', name: e.id, date: b.lift.at, ask: b.lift.by, point: boardPoint(person, e.id) });
  }
  for (const e of entriesOf(store)) {
    if (e.state !== 'in' || !fresh(e.since) || e.proposer === person) continue;
    if (!olderOf(store, e).length || !toldAbout(store, e).includes(person)) continue;
    out.push({ id: noticeId('entry-newer', e.id), kind: 'to-know', what: 'entry-newer', name: e.id, date: e.since, ask: e.proposer ? [e.proposer] : [], point: boardPoint(person, e.id) });
  }
  return out;
});

// ── Asks ─────────────────────────────────────────────────────────────────────

function rowOf(store, e) {
  return { id: e.id, kind: e.kind, name: e.name, version: e.version, hash: e.hash, state: e.state, signed: e.signs.length, proposer: e.proposer, at: e.at, since: e.since, fix: e.fix, members: e.members.length, tools: e.tools.length, blocked: Boolean(blockOf(store, e.id)) };
}

// The entries the asker may read, through the one read check.
function readable(ctx, list) {
  const kept = new Set(ctx.filter(list.map((e) => pointOf(e.id))).map((p) => p.id));
  return list.filter((e) => kept.has(e.id));
}

// The entry an ask names: by its id, or by kind, name and version.
function entryIn(ctx, args) {
  let e = null;
  if (isId(args.entry, 'record')) e = entryOf(ctx.store, args.entry);
  else if (typeof args.name === 'string' && typeof args.version === 'string') {
    e = entryNamed(ctx.store, ENTRY_KINDS.includes(args.kind) ? args.kind : null, args.name, args.version);
    // A removed or refused one is still shown when nothing else has that name and version.
    if (!e) e = entriesOf(ctx.store).filter((x) => x.name === args.name && x.version === args.version && (!ENTRY_KINDS.includes(args.kind) || x.kind === args.kind)).at(-1) || null;
  } else fail('USAGE', 'name an entry by its id (r_…), or by its name and its exact version');
  if (!e) fail('UNKNOWN', 'there is no such entry in the register (orchard register list)');
  ctx.read(pointOf(e.id));
  return e;
}

const blockRow = (b) => ({ id: b.id, entry: b.entry, by: b.by, at: b.at, why: b.why, version: b.version ?? null, lift: b.lift ? { id: b.lift.id, by: b.lift.by, at: b.lift.at, why: b.lift.why } : null });

defineAsk('register.list', {
  by: 'person',
  run(ctx, args) {
    const kind = ENTRY_KINDS.includes(args.kind) ? args.kind : null;
    const state = typeof args.state === 'string' ? args.state : null;
    const list = entriesOf(ctx.store).filter((e) => (!kind || e.kind === kind) && (!state || e.state === state));
    return { entries: readable(ctx, list).map((e) => rowOf(ctx.store, e)) };
  },
});

defineAsk('register.show', {
  by: 'person',
  run(ctx, args) {
    const e = entryIn(ctx, args);
    const m = manifestOf(ctx.store, e.hash);
    const members = readable(ctx, e.members.map((id) => entryOf(ctx.store, id)).filter(Boolean)).map((x) => rowOf(ctx.store, x));
    const check = usable(ctx.store, null, e.id, ctx.now);
    const days = registerSetting(ctx.store, e.fix ? 'register.fix_days' : 'register.review_days');
    const due = addWorkingDays(e.at, days);
    return {
      ...rowOf(ctx.store, e),
      actor: e.actor,
      wrote: e.wrote,
      why: e.why,
      toolList: e.tools,
      memberList: members,
      files: m ? m.files.map((f) => ({ path: f.path, id: f.id, size: ctx.store.content.sizeOf(f.id) })) : null,
      signs: e.signs.map((g) => ({ person: g.person, at: g.at, why: g.why, record: g.record })),
      refused: e.refused ? { person: e.refused.person, at: e.refused.at, why: e.refused.why } : null,
      removed: e.removed ? { person: e.removed.person, at: e.removed.at, why: e.removed.why } : null,
      maySign: e.state === 'waiting' ? signersOf(ctx.store, e) : [],
      due,
      late: e.state === 'waiting' && ctx.now > due,
      blocks: blocksOfEntry(ctx.store, e.id).map(blockRow),
      // Shown to the reviewers of a new version: the blocks on other versions.
      otherBlocks: blocksOfOthers(ctx.store, e).map(blockRow),
      older: olderOf(ctx.store, e).map((x) => x.id),
      told: toldAbout(ctx.store, e),
      usable: check.ok ? { ok: true } : { ok: false, why: check.why, says: check.says, stopped: check.stopped, ask: check.ask },
    };
  },
});

defineAsk('register.file', {
  by: 'person',
  run(ctx, args) {
    const e = entryIn(ctx, args);
    const m = manifestOf(ctx.store, e.hash);
    if (!m) fail('NOT_LOCAL', 'the content of this entry is not in the store any more, or no longer matches its hash');
    const f = m.files.find((x) => x.path === args.path);
    if (!f) fail('UNKNOWN', `this entry holds no file "${String(args.path).slice(0, 80)}"; "orchard register show" lists its files`);
    const size = ctx.store.content.sizeOf(f.id);
    if (size === null) fail('NOT_LOCAL', 'this file is not in the store any more');
    if (size > MAX_DEFINITION_BYTES) return { entry: e.id, path: f.path, id: f.id, size, text: null };
    const bytes = Buffer.from(ctx.store.content.get(f.id));
    const text = bytes.includes(0) ? null : bytes.toString('utf8');
    return { entry: e.id, path: f.path, id: f.id, size, text };
  },
});

defineAsk('register.waiting', {
  by: 'person',
  run(ctx) {
    const list = readable(ctx, entriesOf(ctx.store).filter((e) => e.state === 'waiting'));
    const pool = poolState(ctx.store);
    return {
      pool,
      entries: list.map((e) => {
        const due = addWorkingDays(e.at, registerSetting(ctx.store, e.fix ? 'register.fix_days' : 'register.review_days'));
        const may = signersOf(ctx.store, e);
        return { ...rowOf(ctx.store, e), due, late: ctx.now > due, mine: may.includes(ctx.person) && isReviewerKey(ctx.who), maySign: may.length, otherBlocks: blocksOfOthers(ctx.store, e).filter((b) => !b.lift).map(blockRow) };
      }),
    };
  },
});

defineAsk('register.reviewers', {
  by: 'person',
  run(ctx) {
    ctx.read(pointOf('reviewers'));
    const pool = poolState(ctx.store);
    const keys = ctx.register.list().filter((k) => !k.revoked && k.kind === 'person' && k.roles.includes(REVIEWER_ROLE));
    return {
      ...pool,
      adminsGive: adminsMayGive(ctx.store),
      reviewDays: registerSetting(ctx.store, 'register.review_days'),
      fixDays: registerSetting(ctx.store, 'register.fix_days'),
      reviewers: poolOf(ctx.store).map((person) => ({ person, keys: keys.filter((k) => k.person === person).map((k) => k.id) })),
      events: reviewerEvents(ctx.store).slice(-50),
    };
  },
});

defineAsk('register.denied', {
  by: 'person',
  run(ctx) {
    ctx.read(pointOf('deny'));
    return {
      lines: denyLines(ctx.store).map((l) => {
        const e = entryOf(ctx.store, l.block.entry);
        return { what: l.what, id: l.id, at: l.at, block: l.block.id, entry: l.block.entry, kind: e ? e.kind : null, name: e ? e.name : null, version: e ? e.version : null, by: l.what === 'block' ? [l.block.by] : l.block.lift.by, why: l.what === 'block' ? l.block.why : l.block.lift.why, standing: !l.block.lift };
      }),
    };
  },
});

defineAsk('register.picks', {
  by: 'person',
  run(ctx, args) {
    const person = none(args.person) ? ctx.person : args.person;
    if (!isPerson(person)) fail('USAGE', 'a builder is named by their person word');
    if (person !== ctx.person && !onTop(ctx)) fail('NOT_ALLOWED', 'you see the pick that holds for you; the owner, an admin and the auditor see every pick');
    const director = directorOf(ctx.store, person);
    const picked = director ? pickedBy(ctx.store, director).map((id) => entryOf(ctx.store, id)).filter(Boolean) : [];
    return {
      person,
      director,
      isDirector: director === person,
      entries: readable(ctx, picked).map((e) => rowOf(ctx.store, e)),
      actors: director === person ? actorsUnder(ctx.store, person).length : null,
    };
  },
});

defineAsk('register.usable', {
  by: 'any',
  run(ctx, args) {
    // The key of an AI actor asks for itself; a person for an actor of their own (the
    // owner, an admin and the auditor for any), or for the entry alone.
    let actor = null;
    if (ctx.who.kind === 'actor') actor = ctx.who.id;
    else if (!none(args.actor)) {
      if (!isId(args.actor, 'key')) fail('BAD_ID', 'an AI actor is named by its key id (y_…)');
      const a = actorOf(ctx.store, args.actor);
      if (!a) fail('UNKNOWN', `there is no AI actor ${args.actor} in the actor register`);
      if (a.person !== ctx.person && !onTop(ctx)) fail('NOT_ALLOWED', 'you ask for your own AI actors; the owner, an admin and the auditor for any');
      actor = a.id;
    }
    const want = isId(args.entry, 'record') ? { id: args.entry } : { kind: args.kind, name: args.name, version: args.version };
    if (isId(args.hash, 'content')) want.hash = args.hash;
    const out = usable(ctx.store, actor, want, ctx.now);
    if (out.entry) ctx.read(pointOf(out.ok ? out.entry.id : out.entry));
    return { ...out, actor };
  },
});
