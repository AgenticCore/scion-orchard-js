// The session flow: what the AI tool server (tool-server.mjs) and the
// command "session event" do at each event of the session of an AI actor.
//
// THE EVENT LIST THIS FILE IS BUILT AGAINST is the list of events below, with
// the event names of the owner's picture. THE EXACT FIELDS OF A REAL AGENT'S EVENTS WERE NOT
// READ: reading them is network use, which the owner decides on at the end of the stage. So
// nothing here takes the fields of a real event in: each event is a word, with the few
// values Orchard itself needs (an entry, a tool, a helper, a text). Whatever a company's own agent hands over is
// turned into these by the company's own programs: Orchard brings none.
//
// NOTHING IS ENFORCED IN THIS FILE. It only sends signed requests of the key of the AI actor
// to the door (door/sessions.mjs), where every rule is judged and every row is written; on
// a clone the same requests go to the server. A session that is left out here, a program of
// the company that is switched off, a tool server that is changed: the server still refuses
// a call without a grant, a call of an entry outside the register and a read outside the
// builder's reach.
//
//   Event of the table              What is sent                          Who judges
//   ─────────────────────────────────────────────────────────────────────────────────────────
//   Session Start                   session-start { grant } (begin)       the live grant, used
//                                   then session.now                      once; the Plugins by
//                                                                         their hash; the count
//                                                                         and the notes
//   UserPromptSubmit                session.now (the session is open?)    the grant
//   PreToolUse                      session.check                         register, grant, mark
//   PermissionRequest               session-ask (what: call)              the builder answers:
//   Permission denied               (the row of session.check)            approval-decide
//   Tool executes                   the tool itself; its reads through    the one read check
//                                   session.read
//   Elicitation                     session-ask (what: question)          the builder answers
//   PostToolUse / Failure           session.done                          one row of the tool log
//   PostToolBatch                   each call its own check and done      (nothing is batched)
//   SubagentStart / Stop            session-helper { on }                 inside the session
//   TeammateIdle                    session-helper { on: false } for all
//   Stop / StopFailure              session-hand (stop / failure)         a card for the builder
//   PreCompact                      keepInWorkspace (workspace-save),     the workspace
//                                   a text or a state card
//   PostCompact ("compacted")       session-mark, then session.card and   the one read check
//                                   graph.context: the card handed back
//   SessionEnd                      session-end                           the grant is spent
//   Notification (side event)       session-hand (notice)                 a card for the builder
//   An own tool of the agent        session.check / session.done with     the rule book list
//   (not in the register)           { own, mark }; its text: session-mark "actors.own_tools",
//                                                                         the phase of a run
//   Settings changed, a call the    session-mark (settings, declined,     recorded; settings:
//   agent refused, a task done, a   task-done, instructions)              an alert to the owner
//   file of instructions loaded                                           and the auditor
// THE SESSION IS JOINED TO THE RUN (door/runs.mjs). The builder behind the
// actor is the allotted builder of the piece of work, and the door holds that:
//   Session Start, UserPromptSubmit  run.mine: the exact version of the Playbook, the phase
//                                   and the piece this actor is at work on (handed over
//                                   beside session.now, as "work")
//   TaskCreated                     a piece is opened by a command of the BUILDER (the act
//                                   piece-open); the event "task" shows the actor what is open
//   PreToolUse                      session.check also asks the limits of the Playbook: a
//                                   read-only phase, a kind of action that needs an approval
//   TaskCompleted                   piece-check { met }: the "done when" line is checked by
//                                   the actor; not met: the loop goes on (link.pieceCheck,
//                                   or the command "piece check" with the key of the actor)
//   Stop                            the result waits for the judgment of the builder, which
//                                   is the builder's own record (approval-decide)
// A change of the settings of the agent is the event "settings" (above). A change of the
// settings of Orchard itself is a new version of the rule book (the owner's).

