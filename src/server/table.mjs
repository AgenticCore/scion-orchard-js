// The one table of what a server (or a store on this machine) can be asked: every call ends
// here, whether it came over the network or from a command on the machine that holds the
// store. So there is one path for a request, not one for "local" and one for "remote".
//
//   answer(store, op, arg, now) -> plain data, or a refusal with its code
//
//   'act'        a signed request that changes records: the kinds (the table
//                below) and every act an area defined (door/acts.mjs)
//   'ask'        a signed read (door/asks.mjs)
//   'key-event'  a key event; 'rules': a version of the rule book
//   'door'       an OUTSIDE call: { door: 'git' | 'ci', send: a signed
//                "send" request of the asker's own key, what: … }. Answered by the code of
//                the outside door (doors/git/serve.mjs, doors/ci/serve.mjs) through one
//                session of the outbound check, exactly as the commands do it.
//                Each asker is known by the asker's own key. The "send" request is taken
//                once (door/once.mjs). The answer is { door, bytes, refused }: bytes are
//                exactly the bytes the session handed to its transport, and the session
//                wrote the row of the outbound log before they were handed over. So "the
//                bytes that left are the bytes of the outbound log" holds here too.
//
// The server side: the control side is 'act', 'key-event', 'rules' and the
// asks "sync.*"; the object side is the asks "objects.*" (door/remote.mjs).
//
// Inside and outside stay apart: an inside asker is a key of a builder (or of a
// part, an AI actor, a machine) that reads through the one read check with 'ask'; an
// outside asker is a key that holds the right of an outside door and nothing else
// (truth/parts.mjs isOutsideKey). It gets truth only, through 'door': never an ask, so never
// the logs of the ledger, the access log, or anything of a notes or internal store. (It may
// still send the acts its door takes in, such as the result of a CI job.)

import { decode } from '../base/enc.mjs';
import { OrchardError, fail } from '../base/errors.mjs';
import { SEND_WINDOW_MS, openOutbound } from '../boundary/outbound.mjs';
import '../door/areas.mjs';
import '../graph/areas.mjs';
import { actOf } from '../door/acts.mjs';
import { ask } from '../door/asks.mjs';
import { anchor, auditRead } from '../door/audit.mjs';
import { recordCiEvent } from '../door/ci.mjs';
import { keyEvent, propose, redo, review, revise, setRules, undo, vote, withdraw } from '../door/door.mjs';
import { forwardOf } from '../door/forward.mjs';
import { askPurge, dropSecret, hide, purge, sweep } from '../door/gray.mjs';
import { release } from '../door/labels.mjs';
import { takeOnce } from '../door/once.mjs';
import { approvePublishing, releaseForPublishing, withdrawPublishing } from '../door/publish.mjs';
import { MAX_REQUEST_BYTES, openRequest, requestId } from '../door/request.mjs';
import { changedFiles, exportArchive, exportReleased, fetchByHash, refused as ciRefused } from '../doors/ci/serve.mjs';
import { advertise, bundle, refused as gitRefused, uploadPack } from '../doors/git/serve.mjs';
import { gitTagsOf } from '../doors/git/tags.mjs';
import { isOutsideKey } from '../truth/parts.mjs';
import { registerOf } from '../truth/registry.mjs';
import { runCleanUp } from '../upkeep/cleanup.mjs';

// The kinds, each with the function of the door that takes it.
const STAGE1 = Object.freeze({
  propose,
  revise,
  vote,
  withdraw,
  review,
  undo,
  redo,
  hide,
  sweep,
  'purge-ask': askPurge,
  purge,
  'secret-drop': dropSecret,
  release,
  anchor,
  'audit-read': auditRead,
  'publish-release': releaseForPublishing,
  'publish-approve': approvePublishing,
  'publish-withdraw': withdrawPublishing,
  'ci-event': recordCiEvent,
  'clean-up': runCleanUp,
});

