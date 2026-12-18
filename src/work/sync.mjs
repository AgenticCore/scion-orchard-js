// Sync by file between two stores.
//
// Two stores (two servers, or two store folders on this machine) hold the same project and
// both took edits. A sync brings each side's changes to the other, with merges on both
// sides: two-sided edits converge with both kept, or become a stored conflict.
//
//   sync(mine, other, { line, signer, now })     both stores open (a store of this machine
//                                                or a clone: the same call works on both)
//   syncPlan(mine, other, { line, signer, now }) what each side has that the other lacks;
//                                                nothing is changed (but the access log)
//
// How one line is brought in line:
//   1. What each side took from the other is asked of each side (door/sync.mjs, "sync.took").
//      A change of one side has a counterpart on the other when the other holds the very
//      same change (same id: the history both started from), when the other took it in
//      (a record "sync-took" there), or when it was itself taken in from the other.
//   2. The changes one side lacks: its line is walked back from its head. A change taken
//      in from the other side is passed over (the other holds its original). The walk stops
//      at a change both hold, or at a change of this side that the other took in already
//      (everything before it was sent before it). What is left, oldest first, is offered.
//   3. Each is offered to the door of the other side, one by one, by the person who runs
//      the sync: a change of its own, with its own reason (the old reason and a note of
//      where it came from), built on the counterpart of its parent. The door puts it onto
//      the line as it is: files only one side touched are taken, a text both changed is
//      merged by lines, everything else is a stored conflict with both sides kept
//      (door/rebase.mjs). On a guarded line the change may wait for votes like any other.
//      Its contents are read from the one side and taken in by the intake of the other,
//      which scans every one itself (a large one goes through a file, never through memory).
//      A content that was hidden on either side is not carried: the file is reported as held.
//   4. When it landed, "sync-took" is written on the receiving side. A change that is held
//      for votes, in conflict, undone there or refused ends the walk of that side: what was
//      built on it waits for it.
//   5. Then the same the other way round.
// Nothing is ever written past the door.
//
// A sync never carries content into a looser class: both stores have the same class, or the
// receiving one a tighter one. Otherwise it is refused with STAYS_INSIDE before anything is
// written.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OrchardError, fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { stageBytes, stageFile, stageReason } from '../door/intake.mjs';
import { makeRequest } from '../door/request.mjs';
import { askTook, syncTook } from '../door/sync.mjs';
import { propose } from '../door/via.mjs';
import { show } from '../truth/gate.mjs';
import { grayOf } from '../truth/gray.mjs';
import { isTighter } from '../truth/labels.mjs';
import { encodePacket } from '../truth/proposals.mjs';
import { checkRefName, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';

const WHOLE_LIMIT = 4 * 1024 * 1024; // larger contents go through a file, never through memory
const MAX_WALK = 100000; // how many changes back one side is walked at most
const MAX_REASON_CHARS = 4000; // how much of the old reason is taken over

// May content of `from` go into `into`? The same class, or a tighter one.
const mayCarry = (from, into) => from.genesis.cls === into.genesis.cls || isTighter(into.genesis.cls, from.genesis.cls);

function liveIn(store, signer, what) {
  try {
    return registerOf(store).live(signer.keyId);
  } catch {
    fail('NOT_ALLOWED', `your key ${signer.keyId} is not a live key of ${what} (${store.id}); a sync is run by a person whose key is registered in both stores`);
  }
}

// What `store` took in from the store `from`: fwd (change of from -> change of store) and
// back (change of store -> change of from).
function tookOf(store, signer, from, now) {
  const got = askTook(store, signer, { from: idToBytes(from, 'record') }, now) || {};
  const fwd = new Map();
  const back = new Map();
  for (const pair of got.took || []) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const change = idFromBytes(pair[0], 'change');
    const as = idFromBytes(pair[1], 'change');
    fwd.set(change, as);
    if (!back.has(as)) back.set(as, change);
  }
  return { fwd, back };
}

// One direction: src -> dst. took: { [store id]: what that store took from the other }.
function directionOf(src, dst, took) {
  const dstTook = took[dst.id]; // fwd: change of src -> change of dst
  const srcTook = took[src.id]; // fwd: change of dst -> change of src; back: change of src -> change of dst
  // The counterpart in dst of a change of src, or undefined.
  const counterpart = (x) => {
    if (dst.change(x)) return x;
    if (dstTook.fwd.has(x)) return dstTook.fwd.get(x);
    if (srcTook.back.has(x)) return srcTook.back.get(x);
    return undefined;
  };
  return { src, dst, dstTook, srcTook, counterpart };
}

// The changes of the line of src that dst lacks, oldest first.
function lacking(dir, line) {
  const { src, dst, dstTook, srcTook } = dir;
  const ref = readRef(src, line);
  const out = [];
  let cur = ref ? ref.target : null;
  for (let steps = 0; cur; steps++) {
    if (steps >= MAX_WALK) fail('TOO_BIG', `the line "${line}" of ${src.id} holds more than ${MAX_WALK} changes the other store lacks; sync an older point first`);
    if (dst.change(cur)) break;
    const c = src.change(cur);
    if (!c) fail('UNKNOWN', `the change ${cur} of the line "${line}" is not in the store ${src.id}`);
    if (srcTook.back.has(cur)) {
      cur = c.parents[0] || null;
      continue;
    }
    if (dstTook.fwd.has(cur)) break;
    out.push(c);
    cur = c.parents[0] || null;
  }
  return out.reverse();
}