import { randomBytes } from 'node:crypto';
import { OrchardError, fail } from '../base/errors.mjs';
import { idToBytes, isId } from '../base/hash.mjs';
import { actOf } from '../door/acts.mjs';
import '../door/areas.mjs';
import { ask as askDoor, makeAsk } from '../door/asks.mjs';
import { stageBytes } from '../door/intake.mjs';
import { makeRequest } from '../door/request.mjs';
import { CARD_NAME, MAX_SOURCES_HANDED, cardText } from '../door/sessions.mjs';
import { actorOf, liveGrant } from '../truth/actors.mjs';
import { SOURCE_CLASSES } from '../truth/labels.mjs';
import { readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { openSessionOf, sessionOfGrant } from '../truth/sessions.mjs';
import { packEntry } from '../truth/workspace.mjs';

// The name under which the AI tool server stands in the register. A company writes that
// Connector definition itself ("orchard tools list" prints its tool lines) and enters it
// like every other Connector: reviewed by two reviewers, pinned to its hash, picked by a
// Director. Until then no tool of the server runs. Orchard brings no file of it.
export const ORCHARD_CONNECTOR = Object.freeze({ kind: 'connector', name: 'orchard', version: '1.0.0' });

// The events the command "session event" takes, each with the event of the table it stands for.
export const EVENTS = Object.freeze({
  start: 'Session Start',
  prompt: 'UserPromptSubmit',
  load: 'a Skill or a Plugin is loaded (instructions loaded)',
  'pre-tool': 'PreToolUse',
  permission: 'PermissionRequest',
  question: 'Elicitation',
  'post-tool': 'PostToolUse / Failure',
  task: 'TaskCreated (in a run: the pieces of work that are open for this AI actor)',
  'helper-start': 'SubagentStart',
  'helper-stop': 'SubagentStop',
  idle: 'TeammateIdle',
  stop: 'Stop / StopFailure',
  notice: 'Notification',
  compact: 'PreCompact (before the long memory is shortened)',
  compacted: 'PostCompact (the long memory was shortened): recorded; the state card comes back, with a small piece of the graph',
  settings: 'the settings of the agent changed: recorded, and the owner and the auditor are told',
  declined: 'the agent itself refused a call (of an entry of the register, or of an own tool): recorded, with the reason',
  'task-done': 'a task of the agent is done (in a run it may name the piece of work; the "done when" line is checked with piece check)',
  instructions: 'a file of instructions was loaded (a file of the agent, named by its path)',
  end: 'SessionEnd',
});

const MAX_TEXT = 64 * 1024;
const MAX_SOURCES = 1000;
const CHUNK = 5000;
const MOMENT_TEXT = 2000; // letters of a text of a moment (what an own tool does, a reason)
const PATH_TEXT = 1024; // letters of the path of a file of instructions
const CARD_BUDGET = 800; // tokens of the piece of the graph handed back with the state card
const refusal = (err) => err instanceof OrchardError && err.code !== 'FAULT';

// A typed text of the actor (a result, a question), kept as a content of the store so that
// it is scanned for secrets and can be hidden. Returns the 33 bytes of its id.
function textBytes(store, signer, text, what, now) {
  if (typeof text !== 'string' || !text.trim()) fail('USAGE', `${what} is needed`);
  if (Buffer.byteLength(text) > MAX_TEXT) fail('TOO_BIG', `${what} is at most ${MAX_TEXT} bytes`);
  const out = stageBytes(store, Buffer.from(text.trim(), 'utf8'), { path: `(${what})`, now, who: signer.keyId });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : out.held === 'too-large' ? 'TOO_BIG' : 'SECRET', `${what} was not taken (${out.held}); say it without what must not be kept`);
  if (out.masked && out.masked.length) fail('SECRET', `${what} holds a secret-looking value (${out.masked[0].rule}); say it without the secret`);
  store.flush();
  return idToBytes(out.id, 'content');
}

// A typed text of a moment of the session (what an own tool does, a reason, a path): cut to
// `max` letters and passed through the intake of the door like every content, so a secret
// value in it is masked (the rule book may say "hold" instead: then nothing is kept, and
// the answer says so). Returns { bytes: the 33 bytes of its id, masked: [rules] } or
// { bytes: null, held }.
function maskedText(store, signer, text, what, now, max = MOMENT_TEXT) {
  if (typeof text !== 'string' || !text.trim()) fail('USAGE', `${what} is needed`);
  const cut = [...text.trim()].slice(0, max).join('');
  const out = stageBytes(store, Buffer.from(cut, 'utf8'), { path: `(${what})`, now, who: signer.keyId });
  if (out.held) return { bytes: null, held: out.held };
  store.flush();
  return { bytes: idToBytes(out.id, 'content'), masked: (out.masked || []).map((m) => m.rule), cut: cut.length < text.trim().length };
}

// What a call names, as the arguments of session.check and session.done.
function callArgs(call) {
  const args = {};
  // The piece of work the call is made for (the join key of its row; door/sessions.mjs).
  if (typeof call.piece === 'string' && call.piece) args.piece = call.piece;
  if (typeof call.run === 'string' && call.run) args.run = isId(call.run, 'record') ? idToBytes(call.run, 'record') : call.run;
  if (typeof call.own === 'string') {
    args.own = call.own;
    if (call.mark) args.mark = call.mark;
    if (call.helper) args.helper = call.helper;
    return args;
  }
  if (typeof call.entry === 'string' && isId(call.entry, 'record')) args.entry = idToBytes(call.entry, 'record');
  else {
    if (call.kind) args.kind = call.kind;
    if (call.name) args.name = call.name;
    if (call.version) args.version = call.version;
  }
  if (call.tool) args.tool = call.tool;
  if (call.hash) args.hash = call.hash;
  if (call.expect) args.expect = call.expect;
  if (call.helper) args.helper = call.helper;
  return args;
}

// "name@version", with the kind in front where it is given (skill:name@1.0.0), or an id.
export function entryWords(text) {
  if (isId(text, 'record')) return { entry: text };
  const m = /^(?:(skill|connector|plugin):)?([a-z0-9][a-z0-9-]{0,39})@([0-9][0-9a-z.-]{0,39})$/.exec(String(text));
  // What names no entry at all is still checked (and refused, and logged) under the words given.
  if (!m) return { name: String(text).slice(0, 60) };
  return m[1] ? { kind: m[1], name: m[2], version: m[3] } : { name: m[2], version: m[3] };
}

