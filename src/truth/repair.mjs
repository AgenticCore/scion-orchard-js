// The repair after damage: what the log "repair" says, and the small
// files a repair keeps beside the records. This file only reads. The door writes
// (door/repair.mjs); the upkeep makes the plan and runs it (upkeep/repair.mjs).
//
// A damaged PART is named by its kind and its id, never by its content:
//   content   a whole content (f_…): its bytes fail their hash, or a change names it and it
//             is not there
//   piece     one piece of a large content (k_…)
//   list      the list of pieces of a large content (m_…)
//   row       one row of a log: the log name and the row number (its chain value does not
//             follow from the row before it and its own bytes)
//   log-end   the end of a log as an anchor of the auditor names it: the log name and the
//             number of rows the anchor names (the log was cut short, or changed at or before
//             that row and its chain worked out again)
//   map       one key of a map (only "refs": a line whose place does not follow from the log
//             "moves")
//   derived   the worked-out data (derived.sqlite)
// The key of a part is one text, the same everywhere: "content:f_…", "piece:k_…",
// "list:m_…", "row:<log>:<n>", "log-end:<log>:<n>", "map:refs:<line>", "derived".
//
// Records of the log "repair" (the ledger, truth/ledger.mjs):
//   repair-run   { plan, parts, why }   one admin carried out a plan (door/repair.mjs)
//   repair-lost  { part, why }          a part with no proven copy, signed as lost
// A part inside a payload: { kind, id?: 33 bytes, log?, row?, map?, key? }.
//
// The files of a repair, in <store>/repair (a setting of this machine beside the records,
// never a record; the records are the truth):
//   journal.json  a repair that is under way: which plan, which step it reached. While it is
//                 there the store opens read-only for everything but the repair, which
//                 finishes it (or the next "orchard repair" of the same plan does).
//   hold.json     the parts the last repair found damaged with no proven copy. While one of
//                 them is not signed as lost, the store opens read-only for everything but
//                 the repair and the signing. The log "repair" says which are
//                 signed: a part signed as lost no longer holds the store.
// Damaged bytes are never deleted: they are set aside in <store>/damaged/<time>-<part>.

import fs from 'node:fs';
import path from 'node:path';
import { chainNext, idFromBytes, idToBytes, isId, ZERO_CHAIN } from '../base/hash.mjs';
import { fail } from '../base/errors.mjs';
import { ledgerMemory } from './ledger.mjs';

export const REPAIR_LOG = 'repair';
export const REPAIR_KINDS = Object.freeze(['repair-run', 'repair-lost']);
export const PART_KINDS = Object.freeze(['content', 'piece', 'list', 'row', 'log-end', 'map', 'derived']);
export const REPAIR_DIR = 'repair';
export const ASIDE_DIR = 'damaged';
export const JOURNAL_FILE = 'journal.json';
export const HOLD_FILE = 'hold.json';
export const REPAIR_FORMAT = 1;

const LOG_RE = /^[a-z][a-z0-9_.-]{0,40}$/;
const DOMAIN_OF = Object.freeze({ content: 'content', piece: 'chunk', list: 'manifest' });
const PAGE = 500;

// ── Parts ────────────────────────────────────────────────────────────────────

// The key text of a part. p: { kind, id?, log?, row?, map?, key? } (ids as text).
export function partKey(p) {
  if (DOMAIN_OF[p.kind]) return `${p.kind}:${p.id}`;
  if (p.kind === 'row' || p.kind === 'log-end') return `${p.kind}:${p.log}:${p.row}`;
  if (p.kind === 'map') return `map:${p.map}:${p.key}`;
  return 'derived';
}

// A part from its key text (what a person types for "orchard repair lost"). Refuses what is
// not the key of a part.
export function partOfKey(text) {
  const s = String(text ?? '');
  const bad = () => fail('USAGE', `"${s.slice(0, 120)}" is not a part as "orchard repair plan" names it (such as content:f_…, row:keys:12, map:refs:main)`);
  if (s === 'derived') return { kind: 'derived' };
  const at = s.indexOf(':');
  if (at < 0) bad();
  const kind = s.slice(0, at);
  const rest = s.slice(at + 1);
  if (DOMAIN_OF[kind]) {
    if (!isId(rest, DOMAIN_OF[kind])) bad();
    return { kind, id: rest };
  }
  if (kind === 'row' || kind === 'log-end') {
    const m = /^([a-z][a-z0-9_.-]{0,40}):(\d{1,15})$/.exec(rest);
    if (!m) bad();
    return { kind, log: m[1], row: Number(m[2]) };
  }
  if (kind === 'map') {
    const m = /^(refs):(.{1,512})$/.exec(rest);
    if (!m) bad();
    return { kind, map: m[1], key: m[2] };
  }
  return bad();
}

