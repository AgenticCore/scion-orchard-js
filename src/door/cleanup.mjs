// The clean-up of bytes that nothing uses. The only place that takes plain
// contents out of the file store on purpose, other than a hide (door/gray.mjs) and the
// intake taking back what it stored a moment before.
//
// What is "in use" is worked out from the records, every time, and nothing else:
//   - every content any change of the store names: its files, its reason, its Git head
//     (every change, also one that is on no line any more: an undone change can be redone,
//     and verify asks that every content a change names is there);
//   - the files, the reason and the Git head of a change that waits for votes, and both sides
//     (and the common start) of a stored conflict;
//   - every content any other log or map names (the gray log, the secrets, the releases, the
//     public release path, and any log added later): those are read as they lie, and
//     every content id inside a row counts. So a log this file does not know yet keeps what
//     it names. Only logs that are known to name contents as history, never as a use, are
//     left out (the admin log, the anchors, the outbound log, this clean-up's own rows).
// A content the store holds that nothing of that names is "unused".
//
// Rounds (the rule: "clean-up removes an unreferenced object only after it
// has been unreferenced for one whole clean-up round"). Every clean-up act is one round. It
// writes down what it found unused (the map "cleanup.round"); a content goes only when the
// round before had found it unused too, it is still unused now, and the admin's signed
// request names it. So the first clean-up of a store removes nothing: it only marks.
// The same holds for a sealed copy in the vault that belongs to nothing (a hide that was cut
// short before its one step): it goes only when the round before had seen it so.
//
// The act is a signed request of an admin (kind "clean-up": { why, contents }), written into
// the log "cleanup" (the event encoding of proposals.mjs, "proposal-event" format 1) and into
// the admin log, in the same step as the removal. The reason stays with the act; the admin
// log names only ids and numbers.
//
// What the act never takes: a content anything above names; hidden or purged content (its
// plain bytes are gone already, and its sealed copy is what a purge needs); the record or
// the sealed value of a secret (they are records, and the clean-up removes no record).
//
// Two things this file cannot do, said plainly:
//   - The vault is reached only by the upkeep (layering rule): this file approves which
//     sealed copies go, and upkeep/cleanup.mjs takes them away, in the one step of the act
//     (it hands in its own step for that: takeSealed).
//   - The file store has no clean-up round of its own through the store: a writer that
//     stored again bytes that were stored already, and has not landed them yet, is not seen
//     here. The landing step then refuses its change with NOT_LOCAL (store it again).

import { decode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { DOMAINS, idFromBytes, idOf, idToBytes } from '../base/hash.mjs';
import { contentsOf, decodeChange } from '../truth/change.mjs';
import { grayOf } from '../truth/gray.mjs';
import { heldContents } from '../truth/holds.mjs';
import { decodeEvent, encodeEvent, proposalOf } from '../truth/proposals.mjs';
import { removerOf, writerOf } from '../truth/record-writer.mjs';
import { logAct } from './admin-log.mjs';
import { plainWords, writable } from './door.mjs';
import { openRequest } from './request.mjs';

export const CLEANUP_LOG = 'cleanup';
export const ROUND_MAP = 'cleanup.round';
const ROUND_KEY = 'last';
const PAGE = 500;
// At most this many contents in one signed request (the act holds the writers' turn of the
// records while it removes; other writers wait, and get BUSY after their time limit).
export const MAX_PER_ACT = 20000;
// At most this many unused contents are written down as waiting for the next round; the rest
// are found again at a later round.
const MAX_WAITING = 200000;

const CONTENT_TAG = DOMAINS.content[1];
const CONTENT_TEXT = /^f_[0-9a-f]{64}$/;
// Logs that name contents as history only, never as a use. Every other log is read as it lies.
const HISTORY_LOGS = new Set(['genesis', 'moves', 'keys', 'rulebook', 'anchors', 'admin', 'outbound', 'marks', CLEANUP_LOG]);
// Maps that are left out: the list of this clean-up's own waiting contents (it names unused
// contents on purpose; counting it as a use would keep them for ever).
const SKIP_MAPS = new Set([ROUND_MAP]);
// How deep encoded bytes inside a row are opened (a signed request inside a row, a packet
// inside a request, …).
const MAX_INNER = 4;

// Every content id inside a value: a 33-byte id with the content tag, a text id, and inside
// encoded bytes. Walked with a list of its own, never by calling itself, so no depth of data
// can overflow the stack.
function idsIn(value, out) {
  const todo = [[value, 0]];
  while (todo.length) {
    const [v, inner] = todo.pop();
    if (typeof v === 'string') {
      if (CONTENT_TEXT.test(v)) out.add(v);
    } else if (v instanceof Uint8Array) {
      if (v.length === 33 && v[0] === CONTENT_TAG) out.add(idFromBytes(v, 'content'));
      else if (inner < MAX_INNER && v.length > 1) {
        let d;
        try {
          d = decode(v);
        } catch {
          continue; // plain bytes, no encoded value
        }
        todo.push([d, inner + 1]);
      }
    } else if (Array.isArray(v)) {
      for (const x of v) todo.push([x, inner]);
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) todo.push([k, inner], [x, inner]);
    }
  }
}