// ══ WHAT MUST BE KEPT IS IN THE WORKSPACE ═════════════════════════════════
// THE ONE PLACE where the session hands its notes to the workspace: the act workspace-save
// of door/workspace.mjs, as a memory entry of this actor, private to the builder behind it,
// with THE SOURCES THIS SESSION READ (so that its label is the tightest class of what it was
// made from, and it is readable only with the right to those sources).
//   sources: [{ cls, store, content, path, change }] as the session collected them.
//   card: a state card { goal, now, next, pieces } (door/sessions.mjs, cleanCard) in the
//   place of the text: kept as the memory entry named "state-card".
export function keepInWorkspace(store, signer, { text: given, name: asked, card, sources }, now) {
  const act = actOf('workspace-save');
  if (!act) fail('UNKNOWN', 'the workspace is not part of this program yet; nothing was kept');
  const hasCard = card !== undefined && card !== null;
  if (hasCard && given !== undefined && given !== null) fail('USAGE', 'keep either a text or a state card, not both in one entry');
  if (hasCard && asked !== undefined && asked !== null && asked !== CARD_NAME) fail('USAGE', `a state card is kept under the name "${CARD_NAME}"; leave the name out`);
  // (The card is checked before anything else, so a wrong card stores nothing.)
  const text = hasCard ? cardText(card) : given;
  const name = hasCard ? CARD_NAME : asked;
  // (On a clone the actor register is asked of the server: a clone holds no log of the ledger.)
  const actor = store.replica ? askDoor(store, makeAsk(signer, store.id, 'session.mine', {}, now), now).actor : actorOf(store, signer.keyId);
  if (!actor || !actor.person) fail('NOT_ALLOWED', 'only an AI actor of the actor register keeps something in the workspace of its builder');
  if (typeof text !== 'string' || !text.trim()) fail('USAGE', 'say what is to be kept: a text, or a state card');
  const packed = packEntry({ kind: 'memory', person: actor.person, salt: randomBytes(16).toString('hex'), text });
  const out = stageBytes(store, packed, { path: '(a workspace entry)', now, who: signer.keyId });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : out.held === 'too-large' ? 'TOO_BIG' : 'SECRET', `the text was not taken (${out.held}); write it without what must not be kept`);
  if (out.masked && out.masked.length) fail('SECRET', `the text holds a secret-looking value (${out.masked[0].rule}); write it without the secret`);
  store.flush();
  const list = (sources || []).slice(0, MAX_SOURCES).map((s) => [s.cls, idToBytes(s.store, 'record'), idToBytes(s.content, 'content'), s.path, idToBytes(s.change, 'change')]);
  const payload = { kind: 'memory', content: idToBytes(out.id, 'content'), name: name || null, actor: actor.name, sources: list, at: now };
  return act(store, makeRequest(signer, 'workspace-save', store.id, payload), now);
}
// ═════════════════════════════════════════════════════════════════════════════════════════

