// The tool log: one row for every tool call of an AI actor, the
// allowed ones and the denied ones. "Log rows equal tool calls."
//
// The log "tools" is append-only and chained like every log. Like the access log it is a
// log of facts, never content: no argument of a call and no result is in it.
//
//   one row ("tools", format 1):
//     encode([1, time, key, person, actor, entry, named, version, tool, mark, ok, why])
//     time     milliseconds, the time of the server
//     key      the key that called (33 bytes)
//     person   the person word of the builder the call is counted for
//     actor    the key of the AI actor (33 bytes), or null when a person's own key called
//     entry    the entry of the register that was called (33 bytes), or null when what was
//              named is not in the register
//     named    how the caller named it, when it is not in the register: a short word, or ''
//     version  the exact version of the entry, or ''
//     tool     the tool of a Connector or the script of a Skill that was called; '' for a load
//     mark     'reads' | 'changes' as the REGISTER says for that tool (never as the caller
//              says); 'unknown' when the register does not know the tool
//     ok       true: the call was allowed; false: it was denied
//     why      for a denied call the reason as a word (the words of usable, truth/register.mjs,
//              or 'no-grant', 'no-access', 'no-permission', 'unknown-tool', 'failed'; in a run
//              'read-only-phase', and 'run-unknown' when the run cannot be looked up); else ''
//   row key = the person word (so "what did the actors of this builder call" is one look-up)
//
//   format 2: the same twelve fields, and three more (the join key of a call):
//     encode([2, time, key, person, actor, entry, named, version, tool, mark, ok, why,
//             session, run, piece])
//     session  the session of the AI actor the call was made in (33 bytes: the id of its
//              session-start record), or null
//     run      the run of a Playbook the call was made for (33 bytes: the id of its run-open
//              record, in the Playbook store), or null
//     piece    the piece of work of that run (PHASE/PIECE), or ''
//   A row that has none of the three is written in format 1, exactly as before, so every
//   older row and every row without a session reads the same. A row of format 1 reads with
//   session null, run null, piece ''. A program that knows only format 1 refuses a row of
//   format 2 with BAD_FORMAT ("use a newer scion-orchard"); it never misreads it.
//
// This file only encodes and reads. The row is written by one function, logToolCall of
// door/tool-log.mjs, and by nothing else.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { logMemory } from './log-cache.mjs';

export const TOOL_LOG_FORMAT = 2;
export const TOOL_LOG = 'tools';
export const TOOL_MARKS = Object.freeze(['reads', 'changes', 'unknown']);
const WORD = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const NAMED = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}$/;
const VERSION = /^[0-9][0-9a-z.-]{0,39}$/;
// A piece of work of a run, PHASE/PIECE: the same form as PIECE_ID of truth/runs.mjs.
const PIECE = /^[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;

export const isToolWord = (text) => typeof text === 'string' && WORD.test(text);
// How a caller named something that is not in the register, kept only when it is a plain
// short word (never free text).
export const namedWord = (text) => (typeof text === 'string' && NAMED.test(text) ? text : '');

export function encodeToolRow({ time, key, person, actor = null, entry = null, named = '', version = '', tool = '', mark = 'unknown', ok, why = '', session = null, run = null, piece = '' }) {
  if (!Number.isSafeInteger(time)) fail('FAULT', 'a row of the tool log needs its time');
  if (tool !== '' && !WORD.test(tool)) fail('FAULT', 'a tool is named by a short word');
  if (!TOOL_MARKS.includes(mark)) fail('FAULT', 'a tool call reads or changes (or the register does not know the tool)');
  if (why !== '' && !WORD.test(why)) fail('FAULT', 'the reason of a denied tool call is a short word');
  if (version !== '' && !VERSION.test(version)) fail('FAULT', 'the version of an entry is a short word');
  if (named !== '' && !NAMED.test(named)) fail('FAULT', 'what a call named is kept as a short word');
  if (piece !== '' && !PIECE.test(piece)) fail('FAULT', 'a piece of work is named as PHASE/PIECE');
  if (piece !== '' && !run) fail('FAULT', 'a piece of work is written together with its run');
  const row = [time, idToBytes(key, 'key'), String(person || ''), actor ? idToBytes(actor, 'key') : null, entry ? idToBytes(entry, 'record') : null, named, version, tool, mark, Boolean(ok), why];
  if (!session && !run && piece === '') return encode([1, ...row]);
  return encode([2, ...row, session ? idToBytes(session, 'record') : null, run ? idToBytes(run, 'record') : null, piece]);
}

export function decodeToolRow(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || !Number.isSafeInteger(v[0])) fail('DAMAGED', 'a row of the tool log is not readable');
  if (v[0] > TOOL_LOG_FORMAT) fail('BAD_FORMAT', `a row of the tool log has format ${v[0]}`);
  if (v.length !== (v[0] >= 2 ? 15 : 12)) fail('DAMAGED', 'a row of the tool log is not readable');
  const two = v[0] >= 2;
  return {
    time: v[1],
    key: idFromBytes(v[2], 'key'),
    person: v[3],
    actor: v[4] ? idFromBytes(v[4], 'key') : null,
    entry: v[5] ? idFromBytes(v[5], 'record') : null,
    named: v[6],
    version: v[7],
    tool: v[8],
    mark: v[9],
    ok: v[10],
    why: v[11],
    session: two && v[12] ? idFromBytes(v[12], 'record') : null,
    run: two && v[13] ? idFromBytes(v[13], 'record') : null,
    piece: two ? v[14] : '',
  };
}

// The rows of the tool log, oldest first. opts: { after, limit, person }.
export function toolRows(store, opts = {}) {
  const rows = opts.person ? store.records.find(TOOL_LOG, opts.person) : store.records.range(TOOL_LOG, opts.after || 0, opts.limit || 1000);
  const out = rows.map((row) => ({ seq: row.seq, ...decodeToolRow(row.body) }));
  return opts.person ? out.filter((r) => r.seq > (opts.after || 0)).slice(0, opts.limit || 1000) : out;
}

export function toolCallCount(store) {
  return store.records.head(TOOL_LOG).seq;
}

// Who used what: Map person word -> Map entry id -> the time of the last allowed call. Small
// (builders times entries), worked out from the log and kept while the log stands.
const usedOf = logMemory(TOOL_LOG, () => new Map(), (state, row) => {
  let r;
  try {
    r = decodeToolRow(row.body);
  } catch {
    return;
  }
  if (!r.ok || !r.entry || !r.person) return;
  if (!state.has(r.person)) state.set(r.person, new Map());
  state.get(r.person).set(r.entry, r.time);
});

// The entries the AI actors of this builder used: Map entry id -> the time of the last call.
export function usedBy(store, person) {
  return new Map(usedOf(store).get(person) || []);
}