// A signed request as it came in: { body, sigs }. Its kind is read from the signed bytes,
// never from a word beside them.
export function requestOf(arg) {
  if (!arg || !(arg.body instanceof Uint8Array) || !Array.isArray(arg.sigs) || !arg.sigs.length) fail('BAD_SIGNATURE', 'a request must be signed');
  if (arg.body.length > MAX_REQUEST_BYTES) fail('TOO_BIG', `the request has ${arg.body.length} bytes; the largest request is ${MAX_REQUEST_BYTES} bytes`);
  let parts;
  try {
    parts = decode(arg.body);
  } catch {
    fail('USAGE', 'the request is not readable');
  }
  if (!Array.isArray(parts) || parts.length !== 4 || typeof parts[1] !== 'string') fail('USAGE', 'the request is not readable');
  const sigs = arg.sigs.map((s) => {
    if (!Array.isArray(s) || typeof s[0] !== 'string' || !(s[1] instanceof Uint8Array)) fail('BAD_SIGNATURE', 'a signature names its key');
    return [s[0], s[1]];
  });
  return { kind: parts[1], body: arg.body, sigs };
}

export function actFunction(kind) {
  return (Object.hasOwn(STAGE1, kind) ? STAGE1[kind] : null) || actOf(kind);
}

export function answer(store, op, arg, now) {
  // A clone answers nothing by itself: its server does (door/forward.mjs).
  const forward = forwardOf(store);
  if (forward) return forward(op, arg, now);
  if (op === 'act') {
    const request = requestOf(arg);
    if (request.kind === 'ask') fail('USAGE', 'a question is sent as an ask');
    if (request.kind === 'send') fail('USAGE', 'a "send" request opens an outside door; it is not a call of the server');
    const fn = actFunction(request.kind);
    if (!fn) fail('USAGE', `the door does not know the kind of request "${request.kind.slice(0, 40)}"`);
    return fn(store, request, now);
  }
  if (op === 'ask') {
    const request = requestOf(arg);
    insideOnly(store, request);
    return ask(store, request, now);
  }
  if (op === 'door') return answerDoor(store, arg, now);
  if (op === 'key-event') {
    if (!arg || typeof arg !== 'object') fail('USAGE', 'a key event is not readable');
    return keyEvent(store, { kind: arg.kind, body: arg.body, time: arg.time, signatures: arg.signatures }, now);
  }
  if (op === 'rules') {
    if (!arg || typeof arg !== 'object') fail('USAGE', 'a version of the rule book is not readable');
    return setRules(store, { rules: arg.rules, time: arg.time, keysSeq: arg.keysSeq, signatures: arg.signatures }, now);
  }
  fail('USAGE', 'the server does not know this kind of call');
}

// ── Inside and outside ───────────────────────────────────────────────────────

// Refuses an ask of an outside asker (a key with an outside door's right and nothing else).
export function insideOnly(store, request) {
  const first = request.sigs[0] && typeof request.sigs[0][0] === 'string' ? request.sigs[0][0] : null;
  const key = first ? registerOf(store).get(first) : null;
  if (isOutsideKey(key)) fail('NOT_ALLOWED', `the key "${key.name}" is the key of an outside asker (it holds only the right of an outside door): it gets truth only, through its door and the outbound check, never an inside answer`);
}

// ── The outside doors ──────────────────────────────────────────

// ('bundle': the lines of the store as one Git bundle, what the command "git bundle"
// writes; the same function and the same session of the outbound check as on the store's
// own folder.)
const GIT_KINDS = Object.freeze(['refs', 'upload-pack', 'bundle']);
const CI_KINDS = Object.freeze(['changes', 'export', 'fetch', 'released']);
const textOr = (v, what) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > 400) fail('USAGE', `${what} is a text`);
  return v;
};
const idList = (v, what) => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) fail('USAGE', `${what} is a list of content ids`);
  return v;
};

// What the asker asks the door for, checked before anything is opened.
function gitAsk(what) {
  if (!GIT_KINDS.includes(what.kind)) fail('USAGE', `the Git door of the server answers: ${GIT_KINDS.join(', ')} (a push comes in as a change through the door of the server, signed by the pusher's own key, not as an outside answer)`);
  if (what.kind === 'upload-pack' && !(what.body instanceof Uint8Array)) fail('USAGE', 'a clone or a fetch sends the bytes of its Git request (body)');
  const format = what.format === undefined ? 'sha1' : what.format;
  if (format !== 'sha1' && format !== 'sha256') fail('USAGE', 'the object format is sha1 or sha256');
  let lines;
  if (what.kind === 'bundle' && what.lines !== undefined) {
    if (!Array.isArray(what.lines) || !what.lines.length || what.lines.length > 1000 || !what.lines.every((x) => typeof x === 'string' && x.length <= 400)) fail('USAGE', 'the lines of a bundle are a list of line names');
    lines = [...what.lines];
  }
  return { kind: what.kind, body: what.body, format, lines };
}