// The link of one AI actor to its session. signer: the key of the actor; clock: () => ms.
export function sessionLink(store, signer, clock) {
  if (!signer || typeof signer.keyId !== 'string' || typeof signer.sign !== 'function') fail('USAGE', 'a session is the session of an AI actor: it is handed the key of the actor');
  const self = signer.keyId;
  const time = () => {
    const t = clock();
    if (!Number.isSafeInteger(t) || t < 0) fail('FAULT', 'the clock of the session did not give a time in whole milliseconds');
    return t;
  };
  const ask = (q, args = {}) => {
    const t = time();
    return askDoor(store, makeAsk(signer, store.id, q, args, t), t);
  };
  const send = (kind, request, t) => {
    const act = actOf(kind);
    if (!act) fail('FAULT', `the act "${kind}" is not defined`);
    return act(store, request, t);
  };
  const rid = (id) => idToBytes(id, 'record');

  let current = null; // { id, grant }: the session this link started or joined
  let lastWhy = null; // why the last start was refused, in words
  let readRefused = false; // a read of the call that runs now was refused
  const sources = new Map(); // what this session read: 'path|content' -> source

  // ON A CLONE. A clone holds none of the logs of the ledger (the grants, the
  // sessions, the actor register): what this file reads of them on a store of this machine
  // it asks of the server there (the ask session.mine, door/sessions.mjs), with the same
  // answer. Everything it sends was forwarded already (asks and acts forward by themselves).
  const far = Boolean(store.replica);
  const standing = (persons) => ask('session.mine', persons ? { persons } : {});
  const open = () => (far ? standing().open : openSessionOf(store, self, time()));
  const mine = () => {
    if (!current) return null;
    const x = open();
    if (x && x.id === current.id) return current;
    current = null;
    return null;
  };

  // Starts a session with the live grant. Refused (here already, and by the door) without a
  // live grant and for a grant that started a session before.
  function begin() {
    const t = time();
    const m = far ? standing() : null;
    const g = far ? m.grant : liveGrant(store, self, t);
    if (!g) fail('NOT_ALLOWED', 'no session starts: this AI actor has no live grant from the builder behind it, and an AI actor has no access of its own. The builder gives one: orchard grant give');
    if (far ? m.used : sessionOfGrant(store, g.id, t)) fail('STALE', `no session starts: the grant ${g.id} started a session already. A session that starts again gets a new grant from the builder behind the actor (orchard grant give); the old one is refused`);
    const out = send('session-start', makeRequest(signer, 'session-start', store.id, { grant: rid(g.id), at: t }), t);
    current = { id: out.session, grant: g.id };
    lastWhy = null;
    sources.clear();
    return out;
  }

  const link = {
    self,
    get session() {
      return current ? current.id : null;
    },
    get why() {
      return lastWhy;
    },

    // SESSION START, as the AI tool server does it: a new start is a new session. A session
    // of this actor that is still open (the process before this one went away without its
    // end) is ended first, and its grant with it; the builder then gives a new grant.
    start() {
      current = null;
      const before = open();
      if (before) {
        const t = time();
        send('session-end', makeRequest(signer, 'session-end', store.id, { session: rid(before.id), at: t }), t);
      }
      try {
        const out = begin();
        return { started: true, ...out };
      } catch (err) {
        if (!refusal(err)) throw err;
        lastWhy = before ? `a session of this AI actor was still open (${before.id}); this is a new start, so it was ended, and its grant with it. A session that starts again gets a new grant from the builder behind the actor (orchard grant give)` : err.message;
        return { started: false, why: lastWhy, code: err.code };
      }
    },

    // Before a call: this link's session if it is still open; else a new one, when the
    // builder gave a new grant meanwhile. Returns the session id or null (lastWhy says why).
    ensure() {
      if (mine()) return current.id;
      try {
        begin();
      } catch (err) {
        if (!refusal(err)) throw err;
        lastWhy = err.message;
      }
      return current ? current.id : null;
    },

    // For the command "session event" (another process than the tool server): the open
    // session of this actor, as the records say. It starts nothing.
    join() {
      const x = open();
      if (!x) fail('NOT_ALLOWED', 'this AI actor has no open session. The AI tool server (orchard tools serve) starts it, with a live grant of the builder behind the actor (orchard grant give)');
      current = { id: x.id, grant: x.grant };
      return current.id;
    },

    // What the session is handed at its start: the count, the notes (data), the Plugins.
    now() {
      return ask('session.now', {});
    },

    // The To-do board of the builder, asked of the server (for a clone: the tool orchard_board).
    board(args) {
      return ask('session.board', args || {});
    },
    // On a clone, which holds no log of the forgettings: the person words of `persons` that
    // show as "name removed", each with the text the server shows for it ({ word: text }).
    // On a store of this machine: null (truth/persons.mjs answers there).
    removed(persons) {
      if (!far) return null;
      const words = [...new Set(persons.filter((w) => typeof w === 'string' && w))];
      return words.length ? standing(words).removed : {};
    },

    // IN A RUN: the pieces of work this actor is at, each with the exact
    // version of its Playbook, its phase, its "done when" line and the limits of the phase.
    // A store that is no Playbook store answers with no piece.
    work() {
      return ask('run.mine', {});
    },

    // TASK COMPLETED, in a run: the "done when" line of a piece is checked. met false: the
    // loop goes on. met true: the result is handed to the allotted builder, who judges it.
    //   check: { run, piece, met, options: [words], artifacts: [{ store, artifact }], note }
    pieceCheck(check) {
      link.ensureOpen();
      const t = time();
      const payload = {
        run: rid(check.run),
        piece: check.piece,
        met: check.met === true,
        options: Array.isArray(check.options) ? check.options : [],
        artifacts: (check.artifacts || []).map((a) => [rid(a.store), rid(a.artifact)]),
        note: typeof check.note === 'string' && check.note.trim() ? textBytes(store, signer, check.note, 'the note of the check', t) : null,
        at: t,
      };
      return send('piece-check', makeRequest(signer, 'piece-check', store.id, payload), t);
    },

    // PRE TOOL USE. { ok, why, says, entry, mark, permission, asked }. When the builder must
    // be asked and was not yet, the request is sent in the same breath (PermissionRequest).
    check(call) {
      const out = ask('session.check', callArgs(call));
      if (!out.ok && out.ask && out.entry && out.session) {
        try {
          const t = time();
          const asked = send('session-ask', makeRequest(signer, 'session-ask', store.id, { session: rid(out.session), entry: rid(out.entry), tool: out.tool || '', what: 'call', text: null, at: t }), t);
          return { ...out, permission: asked.approval, asked: true };
        } catch (err) {
          if (!refusal(err)) throw err;
          return { ...out, asked: false, says: `${out.says} (the request to the builder was not taken: ${err.message})` };
        }
      }
      return { ...out, asked: false };
    },

    // PERMISSION REQUEST, when the agent itself asks: the builder is asked about this call.
    permission(call) {
      const out = link.check(call);
      if (out.ok) return { ...out, state: 'yes' };
      return { ...out, state: out.why === 'no-permission' ? (out.asked || out.permission ? 'asked' : 'no') : 'refused' };
    },

    // POST TOOL USE / FAILURE: the row of the tool log.
    done(call, ok, why) {
      const args = { ...callArgs(call), ok: ok === true };
      if (!ok && why) args.why = why;
      return ask('session.done', args);
    },

    // ELICITATION: a question that is a decision goes to the builder.
    question(text, entry) {
      const id = link.ensureOpen();
      const t = time();
      const payload = { session: rid(id), entry: entry ? rid(entry) : null, tool: '', what: 'question', text: textBytes(store, signer, text, 'the question', t), at: t };
      return send('session-ask', makeRequest(signer, 'session-ask', store.id, payload), t);
    },

    // SUBAGENT START / STOP: a helper works under the identity and the grant of this actor.
    helper(name, on) {
      const id = link.ensureOpen();
      const t = time();
      return send('session-helper', makeRequest(signer, 'session-helper', store.id, { session: rid(id), helper: name, on: on === true, at: t }), t);
    },

    // TEAMMATE IDLE: every helper of the session stops.
    idle() {
      const x = open();
      if (!x) return { stopped: [] };
      const stopped = [];
      for (const name of x.helpers) {
        link.helper(name, false);
        stopped.push(name);
      }
      return { session: x.id, stopped };
    },

    // STOP / STOP FAILURE / a notification: handed to the builder (a card on their board).
    hand(what, text) {
      const id = link.ensureOpen();
      const t = time();
      const payload = { session: rid(id), what, text: typeof text === 'string' && text.trim() ? textBytes(store, signer, text, 'what is handed to the builder', t) : null, at: t };
      return send('session-hand', makeRequest(signer, 'session-hand', store.id, payload), t);
    },

    // PRE COMPACT: what must be kept goes to the workspace, with what this session read.
    // card: a state card in the place of the text.
    // WHAT THE SESSION WAS HANDED BACK: the moments "compacted"
    // of this session handed the agent a piece of the graph and a state card; their sources
    // are taken in first (the ask session.handed, through the one read check), so that what
    // is kept carries their label. When a moment could not work them all out, nothing is
    // kept: fail closed, never a weaker label.
    keep(text, name, card) {
      link.ensureOpen();
      link.takeHanded();
      return keepInWorkspace(store, signer, { text, name, card, sources: [...sources.values()] }, time());
    },
    takeHanded() {
      const h = ask('session.handed', {});
      if (h.unsure) fail('NOT_ALLOWED', 'nothing is kept: after the long memory was shortened, this session was handed a piece of the graph (the event "compacted") whose files could not all be worked out, so the label of what would be kept is not known, and a weaker label is never given. Keep it in a new session: the builder behind this AI actor gives a new grant (orchard grant give)');
      for (const s of h.sources || []) {
        const key = s.store === store.id ? `${s.path}|${s.content}` : `${s.store}|${s.path}|${s.content}`;
        if (sources.has(key)) continue;
        if (sources.size >= MAX_SOURCES) fail('NOT_ALLOWED', `nothing is kept: this session read or was handed more than ${MAX_SOURCES} files, so the label of what would be kept cannot be carried whole. Keep it in a new session: the builder behind this AI actor gives a new grant (orchard grant give)`);
        sources.set(key, { cls: s.cls, store: s.store, content: s.content, path: s.path ?? null, change: s.change ?? null });
      }
      return h;
    },

    // A RECORDED MOMENT of the session (the act session-mark of door/sessions.mjs).
    //   what: compacted | settings | declined | task-done | instructions | own-tool
    //   m: { entry, own, mark, tool, text, run, piece }; text: the bytes of a content id
    mark(what, m = {}) {
      const id = link.ensureOpen();
      const t = time();
      const payload = { session: rid(id), what, entry: m.entry ?? null, own: m.own ?? null, mark: m.mark ?? null, tool: m.tool ?? null, text: m.text ?? null, run: m.run ? rid(m.run) : null, piece: m.piece ?? null, sources: m.sources ?? null, unsure: m.unsure ?? null, at: t };
      return send('session-mark', makeRequest(signer, 'session-mark', store.id, payload), t);
    },

    // The latest state card of this actor (this session or the one before), asked of the
    // server through the one read check. Its keeping time starts again: it was used.
    card() {
      link.ensureOpen();
      const out = ask('session.card', {});
      if (out.entry) {
        try {
          const t = time();
          send('workspace-use', makeRequest(signer, 'workspace-use', store.id, { entry: rid(out.entry), at: t }), t);
        } catch (err) {
          if (!refusal(err)) throw err;
        }
      }
      return out;
    },

    // SESSION END: the grant is spent. Nothing is sent when no session is open.
    end() {
      const x = current ? open() : null;
      const id = x && x.id === current.id ? x.id : null;
      current = null;
      if (!id) return { ended: false };
      const t = time();
      const out = send('session-end', makeRequest(signer, 'session-end', store.id, { session: rid(id), at: t }), t);
      return { ended: true, ...out };
    },

    ensureOpen() {
      const id = mine() ? current.id : null;
      if (!id) fail('NOT_ALLOWED', lastWhy || 'this AI actor has no open session');
      return id;
    },

    // ── The reads of a tool: each through the one read check, on the server ──
    // A point: { kind, id, folder?, team? }.
    read(...points) {
      try {
        ask('session.read', { mode: 'read', points: points.map(wirePoint) });
      } catch (err) {
        if (err instanceof OrchardError && err.code === 'NOT_ALLOWED') readRefused = true;
        throw err;
      }
    },
    // Which of these points may be read: a list of true and false. filter: each yes is a
    // read and a row of the access log. may: asked without a read (to count), nothing logged.
    filter: (points) => many('filter', points),
    may: (points) => many('may', points),
    takeReadRefused() {
      const was = readRefused;
      readRefused = false;
      return was;
    },

    // THE GRAPH TOOLS (front/tools.mjs): one ask of the knowledge graph, signed with the key
    // of the actor like every ask of this link. The ask passes whatever it hands out through
    // the one read check by itself, as the actor, inside its grant and never beyond its
    // builder, and writes the rows of the access log (graph/knowledge.mjs, graph/notes.mjs).
    // Only the asks of the list below; nothing else is asked through here.
    graph(q, args) {
      if (!GRAPH_ASKS.includes(q)) fail('FAULT', `"${String(q).slice(0, 60)}" is not an ask of the graph tools`);
      link.ensureOpen();
      try {
        return ask(q, args || {});
      } catch (err) {
        if (err instanceof OrchardError && err.code === 'NOT_ALLOWED') readRefused = true;
        throw err;
      }
    },

    // A file this session read: kept for the label of what the actor keeps.
    source(path, content, change) {
      if (sources.size >= MAX_SOURCES || typeof path !== 'string' || !isId(content, 'content') || !isId(change, 'change')) return;
      const cls = SOURCE_CLASSES.includes(store.genesis.cls) ? store.genesis.cls : SOURCE_CLASSES[0];
      sources.set(`${path}|${content}`, { cls, store: store.id, content, path, change });
    },
    get sources() {
      return sources.size;
    },
  };

  function many(mode, points) {
    const yes = [];
    for (let i = 0; i < points.length; i += CHUNK) yes.push(...ask('session.read', { mode, points: points.slice(i, i + CHUNK).map(wirePoint) }).yes);
    return yes;
  }

  return link;
}

