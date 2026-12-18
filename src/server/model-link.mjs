// THE LINK TO THE LLM.
//
// Orchard holds no model. The LLM is a part that Orchard connects to: for one question
// Orchard builds the context under the access rules, hands it to a model of the register,
// and brings the answer back through the access rules. This file is that link, and nothing
// else in the program hands anything to a model.
//
// ── one question, three steps ────────────────────────────────────────────────
//
//   1. the ask `model.context` (answered where the store is: on the server)
//        { question, line?, model?, pieces?: [piece], files?: [path], budget?, send? }
//      It picks the model FIRST (truth/models.mjs pickModel). With no model in the
//      register it reads nothing, builds nothing and answers { model: null, why: 'none' }:
//      nothing is sent. A model whose address is not on this machine is refused before
//      anything is read (see THIS STAGE below).
//        INSIDE model: the pieces the asker named (or, with none named, the pieces whose
//          names stand in the question) are found behind the one read check; the context
//          is ranked and written by the gate contextFor (graph/context.mjs). The filter
//          runs before anything is ranked: what the asker may not read is not in it.
//        OUTSIDE model (an outside asker): no graph is opened at all. The asker names
//          files by their path and hands in `send` (asked without it, the ask answers
//          { needsSend: true } and reads nothing): a request of the kind "send" for the
//          door MODEL_DOOR, signed by the asker's own key (a person's key that holds the
//          right "door-ai"). THE GATE STANDS HERE: this file opens the session of the
//          outbound check with it (boundary/outbound.mjs; the graph layer is below the
//          boundary and cannot), hands the session to contextFor, which takes every byte
//          of a file from the session only, and the bytes of the call then LEAVE THROUGH
//          session.send: the row of the outbound log is written first, with the hash of
//          exactly the bytes that go to the model. The question and the name of the model
//          pass the session as words (secrets, hidden text), every file as content, so
//          the whole prompt was looked at.
//      The answer of the ask: { model: { name, kind, address }, body: the bytes of the
//      call, sources, context: its numbers }. It holds what the asker may read, nothing
//      more; the asker's own command then makes the call.
//   2. callModel(model, body): ONE HTTP POST of those bytes to the address of the model,
//      through the client (server/client.mjs postJson; this file opens no connection).
//   3. the ask `model.answer` { line?, model, nodes?: [node id], paths?: [path] }
//      The answer returns through the access rules: every source the context was made
//      from is read again through the one read check (and written into the access log).
//      The answer is shown only when the model is still in the register and every source
//      is still readable to the asker; the sources named with the answer are the ones
//      that passed.
//
// ── the wire shape to a model ────────────────────────────────────────────────
//
//   POST <address>   Content-Type: application/json
//     { "model": NAME, "context": TEXT, "question": TEXT }
//   200, a JSON text:
//     { "answer": TEXT }
//
// This is ONE SIMPLE SHAPE OF OUR OWN. The real shape of a model's API was NOT read
// (reading it is network use, and no real model is called in this stage). Whoever links a
// real model writes its shape here, in wireBody and readAnswer, and nowhere else.
//
// ── THIS STAGE ───────────────────────────────────────────────────────────────
//
// Every address that is not 127.0.0.1 or localhost is refused: use over a real network is
// not part of this stage, and calling a real model needs the owner's yes. The refusal
// stands three times: in the ask (before anything is read), in callModel (before anything
// is sent) and in the worker that sends (server/client-worker.mjs).
//
// WHERE THE CALL IS MADE. By the command of the asker, on the asker's machine, with the
// bytes the server's ask handed out: the server answers one call at a time and never waits
// for a model. For an inside model the bytes are what the asker may read anyway. For an
// outside model they are what the outbound check let out and wrote down.
//
// ── THE DRY RUN ("orchard ask --dry-run") ───────────────────────
//
// The ask `model.context` with dry: true does everything step 1 does, and hands out NO
// BYTES of the context: no body, no text. It answers what WOULD be sent (dryAnswer below):
// the model, the pieces and files with their sizes, the bytes and tokens against the
// budget, what was left out for the budget, and for an outside model what the outbound
// check would hold back (how many and why, never the content). The reads are reads: they
// pass the one read check and are written into the access log as for any context. For an
// outside model the session of the outbound check is a DRY one (boundary/outbound.mjs): it
// runs every guard, sends nothing and writes no row of the outbound log. No model is
// called: the command does not call callModel after a dry run, and no answer is stored.
//
// The door MODEL_DOOR ("ai", the outside AI door of) must be a door of the outbound
// check (DOORS in boundary/outbound.mjs) and of the rule "doors.on" (truth/rulebook.mjs),
// where it is off until the owner turns it on. While it is not, the outbound check refuses
// the session of an outside model (and writes the refusal down): nothing leaves.