// What a proposal still needs, while it waits or holds a stored conflict.
function proposalNeeds(p, out) {
  if (!p || !p.packet || (p.state !== 'held' && p.state !== 'conflict')) return;
  out.add(p.packet.reason);
  for (const e of p.packet.entries) if (e.hash) out.add(e.hash);
  if (p.packet.extra.g) out.add(p.packet.extra.g);
  for (const c of p.conflicts || []) for (const id of [c.base, c.ours, c.theirs]) if (typeof id === 'string') out.add(id);
}

// The contents in use. from: Map log -> the row number read up to before (only the rows after
// it are read; the maps are read whole, they are small). Returns { used: Set, heads: Map }.
function useOf(store, from = null, used = new Set()) {
  const records = store.records;
  const heads = new Map();
  for (const log of records.logs()) {
    heads.set(log, records.head(log).seq);
    if (HISTORY_LOGS.has(log)) continue;
    const proposals = new Set();
    for (let after = from ? from.get(log) || 0 : 0; ; ) {
      const rows = records.range(log, after, PAGE);
      if (!rows.length) break;
      for (const row of rows) {
        after = row.seq;
        if (log === 'changes') for (const id of contentsOf(decodeChange(row.body))) used.add(id);
        else if (log === 'proposals') proposals.add(row.key);
        else {
          idsIn(row.key, used);
          idsIn(row.body, used);
        }
      }
    }
    for (const id of proposals) proposalNeeds(proposalOf(store, id), used);
  }
  for (const map of records.maps()) {
    if (SKIP_MAPS.has(map)) continue;
    for (const row of records.keys(map)) {
      idsIn(row.key, used);
      idsIn(row.value, used);
    }
  }
  return { used, heads };
}

// The contents whose plain bytes the file store holds; and its pieces that no list of pieces
// names (left by a writer that was killed while it stored a large file).
function held(store, withPieces = false) {
  const contents = new Set();
  const pieces = new Map();
  for (const o of store.files.list()) {
    if (o.id.startsWith('f_')) contents.add(o.id);
    else if (o.id.startsWith('m_')) contents.add(`f_${o.id.slice(2)}`);
    else if (withPieces && o.id.startsWith('k_')) pieces.set(o.id, o.size);
  }
  if (withPieces && pieces.size) {
    for (const id of contents) {
      const m = store.content.manifestOf(id);
      if (m) for (const p of m.pieces) pieces.delete(`k_${Buffer.from(p.raw).toString('hex')}`);
    }
  }
  return { contents, pieces };
}

// What the round before found unused: { round, contents: Set, sealed: Set }.
function lastRound(store) {
  const row = store.records.get(ROUND_MAP, ROUND_KEY);
  if (!row) return { round: 0, contents: new Set(), sealed: new Set() };
  const ev = decodeEvent(row.value);
  const ids = (list) => new Set((list || []).map((b) => idFromBytes(b, 'content')));
  return { round: ev.data.round, contents: ids(ev.data.contents), sealed: ids(ev.data.sealed) };
}