// The asks of the knowledge graph that the graph tools send (link.graph).
const GRAPH_ASKS = Object.freeze(['graph.search', 'graph.explain', 'graph.trace', 'graph.context', 'graph.affected', 'notes.links', 'notes.backlinks', 'notes.stale']);

const wirePoint = (p) => {
  const out = { kind: p.kind, id: String(p.id) };
  if (typeof p.folder === 'string' && p.folder) out.folder = p.folder;
  if (typeof p.team === 'string' && p.team) out.team = p.team;
  return out;
};

// ── The state card handed back ────────────────────────────
// After the long memory was shortened: the latest state card of this actor (link.card, the
// ask session.card), and a small piece of the graph around the pieces it names, asked as the
// graph tools ask it (graph.context with own: true, through link.graph: every piece through
// the one read check, as the actor). What was left out is said: a piece that is not found
// or may not be read, and what the budget left out.
//
// WHAT WAS HANDED BACK IS WRITTEN DOWN. The command line is not the
// tool server, so it notes no source of the session itself. So handBack also works out the
// sources of what it hands the agent: the files the context names (path, content id, and the
// change of the line, as link.source keeps them, worked out as front/tools.mjs noteSources
// does) and the sources the state card was made from. The moment "compacted" records them
// through the door, and the tool server takes them in before its next keep (link.keep).
// unsure: true when they could not all be worked out (the line has no head, a file the
// context names is not found at it, an answer too large to walk, more than the bound): the
// next keep of the session then FAILS CLOSED. Returns { shown, sources (the wire form),
// unsure }.
const SOURCE_WALK = 20000;