import { OrchardError, fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { SEND_WINDOW_MS, openOutbound } from '../boundary/outbound.mjs';
import { defineAsk } from '../door/asks.mjs';
import { takeOnce } from '../door/once.mjs';
import { openRequest, requestId } from '../door/request.mjs';
import '../graph/areas.mjs';
import { findPiece, placeOf, searchNodes } from '../graph/ask.mjs';
import { TOKEN_BYTES, contextFor, readGate } from '../graph/context.mjs';
import { graphFor } from '../graph/graph.mjs';
import { isLocalAddress, modelOf, pickModel } from '../truth/models.mjs';
import { checkRefName } from '../truth/refs.mjs';
import { postJson } from './client.mjs';
import { CLIENT_TIMEOUT_MS } from './limits.mjs';

export const MODEL_WIRE_FORMAT = 1;
export const MODEL_DOOR = 'ai';
export const MODEL_TIMEOUT_MS = CLIENT_TIMEOUT_MS;
export const QUESTION_MAX = 4000; // characters
export const ANSWER_MAX_BYTES = 1024 * 1024;
export const SEEDS = 8; // the pieces a context is built around
export const SOURCES_MAX = 400;

const NOT_THIS_STAGE = 'use over a real network is not part of this stage; calling a real model needs the owner\'s yes';

// Refuses a model that is not on this machine.
function onThisMachine(model, what) {
  if (!isLocalAddress(model.address)) fail('NOT_ALLOWED', `the model "${model.name}" is registered at an address that is not 127.0.0.1 or localhost: ${NOT_THIS_STAGE}. ${what}`);
}

// ── the wire shape ───────────────────────────────────────────────────────────

export function wireBody(name, context, question) {
  return Buffer.from(JSON.stringify({ model: name, context, question }), 'utf8');
}

// The answer of a model as text. Characters that steer a terminal are taken out: an answer
// is data to read.
export function readAnswer(bytes) {
  let data = null;
  try {
    data = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    data = null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.answer !== 'string' || !data.answer.trim()) fail('OFFLINE', 'the model did not answer in the shape { "answer": TEXT }; no answer was taken');
  return data.answer.replace(/[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]/g, '');
}

// One call of one model of the register. model: the entry the ask `model.context` handed
// out; body: the bytes it handed out. Returns the answer as text.
export function callModel(model, body, opts = {}) {
  if (!model || typeof model.name !== 'string' || typeof model.address !== 'string' || (model.kind !== 'inside' && model.kind !== 'outside')) fail('USAGE', 'a model is called as the model register names it');
  if (!(body instanceof Uint8Array) || !body.length) fail('USAGE', 'a model is called with the bytes the server built');
  onThisMachine(model, 'Nothing was sent.');
  const got = postJson(model.address, body, { timeoutMs: opts.timeoutMs || MODEL_TIMEOUT_MS, maxBytes: ANSWER_MAX_BYTES });
  return readAnswer(got);
}

// ── the asks ─────────────────────────────────────────────────────────────────

const lineOf = (args) => checkRefName(args.line === undefined || args.line === null ? 'main' : args.line);
const numberOf = (value) => (Number.isSafeInteger(value) && value >= 1 ? value : undefined);
const words = (value, max) => (Array.isArray(value) ? value.filter((w) => typeof w === 'string' && w && w.length <= 4096).slice(0, max) : []);
const entryOf = (m) => ({ name: m.name, kind: m.kind, address: m.address });
const numbersOf = (made) => ({ bytes: made.bytes, tokens: made.tokens, budget: made.budget, files: made.files, rawBytes: made.rawBytes, leftOut: made.leftOut });

// The names in a question that could be names of pieces: words of code, the longer first.
function namesIn(question) {
  const found = question.match(/[A-Za-z_$][A-Za-z0-9_$]{2,}/g) || [];
  return [...new Set(found)].sort((a, b) => b.length - a.length).slice(0, 12);
}

// The pieces an inside context is built around: the named ones, else the ones whose names
// stand in the question. Everything behind the gate.
function seedsOf(view, gate, args, question) {
  const named = words(args.pieces, SEEDS);
  if (named.length) return named.map((name) => findPiece(view, gate, name));
  const names = namesIn(question);
  if (!names.length) return [];
  return searchNodes(view, gate, { q: names.join(' '), limit: SEEDS }).rows.map((r) => r.node);
}

// The session of the outbound check for an outside model. send: the signed "send" request
// of the asker, as it came with the ask.
function openForModel(ctx, send, parts, dry = false) {
  if (ctx.who.kind !== 'person') fail('NOT_ALLOWED', 'a context is sent to an outside model by a person, with their own key; never by the key of an AI actor or a machine');
  if (!send || !(send.body instanceof Uint8Array) || !Array.isArray(send.sigs) || send.sigs.length !== 1 || !Array.isArray(send.sigs[0]) || typeof send.sigs[0][0] !== 'string' || !(send.sigs[0][1] instanceof Uint8Array)) fail('USAGE', `for an outside model the asker signs a request to send through the outside door "${MODEL_DOOR}" (the command "orchard ask" does)`);
  const request = { body: send.body, sigs: [[send.sigs[0][0], send.sigs[0][1]]] };
  if (request.sigs[0][0] !== ctx.who.id) fail('NOT_ALLOWED', 'the request to send is signed by the key that asks');
  // What it asks for is read from the signed bytes. One that does not verify is refused,
  // and written down, by the outbound check itself.
  let opened = null;
  try {
    opened = openRequest(ctx.store, request, 'send');
  } catch (err) {
    if (!(err instanceof OrchardError)) throw err;
  }
  if (opened) {
    if (opened.payload.door !== MODEL_DOOR) fail('USAGE', `a context for an outside model leaves through the outside door "${MODEL_DOOR}" only`);
    takeOnce(ctx.store, requestId(request), (Number.isSafeInteger(opened.payload.at) ? opened.payload.at : ctx.now) + SEND_WINDOW_MS, ctx.now);
  }
  const session = openOutbound(ctx.store, request, dry ? { now: ctx.now, dry: true } : { now: ctx.now, transport: (bytes) => parts.push(Buffer.from(bytes)) });
  if (session.door !== MODEL_DOOR || session.key !== ctx.who.id) fail('USAGE', `a context for an outside model leaves through the outside door "${MODEL_DOOR}", for the key that asks`);
  return session;
}

// ── the dry run (see the header) ─────────────────────────────────────────────

const sizeOf = (store, hash) => (hash ? store.content.sizeOf(hash) || 0 : 0);
const tokensOf = (bytes) => Math.ceil(bytes / TOKEN_BYTES);

// Why the outbound check holds a thing back, in words of its own (never the content, never
// the id of a content).
const HELD_WORDS = Object.freeze({
  listed: 'it was hidden or purged by an admin; it is left out',
  secrets: 'it holds a secret value that is not masked',
  hidden: 'it holds text that was hidden in this store',
  unknown: 'its bytes are not in this store',
});
const heldWhy = (guard) => HELD_WORDS[guard] || `the guard "${guard}" of the outbound check holds it`;

// A refusal of a dry session (it carries its guard), or null for any other error.
const dryRefusal = (err) => (err instanceof OrchardError && err.detail && typeof err.detail.guard === 'string' ? { guard: err.detail.guard, code: err.code, says: err.message, next: err.next } : null);

// The answer of a dry run. made: what contextFor made; more: what differs by the kind.
function dryAnswer(model, line, outside, made, body, more) {
  return {
    dryRun: true,
    sent: false,
    model: entryOf(model),
    line,
    outside,
    empty: false,
    pieces: more.pieces,
    files: more.files,
    notes: more.notes,
    context: numbersOf(made),
    wire: { bytes: body.length, tokens: tokensOf(body.length) },
    heldBack: more.heldBack,
  };
}

// An inside model: the pieces with the bytes of their bodies, the files they stand in with
// the size of each whole file. The notes the hook added, by their place.
function insideDry(ctx, model, view, made, question) {
  const root = ctx.store.rootOf(view.head);
  const files = new Map();
  const pieces = made.pieces.slice(0, SOURCES_MAX).map((p) => {
    const n = view.node(p.id);
    if (n && n.path && !files.has(n.path)) {
      let hash = null;
      try {
        hash = ctx.store.trees.get(root, n.path)?.hash || null;
      } catch {
        hash = null;
      }
      files.set(n.path, sizeOf(ctx.store, hash));
    }
    return { id: p.id, place: p.place, rank: p.rank, body: p.body, bodyBytes: p.body && n && n.end > n.start ? n.end - n.start : 0 };
  });
  const notes = (made.notes || []).slice(0, SOURCES_MAX).map((x) => ({ store: x.store ?? null, id: x.id, place: x.place }));
  return dryAnswer(model, view.line, false, made, wireBody(model.name, made.text, question), { pieces, files: [...files].map(([path, bytes]) => ({ path, bytes })), notes, heldBack: null });
}

// The files the asker named for an outside model, as context.mjs (outsideContext) reads
// them: a path is named when it is a named file or stands under a named folder.
function namedFor(list) {
  const named = words(list, 64).map((f) => f.replace(/\\/g, '/').replace(/\/+$/, ''));
  return (path) => named.some((f) => path === f || path.startsWith(`${f}/`));
}

// An outside model: the context is made through a DRY session of the outbound check. What
// the check would hold back is judged file by file, without ending the session, so the dry
// run can say all of it; a send with any of it would be refused as a whole.
function outsideDry(ctx, model, args, gate, line, budget, question) {
  const refusedAnswer = (refused) => ({ dryRun: true, sent: false, model: entryOf(model), line, outside: true, empty: false, pieces: [], files: [], notes: [], context: null, wire: null, heldBack: { count: 0, refusesAll: true, items: [], refused } });
  let session;
  try {
    session = openForModel(ctx, args.send, [], true);
  } catch (err) {
    const refused = dryRefusal(err);
    if (!refused) throw err;
    return refusedAnswer(refused);
  }
  const hashes = new Map(); // path -> hash, as the session listed them
  const listedHidden = new Set();
  const heldFiles = [];
  const looked = {
    head: (ref) => session.head(ref),
    change: (id) => session.change(id),
    files(id) {
      const list = session.files(id);
      for (const f of list) {
        hashes.set(f.path, f.hash);
        if (f.hidden) listedHidden.add(f.path);
      }
      return list;
    },
    content(id, path, onPart) {
      const held = session.judge(id, path);
      if (held) {
        heldFiles.push({ what: 'file', path, guard: held.guard, code: held.code, why: heldWhy(held.guard) });
        return null;
      }
      return session.content(id, path, onPart);
    },
  };
  let made;
  try {
    made = contextFor(model, { outbound: looked, gate, line, nodes: words(args.pieces, SEEDS), files: words(args.files, 64), budget, store: ctx.store });
  } catch (err) {
    const refused = dryRefusal(err);
    if (!refused) throw err;
    return refusedAnswer(refused);
  }
  // The hidden files of what was named, and only those the asker may read.
  const wanted = namedFor(args.files);
  const hiddenNamed = gate.paths([...listedHidden].filter(wanted).sort());
  const items = [...hiddenNamed.map((path) => ({ what: 'file', path, guard: 'hidden', code: 'HIDDEN_CONTENT', why: HELD_WORDS.listed })), ...heldFiles];
  for (const [what, text] of [['the name of the model', model.name], ['the question', question]]) {
    const held = session.judgeWords(text);
    if (held) items.push({ what, path: null, guard: held.guard, code: held.code, why: heldWhy(held.guard) });
  }
  if (!made.paths.length && !items.length) return { dryRun: true, sent: false, model: entryOf(model), line, outside: true, empty: true };
  const refusesAll = items.length > hiddenNamed.length;
  // A content that was held comes back as no bytes, which the context counts as "not text".
  const context = { ...made, leftOut: { ...made.leftOut, notText: Math.max(0, made.leftOut.notText - heldFiles.length) } };
  const files = made.paths.map((path) => ({ path, bytes: sizeOf(ctx.store, hashes.get(path)) }));
  return dryAnswer(model, line, true, context, wireBody(model.name, made.text, question), { pieces: [], files, notes: [], heldBack: { count: items.length, refusesAll, items, refused: null } });
}

defineAsk('model.context', {
  run(ctx, args) {
    const question = typeof args.question === 'string' ? args.question.trim() : '';
    if (!question || question.length > QUESTION_MAX || !question.isWellFormed()) fail('USAGE', `a question is text of at most ${QUESTION_MAX} characters`);
    const line = lineOf(args);
    // The register first: with no model, nothing is read and nothing is built.
    const pick = pickModel(ctx.store, typeof args.model === 'string' ? args.model : undefined);
    if (!pick.model) return { model: null, why: pick.why, names: pick.why === 'none' ? [] : pick.names };
    const model = pick.model;
    onThisMachine(model, 'Nothing was read for it and nothing was sent.');
    const gate = readGate(ctx);
    const budget = numberOf(args.budget);
    // A dry run (see the header): the same steps, and no bytes of the context handed out.
    const dry = args.dry === true;

    if (model.kind === 'outside') {
      // Asked without the request to send: the asker is told that this model is outside,
      // signs the request, and asks again. Nothing was read.
      if (args.send === undefined || args.send === null) return { model: entryOf(model), line, outside: true, needsSend: true };
      if (dry) return outsideDry(ctx, model, args, gate, line, budget, question);
      const parts = [];
      const session = openForModel(ctx, args.send, parts);
      const made = contextFor(model, { outbound: session, gate, line, nodes: words(args.pieces, SEEDS), files: words(args.files, 64), budget, store: ctx.store });
      if (!made.paths.length) return { model: entryOf(model), line, outside: true, empty: true };
      const body = wireBody(session.words(model.name), made.text, session.words(question));
      session.send([body], { kind: 'model-context', of: [made.head] });
      return { model: entryOf(model), line, outside: true, empty: false, body: Buffer.concat(parts), sources: made.paths.map((path) => ({ path })), context: numbersOf(made) };
    }

    const view = graphFor(ctx, line);
    const nodes = seedsOf(view, gate, args, question);
    if (!nodes.length) return { model: entryOf(model), line: view.line, outside: false, empty: true };
    // ask: the notes of the other stores of the company that name these pieces.
    const made = contextFor(model, { store: ctx.store, view, gate, nodes, budget, ask: ctx });
    if (dry) return insideDry(ctx, model, view, made, question);
    return {
      model: entryOf(model),
      line: view.line,
      outside: false,
      empty: false,
      body: wireBody(model.name, made.text, question),
      sources: made.pieces.slice(0, SOURCES_MAX).map((p) => ({ id: p.id, place: p.place })),
      context: numbersOf(made),
    };
  },
});

defineAsk('model.answer', {
  run(ctx, args) {
    const line = lineOf(args);
    // A model that was taken out meanwhile: its answer is not taken.
    if (typeof args.model !== 'string' || !modelOf(ctx.store, args.model)) return { ok: false, why: 'model', sources: [] };
    const gate = readGate(ctx);
    const ids = Array.isArray(args.nodes) ? args.nodes : [];
    const paths = Array.isArray(args.paths) ? args.paths : [];
    if (ids.length + paths.length === 0 || ids.length + paths.length > SOURCES_MAX) fail('USAGE', `an answer names its sources: one to ${SOURCES_MAX}`);
    if (!ids.every((id) => typeof id === 'string' && isId(id, 'node')) || !paths.every((p) => typeof p === 'string' && p && p.length <= 4096)) fail('USAGE', 'a source is the id of a piece (n_…) or the path of a file');
    const sources = [];
    let ok = true;
    if (ids.length) {
      const view = graphFor(ctx, line);
      const nodes = [];
      for (const id of new Set(ids)) {
        const n = view.node(id);
        if (n) nodes.push(n);
        else ok = false;
      }
      const mine = gate.nodes(nodes);
      if (mine.length !== nodes.length) ok = false;
      for (const n of mine) sources.push({ id: n.id, place: placeOf(n) });
    }
    if (paths.length) {
      const all = [...new Set(paths)];
      const mine = gate.paths(all);
      if (mine.length !== all.length) ok = false;
      for (const path of mine) sources.push({ path });
    }
    return { ok, why: ok ? null : 'sources', sources };
  },
});
