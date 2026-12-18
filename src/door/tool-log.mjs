// The door's side of the tool log: THE ONE FUNCTION that writes a row, and
// the ask that reads the rows. What a row holds: truth/tool-log.mjs.
//
//   logToolCall(store, call, now) -> { ok, why, mark, entry, version, seq, session, run, piece }
//     call: {
//       key      the key id of the caller (the AI actor; y_…). It must be a registered key.
//       entry    the id of the entry of the register that is called, or null
//       named    how the caller named the thing, when it is not in the register (a word)
//       tool     the tool of a Connector, or the script of a Skill; '' or nothing for a load
//       ok       true when the session allowed the call, false when it denied it
//       why      for a denied call: the reason as a word ('blocked', 'not-in-register',
//                'hash-changed', 'not-reviewed', 'not-picked', 'no-actor', 'no-grant',
//                'no-access', 'no-permission', 'unknown-tool', 'failed')
//       session  THE JOIN KEY (all three optional): the session the call was made in (r_…),
//       run      the run of a Playbook it was made for (r_…, its run-open record),
//       piece    and the piece of work of that run (PHASE/PIECE; only with its run).
//                door/sessions.mjs decides them on the server; this function checks only
//                their form and writes them. A row without them is written as before.
//     }
//   The session and the tool server call it once for EVERY tool call, after
//   the call or after its refusal: log rows equal tool calls. The row never holds an
//   argument or a result of the call.
//
//   What the function decides by itself, whatever the caller says:
//     - the builder and the actor: from the key register (the person of the key);
//     - the version: from the entry of the register;
//     - "reads" or "changes": the mark the REGISTER holds for that tool. A tool of a
//       Connector that the register does not know has no mark, so a call of it that was
//       handed in as allowed is written as DENIED ('unknown-tool') and answered so: a tool
//       with no "reads" or "changes" mark does not run;
//     - an "allowed" call of something that is not in the register is written as denied
//       ('not-in-register') and answered so.
//   A call that was denied because the content no longer matches its hash, or because the
//   entry is blocked, also writes a row of the admin log with an alert for the owner and
//   the auditor (a changed tool and a use of a blocked one are never silent). The notice
//   for the builder ("a blocked entry stopped") is worked out from the records by the
//   source of notices "register" (door/register.mjs).
//
// Ask:
//   tools.log { all?, person?, after?, limit? }   the rows: your own (the calls of your AI
//                actors); with all or another person: the owner, an admin, the auditor

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { entryOf, toolOf } from '../truth/register.mjs';
import { isPerson } from '../truth/people.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { registerOf } from '../truth/registry.mjs';
import { TOOL_LOG, encodeToolRow, isToolWord, namedWord, toolRows } from '../truth/tool-log.mjs';
import { logAct } from './admin-log.mjs';
import { defineAsk } from './asks.mjs';
import { writable } from './door.mjs';

const LOUD = Object.freeze(['hash-changed', 'blocked']);

// THE OWN TOOLS OF AN AGENT: what the agent does with its own means (it
// runs a command, it edits a file) and what is not in the register. A row of such a call
// holds no entry; "named" is "own:NAME" (only an own tool is written so: a register call
// whose words start like that keeps no words), "tool" is NAME, and "mark" is the mark the
// caller reported, "reads" or "changes" (there is no register to ask).
export const OWN_PREFIX = 'own:';
export const OWN_MARKS = Object.freeze(['reads', 'changes']);
export const ownOf = (row) => (!row.entry && typeof row.named === 'string' && row.named.startsWith(OWN_PREFIX) ? row.named.slice(OWN_PREFIX.length) : null);
const registerNamed = (text) => {
  const word = namedWord(text);
  return word === 'own' || word.startsWith(OWN_PREFIX) ? '' : word;
};

