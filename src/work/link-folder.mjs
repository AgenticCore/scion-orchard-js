// The working folder of a LINK (jobs W7 part 2 and Z3): "link pull" and "link push".
//
// A builder with a right to one folder of the project makes no clone (a clone holds the
// records of the whole store). Through a link (server/clone.mjs) the builder brings the
// files the key may read into a folder of this machine, and sends back a change of the
// files that differ.
//
//   pullLink(store, link, dir, { line })
//       asks the server which files the key may read at the head of the line (the ask
//       objects.paths: every path through the one read check), fetches their bytes (the ask
//       objects.want with [content, change, path]: judged at that path once more), writes
//       them, and remembers the head and the content of each file.
//   pushLink(store, link, dir, { signer, reason, now })
//       reads the folder (the same walk and the same ignore rules as "read"), stages the
//       bytes of the files that differ from what was remembered (the proof of possession:
//       the forward sends them before the change), and signs ONE propose on the remembered
//       head. The door of the server judges it as any change. There is NO MERGE on this
//       machine: when the line moved, the server's own rebase decides; a refusal is shown
//       as it is. After a change that landed, the folder is brought to the new head.
//
// What the folder remembers: <folder>/.orchard/link-state.json (the walk never reads the
// folder ".orchard"): { store, line, change, files: { path: { content, mode } } }. It is a
// setting of this machine, not a record.
//
// What is left out, and said: a large file (it travels in pieces, which are handed out only
// to a key that may read the content by its id: that needs a clone), a link or a Git link,
// hidden content, and a path this system cannot hold. A file that was left out at the pull is
// not remembered, so a push never deletes it.

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes, isId } from '../base/hash.mjs';
import { byBytes, splitPath } from '../base/paths.mjs';
import { pathProblem } from '../door/checks.mjs';
import { stageBytes } from '../door/intake.mjs';
import { makeRequest } from '../door/request.mjs';
import { propose } from '../door/via.mjs';
import { encodePacket } from '../truth/proposals.mjs';
import { walk } from './read.mjs';

export const LINK_STATE = 'link-state.json';
const WANT_BATCH = 200; // files asked for in one call
const MAX_REASON = 4000;
const stateFile = (dir) => path.join(dir, '.orchard', LINK_STATE);

// What the folder remembers, or null. A file that does not read is refused, never guessed.
export function linkStateOf(dir) {
  const file = stateFile(dir);
  if (!fs.existsSync(file)) return null;
  let s;
  try {
    s = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('DAMAGED', `${file} is not readable; move your edits away, remove the file and pull again`);
  }
  if (!s || !isId(s.store, 'record') || typeof s.line !== 'string' || !isId(s.change, 'change') || !s.files || typeof s.files !== 'object') fail('DAMAGED', `${file} does not say what was pulled; move your edits away, remove the file and pull again`);
  const files = new Map();
  for (const [p, f] of Object.entries(s.files)) {
    if (f && isId(f.content, 'content')) files.set(p, { content: f.content, mode: f.mode === 'exec' ? 'exec' : 'file' });
  }
  return { store: s.store, line: s.line, change: s.change, files };
}