function ciAsk(what) {
  if (!CI_KINDS.includes(what.kind)) fail('USAGE', `the CI door of the server answers: ${CI_KINDS.join(', ')}`);
  const opts = {};
  const line = textOr(what.line, 'the line');
  const change = textOr(what.change, 'the change');
  const format = textOr(what.format, 'the format');
  if (line !== undefined) opts.line = line;
  if (change !== undefined) opts.change = change;
  if (format !== undefined) opts.format = format;
  // since: absent (the first parent), null (from nothing) or a change id.
  if (Object.hasOwn(what, 'since')) opts.since = what.since === null ? null : textOr(what.since, 'since');
  const have = idList(what.have, 'have');
  const ids = idList(what.ids, 'ids');
  if (have !== undefined) opts.have = have;
  if (ids !== undefined) opts.ids = ids;
  return { kind: what.kind, opts };
}

function doorAnswer(store, door, asked, session) {
  if (door === 'git') {
    // The named versions go out as Git tags; an imported annotated tag as its tag object
    // (doors/git/tags.mjs), the same in the bundle, the list of refs and the pack.
    if (asked.kind === 'bundle') return bundle(session, { lines: asked.lines, format: asked.format, tags: gitTagsOf(store) });
    if (asked.kind === 'refs') return advertise(session, 'git-upload-pack', { format: asked.format, tags: gitTagsOf(store) });
    return uploadPack(session, asked.body, { format: asked.format, tags: gitTagsOf(store) });
  }
  if (asked.kind === 'changes') return changedFiles(session, asked.opts);
  if (asked.kind === 'export') return exportArchive(session, asked.opts);
  if (asked.kind === 'fetch') return fetchByHash(session, asked.opts);
  return exportReleased(session, asked.opts);
}

// One outside call. Returns { door, bytes, refused: null | code }.
export function answerDoor(store, arg, now) {
  if (!arg || typeof arg !== 'object') fail('USAGE', 'an outside call is { door, send, what }');
  const door = arg.door;
  if (door !== 'git' && door !== 'ci') fail('USAGE', 'the outside doors of the server are git and ci');
  const what = arg.what && typeof arg.what === 'object' && !Array.isArray(arg.what) ? arg.what : {};
  const asked = door === 'git' ? gitAsk(what) : ciAsk(what);
  const send = requestOf(arg.send);
  if (send.kind !== 'send') fail('USAGE', 'an outside call carries a signed "send" request of the asker');
  // Taken once: a signed "send" request is good for one call (a known problem
  // "a signed send request can be used again inside its ten minutes"). It is taken only
  // when its signature verifies, so that nobody fills the memory with requests of others;
  // one that does not verify is refused, and written down, by the outbound check itself.
  let opened = null;
  try {
    opened = openRequest(store, send, 'send');
  } catch (err) {
    if (!(err instanceof OrchardError)) throw err;
  }
  if (opened) takeOnce(store, requestId(send), (Number.isSafeInteger(opened.payload.at) ? opened.payload.at : now) + SEND_WINDOW_MS, now);
  // The one function that hands the bytes out: the transport of this call. What it got is
  // what the call answers, byte for byte.
  const parts = [];
  const session = openOutbound(store, send, { now, transport: (bytes) => parts.push(Buffer.from(bytes)) });
  if (session.door !== door) fail('USAGE', `the signed request opens the door "${session.door}", and the call names the door "${door}"`);
  try {
    doorAnswer(store, door, asked, session);
  } catch (err) {
    if (!(err instanceof OrchardError) || !session.refused) throw err;
    // Refused by the outbound check (and written down): its one message, in the door's form.
    if (door === 'git') gitRefused(session);
    else ciRefused(session);
    return { door, bytes: Buffer.concat(parts), refused: session.refused.code };
  }
  return { door, bytes: Buffer.concat(parts), refused: null };
}