// A part as a payload holds it (ids as their 33 bytes).
export function partToPayload(p) {
  if (DOMAIN_OF[p.kind]) return { kind: p.kind, id: idToBytes(p.id, DOMAIN_OF[p.kind]) };
  if (p.kind === 'row' || p.kind === 'log-end') return { kind: p.kind, log: p.log, row: p.row };
  if (p.kind === 'map') return { kind: p.kind, map: p.map, key: p.key };
  return { kind: 'derived' };
}

// A part from a payload; refuses what is not one.
export function partFromPayload(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || v instanceof Uint8Array) fail('USAGE', 'a part is named by its kind and its id');
  if (!PART_KINDS.includes(v.kind)) fail('USAGE', `a part is of one of the kinds: ${PART_KINDS.join(', ')}`);
  if (DOMAIN_OF[v.kind]) {
    if (!(v.id instanceof Uint8Array)) fail('USAGE', `a part of the kind ${v.kind} names its id`);
    let id;
    try {
      id = idFromBytes(v.id, DOMAIN_OF[v.kind]);
    } catch {
      fail('BAD_ID', `the id of a part of the kind ${v.kind} is not valid`);
    }
    return { kind: v.kind, id };
  }
  if (v.kind === 'row' || v.kind === 'log-end') {
    if (typeof v.log !== 'string' || !LOG_RE.test(v.log) || !Number.isSafeInteger(v.row) || v.row < 1) fail('USAGE', 'a row of a log is named by the name of the log and the number of the row');
    return { kind: v.kind, log: v.log, row: v.row };
  }
  if (v.kind === 'map') {
    if (v.map !== 'refs' || typeof v.key !== 'string' || !v.key.length || Buffer.byteLength(v.key) > 512) fail('USAGE', 'a part of a map names the map "refs" and the line');
    return { kind: 'map', map: 'refs', key: v.key };
  }
  return { kind: 'derived' };
}

// ── Rows whose chain value does not follow ───────────────────────────────────

// The numbers of the rows of a log whose chain value is not what the row before it and its
// own bytes give (each row is judged by itself: the stored chain value of the row before is
// the start, so one damaged row does not make every later row look damaged). A row number
// that is missing in the order is reported too. records: the records of a store (reads).
export function damagedRows(records, log, max = 1000) {
  const out = [];
  let prev = { seq: 0, chain: ZERO_CHAIN };
  for (let after = 0; out.length < max; ) {
    const rows = records.range(log, after, PAGE);
    if (!rows.length) break;
    for (const row of rows) {
      after = row.seq;
      let good = false;
      try {
        good = row.seq === prev.seq + 1 && Buffer.compare(chainNext(prev.chain, log, row.seq, row.key, row.body), row.chain) === 0;
      } catch {
        good = false;
      }
      if (!good) out.push(row.seq);
      prev = { seq: row.seq, chain: Buffer.from(row.chain) };
      if (out.length >= max) break;
    }
  }
  return out;
}

// ── What the log "repair" says ───────────────────────────────────────────────

const stateOf = ledgerMemory(REPAIR_LOG, () => ({ runs: [], lost: new Map() }), (state, entry) => {
  try {
    if (entry.kind === 'repair-run') {
      const parts = Array.isArray(entry.payload.parts) ? entry.payload.parts.map(partFromPayload) : [];
      state.runs.push(Object.freeze({ id: entry.id, plan: idFromBytes(entry.payload.plan, 'record'), parts: parts.map(partKey), by: [...entry.by], time: entry.time }));
    } else if (entry.kind === 'repair-lost') {
      const part = partFromPayload(entry.payload.part);
      const key = partKey(part);
      if (!state.lost.has(key)) state.lost.set(key, Object.freeze({ id: entry.id, key, kind: part.kind, by: [...entry.by], time: entry.time, why: entry.payload.why instanceof Uint8Array ? idFromBytes(entry.payload.why, 'content') : null }));
    }
  } catch {
    // a record the act did not write in this form is not taken in; verify reads the log
  }
});

const noRepair = (store) => store.records.head(REPAIR_LOG).seq === 0;