function saveState(dir, state) {
  const file = stateFile(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const files = {};
  for (const p of [...state.files.keys()].sort(byBytes)) files[p] = state.files.get(p);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ store: state.store, line: state.line, change: state.change, files }, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

// Where a path of the project lies in the folder, or null when this system cannot hold it
// there (a name of the tools, a name Windows or macOS reads as another, a way out of the
// folder). The path came from a server: it is never trusted to stay inside.
function placeOf(dir, rel) {
  let parts;
  try {
    parts = splitPath(rel);
  } catch {
    return null;
  }
  if (pathProblem(rel, true) || parts.some((part) => part.includes('\\') || part.includes(':'))) return null;
  const full = path.resolve(dir, ...parts);
  return full.startsWith(`${path.resolve(dir)}${path.sep}`) ? full : null;
}

// The folder against what it remembers: { entries: what a change would hold, bytes: Map path
// -> bytes of each file that differs, counts, left: [{ path, why }] }.
function differing(dir, state) {
  const seen = walk(dir, true);
  const out = { entries: [], bytes: new Map(), counts: { added: 0, changed: 0, deleted: 0 }, left: [] };
  const here = new Set();
  for (const s of seen.skipped) out.left.push({ path: s.path, why: s.why });
  for (const item of seen.items) {
    here.add(item.rel);
    if (item.kind !== 'file') {
      out.left.push({ path: item.rel, why: 'a link is not sent from the folder of a link; that needs a clone' });
      continue;
    }
    if (pathProblem(item.rel, true)) {
      out.left.push({ path: item.rel, why: 'bad-name' });
      continue;
    }
    const bytes = fs.readFileSync(item.full);
    const id = idOf('content', bytes);
    const was = state.files.get(item.rel);
    if (was && was.content === id) continue;
    out.entries.push({ path: item.rel, mode: was ? was.mode : 'file', hash: id });
    out.bytes.set(item.rel, bytes);
    out.counts[was ? 'changed' : 'added'] += 1;
  }
  // A remembered file that is gone from the folder is deleted by the change. One that an
  // ignore rule leaves out now, or that lies where the folder could not be looked at, stays.
  const kept = [...seen.ignoredDirs, ...seen.protectedDirs];
  const under = (rel) => kept.some((d) => d === '' || rel === d || rel.startsWith(`${d}/`));
  for (const rel of state.files.keys()) {
    if (here.has(rel) || seen.ignoredFiles.has(rel) || under(rel)) continue;
    out.entries.push({ path: rel });
    out.counts.deleted += 1;
  }
  return out;
}

export function pullLink(store, link, dir, opts = {}) {
  const state = linkStateOf(dir);
  if (state && state.store !== store.id) fail('USAGE', `${dir} was pulled from another store; give its own link with --store, or pull into a new folder`);
  if (!state && fs.existsSync(dir) && fs.readdirSync(dir).length) fail('EXISTS', `the folder ${dir} is not empty and was not made by "link pull"; pull into a new or empty folder`);
  const line = opts.line || (state ? state.line : 'main');
  if (state && line !== state.line) fail('USAGE', `this folder holds the line "${state.line}"; pull the line "${line}" into a folder of its own`);
  if (state) {
    const d = differing(dir, state);
    if (d.entries.length) fail('USAGE', `${d.entries.length === 1 ? 'one file' : `${d.entries.length} files`} of this folder differ from what was pulled (${d.entries[0].path}); send them first (orchard link push) or put them back: a pull never overwrites your edits and never merges`);
  }
  const list = link.ask('objects.paths', { at: line });
  const change = typeof list.change === 'string' && isId(list.change, 'change') ? list.change : null;
  if (!change) fail('UNKNOWN', `there is no line "${String(line).slice(0, 100)}" with a file that your key may read`);
  const out = { folder: dir, line, change, written: 0, same: 0, removed: 0, files: 0, left: [] };
  const next = new Map();
  const todo = [];
  for (const row of Array.isArray(list.files) ? list.files : []) {
    const [rel, raw, mode, st] = row;
    const full = typeof rel === 'string' ? placeOf(dir, rel) : null;
    if (!full) out.left.push({ path: String(rel).slice(0, 200), why: 'this system cannot hold a file of this name in the folder' });
    else if (st !== 'ok') out.left.push({ path: rel, why: 'its content was hidden by an admin' });
    else if (mode !== 'file' && mode !== 'exec') out.left.push({ path: rel, why: `it is a ${mode === 'link' ? 'link' : 'Git link'}; that needs a clone` });
    else todo.push({ path: rel, full, mode, content: idFromBytes(raw, 'content'), raw });
  }
  // The bytes: asked for by [content, change, path], some hundred files in one call. What
  // the folder holds already (remembered with the same content) is not asked for again.
  const have = new Map();
  let ask = todo.filter((f) => !(state && state.files.has(f.path) && state.files.get(f.path).content === f.content));
  const changeRaw = idToBytes(change, 'change');
  const large = new Set();
  for (let round = 0; ask.length; round += 1) {
    if (round > 100000) fail('FAULT', 'fetching the files did not end');
    const batch = ask.slice(0, WANT_BATCH);
    const got = link.ask('objects.want', { want: batch.map((f) => [f.raw, changeRaw, f.path]), pieces: [] });
    let progress = 0;
    for (const [raw, bytes] of got.whole || []) {
      const id = idFromBytes(raw, 'content');
      if (idOf('content', bytes) !== id) fail('DAMAGED', 'the bytes the server sent for a file do not hash to their id');
      if (!have.has(id)) progress += 1;
      have.set(id, Buffer.from(bytes));
    }
    for (const [raw] of got.lists || []) large.add(idFromBytes(raw, 'content'));
    const later = new Set((got.rest || []).filter((r) => r instanceof Uint8Array).map((raw) => idFromBytes(raw, 'content')));
    const again = batch.filter((f) => later.has(f.content) && !have.has(f.content));
    // Nothing came and the server only names what is left: stop, do not ask for ever.
    if (!progress && again.length === batch.length) fail('STALE', 'the server sent none of the files that were asked for; pull again');
    ask = [...again, ...ask.slice(WANT_BATCH)];
  }
  for (const f of todo) {
    const kept = state && state.files.has(f.path) && state.files.get(f.path).content === f.content;
    if (kept) {
      out.same += 1;
      next.set(f.path, { content: f.content, mode: f.mode });
      continue;
    }
    const bytes = have.get(f.content);
    if (!bytes) {
      out.left.push({ path: f.path, why: large.has(f.content) ? 'a large file travels in pieces; that needs a clone' : 'the server did not hand out its bytes (the line moved, or it is not for your key any more); pull again' });
      continue;
    }
    fs.mkdirSync(path.dirname(f.full), { recursive: true });
    const tmp = `${f.full}.orchard-${process.pid}.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, f.full);
    out.written += 1;
    next.set(f.path, { content: f.content, mode: f.mode });
  }
  // A remembered file that the head no longer holds for this key leaves the folder (it is
  // as it was pulled: the folder was compared with its memory above).
  if (state) {
    for (const rel of state.files.keys()) {
      if (next.has(rel) || todo.some((f) => f.path === rel)) continue;
      const full = placeOf(dir, rel);
      if (full) fs.rmSync(full, { force: true });
      out.removed += 1;
    }
  }
  saveState(dir, { store: store.id, line, change, files: next });
  out.files = next.size;
  return out;
}

export function pushLink(store, link, dir, opts) {
  const state = linkStateOf(dir);
  if (!state) fail('USAGE', `${dir} was not made by "orchard link pull"; pull first`);
  if (state.store !== store.id) fail('USAGE', `${dir} was pulled from another store; give its own link with --store`);
  const reason = typeof opts.reason === 'string' ? opts.reason.trim() : '';
  if ([...reason].length < 3) fail('NEEDS_REASON', 'say why the change is made: --reason TEXT, in at least 3 characters');
  if (reason.length > MAX_REASON) fail('TOO_BIG', `the reason is at most ${MAX_REASON} characters`);
  const d = differing(dir, state);
  const out = { folder: dir, line: state.line, base: state.change, counts: d.counts, left: d.left, state: 'nothing-to-do', change: null, proposal: null, needed: null, refreshed: false };
  if (!d.entries.length) return out;
  const who = opts.signer.keyId;
  // The bytes are held until the forward sends them, before the change (the proof of
  // possession). Anything that looks like a secret stays on this machine: nothing is sent.
  const stage = (bytes, what) => {
    const got = stageBytes(store, bytes, { path: what, now: opts.now, who });
    if (got.held) fail(got.held === 'too-large' ? 'TOO_BIG' : 'SECRET', got.held === 'too-large' ? `"${what}" is a large file; it travels in pieces, and that needs a clone. Nothing was sent` : `"${what}" holds a secret-looking value${got.masked && got.masked[0] ? ` (${got.masked[0].rule}, line ${got.masked[0].line})` : ''}; take it out. Nothing was sent`);
    return got.id;
  };
  for (const e of d.entries) if (e.hash) stage(d.bytes.get(e.path), e.path);
  const why = stage(Buffer.from(reason, 'utf8'), 'the reason');
  const packet = encodePacket({ storeId: store.id, ref: state.line, base: state.change, author: who, reason: why, entries: d.entries, extra: {}, flags: {} });
  const answer = propose(store, makeRequest(opts.signer, 'propose', store.id, { packet: packet.bytes }), opts.now);
  out.state = answer.state;
  out.change = answer.change || null;
  out.proposal = answer.proposal || null;
  out.needed = answer.needed ?? null;
  if (answer.conflicts) out.conflicts = answer.conflicts;
  if (answer.state !== 'landed') return out;
  // Landed: what was sent is what the line holds now. The folder is then brought to the new
  // head (the server may have put the change onto newer work of others).
  for (const e of d.entries) {
    if (e.hash) state.files.set(e.path, { content: e.hash, mode: e.mode });
    else state.files.delete(e.path);
  }
  saveState(dir, state);
  try {
    const pulled = pullLink(store, link, dir, { line: state.line });
    out.refreshed = true;
    out.head = pulled.change;
    out.written = pulled.written;
  } catch (err) {
    out.refreshError = String(err && err.message ? err.message : err).slice(0, 300);
  }
  return out;
}