function handedSources(store, line, contexts, cardSources) {
  const cls = SOURCE_CLASSES.includes(store.genesis.cls) ? store.genesis.cls : SOURCE_CLASSES[0];
  const list = new Map();
  let unsure = false;
  for (const s of cardSources || []) list.set(`${s.store}|${s.path || ''}|${s.content}`, s);
  if (contexts.length) {
    let ref = null;
    try {
      ref = readRef(store, line);
    } catch {
      ref = null;
    }
    const paths = new Set();
    let seen = 0;
    const walk = (v) => {
      if (v === null || typeof v !== 'object') return;
      seen += 1;
      if (seen > SOURCE_WALK) {
        unsure = true;
        return;
      }
      if (Array.isArray(v)) return v.forEach(walk);
      for (const [key, inner] of Object.entries(v)) {
        if ((key === 'path' || key === 'place') && typeof inner === 'string') paths.add(inner.split('::')[0]);
        else walk(inner);
      }
    };
    contexts.forEach(walk);
    if (!ref || !ref.target) unsure = true;
    else {
      const root = store.rootOf(ref.target);
      for (const path of paths) {
        let e = null;
        try {
          e = store.trees.get(root, path);
        } catch {
          e = null;
        }
        if (!e || !e.hash || e.mode === 'dir') {
          unsure = true;
          continue;
        }
        list.set(`${store.id}|${path}|${e.hash}`, { cls, store: store.id, content: e.hash, path, change: ref.target });
      }
    }
  }
  if (list.size > MAX_SOURCES_HANDED) unsure = true;
  const sources = unsure
    ? []
    : [...list.values()].map((s) => [s.cls, idToBytes(s.store, 'record'), idToBytes(s.content, 'content'), s.path ?? null, s.change ? idToBytes(s.change, 'change') : null]);
  return { sources, unsure, count: unsure ? null : list.size };
}

function handBack(link, store, line) {
  const got = link.card();
  const out = { card: got.card, cardEntry: got.entry, made: got.made, label: got.label, skipped: got.skipped, says: got.says || null, context: null, left: [] };
  const answers = [];
  const done = () => ({ shown: out, ...handedSources(store, line, answers, got.card ? got.sources : []) });
  if (!got.card) return done();
  const pieces = got.card.pieces;
  if (!pieces.length) {
    out.left.push('the card names no piece of the graph, so no piece of the graph is handed back');
    return done();
  }
  const context = (names, budget) => link.graph('graph.context', { line, own: true, pieces: names, budget });
  const shape = (c) => ({ line: c.line, text: typeof c.text === 'string' ? c.text : '', tokens: c.tokens ?? null, budget: c.budget ?? null, pieces: (c.pieces || []).length, leftOut: c.leftOut || null });
  try {
    const c = context(pieces, CARD_BUDGET);
    answers.push(c);
    out.context = shape(c);
    return done();
  } catch (err) {
    if (!refusal(err)) throw err;
    if (pieces.length === 1) {
      out.left.push(`${pieces[0]}: ${err.message}`);
      return done();
    }
  }
  // A piece could not be found or read: each is tried by itself (with the smallest budget),
  // and the context is asked once more for the pieces that were found. (The tries hand
  // nothing to the agent: only the last answer is shown.)
  const found = [];
  for (const name of pieces) {
    try {
      context([name], 1);
      found.push(name);
    } catch (err) {
      if (!refusal(err)) throw err;
      out.left.push(`${name}: ${err.message}`);
    }
  }
  if (found.length) {
    const c = context(found, CARD_BUDGET);
    answers.push(c);
    out.context = shape(c);
  }
  return done();
}