const sizeOf = (store, id) => store.content.sizeOf(id) ?? 0;
const orphanList = (store, sealedOrphans) => [...new Set(sealedOrphans)].filter((id) => CONTENT_TEXT.test(id) && !grayOf(store, id)).sort();

// What a clean-up would do now, without doing it. Anyone who may read the store may ask.
//   sealedOrphans: the sealed copies of the vault that belong to no hidden content (the
//   upkeep finds them: upkeep/cleanup.mjs); they are judged by the same rounds.
// Returns { round: the number the next act gets (the signed request names it), first: true when no round was done yet,
//   goes: [{ content, bytes }] (unused for a whole round: the next act may take them),
//   waits: [{ content, bytes }] (unused now, not yet for a whole round),
//   sealed: { goes: [ids], waits: [ids] }, bytes: what goes, waitingBytes,
//   pieces: { count, bytes } (pieces that no content names: see the note), contents: { held, used },
//   says }.
// The ids to sign are those of goes and of sealed.goes (contents: [idToBytes(id)]).
export function cleanupPlan(store, { sealedOrphans = [] } = {}) {
  const { used } = store.records.snapshot(() => useOf(store));
  const prior = lastRound(store);
  const { contents, pieces } = held(store, true);
  const goes = [];
  const waits = [];
  const unused = [...contents].sort().filter((id) => !used.has(id) && !grayOf(store, id));
  const allOrphans = orphanList(store, sealedOrphans);
  // A hold: what it names is kept, and the plan says so.
  const holding = heldContents(store, [...new Set([...unused, ...allOrphans])]);
  const kept = [];
  for (const id of unused) {
    if (holding.has(id)) kept.push({ content: id, bytes: sizeOf(store, id), hold: holding.get(id).id, case: holding.get(id).case });
    else (prior.contents.has(id) ? goes : waits).push({ content: id, bytes: sizeOf(store, id) });
  }
  for (const id of allOrphans) if (holding.has(id)) kept.push({ content: id, bytes: 0, hold: holding.get(id).id, case: holding.get(id).case, sealed: true });
  const orphans = allOrphans.filter((id) => !holding.has(id));
  const sealed = { goes: orphans.filter((id) => prior.sealed.has(id)), waits: orphans.filter((id) => !prior.sealed.has(id)) };
  const sum = (list) => list.reduce((n, e) => n + e.bytes, 0);
  const pieceBytes = [...pieces.values()].reduce((n, b) => n + b, 0);
  const says = [
    prior.round === 0 ? 'No clean-up was done in this store yet: the first one only marks what is unused, and takes nothing.' : `The last clean-up was round ${prior.round}.`,
    `${goes.length} contents (${sum(goes)} bytes) have been unused for a whole round and can go now; ${waits.length} more (${sum(waits)} bytes) are unused since the last round and can go at the next one.`,
    sealed.goes.length + sealed.waits.length ? `${sealed.goes.length + sealed.waits.length} sealed copies in the vault belong to nothing (${sealed.goes.length} can go now).` : '',
    pieces.size ? `${pieces.size} pieces of large files (${pieceBytes} bytes) belong to no content; the store gives no way yet to take single pieces away, so they stay.` : '',
    kept.length ? `${kept.length} unused contents or sealed copies are kept by a hold (case ${[...new Set(kept.map((h) => `"${h.case}"`))].join(', ')}): the clean-up takes nothing of them while the hold stands.` : '',
    'Bytes that are taken away are wiped at once; the pack files give the space back when they are written again.',
  ].filter(Boolean);
  return { round: prior.round + 1, first: prior.round === 0, goes, waits, held: kept, sealed, bytes: sum(goes), waitingBytes: sum(waits), pieces: { count: pieces.size, bytes: pieceBytes }, contents: { held: contents.size, used: used.size }, says: says.join(' ') };
}

// Who may clean up: an admin, with the admin's own key.
function asAdmin(store, request) {
  writable(store);
  const opened = openRequest(store, request, 'clean-up');
  for (const id of opened.signers) {
    const k = opened.register.live(id);
    if (k.kind !== 'person' || !k.roles.includes('admin')) fail('NOT_ALLOWED', 'a clean-up is an act of an admin, signed with the admin\'s own key; ask an admin of the store');
  }
  return opened;
}