// The state, or an empty one when the log itself does not read (a damaged row of it): the
// store must still open, and verify reports the log.
function known(store) {
  try {
    return stateOf(store);
  } catch {
    return { runs: [], lost: new Map() };
  }
}

// The parts signed as lost, oldest first: [{ id, key, kind, by, time, why }].
export function lostParts(store) {
  if (noRepair(store)) return [];
  return [...known(store).lost.values()].map((p) => ({ ...p, by: [...p.by] }));
}

export function isLost(store, key) {
  if (noRepair(store)) return false;
  return known(store).lost.has(key);
}

// Is the content with this id signed as lost (as a whole content)?
export function lostContent(store, id) {
  if (typeof id !== 'string' || noRepair(store)) return false;
  return known(store).lost.has(`content:${id}`);
}

// The repairs that were carried out, oldest first: [{ id, plan, parts, by, time }].
export function repairRuns(store) {
  if (noRepair(store)) return [];
  return known(store).runs.map((r) => ({ ...r, parts: [...r.parts], by: [...r.by] }));
}

// ── The files of a repair ────────────────────────────────────────────────────

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { unreadable: true };
  }
}

export const repairFolderOf = (dir) => path.join(dir, REPAIR_DIR);
export const journalFileOf = (dir) => path.join(dir, REPAIR_DIR, JOURNAL_FILE);
export const holdFileOf = (dir) => path.join(dir, REPAIR_DIR, HOLD_FILE);

// The journal of a repair under way, or null.
export function journalOf(dir) {
  return readJson(journalFileOf(dir));
}

// The hold: { plan, parts: [part keys] }, or null.
export function holdOf(dir) {
  const h = readJson(holdFileOf(dir));
  if (!h) return null;
  if (h.unreadable || !Array.isArray(h.parts)) return { plan: null, parts: [], unreadable: true };
  return { plan: typeof h.plan === 'string' ? h.plan : null, parts: h.parts.filter((k) => typeof k === 'string') };
}

// Why the store is held read-only for everything but the repair:
// [sentences], empty when nothing holds it. Read by truth/store.mjs when a store is opened
// for writing.
export function pendingHold(store) {
  const out = [];
  const journal = journalOf(store.dir);
  if (journal) out.push(`a repair was cut off${journal.plan ? ` (plan ${journal.plan})` : ''}: run "orchard repair ${journal.plan || 'PLAN'} --yes" again to finish it`);
  const hold = holdOf(store.dir);
  if (hold) {
    if (hold.unreadable) out.push(`the list of damaged parts in ${holdFileOf(store.dir)} is not readable: run "orchard repair plan"`);
    const waiting = hold.parts.filter((k) => !isLost(store, k));
    if (waiting.length) out.push(`${waiting.length === 1 ? 'a part is' : `${waiting.length} parts are`} damaged with no proven copy (${waiting.slice(0, 3).join(', ')}${waiting.length > 3 ? ', …' : ''}): repair ${waiting.length === 1 ? 'it' : 'them'} from a proven copy, or two admins sign ${waiting.length === 1 ? 'it' : 'each'} as lost (orchard repair lost)`);
  }
  return out;
}

// ── Problems that a known loss explains ──────────────────────────────────────

// The lost part that explains one problem of verify (truth/verify.mjs), or null.
export function explainedBy(store, problem) {
  if (noRepair(store) || typeof problem !== 'string') return null;
  const broken = /^the log "([^"]+)" is broken at row (\d+)$/.exec(problem);
  if (broken) {
    const rows = damagedRows(store.records, broken[1]);
    if (rows.length && rows.every((n) => isLost(store, `row:${broken[1]}:${n}`))) return `row:${broken[1]}:${rows[0]}`;
    return null;
  }
  const content = /^the content (f_[0-9a-f]{64}) is (damaged|named by a change and is not in the store)/.exec(problem);
  if (content) return isLost(store, `content:${content[1]}`) ? `content:${content[1]}` : null;
  const object = /^the stored object ([fkm]_[0-9a-f]{64}) is damaged/.exec(problem);
  if (object) {
    const kind = { f: 'content', k: 'piece', m: 'list' }[object[1][0]];
    return isLost(store, `${kind}:${object[1]}`) ? `${kind}:${object[1]}` : null;
  }
  return null;
}

// The problems that no known loss explains.
export function unexplained(store, problems) {
  return problems.filter((p) => {
    try {
      return !explainedBy(store, p);
    } catch {
      return true;
    }
  });
}