export function logToolCall(store, call, now) {
  writable(store);
  if (!Number.isSafeInteger(now)) fail('USAGE', 'a tool call is written down with the time of the server');
  if (!call || typeof call !== 'object') fail('FAULT', 'a tool call is handed in as { key, entry, tool, ok, why }');
  const who = isId(call.key, 'key') ? registerOf(store).get(call.key) : null;
  if (!who) fail('NOT_ALLOWED', 'a tool call is made with a registered key');
  // AN OWN TOOL of the agent: no entry of the register; the row
  // holds its short name as the tool and as "own:NAME", and the mark the caller gave.
  const own = call.own === undefined || call.own === null ? null : call.own;
  if (own !== null && !isToolWord(own)) fail('USAGE', 'an own tool is named by a short word: small letters, digits, dot, dash or underscore');
  if (own !== null && !OWN_MARKS.includes(call.mark)) fail('USAGE', 'an own tool is marked "reads" or "changes"');
  const e = own === null && isId(call.entry, 'record') ? entryOf(store, call.entry) : null;
  const tool = own !== null ? own : call.tool === undefined || call.tool === null ? '' : call.tool;
  if (tool !== '' && !isToolWord(tool)) fail('USAGE', 'a tool is named by a short word: small letters, digits, dot, dash or underscore');
  let ok = call.ok === true;
  let why = ok ? '' : isToolWord(call.why) ? call.why : 'failed';
  const known = e && tool ? toolOf(e, tool) : null;
  const mark = own !== null ? call.mark : known ? known.mark : 'unknown';
  // (An own tool is judged by the caller: door/sessions.mjs, with the list of the rule book
  // and the phase of a run. It has no entry and no register mark to check here.)
  if (own === null && ok && !e) {
    ok = false;
    why = 'not-in-register';
  } else if (own === null && ok && e.kind === 'connector' && !known) {
    ok = false;
    why = 'unknown-tool';
  }
  // The join key: only its form is checked here (door/sessions.mjs judged it).
  const session = call.session === undefined || call.session === null ? null : call.session;
  const run = call.run === undefined || call.run === null ? null : call.run;
  const piece = call.piece === undefined || call.piece === null ? '' : call.piece;
  if (session !== null && !isId(session, 'record')) fail('FAULT', 'the session of a tool call is named by its id (r_…)');
  if (run !== null && !isId(run, 'record')) fail('FAULT', 'the run of a tool call is named by its id (r_…)');
  if (piece !== '' && run === null) fail('FAULT', 'the piece of work of a tool call is written together with its run');
  const row = encodeToolRow({
    time: now,
    key: who.id,
    person: who.person,
    actor: who.kind === 'actor' ? who.id : null,
    entry: e ? e.id : null,
    named: own !== null ? `${OWN_PREFIX}${own}` : e ? '' : registerNamed(call.named),
    version: e ? e.version : '',
    tool,
    mark,
    ok,
    why,
    session,
    run,
    piece,
  });
  const w = writerOf(store);
  let seq = 0;
  w.transaction(() => {
    seq = w.append(TOOL_LOG, who.person, row).seq;
    if (!ok && LOUD.includes(why)) {
      const about = { tool: tool || 'load', why };
      if (e) about.entry = e.id;
      logAct(store, 'tool-denied', now, [who.id], about, [{ kind: why === 'blocked' ? 'tool-blocked-called' : 'tool-hash-changed', to: ['owner', 'auditor'] }]);
    }
  });
  return { ok, why, mark, entry: e ? e.id : null, version: e ? e.version : '', seq, session, run, piece: piece || null };
}

// ── tools.log ────────────────────────────────────────────────────────────────

const MAX_ROWS = 1000;

defineAsk('tools.log', {
  by: 'person',
  run(ctx, args) {
    const top = ctx.who.id === ctx.register.owner || ctx.who.roles.includes('admin') || ctx.who.roles.includes('auditor');
    const all = args.all === true;
    const person = args.person === undefined || args.person === null ? null : args.person;
    if (person !== null && !isPerson(person)) fail('USAGE', 'a builder is named by their person word');
    const limit = Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, MAX_ROWS) : 200;
    const after = Number.isSafeInteger(args.after) && args.after > 0 ? args.after : 0;
    const whose = all ? null : person || ctx.person;
    if ((all || whose !== ctx.person) && !top) fail('NOT_ALLOWED', 'you see the tool calls of your own AI actors; the owner, an admin and the auditor see every row');
    // The one read check: the whole log by role, one's own rows as one's own.
    if (whose === ctx.person && !all) ctx.read({ kind: 'log', id: TOOL_LOG, owner: ctx.person });
    else ctx.read({ kind: 'log', id: TOOL_LOG });
    let rows = toolRows(ctx.store, whose ? { person: whose, after, limit: MAX_ROWS * 50 } : { after, limit });
    if (whose) rows = rows.slice(-limit);
    return {
      all,
      person: whose,
      rows: rows.map((r) => {
        const e = r.entry ? entryOf(ctx.store, r.entry) : null;
        const own = ownOf(r);
        return { seq: r.seq, time: r.time, person: r.person, actor: r.actor, key: r.key, entry: r.entry, kind: e ? e.kind : own !== null ? 'own' : null, name: e ? e.name : own !== null ? own : r.named || null, version: r.version || null, tool: r.tool || null, mark: r.mark, ok: r.ok, why: r.why || null, own: own !== null, session: r.session, run: r.run, piece: r.piece || null };
      }),
    };
  },
});
