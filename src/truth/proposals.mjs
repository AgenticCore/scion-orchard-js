// Proposals and votes. This file only reads and judges. The door writes.
//
// A proposal is a change that was offered at the door. What it offers is the packet
// ("packet", format 1): everything of the change except what the landing adds (the time,
// the approvals). The id of a packet is its hash; voters sign for exactly one packet.
//
//   packet = encode([1, store id, line, base change or null, author key, reason content,
//                    file entries (as in a change record), extra, flags])
//
// The life of a proposal is the rows with its id in the log "proposals" ("proposal-event",
// format 1), oldest first:   encode([1, kind, time, who or null, data])
//   open      { packet }                 the proposal is there, with its first packet
//   revise    { packet }                 the proposer changed it: a new packet; votes start again
//   vote      { packet, version, round, verdict, note, request, sig }   one signed vote for one version
//             (request and sig are the voter's signed request as it came in, so the vote
//             can be checked again later from the log alone)
//   round     { round, deadline }        a new round of voting began
//   land      { change }                 it landed as this change
//   reject    { why }                    it was rejected
//   withdraw  { }                        the proposer took it back
//   conflict  { head, conflicts }        it could not be put together with newer work of the
//                                        line; both sides are named, file by file (door/rebase.mjs)
// (The review list of reviews.mjs keeps its rows in the same event encoding: need, done.)
//
// Votes are counted by person, not by key:
//   - a builder and all their AI actors are one voter;
//   - the proposer never counts, and when an AI actor proposed, its builder does not count;
//   - when a machine proposed that was registered without a signature of its own person,
//     who registered it does not count either;
//   - an AI actor's vote is kept as advice and never counts;
//   - a vote for an earlier packet or an earlier round is gone.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes } from '../base/hash.mjs';
import { byBytes, splitPath } from '../base/paths.mjs';
import { MODES } from './change.mjs';
import { checkRefName } from './refs.mjs';

export const PACKET_FORMAT = 1;
export const PROPOSAL_EVENT_FORMAT = 1;
const MODE_NAMES = ['file', 'exec', 'link', 'gitlink'];
// The extra keys of a change record that a proposer may set (see change.mjs). The others
// (p, a, s, o) are set by the door when the change lands.
//   m  the other parents of an imported merge: a list of change ids. (It becomes parents of
//      the change, not an extra of the change record.)
const PACKET_EXTRA = ['t', 'r', 'l', 'c', 'g', 'k', 'm'];

// p: { storeId, ref, base, author, reason, entries: [{ path, mode?, hash? }], extra?, flags? }
export function encodePacket(p) {
  checkRefName(p.ref);
  const rows = [];
  let last = null;
  for (const e of [...p.entries].sort((a, b) => byBytes(a.path, b.path))) {
    splitPath(e.path);
    if (e.path === last) fail('BAD_PATH', `the path "${e.path}" is in the change twice`);
    last = e.path;
    if (!e.hash) rows.push([e.path]);
    else {
      const mode = MODES[e.mode || 'file'];
      if (mode === undefined) fail('USAGE', `unknown file mode: ${e.mode}`);
      rows.push(mode ? [e.path, idToBytes(e.hash, 'content'), mode] : [e.path, idToBytes(e.hash, 'content')]);
    }
  }
  const extra = {};
  for (const [k, v] of Object.entries(p.extra || {})) {
    if (v === undefined) continue;
    if (!PACKET_EXTRA.includes(k)) fail('USAGE', `a proposal cannot set "${k}"`);
    if (k === 'm') {
      if (!Array.isArray(v) || v.length < 1 || v.length > 15 || new Set(v).size !== v.length) fail('USAGE', 'the other parents of a merge are 1 to 15 different changes');
      extra[k] = v.map((id) => idToBytes(id, 'change'));
    } else extra[k] = k === 'g' ? idToBytes(v, 'content') : v;
  }
  const flags = {};
  if (p.flags?.scheduled) flags.scheduled = true;
  const bytes = encode([PACKET_FORMAT, idToBytes(p.storeId, 'record'), p.ref, p.base ? idToBytes(p.base, 'change') : null, idToBytes(p.author, 'key'), idToBytes(p.reason, 'content'), rows, extra, flags]);
  return { id: idOf('proposal', bytes), bytes };
}