// ── The command "session event" ──────────────────────────────────────────────

// One event of a session, reported by a program of the company's own agent (or typed by
// hand). store: the open store; signer: the key of the AI actor; input: the values of the
// command (entry, tool, hash, helper, text, failed). Returns plain data; a call that may
// not run is REFUSED (NOT_ALLOWED), so that the program that reported it ends with a failure and the
// agent stops the call.
export function sessionEvent(store, signer, clock, event, input = {}) {
  if (!Object.hasOwn(EVENTS, event)) fail('USAGE', `"${String(event).slice(0, 40)}" is no event of a session; the events are: ${Object.keys(EVENTS).join(', ')}`);
  const key = registerOf(store).get(signer.keyId);
  if (!key || key.kind !== 'actor') fail('NOT_ALLOWED', 'an event of a session is reported with the key of the AI actor whose session it is (--key), never with a person\'s own key');
  const link = sessionLink(store, signer, clock);
  const given = (v) => typeof v === 'string' && v !== '';
  // A call names exactly one of: an entry of the register (--entry) or an own tool of the
  // agent (--own NAME, with --mark reads|changes). ownToo: false for an event that takes an
  // entry only (load, permission).
  // The piece of work a call of pre-tool or post-tool is made for (--piece, --run): the
  // join key of its row in the tool log. The door checks it against the pieces at work.
  const work = () => {
    const pieces = Array.isArray(input.piece) ? input.piece : given(input.piece) ? [input.piece] : [];
    if (pieces.length > 1) fail('USAGE', 'a call is made for at most one piece of work: --piece PHASE/PIECE');
    if (given(input.run) && !isId(input.run, 'record')) fail('BAD_ID', 'a run is named by its id (r_…), as "orchard session event task" shows it');
    if (given(input.run) && !pieces.length) fail('USAGE', 'a run is named together with the piece of work: --piece PHASE/PIECE');
    return pieces.length ? { piece: pieces[0], run: given(input.run) ? input.run : null } : {};
  };
  const call = (ownToo = true) => {
    if (given(input.entry) && given(input.own)) fail('USAGE', 'a call names exactly one of: an entry of the register (--entry name@version) or an own tool of the agent (--own NAME)');
    if (given(input.own)) {
      if (!ownToo) fail('USAGE', `the event "${event}" is about an entry of the register: --entry name@version (an own tool of the agent is reported with pre-tool and post-tool)`);
      if (given(input.tool) || given(input.hash)) fail('USAGE', 'an own tool of the agent has no --tool and no --hash: those name a tool of an entry of the register');
      if (!given(input.mark)) fail('USAGE', 'say what the own tool does: --mark reads (it only reads) or --mark changes (it changes something)');
      return { own: input.own, mark: input.mark, helper: input.helper || null };
    }
    if (given(input.mark)) fail('USAGE', '--mark goes with an own tool of the agent (--own NAME); the mark of a tool of the register is the one the register holds');
    if (!given(input.entry)) fail('USAGE', ownToo ? 'name what is called: an entry of the register (--entry name@version, or its id) or an own tool of the agent (--own NAME --mark reads|changes)' : 'name the entry of the register that is called: --entry name@version (or its id)');
    return { ...entryWords(input.entry), tool: input.tool || '', hash: input.hash || null, helper: input.helper || null };
  };
  const refused = (out) => fail(out.why === 'no-permission' && (out.asked || out.permission) ? 'WAITS' : 'NOT_ALLOWED', `the call does not run (${out.why}): ${out.says}${out.asked ? ` The builder was asked: ${out.permission}.` : ''}`, { why: out.why, permission: out.permission || null });
  const head = { event, stands: EVENTS[event] };
  // The text of a moment, through the intake (a secret value is masked): { bytes, … } or
  // nothing when none was given.
  const momentText = (what, max = MOMENT_TEXT) => (given(input.text) ? maskedText(store, signer, input.text, what, clock(), max) : null);
  const kept = (m) => (m ? (m.bytes ? { masked: m.masked, cut: m.cut } : { held: m.held }) : null);
  // The answer of a recorded moment: its content id as "content", and what the intake did
  // with the text as "text".
  const marked = (said, m) => ({ ...said, content: said.text ?? null, text: kept(m) });
  const noCall = () => {
    if (given(input.entry) || given(input.own) || given(input.mark) || given(input.tool)) fail('USAGE', `the event "${event}" names no call: leave out --entry, --own, --mark and --tool`);
  };
  // What an own tool does (--text), recorded beside its call in the open session. A call
  // with no open session was refused and logged by the door already: then there is nothing
  // to record it in.
  const ownText = (c, out) => {
    if (!c.own || !given(input.text) || !out.session) return null;
    const m = momentText('what the own tool does');
    if (!m.bytes) return kept(m);
    try {
      link.join();
      link.mark('own-tool', { own: c.own, mark: c.mark, text: m.bytes });
    } catch (err) {
      if (!refusal(err)) throw err;
      return { notKept: err.message };
    }
    return kept(m);
  };
  switch (event) {
    case 'start':
    case 'prompt':
      link.join();
      // In a run: the exact version of the Playbook, the phase and the piece of work.
      return { ...head, ...link.now(), work: link.work().pieces };
    case 'task':
      link.join();
      return { ...head, work: link.work().pieces };
    // (The three events of a call join nothing first: the door judges the session itself,
    // and a call with no open session is refused there and is a row of the tool log.)
    case 'load':
    case 'pre-tool': {
      const c = { ...call(event === 'pre-tool'), ...(event === 'pre-tool' ? work() : {}) };
      const out = link.check(c);
      const text = ownText(c, out);
      if (!out.ok) refused(out);
      return { ...head, ...out, ...(text ? { text } : {}) };
    }
    case 'permission': {
      const out = link.permission(call(false));
      return { ...head, ...out };
    }
    case 'question':
      link.join();
      return { ...head, ...link.question(input.text, null) };
    case 'post-tool': {
      const c = { ...call(), ...work() };
      const out = link.done(c, input.failed !== true, 'failed');
      const text = ownText(c, out);
      return { ...head, ...out, ...(text ? { text } : {}) };
    }
    case 'declined': {
      const c = call();
      link.join();
      const m = momentText('why the call was refused');
      if (!m) fail('USAGE', 'say why the call was refused: --text WHY');
      if (!m.bytes) fail('SECRET', `the reason was not taken (${m.held}); say it without what must not be kept`);
      const said = link.mark('declined', c.own ? { own: c.own, mark: c.mark, text: m.bytes } : { entry: input.entry, tool: c.tool || null, text: m.bytes });
      return { ...head, ...marked(said, m) };
    }
    case 'settings':
    case 'instructions': {
      noCall();
      link.join();
      if (event === 'instructions' && !given(input.file)) fail('USAGE', 'name the file of instructions that was loaded: --file PATH');
      const m = event === 'instructions' ? maskedText(store, signer, input.file, 'the path of the file of instructions', clock(), PATH_TEXT) : momentText('what changed in the settings');
      if (m && !m.bytes) fail('SECRET', `the text was not taken (${m.held}); say it without what must not be kept`);
      return { ...head, ...marked(link.mark(event, { text: m ? m.bytes : null }), m) };
    }
    case 'task-done': {
      noCall();
      link.join();
      const pieces = Array.isArray(input.piece) ? input.piece : given(input.piece) ? [input.piece] : [];
      if (pieces.length > 1) fail('USAGE', 'a task that is done names at most one piece of work: --piece PHASE/PIECE');
      if (given(input.run) && !isId(input.run, 'record')) fail('BAD_ID', 'a run is named by its id (r_…), as "orchard session event task" shows it');
      const m = momentText('what was done');
      if (m && !m.bytes) fail('SECRET', `the text was not taken (${m.held}); say it without what must not be kept`);
      // The record keeps the run it was sent with. When the piece is at work in one run
      // only, that run is named here, so that the record holds it (found by the tests: the
      // answer named the run and the record did not). The door judges the piece all the same.
      let run = given(input.run) ? input.run : null;
      if (!run && pieces.length === 1) {
        const at = link.work().pieces.filter((w) => w.piece === pieces[0]);
        if (at.length === 1 && isId(at[0].run, 'record')) run = at[0].run;
      }
      return { ...head, ...marked(link.mark('task-done', { piece: pieces[0] ?? null, run, text: m ? m.bytes : null }), m) };
    }
    case 'compacted': {
      noCall();
      link.join();
      // The card and the graph first; then the moment, with what was handed back.
      const back = handBack(link, store, given(input.line) ? input.line : 'main');
      const said = link.mark('compacted', { sources: back.sources, unsure: back.unsure });
      return { ...head, ...marked(said, null), ...back.shown, handed: back.count, unsure: back.unsure };
    }
    case 'helper-start':
    case 'helper-stop':
      link.join();
      if (typeof input.helper !== 'string' || !input.helper) fail('USAGE', 'name the helper: --helper NAME');
      return { ...head, ...link.helper(input.helper, event === 'helper-start') };
    case 'idle':
      link.join();
      return { ...head, ...link.idle() };
    case 'stop':
      link.join();
      return { ...head, ...link.hand(input.failed === true ? 'failure' : 'stop', input.text) };
    case 'notice':
      link.join();
      return { ...head, ...link.hand('notice', input.text) };
    case 'compact':
      link.join();
      // The command line is another process than the tool server, which is the one that
      // knows what this session read. So nothing is kept from here: a memory entry with no
      // sources would carry a label that is too wide.
      return { ...head, kept: false, says: 'What must be kept is handed over with the tool orchard_keep of the AI tool server, before the long memory is shortened: only that server knows what this session read, and the entry carries the label of those sources. A short state card (goal, now, next, up to 8 pieces) is kept with its field "card"; after the memory was shortened, the event "compacted" hands it back with a small piece of the graph.' };
    case 'end':
      link.join();
      return { ...head, ...link.end() };
    default:
      return fail('FAULT', 'an event of the list has no step');
  }
}