// The change of dst a change of src is built on: the counterpart of its parent, or of the
// nearest older change that has one; null when none has.
function baseOf(dir, c) {
  let p = c.parents[0] || null;
  for (let steps = 0; p && steps < MAX_WALK; steps++) {
    const there = dir.counterpart(p);
    if (there !== undefined) return there;
    const pc = dir.src.change(p);
    p = pc ? pc.parents[0] || null : null;
  }
  return null;
}

const iso = (ms) => (Number.isSafeInteger(ms) ? new Date(ms).toISOString() : 'an unknown time');

// The reason of the change that comes in: the old reason, and where it came from.
function reasonText(src, c) {
  let old = '';
  try {
    const seen = show(src, c.reason);
    if (seen.state === 'ok' && seen.bytes) old = Buffer.from(seen.bytes).toString('utf8').trim();
  } catch {
    old = '';
  }
  // `old.length` is UTF-16 code units; a char is never more than 2 units, so when
  // the code-unit count is already within the limit the char count is too — skip
  // the expensive spread-to-array expansion in that common case.
  if (old.length > MAX_REASON_CHARS && [...old].length > MAX_REASON_CHARS) {
    old = `${[...old].slice(0, MAX_REASON_CHARS).join('')}…`;
  }
  const note = `(Taken in by a sync from the store ${src.id}: there it is the change ${c.id}, made by the key ${c.author} at ${iso(c.time)}. As written in that store, not proved here.)`;
  return old ? `${old}\n\n${note}` : note;
}

const plainNote = (src, c) => `Taken in by a sync from the store ${src.id}: its change ${c.id}.`;

// Offers one change of src to the door of dst. Returns what happened to it.
function offer(dir, c, line, ctx) {
  const { src, dst } = dir;
  const { signer, who, now } = ctx;
  const row = { change: c.id, author: c.author, state: null, as: null, held: [], masked: [] };
  const ids = c.entries.filter((e) => e.hash).map((e) => e.hash);
  // A clone brings the contents it lacks in one batch.
  if (ids.length) src.fill(ids);
  const entries = [];
  for (const e of c.entries) {
    if (!e.hash) {
      entries.push({ path: e.path });
      continue;
    }
    if (grayOf(src, e.hash) || grayOf(dst, e.hash)) {
      row.held.push({ path: e.path, why: 'hidden-content' });
      continue;
    }
    const size = src.content.sizeOf(e.hash);
    if (size === null) {
      row.held.push({ path: e.path, why: 'not-here' });
      continue;
    }
    let out;
    if (size < WHOLE_LIMIT) {
      const bytes = src.content.get(e.hash);
      if (!bytes) {
        row.held.push({ path: e.path, why: 'not-here' });
        continue;
      }
      out = stageBytes(dst, bytes, { path: e.path, now, who: who.id });
    } else {
      const file = path.join(ctx.tmp(), `content-${c.id.slice(2, 14)}`);
      try {
        if (src.content.writeFile(e.hash, file) === null) {
          row.held.push({ path: e.path, why: 'not-here' });
          continue;
        }
        out = stageFile(dst, file, { path: e.path, now, who: who.id });
      } finally {
        fs.rmSync(file, { force: true });
      }
    }
    if (out.held) {
      row.held.push({ path: e.path, why: out.held });
      continue;
    }
    if (out.masked && out.masked.length) row.masked.push(e.path);
    entries.push(e.mode && e.mode !== 'file' ? { path: e.path, mode: e.mode, hash: out.id } : { path: e.path, hash: out.id });
  }
  if (!entries.length) {
    row.state = 'nothing-to-carry';
    return row;
  }
  let reason = stageReason(dst, reasonText(src, c), { now, who: who.id });
  if (reason.held || (reason.masked && reason.masked.length)) reason = stageReason(dst, plainNote(src, c), { now, who: who.id });
  if (reason.held) fail('NO_REASON', `the reason of a change that came in by the sync was held (${reason.held})`);
  dst.flush();
  const base = baseOf(dir, c);
  const packet = encodePacket({ storeId: dst.id, ref: line, base, author: who.id, reason: reason.id, entries, extra: {}, flags: {} });
  let answer;
  try {
    answer = propose(dst, makeRequest(signer, 'propose', dst.id, { packet: packet.bytes }), now);
  } catch (err) {
    if (!(err instanceof OrchardError)) throw err;
    row.state = 'refused';
    row.refused = { code: err.code, message: err.message };
    return row;
  }
  row.proposal = answer.proposal || packet.id;
  row.state = answer.state;
  if (answer.merged) row.merged = [...answer.merged];
  if (answer.state === 'conflict') row.conflicts = (answer.conflicts || []).map((x) => ({ path: x.path, kind: x.kind, base: x.base, ours: x.ours, theirs: x.theirs }));
  if (answer.state === 'landed' && answer.already) {
    // Everything of it is on the line already (the other side made the same edit). Nothing
    // came in: the head of the line is its own work, so nothing is written down for it.
    row.state = 'already';
    return row;
  }
  if (answer.state !== 'landed' || !answer.change) return row;
  row.as = answer.change;
  const request = makeRequest(signer, 'sync-took', dst.id, { from: idToBytes(src.id, 'record'), change: idToBytes(c.id, 'change'), as: idToBytes(answer.change, 'change'), author: idToBytes(c.author, 'key'), at: now });
  syncTook(dst, request, now);
  dir.dstTook.fwd.set(c.id, answer.change);
  if (!dir.dstTook.back.has(answer.change)) dir.dstTook.back.set(answer.change, c.id);
  return row;
}