export function decodePacket(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 9) fail('BAD_ENCODING', 'a proposal packet is not readable');
  if (v[0] !== PACKET_FORMAT) fail('BAD_FORMAT', `a proposal packet has format ${v[0]}`);
  const entries = v[6].map((row) => (row.length === 1 ? { path: row[0] } : { path: row[0], mode: MODE_NAMES[row[2] || 0], hash: idFromBytes(row[1], 'content') }));
  const extra = { ...v[7] };
  if (extra.g) extra.g = idFromBytes(extra.g, 'content');
  if (extra.m) extra.m = extra.m.map((b) => idFromBytes(b, 'change'));
  const packet = { id: idOf('proposal', bytes), storeId: idFromBytes(v[1], 'record'), ref: v[2], base: v[3] ? idFromBytes(v[3], 'change') : null, author: idFromBytes(v[4], 'key'), reason: idFromBytes(v[5], 'content'), entries, extra, flags: v[8] };
  // The one strict form: encoding it again must give the same bytes.
  if (!encodePacket(packet).bytes.equals(bytes)) fail('BAD_ENCODING', 'a proposal packet is not in its one strict form');
  return packet;
}

// The packet a landed change came from, worked out from the change record and its line.
// (A change that landed without votes leaves no proposal behind: everything a proposal
// would say is in the change record already. This is how the door knows it again when the
// same request comes a second time.)
// A change that was put onto a newer head of its line (door/rebase.mjs) names its packet
// itself (extra "p"), because its files and its parent are no longer those of the packet.
export function packetOfChange(storeId, ref, change) {
  if (change.extra.p) return { id: change.extra.p, bytes: null };
  const extra = {};
  for (const k of PACKET_EXTRA) if (change.extra[k] !== undefined) extra[k] = change.extra[k];
  return encodePacket({ storeId, ref, base: change.parents[0] || null, author: change.author, reason: change.reason, entries: change.entries, extra, flags: {} });
}

export function encodeEvent({ kind, time, who = null, data = {} }) {
  return encode([PROPOSAL_EVENT_FORMAT, kind, time, who ? idToBytes(who, 'key') : null, data]);
}

export function decodeEvent(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 5) fail('DAMAGED', 'a proposal event is not readable');
  if (v[0] > PROPOSAL_EVENT_FORMAT) fail('BAD_FORMAT', `a proposal event has format ${v[0]}`);
  return { kind: v[1], time: v[2], who: v[3] ? idFromBytes(v[3], 'key') : null, data: v[4] };
}

// The state of a proposal, from its events. null when there is none.
export function proposalOf(store, id) {
  const rows = store.records.find('proposals', id);
  if (!rows.length) return null;
  const p = { id, state: 'held', version: 0, round: 1, deadline: null, votes: [], change: null, why: null, events: rows.length };
  for (const row of rows) {
    const ev = decodeEvent(row.body);
    if (ev.kind === 'open' || ev.kind === 'revise') {
      p.packet = decodePacket(ev.data.packet);
      p.packetId = p.packet.id;
      p.version += 1; // every change of the proposal is a new version, also a change back
      if (ev.kind === 'open') p.opened = ev.time;
      if (ev.data.deadline) p.deadline = ev.data.deadline;
    } else if (ev.kind === 'vote') {
      p.votes.push({ id: idOf('record', row.body), voter: ev.who, packet: idFromBytes(ev.data.packet, 'proposal'), version: ev.data.version, round: ev.data.round, verdict: ev.data.verdict, note: ev.data.note || '', time: ev.time });
    } else if (ev.kind === 'round') {
      p.round = ev.data.round;
      p.deadline = ev.data.deadline;
    } else if (ev.kind === 'land') {
      p.state = 'landed';
      p.change = idFromBytes(ev.data.change, 'change');
    } else if (ev.kind === 'reject') {
      p.state = 'rejected';
      p.why = ev.data.why;
    } else if (ev.kind === 'withdraw') {
      p.state = 'withdrawn';
    } else if (ev.kind === 'conflict') {
      p.state = 'conflict';
      p.conflicts = ev.data.conflicts;
      p.head = ev.data.head ? idFromBytes(ev.data.head, 'change') : null;
    }
  }
  return p;
}

