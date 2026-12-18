// The outbound check: the one gate every response passes before it leaves the
// company through an outside door. No door has a way out of its own.
//
// How it is used. Whoever holds the connection to the outside asker (the command that
// writes an export, the server) opens a session here, with the asker's signed
// request and the transport of the connection. The outside door (the Git door, the CI
// door) gets the session and nothing else: no store, no transport. Everything the door
// puts into its answer it must ask of the session, and the bytes of the answer leave
// through the session. So what a door can send is what the session handed out, and the
// session hands out only what passed the guards:
//
//   key          the request is signed by a live, registered key that holds the right for
//                this door ("door-git", "door-ci"), signed a few minutes ago at most
//   door         the door exists and the owner has it open (rule "doors.on")
//   class        the store is of class "code" (a notes or internal store sends nothing)
//   break-glass  a change that landed by break-glass, and everything built on it, stays
//                inside until another person has reviewed it
//   hidden       hidden or purged content is never handed out, and no content that holds
//                hidden text (truth/marks.mjs)
//   secrets      every content is scanned again on the way out; a secret value that is
//                not masked is never handed out
//   unknown      refused by default: only the lines of the store, the changes in their
//                history, and the files and reasons of those changes can be asked for.
//                (A change that waits for votes, a side of a conflict, a content nobody
//                landed: never.)
//
// Every refusal and every send is one row of the outbound log (truth/outbound-rows.mjs):
// what, by its id or hash, never its content. A row is written before the refusal is
// answered and before the bytes of a send leave; when the log cannot be written, nothing
// is sent. After a refusal the session sends nothing more, except the one short message
// that tells the asker so.
//
// The class "public" (truth/publish.mjs): from a notes or internal store nothing is
// sent, except, while the owner has the release path switched on, the exact versions that
// two different people released for publishing. They leave through the CI door only, not
// before the time their approval names, and not after they were withdrawn. Such a session
// can ask for the released items and their content, and for nothing else of the store.
//
// Not here yet: the signed hidden list for caches and seeds on other machines (here
// the session reads the store's own list at every step, so it is never out of date).
//
// A DRY SESSION (opts.dry: true, "orchard ask --dry-run"). It runs every guard
// as a session does, and it can send nothing: send() and no() are refused. Since nothing is
// sent or tried to be sent, it writes no row of the outbound log; its refusals carry the
// guard that held (err.detail.guard). It has two asks of its own, which judge without
// ending the session, so that a dry run can say what WOULD be held back and why:
//   judge(id, path)   the guards that read a content: null, or { guard, code, message }
//   judgeWords(text)  the guards of words: null, or { guard, code, message }
// Neither hands out a byte. (A session that is not dry has neither.)