// The act. request: makeRequest(adminSigner, 'clean-up', store.id, { why, contents: [33-byte content ids], round }),
// with the ids of a plan (cleanupPlan: goes and sealed.goes) and its round (cleanupPlan: round).
//   opts.sealedOrphans: as in the plan (the upkeep passes what the vault holds).
//   opts.takeSealed(ids): the upkeep's own step that takes sealed copies away (this file
//     cannot reach the vault); called inside the one step of the act, returns the ids it took.
// Removes every content of the list that the round before had found unused and that is
// still unused now; approves every sealed copy of the list that the round before had seen
// belonging to nothing and that still does, and has takeSealed take it away. Writes down
// what is unused now, for the next round.
// Returns { round, first, removed: [{ content, bytes }], bytes, sealed: [ids taken away (or
//   approved, without takeSealed)], kept: [{ content, why }], next: { contents, sealed },
//   stopped, says, alerts }.
export function cleanUp(store, request, now, { sealedOrphans = [], takeSealed = null } = {}) {
  const { payload, who } = asAdmin(store, request);
  if (typeof payload.why !== 'string' || [...payload.why.trim()].length < 8 || payload.why.length > 500) fail('NEEDS_REASON', 'a clean-up needs a reason of 8 to 500 characters; say in a sentence why it is done');
  const why = payload.why.trim();
  plainWords(why, 'the reason of a clean-up', store);
  const list = payload.contents ?? [];
  if (!Array.isArray(list) || list.length > MAX_PER_ACT) fail('USAGE', `a clean-up names a list of at most ${MAX_PER_ACT} content ids (from the plan); split a longer list into several clean-ups`);
  const asked = [...new Set(list.map((raw) => idFromBytes(raw, 'content')))].sort();
  // The request names the round it is for (the plan hands it out: cleanupPlan(…).round).
  // So a request is good for one round only: sent again, or kept for later, it is STALE.
  if (!Number.isSafeInteger(payload.round) || payload.round < 1) fail('USAGE', 'a clean-up names the round it is for, a whole number from 1 on (the plan says which: its "round"); make a new plan and sign it');
  // A signed clean-up is done once. (Sent again, it would count as one more round.)
  const requestId = idOf('record', request.body);
  const done = () => store.records.last(CLEANUP_LOG, requestId);
  const again = 'this clean-up was done already; make a new plan and sign it';
  const notNext = (next) => `this clean-up was signed for round ${payload.round}, and the next round of this store is round ${next} (another clean-up came between); make a new plan and sign it`;
  if (done()) fail('STALE', again);
  if (payload.round !== lastRound(store).round + 1) fail('STALE', notNext(lastRound(store).round + 1));
  // What is in use, read once in one fixed view; the rows written meanwhile are read again
  // inside the one step below, where no other writer can add any.
  const first = store.records.snapshot(() => useOf(store));
  const alerts = [];
  return writerOf(store).transaction(() => {
    if (done()) fail('STALE', again);
    const prior = lastRound(store);
    if (payload.round !== prior.round + 1) fail('STALE', notNext(prior.round + 1));
    const { used } = useOf(store, first.heads, first.used);
    const { contents } = held(store);
    // A hold: the clean-up takes nothing away from what it names.
    const holding = heldContents(store, asked);
    const removed = [];
    const kept = [];
    for (const [id, h] of holding) kept.push({ content: id, why: `a hold stands on it (case "${h.case}", hold ${h.id})` });
    const orphans = new Set(orphanList(store, sealedOrphans).filter((id) => !holding.has(id)));
    let stopped = null;
    for (const id of asked) {
      if (holding.has(id)) continue;
      if (!contents.has(id)) {
        if (!orphans.has(id)) kept.push({ content: id, why: 'nothing of it is in the store (it is gone already, or it is hidden)' });
        continue; // a sealed copy only: judged below
      }
      if (used.has(id)) {
        // (A content in use whose sealed copy belongs to nothing: only the copy is judged, below.)
        if (!orphans.has(id)) kept.push({ content: id, why: 'it is in use' });
      }
      else if (grayOf(store, id)) kept.push({ content: id, why: 'it is hidden' });
      else if (!prior.contents.has(id)) kept.push({ content: id, why: 'it has not been unused for a whole round yet' });
      else if (!stopped) {
        const bytes = sizeOf(store, id);
        try {
          if (removerOf(store).remove(id)) removed.push({ content: id, bytes });
        } catch (err) {
          // What was taken away so far is written down; the rest stays for the next round.
          stopped = `${err.code || 'FAULT'}: ${err.message}`;
          kept.push({ content: id, why: 'the clean-up stopped before it' });
        }
      } else kept.push({ content: id, why: 'the clean-up stopped before it' });
    }
    const approved = asked.filter((id) => orphans.has(id) && prior.sealed.has(id));
    // The upkeep takes the approved copies away here, inside this one step: no hide can
    // write its row meanwhile, so "it still belongs to nothing" (orphanList, read above in
    // this step) holds while the copy is taken. What it could not take stays for the next round.
    const sealed = takeSealed ? approved.filter((id) => takeSealed([id]).includes(id)) : approved;
    for (const id of approved) if (!sealed.includes(id)) kept.push({ content: id, why: 'its sealed copy could not be taken away; it goes at the next clean-up' });
    for (const id of asked) if (orphans.has(id) && !prior.sealed.has(id)) kept.push({ content: id, why: 'its sealed copy has not belonged to nothing for a whole round yet' });
    // What is unused now, for the next round.
    const gone = new Set(removed.map((r) => r.content));
    const waiting = [...contents].filter((id) => !gone.has(id) && !used.has(id) && !grayOf(store, id)).sort().slice(0, MAX_WAITING);
    const sealedWaiting = [...orphans].filter((id) => !sealed.includes(id)).slice(0, MAX_WAITING);
    const round = prior.round + 1;
    const bytes = removed.reduce((n, r) => n + r.bytes, 0);
    alerts.push({ kind: 'clean-up', to: ['owner', 'auditor'], by: who.person, removed: removed.length, sealed: sealed.length, bytes });
    const ids = (xs) => xs.map((id) => idToBytes(id, 'content'));
    writerOf(store).append(CLEANUP_LOG, requestId, encodeEvent({ kind: 'clean-up', time: now, who: who.id, data: { why, round, removed: ids(removed.map((r) => r.content)), sealed: ids(sealed), bytes, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    writerOf(store).set(ROUND_MAP, ROUND_KEY, encodeEvent({ kind: 'round', time: now, who: who.id, data: { round, contents: ids(waiting), sealed: ids(sealedWaiting) } }));
    logAct(store, 'clean-up', now, [who.id], { round, removed: removed.length, sealed: sealed.length, bytes, kept: kept.length, contents: removed.slice(0, 50).map((r) => r.content) }, alerts);
    const says = [
      prior.round === 0 ? 'This was the first clean-up of the store: nothing had been unused for a whole round yet, so it only marked what is unused.' : `Round ${round}: ${removed.length} contents (${bytes} bytes) were taken away.`,
      sealed.length ? `${sealed.length} sealed copies that belong to nothing go with them.` : '',
      kept.length ? `${kept.length} named contents stay (each with its reason).` : '',
      `${waiting.length} contents are unused now and can go at the next clean-up.`,
      stopped ? `The clean-up stopped early (${stopped}); what is left goes at the next one.` : '',
    ].filter(Boolean);
    return { round, first: prior.round === 0, removed, bytes, sealed, kept, next: { contents: waiting.length, sealed: sealedWaiting.length }, stopped, says: says.join(' '), alerts };
  });
}

// The clean-ups that were done, oldest first: [{ seq, round, time, who, why, removed, sealed, bytes }].
export function cleanupHistory(store, { after = 0, limit = 1000 } = {}) {
  return store.records.range(CLEANUP_LOG, after, limit).map((row) => {
    const ev = decodeEvent(row.body);
    return { seq: row.seq, round: ev.data.round, time: ev.time, who: ev.who, why: ev.data.why, removed: ev.data.removed.map((b) => idFromBytes(b, 'content')), sealed: ev.data.sealed.map((b) => idFromBytes(b, 'content')), bytes: ev.data.bytes };
  });
}