// The proposals that wait for something, oldest first.
export function openProposals(store) {
  return store.records.keys('open').map((row) => proposalOf(store, row.key));
}

// The contents that a proposal still needs although no line holds them: the files and the
// reason of a change that is held for votes, and both sides (and the common start) of a
// stored conflict. Whoever takes content away (a sweep to gray, the clean-up) must count
// them as in use. Returns Map content id -> the proposal that names it.
export function waitingContents(store) {
  const out = new Map();
  const seen = new Set();
  for (let after = 0; ; ) {
    const rows = store.records.range('proposals', after, 500);
    if (!rows.length) break;
    for (const row of rows) {
      after = row.seq;
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      const p = proposalOf(store, row.key);
      if (!p || !p.packet || (p.state !== 'held' && p.state !== 'conflict')) continue;
      const ids = [p.packet.reason, ...p.packet.entries.map((e) => e.hash)];
      for (const c of p.conflicts || []) ids.push(c.base, c.ours, c.theirs);
      for (const id of ids) if (typeof id === 'string' && !out.has(id)) out.set(id, p.id);
    }
  }
  return out;
}

// Counts the votes of a proposal as it stands. register: the key register; needed: how many
// different persons must say yes. right: when set, only persons who hold this right count
// (the code store); the vote of another person is kept as advice.
//   { state: 'approved' | 'rejected' | 'waiting', yes: [persons], no: [persons], advice: [votes], needed, voteIds }
export function tally(register, proposal, needed, right = null) {
  const proposer = register.personOf(proposal.packet.author);
  const registrars = register.registrarsOf(proposal.packet.author);
  const yes = new Map(); // person -> vote id
  const no = new Set();
  const advice = [];
  const holders = right ? register.holders(right) : null;
  for (const v of proposal.votes) {
    // A vote for an earlier version or an earlier round is gone. The version counts every
    // change of the proposal, so changing it back to an earlier content brings no vote back.
    if (v.packet !== proposal.packetId || v.version !== proposal.version || v.round !== proposal.round) continue;
    const key = register.get(v.voter);
    if (!key || key.revoked) continue;
    if (key.kind === 'actor') {
      advice.push({ voter: v.voter, name: key.name, verdict: v.verdict, note: v.note });
      continue;
    }
    if (key.kind !== 'person' || !key.person) continue;
    if (key.person === proposer) continue; // one's own change, or the change of one's own AI actor
    // Who registered the machine that offered this change, without a signature of the
    // machine's own person, may hold that machine's key: their vote would be a vote on
    // their own change (Register.registrarsOf). It is kept as advice.
    if (registrars.includes(key.person)) {
      advice.push({ voter: v.voter, name: key.name, verdict: v.verdict, note: v.note, why: 'registered the machine key that offered this change' });
      continue;
    }
    if (holders && !holders.has(key.person)) {
      advice.push({ voter: v.voter, name: key.name, verdict: v.verdict, note: v.note, why: `does not hold the ${right} right` });
      continue;
    }
    if (yes.has(key.person) || no.has(key.person)) continue; // one vote per person
    if (v.verdict === 'yes') yes.set(key.person, v.id);
    else no.add(key.person);
  }
  const want = needed + (proposal.packet.flags.scheduled ? 1 : 0); // nobody watched a scheduled run
  let state = 'waiting';
  if (no.size > 0) state = 'rejected';
  else if (yes.size >= want) state = 'approved';
  return { state, yes: [...yes.keys()].sort(), no: [...no].sort(), advice, needed: want, voteIds: [...yes.values()] };
}