import { createHash } from 'node:crypto';
import { OrchardError, fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { openRequest } from '../door/request.mjs';
import { scanOptions } from '../door/intake.mjs';
import { grayOf } from '../truth/gray.mjs';
import { isTighter, readLabel, releaseOf } from '../truth/labels.mjs';
import { hasMarks, hiddenTextScanner, isHiddenPath } from '../truth/marks.mjs';
import { appendOutbound } from '../truth/outbound-log.mjs';
import { publicNow, publicVersionState } from '../truth/publish.mjs';
import { listRefs, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { heldFromLeaving } from '../truth/reviews.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { scanSecrets, streamScanner } from '../truth/secrets.mjs';
import { checkTransport, deliver } from './wire.mjs';

// (The door "ai" is the way to an outside model of the model register: an
// outside model is an outside asker. It is closed unless the owner lists it in
// "doors.on"; the rule book's starting value does not.)
export const DOORS = Object.freeze(['ai', 'ci', 'git']);
export const rightOf = (door) => `door-${door}`;
export const SEND_WINDOW_MS = 10 * 60 * 1000; // how old the signed request of an asker may be
const MAX_NO = 2048; // the longest message a door may send after a refusal

// What passed the two guards that read a content, while the store and its rules are as
// they were: store -> { state, ok: Set of "id" or "id\npath" }.
const passed = new WeakMap();

// Opens a session for one asker at one outside door.
//   request   makeRequest(signer, 'send', store.id, { door, at }): signed by the asker's key
//   opts.now        the time, in milliseconds
//   opts.transport  the function that carries bytes to the asker (see wire.mjs)
// Returns the session: { door, key, head, lines, change, files, content, words, send, no, sent }.
// Throws the refusal (and writes it down) when the asker may not use this door.
export function openOutbound(store, request, opts = {}) {
  const now = opts.now;
  if (!Number.isSafeInteger(now)) fail('USAGE', 'the outbound check needs the time');
  const dry = opts.dry === true;
  const write = dry ? null : checkTransport(opts.transport);
  if (store.readOnly || store.damaged) fail('READ_ONLY', 'the outbound log of this store cannot be written (the store is open read-only, or did not verify), so nothing is sent from it');

  let door = '?';
  let key = null;
  let over = null; // the refusal that ended the session
  let said = false; // the one message after a refusal was sent
  let handed = 0; // contents handed out since the last send
  let judging = false; // inside judge() or judgeWords() of a dry session
  const sent = { responses: 0, bytes: 0 };

  // Writes a refusal down and throws it. After a refusal the session is over. (A dry
  // session writes nothing down; while it only judges, the session goes on.)
  const refuse = (guard, code, message, about = {}) => {
    const err = new OrchardError(code, message, dry ? { guard } : undefined);
    if (!dry) appendOutbound(store, { what: 'refuse', door, key, time: now, guard, code, about });
    if (!judging) over = err;
    throw err;
  };
  // A guard of a dry session run as a judgment: null when it passes, else what held.
  const judged = (run) => {
    if (!dry) fail('USAGE', 'only a dry session judges without sending');
    live();
    judging = true;
    try {
      run();
      return null;
    } catch (err) {
      if (!(err instanceof OrchardError) || !err.detail) throw err;
      return { guard: err.detail.guard, code: err.code, message: err.message };
    } finally {
      judging = false;
    }
  };
  const noSend = () => fail('USAGE', 'this is a dry session of the outbound check (a dry run): it sends nothing');
  const live = () => {
    if (over) fail(over.code, `this session ended with a refusal, and sends nothing more: ${over.message}`);
  };

  // ── The asker: key and door ────────────────────────────────────────────────
  if (request && Array.isArray(request.sigs) && request.sigs[0] && isId(request.sigs[0][0], 'key')) key = request.sigs[0][0];
  let opened;
  try {
    opened = openRequest(store, request, 'send');
  } catch (err) {
    if (!(err instanceof OrchardError)) throw err;
    // An asker the store does not know, a signature that does not verify, a request for
    // something else: written down with the key it showed, and refused.
    if (dry) throw new OrchardError(err.code, err.message, { guard: 'key' });
    appendOutbound(store, { what: 'refuse', door, key, time: now, guard: 'key', code: err.code, about: { kind: 'open' } });
    throw err;
  }
  const who = opened.who;
  key = who.id;
  const rules = rulesOf(store);
  if (typeof opened.payload.door !== 'string' || !DOORS.includes(opened.payload.door)) refuse('door', 'UNKNOWN', `there is no outside door named "${String(opened.payload.door).slice(0, 40)}"; the doors are: ${DOORS.join(', ')}`, { kind: 'open' });
  door = opened.payload.door;
  if (!rules['doors.on'].includes(door)) refuse('door', 'STAYS_INSIDE', `the outside door "${door}" is closed in this store (rule "doors.on"); nothing is sent through it`, { kind: 'open' });
  if (opened.signers.length !== 1) refuse('key', 'NOT_ALLOWED', 'a request to send is signed by the one key that asks', { kind: 'open' });
  if (!Number.isSafeInteger(opened.payload.at) || Math.abs(now - opened.payload.at) > SEND_WINDOW_MS) refuse('key', 'STALE', 'the request to send was signed too long ago (or its time is not this time); sign a new one', { kind: 'open' });
  if (!who.rights.includes(rightOf(door))) refuse('key', 'NOT_ALLOWED', `the key "${who.name}" is not registered for the outside door "${door}" (it does not hold the right "${rightOf(door)}"); the owner, or two admins, can give it`, { kind: 'open' });
  // ── The class of the store ─────────────────────────────────────────────────
  // Only a code store is sent. From a notes or internal store nothing leaves, except, while
  // the owner has the public release path switched on, the exact versions that two people
  // released for publishing; and those leave through the CI door only.
  const cls = store.genesis.cls;
  const releasedOnly = cls !== 'code';
  if (releasedOnly && !rules['publish.on']) refuse('class', 'STAYS_INSIDE', `this is a store of class "${cls}"; only a code store is ever sent through an outside door, and the public release path of this store is switched off. Nothing was sent`, { kind: 'open' });
  if (releasedOnly && door !== 'ci') refuse('class', 'STAYS_INSIDE', `this is a store of class "${cls}"; what was released for publishing leaves through the CI door only, never through the door "${door}". Nothing was sent`, { kind: 'open' });
  const onlyReleased = (kind) => {
    if (releasedOnly) refuse('class', 'STAYS_INSIDE', `this is a store of class "${cls}": no line, no history and no list of files is sent from it, only the items that were released for publishing (ask for them with "released")`, { kind });
  };
  const due = new Map(); // release id -> the release, for those that may be sent now

  // What this session may be asked for: nothing, until it was reached from a line.
  const changes = new Set();
  const contents = new Map(); // content id -> the paths it may be asked for at (null: a reason)
  const allow = (id, path) => {
    let at = contents.get(id);
    if (!at) contents.set(id, (at = new Set()));
    at.add(path);
  };

  // A change may leave when no break-glass change that still waits for its review is in
  // its history (itself included).
  const cleared = new Set();
  const clear = (id, kind) => {
    if (cleared.has(id)) return;
    const held = heldFromLeaving(store, id);
    if (held.length) refuse('break-glass', 'STAYS_INSIDE', `the change ${held[0]} landed by break-glass and has not been reviewed by another person yet; until then it, and everything built on it, is not sent out`, { kind, id });
    cleared.add(id);
  };

  // The memory of what passed the hidden and the secrets guard, good while nothing new was
  // hidden and the rules are the same.
  const scan = scanOptions(store, rules);
  const stateNow = () => `${store.records.head('marks').seq}/${store.records.head('gray').seq}/${store.records.head('rulebook').seq}`;
  const okSet = () => {
    let p = passed.get(store);
    const state = stateNow();
    if (!p || p.state !== state || p.ok.size > 500000) passed.set(store, (p = { state, ok: new Set() }));
    return p.ok;
  };

  // The two guards that read a content. Returns nothing, or refuses.
  const guardContent = (id, path) => {
    if (grayOf(store, id)) refuse('hidden', 'HIDDEN_CONTENT', `the content ${id} was hidden or purged; it is never sent`, { kind: 'content', id });
    const strict = typeof path === 'string' && hasMarks(store) && isHiddenPath(store, path);
    const memo = strict ? `${id}\n${path}` : id;
    const ok = okSet();
    if (ok.has(memo)) return;
    if (store.content.state(id) !== 'present') refuse('unknown', 'NOT_LOCAL', `the bytes of the content ${id} are not in this store; nothing was sent`, { kind: 'content', id });
    const secrets = streamScanner(scan);
    const hidden = hiddenTextScanner(store, { path });
    let found = [];
    store.content.read(id, (part) => {
      if (!found.length) found = secrets.push(part);
      hidden.push(part);
    });
    if (found.length) refuse('secrets', 'SECRET', `the content ${id} holds a secret value that is not masked (${found[0].rule}); it is never sent`, { kind: 'content', id });
    if (hidden.hits().length) refuse('hidden', 'HIDDEN_CONTENT', `the content ${id} holds text that was hidden in this store; it is never sent`, { kind: 'content', id });
    ok.add(memo);
  };

  // Words that a door puts into its answer itself (a line name, a path, a message).
  const guardWords = (text, kind, id) => {
    const bytes = Buffer.from(String(text), 'utf8');
    const about = id ? { kind, id } : { kind };
    if (scanSecrets(bytes, { ...scan, force: true }).length) refuse('secrets', 'SECRET', 'words of the answer hold a secret value; they are never sent', about);
    if (hasMarks(store)) {
      const h = hiddenTextScanner(store, { strict: true });
      h.push(bytes);
      if (h.hits().length) refuse('hidden', 'HIDDEN_CONTENT', 'words of the answer hold text that was hidden in this store; they are never sent', about);
    }
  };

  // The words a change record holds itself: the paths of its files, its tags, its rename
  // records, its links. They leave with the record, so they pass the same two guards as
  // the content does. (Fixed: they were handed out as they
  // stood. A secret planted in a path, or a tag that repeats a line that was hidden later,
  // left the company, and the log said "send".)
  const guardRecord = (c, kind) => {
    const ok = okSet();
    const memo = `r\n${c.id}`;
    if (ok.has(memo)) return;
    const plain = [];
    for (const e of c.entries) plain.push(e.path);
    for (const k of ['t', 'r', 'l', 'k']) if (c.extra[k] !== undefined) plain.push(...[c.extra[k]].flat(3));
    guardWords(plain.join('\n'), kind, c.id);
    ok.add(memo);
  };

  // The label of a change. A change that was made from tighter material than this
  // store holds is here only by a release. One that stands in the history without its
  // release did not come through the one door: it is not sent.
  const guardLabel = (c, kind) => {
    if (c.extra.c === undefined) return;
    let label = null;
    try {
      label = readLabel(c.extra.c);
    } catch {
      label = null;
    }
    if (!label) refuse('class', 'STAYS_INSIDE', `the label of the change ${c.id} is not in its form; the change is not sent`, { kind, id: c.id });
    if (isTighter(label.cls, cls) && !(c.extra.p && releaseOf(store, c.extra.p))) refuse('class', 'STAYS_INSIDE', `the change ${c.id} was made from ${label.cls} material and has no release for this store; it is not sent`, { kind, id: c.id });
  };

  const session = {
    door,
    key,
    // The lines of the store: [{ name, head }]. A line that holds a break-glass change
    // which still waits for its review has head null and held: true: it is not sent, and
    // asking for it does not end the session.
    lines() {
      live();
      onlyReleased('head');
      const out = [];
      for (const r of listRefs(store)) {
        if (!r.target) continue;
        guardWords(r.name, 'head');
        if (!cleared.has(r.target) && heldFromLeaving(store, r.target).length) out.push({ name: r.name, head: null, held: true });
        else {
          cleared.add(r.target);
          changes.add(r.target);
          out.push({ name: r.name, head: r.target });
        }
      }
      return out;
    },
    // The change a line points to (null: no such line). The line's name is words too.
    head(ref) {
      live();
      onlyReleased('head');
      guardWords(ref, 'head');
      const r = readRef(store, ref);
      if (!r || !r.target) return null;
      clear(r.target, 'head');
      changes.add(r.target);
      return r.target;
    },
    // One change record of the history of a line the session was asked for.
    change(id) {
      live();
      onlyReleased('change');
      if (!changes.has(id)) refuse('unknown', 'UNKNOWN', `the change ${String(id).slice(0, 70)} was not reached from a line of this store; only the history of a line is sent`, { kind: 'change' });
      clear(id, 'change');
      const c = store.change(id);
      if (!c) refuse('unknown', 'DAMAGED', `the change ${id} is named by the history and is not in the store`, { kind: 'change', id });
      guardLabel(c, 'change');
      guardRecord(c, 'change');
      for (const p of c.parents) changes.add(p);
      allow(c.reason, null);
      if (c.extra.g) allow(c.extra.g, null); // the Git head of an imported change is content of the change
      for (const e of c.entries) {
        if (e.hash) allow(e.hash, e.path);
      }
      // Who made it: the name and the person of the key, as words of the answer. And which
      // of its contents are hidden: a door leaves those out (asking for one ends the session).
      const by = registerOf(store).get(c.author);
      const name = by ? by.name : null;
      const person = by ? by.person : null;
      if (name) guardWords(name, 'change');
      if (person) guardWords(person, 'change'); // the handle goes out too (the author line of a Git commit)
      const isHidden = (id) => Boolean(grayOf(store, id));
      return {
        id: c.id,
        parents: [...c.parents],
        author: c.author,
        name,
        person,
        time: c.time,
        reason: c.reason,
        reasonHidden: isHidden(c.reason),
        gitHeadHidden: c.extra.g ? isHidden(c.extra.g) : false,
        entries: c.entries.map((e) => (e.hash && isHidden(e.hash) ? { ...e, hidden: true } : { ...e })),
        // Without the label: the list of what a change was made from names contents of
        // other stores (a notes store among them) by their ids. That list stays inside.
        extra: structuredClone(Object.fromEntries(Object.entries(c.extra).filter(([k]) => k !== 'c'))),
      };
    },
    // The files of the project as they are at a change: [{ path, mode, hash }].
    files(id) {
      live();
      onlyReleased('files');
      if (!changes.has(id)) refuse('unknown', 'UNKNOWN', `the change ${String(id).slice(0, 70)} was not reached from a line of this store; only the history of a line is sent`, { kind: 'files' });
      clear(id, 'files');
      const out = [];
      // (A file whose content is hidden is marked, as in change(): a door leaves it out.)
      for (const f of store.trees.list(store.rootOf(id))) out.push(grayOf(store, f.hash) ? { path: f.path, mode: f.mode, hash: f.hash, hidden: true } : { path: f.path, mode: f.mode, hash: f.hash });
      // The paths are words of the answer: looked at before the list is handed out.
      const ok = okSet();
      if (!ok.has(`f\n${id}`)) {
        guardWords(out.map((f) => f.path).join('\n'), 'files', id);
        ok.add(`f\n${id}`);
      }
      for (const f of out) allow(f.hash, f.path);
      return out;
    },
    // The items that were released for publishing and may be sent now: two people
    // released and approved each, none is withdrawn, and its "not before" time has come;
    // judged per exact version, over every release of the same content at the same path.
    // [{ release, path, content, kind, batch }]. From a code store: none (its files leave
    // by its own rules).
    released() {
      live();
      if (!releasedOnly) return [];
      const out = [];
      for (const r of publicNow(store, now)) {
        guardWords(r.path, 'released');
        due.set(r.release, r);
        allow(r.content, r.path);
        out.push({ release: r.release, path: r.path, content: r.content, kind: r.kind, batch: r.batch });
      }
      return out;
    },
    // The bytes of one content: a file at its path (path given), or the reason of a change.
    // onPart(bytes) is called part by part, after the whole content passed the guards.
    content(id, path, onPart) {
      live();
      const at = contents.get(id);
      const wanted = path === undefined ? null : path;
      if (releasedOnly) {
        // Looked at again at this very moment (a release can be withdrawn, and the path
        // switched off, while a session is open); and said plainly why not, where it is a
        // release that is not public (yet, or any more).
        // Judged per exact version (this content at this path), over all its releases.
        const version = publicVersionState(store, id, wanted, now);
        const state = version ? version.state : null;
        if (state === 'public' && !rulesOf(store)['publish.on']) refuse('class', 'STAYS_INSIDE', 'the public release path of this store was switched off; nothing is sent', { kind: 'content', id });
        if (state === 'public' && at && at.has(wanted)) {
          guardContent(id, wanted);
          handed += 1;
          if (onPart) {
            store.content.read(id, onPart);
            return null;
          }
          return store.content.get(id);
        }
        if (state === 'not-yet') refuse('not-before', 'STAYS_INSIDE', `this item is released for publishing, and not before the time its approval names (${version.notBefore}); nothing of it is sent before then`, { kind: 'content', id });
        if (state === 'withdrawn') refuse('class', 'STAYS_INSIDE', 'this item was released for publishing and then withdrawn; it is not sent any more', { kind: 'content', id });
        if (state === 'released' || state === 'waits-third') refuse('class', 'STAYS_INSIDE', 'this item is released for publishing, and a second person (or, for this kind of item, a third) has not approved it yet; it is not sent', { kind: 'content', id });
        refuse('class', 'STAYS_INSIDE', `this is a store of class "${cls}": only the exact version of an item that was released for publishing is sent, and this content${wanted === null ? '' : ' at this path'} is not one (another version of a released item is not released)`, { kind: 'content' });
      }
      if (!at || !at.has(wanted)) refuse('unknown', 'UNKNOWN', `the content ${String(id).slice(0, 70)} is not a file${wanted === null ? ' reason' : ` at "${String(wanted).slice(0, 200)}"`} of a change this session reached; only the files and reasons of a line's history are sent`, { kind: 'content' });
      guardContent(id, wanted === null ? undefined : wanted);
      handed += 1;
      if (onPart) {
        store.content.read(id, onPart);
        return null;
      }
      return store.content.get(id);
    },
    // Words the door wrote itself, checked like content. Returns the text.
    words(text) {
      live();
      guardWords(text, 'words');
      return String(text);
    },
    // A dry session only (see the header): would this content, or these words, be held?
    judge(id, path) {
      return judged(() => guardContent(id, path === null || path === undefined ? undefined : path));
    },
    judgeWords(text) {
      return judged(() => guardWords(text, 'words'));
    },
    get dry() {
      return dry;
    },
    // Sends one response. parts: the bytes (one buffer or a list). about: { kind, of: [change ids] }.
    // The row of the log is written first; the bytes leave after it.
    send(parts, about = {}) {
      if (dry) noSend();
      live();
      const list = Array.isArray(parts) ? parts : [parts];
      const h = createHash('sha256');
      let bytes = 0;
      for (const part of list) {
        if (!(part instanceof Uint8Array)) fail('USAGE', 'a response is bytes');
        h.update(part);
        bytes += part.length;
      }
      // What the response was made from: every change (or release) is checked; the row names
      // the first 20 and says how many there were ("changes"). A door names the ends of what
      // it sent (the heads): what is before a head is known from the history.
      const all = about.of || [];
      for (const id of all) if (!changes.has(id) && !due.has(id)) refuse('unknown', 'UNKNOWN', 'a response names a change (or a release) this session did not reach', { kind: 'response' });
      const of = all.slice(0, 20);
      // The kind of a response is one plain word of the door's code, never a text.
      const kind = about.kind === undefined ? 'response' : about.kind;
      if (typeof kind !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(kind)) fail('USAGE', 'the kind of a response is one word: lower-case letters, digits and "-"');
      appendOutbound(store, { what: 'send', door, key, time: now, about: { kind, of, changes: all.length, contents: handed, bytes, hash: h.digest() } });
      handed = 0;
      for (const part of list) deliver(write, part);
      sent.responses += 1;
      sent.bytes += bytes;
      return { bytes };
    },
    // After a refusal: the one short message that tells the asker so. The words are the
    // check's own (the code and the next step, nothing of the store); the door only puts
    // them into the form of its protocol: frame(text) -> bytes, the text with at most 64
    // bytes around it.
    no(frame) {
      if (dry) noSend();
      if (!over) fail('USAGE', 'this session was not refused; there is nothing to say no to');
      if (said) fail('USAGE', 'the message after a refusal is sent once');
      said = true;
      const text = `refused (${over.code}): ${over.next}`.slice(0, MAX_NO);
      const bytes = typeof frame === 'function' ? frame(text) : Buffer.from(`${text}\n`, 'utf8');
      const plain = Buffer.from(text, 'utf8');
      if (!(bytes instanceof Uint8Array) || !Buffer.from(bytes).includes(plain) || bytes.length > plain.length + 64) fail('USAGE', 'the message after a refusal is the words of the outbound check, with at most 64 bytes of the door\'s own around them');
      deliver(write, bytes);
      return text;
    },
    get refused() {
      return over ? { code: over.code, message: over.message, next: over.next } : null;
    },
    get sent() {
      return { ...sent };
    },
  };
  return Object.freeze(session);
}