// Offers every change dst lacks, oldest first, until one does not land.
function carry(dir, line, ctx) {
  const list = lacking(dir, line);
  const out = { from: dir.src.id, to: dir.dst.id, lacking: list.length, offered: [], stopped: null };
  for (let i = 0; i < list.length; i++) {
    const row = offer(dir, list[i], line, { ...ctx, now: ctx.now + out.offered.length });
    out.offered.push(row);
    if (!['landed', 'already', 'nothing-to-carry'].includes(row.state)) {
      out.stopped = { change: row.change, state: row.state, left: list.length - i - 1 };
      break;
    }
  }
  return out;
}

const changeRow = (store, c) => ({ change: c.id, author: c.author, person: registerOf(store).personOf(c.author), time: c.time, files: c.entries.length });

function opened(mine, other, opts) {
  const { line, signer, now } = opts;
  if (!signer || !Number.isSafeInteger(now)) fail('USAGE', 'a sync needs the key that signs and the time');
  const name = line || 'main';
  checkRefName(name);
  if (mine.id === other.id) fail('USAGE', `both sides are the store ${mine.id}; a clone and its server are brought in line with "orchard fetch" and "orchard push", not with a sync`);
  const whoMine = liveIn(mine, signer, 'this store');
  const whoOther = liveIn(other, signer, 'the other store');
  const took = { [mine.id]: tookOf(mine, signer, other.id, now), [other.id]: tookOf(other, signer, mine.id, now) };
  return { name, whoMine, whoOther, took };
}

const sideOf = (store, line) => {
  const ref = readRef(store, line);
  return { store: store.id, cls: store.genesis.cls, head: ref ? ref.target : null };
};

// What each side has that the other lacks. Nothing is changed.
export function syncPlan(mine, other, opts) {
  const { name, took } = opened(mine, other, opts);
  const toOther = lacking(directionOf(mine, other, took), name);
  const toMine = lacking(directionOf(other, mine, took), name);
  return {
    line: name,
    mine: sideOf(mine, name),
    other: sideOf(other, name),
    toOther: toOther.map((c) => changeRow(mine, c)),
    toMine: toMine.map((c) => changeRow(other, c)),
    carries: { toOther: mayCarry(mine, other), toMine: mayCarry(other, mine) },
    same: sameFiles(mine, other, name),
  };
}

function sameFiles(a, b, line) {
  const ra = readRef(a, line);
  const rb = readRef(b, line);
  const ha = ra ? ra.target : null;
  const hb = rb ? rb.target : null;
  if (!ha || !hb) return ha === hb;
  return a.rootOf(ha) === b.rootOf(hb);
}

// The sync itself. Returns { line, mine, other, toOther, toMine, same }.
export function sync(mine, other, opts) {
  const { name, whoMine, whoOther, took } = opened(mine, other, opts);
  const { signer, now } = opts;
  const first = directionOf(mine, other, took);
  const second = directionOf(other, mine, took);
  // The classes first, before anything is written: nothing goes into a looser class.
  const toOther = lacking(first, name);
  const toMine = lacking(second, name);
  if (toOther.length && !mayCarry(mine, other)) fail('STAYS_INSIDE', `this store is of class "${mine.genesis.cls}" and the other of class "${other.genesis.cls}", which is looser; ${toOther.length} change${toOther.length === 1 ? '' : 's'} of this store would go into it. A sync never carries content into a looser class`);
  if (toMine.length && !mayCarry(other, mine)) fail('STAYS_INSIDE', `the other store is of class "${other.genesis.cls}" and this one of class "${mine.genesis.cls}", which is looser; ${toMine.length} change${toMine.length === 1 ? '' : 's'} of the other store would come into it. A sync never carries content into a looser class`);
  let dir = null;
  const tmp = () => (dir ||= fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-sync-')));
  try {
    const out = { line: name };
    out.toOther = carry(first, name, { signer, who: whoOther, now, tmp });
    // The other way round, worked out again: what came in just now is not sent back.
    out.toMine = carry(second, name, { signer, who: whoMine, now: now + out.toOther.offered.length, tmp });
    out.mine = sideOf(mine, name);
    out.other = sideOf(other, name);
    out.same = sameFiles(mine, other, name);
    return out;
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}
