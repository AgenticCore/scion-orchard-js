// The CI door, outbound: what a CI job, a deploy job or a publishing job is answered.
//
// Everything here is given a session of the outbound check (boundary/outbound.mjs) and
// nothing else: no store, no file, no connection. What an answer holds was asked of the
// session, and the bytes of the answer leave through session.send, as one response. So
// nothing leaves the company through the CI door that did not pass the outbound check, and
// every answer is one row of the outbound log. (The same rule as the Git door, git/serve.mjs.)
//
//   changedFiles(session, opts)   which files changed between two versions of a line
//   exportArchive(session, opts)  one version as an archive (tar, tar.gz, zip); or only what
//                                 changed since a version the CI job has; or only what it lacks
//   fetchByHash(session, opts)    file contents by their ids, in one response
//   exportReleased(session, opts) the items released for publishing, from a notes or
//                                 internal store; the only thing such a store ever sends
//   refused(session)              after a refusal: the one message that tells the job so
//
// A version is named by its line (default "main") and, when it is not the head of the line,
// by its change id. A version is the files of the project at that change.
//
// A file whose content is hidden is not part of any answer: it is left out and counted, as
// the Git door leaves it out of a tree (the session marks such a file in the list of the
// files of a version, so no history is walked to find it). A content id is the hash of the bytes (see
// base/hash.mjs), so the CI job can check every byte it got; it always should.
//
// The answers, in plain words:
//   changes   JSON text, format "orchard-changes/1":
//             { format, line, change, since, added: [{ path, mode, id }],
//               changed: [{ path, mode, id, before: { mode, id } }], deleted: [{ path, mode, id }], hidden }
//   export    an archive. Its first entry is the manifest ".orchard/export.json" (a path that
//             can never be a file of a project: the door refuses ".orchard"), format
//             "orchard-export/1": { format, line, change, time, since, files: [{ path, mode, id,
//             sent, why?, before? }], deleted, hidden }. "sent" says whether the bytes are in
//             the archive; when not, "why" is one word: "have" (the job said it has them),
//             "gitlink" (a link to a commit of another repository; no bytes, as in "git
//             archive"), "path" (a path an archive cannot hold), "link" (a link with no target).
//             With "since", "files" lists only what was added or changed, and "deleted" what
//             is gone; without it, every file of the version.
//   fetch     an archive (tar unless asked otherwise) whose entries are named by the content
//             id and hold its bytes.
//   released  an archive. First entry ".orchard/released.json", format "orchard-released/1":
//             { format, items: [{ release, path, id, kind, batch, sent, why? }] }; then each
//             released item at its path.

import { fail } from '../../base/errors.mjs';
import { parseId } from '../../base/hash.mjs';
import { ARCHIVE_FORMATS, archiveParts, archivePathProblem } from './archive.mjs';
import { Walk } from './walk.mjs';

// The versions of the three answers in JSON (changes, export, released). The "format" field of an answer is "orchard-<name>/<version>".
export const CHANGES_FORMAT = 1;
export const EXPORT_FORMAT = 1;
export const RELEASED_FORMAT = 1;
export const MANIFEST_PATH = '.orchard/export.json';
export const RELEASED_PATH = '.orchard/released.json';
export const MAX_FETCH = 50000; // ids in one fetch
export const MAX_HAVE = 1000000; // ids the job may say it has

const json = (value) => Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
const fileRow = (f) => ({ path: f.path, mode: f.mode, id: f.id });
const before = (b) => ({ mode: b.mode, id: b.id });

// The fixed forms of the answers: the fields in one order, whatever order they were given in.
export function changesBytes(v) {
  const changed = v.changed.map((f) => ({ ...fileRow(f), before: before(f.before) }));
  return json({ format: `orchard-changes/${CHANGES_FORMAT}`, line: v.line, change: v.change, since: v.since, added: v.added.map(fileRow), changed, deleted: v.deleted.map(fileRow), hidden: v.hidden });
}

export function manifestBytes(v) {
  const files = v.files.map((f) => {
    const row = { ...fileRow(f), sent: f.sent };
    if (f.why !== undefined) row.why = f.why;
    if (f.before !== undefined) row.before = before(f.before);
    return row;
  });
  return json({ format: `orchard-export/${EXPORT_FORMAT}`, line: v.line, change: v.change, time: v.time, since: v.since, files, deleted: v.deleted.map(fileRow), hidden: v.hidden });
}

export function releasedBytes(v) {
  const items = v.items.map((i) => {
    const row = { release: i.release, path: i.path, id: i.id, kind: i.kind, batch: i.batch, sent: i.sent };
    if (i.why !== undefined) row.why = i.why;
    return row;
  });
  return json({ format: `orchard-released/${RELEASED_FORMAT}`, items });
}

function formatOf(format, fallback) {
  const f = format === undefined ? fallback : format;
  if (!ARCHIVE_FORMATS.includes(f)) fail('USAGE', `the CI door writes archives as ${ARCHIVE_FORMATS.join(', ')}; ask for one of those`);
  return f;
}

// The version asked for: { walk, to }. A change that is not the head must be in the history
// of the line. (opts.walkLimit: a smaller limit for the walk than walk.mjs has.)
function versionOf(session, opts) {
  const walk = new Walk(session, opts.line === undefined ? 'main' : opts.line, opts.walkLimit);
  let to = walk.head;
  if (opts.change !== undefined && opts.change !== null) {
    parseId(opts.change, 'change');
    if (!walk.find(opts.change)) fail('UNKNOWN', `the change ${opts.change} is not in the history of the line "${walk.line}"; name a change of that line, or leave the change out to get the head`);
    to = opts.change;
    walk.startAt(to); // what is newer than the version is not part of the answer
  }
  return { walk, to };
}

// The older version of a comparison: a change of the history of the version, or null.
function sinceOf(walk, since) {
  if (since === undefined || since === null) return null;
  parseId(since, 'change');
  if (!walk.find(since)) fail('UNKNOWN', `the change ${since} is not in the history of the version ${walk.head} of the line "${walk.line}"; name an older version, or ask for the whole version instead (leave "since" out)`);
  return since;
}

const byPath = (list) => {
  const out = new Map();
  for (const f of list) out.set(f.path, { mode: f.mode, hash: f.hash, hidden: f.hidden === true });
  return out;
};

// What differs between two versions (before: null = nothing), with hidden contents left out
// on both sides. The session marks a file whose content is hidden (hidden: true), so no
// history is walked for it. Returns { added, changed, deleted, hidden }, in the order of the paths.
function diffOf(session, to, since) {
  const afterList = session.files(to);
  const after = byPath(afterList);
  const beforeList = since ? session.files(since) : [];
  const before = byPath(beforeList);
  const out = { added: [], changed: [], deleted: [], hidden: 0 };
  for (const f of afterList) {
    const a = after.get(f.path);
    const b = before.get(f.path);
    if (b && b.hash === a.hash && b.mode === a.mode) continue;
    const bVisible = b && !b.hidden;
    if (a.hidden) {
      out.hidden += 1;
      if (bVisible) out.deleted.push({ path: f.path, mode: b.mode, id: b.hash }); // gone from what the job can see
      continue;
    }
    if (bVisible) out.changed.push({ path: f.path, mode: a.mode, id: a.hash, before: { mode: b.mode, id: b.hash } });
    else out.added.push({ path: f.path, mode: a.mode, id: a.hash });
  }
  for (const f of beforeList) {
    if (after.has(f.path)) continue;
    const b = before.get(f.path);
    if (!b.hidden) out.deleted.push({ path: f.path, mode: b.mode, id: b.hash });
  }
  out.deleted.sort((x, y) => Buffer.compare(Buffer.from(x.path), Buffer.from(y.path)));
  return out;
}

// ── Which files changed ─────────────────────────────────────────────────────

// opts: { line = 'main', change (default: the head), since (default: the first parent of
// the change; null: from nothing, so every file is "added") }.
// Returns { line, change, since, added, changed, deleted, hidden, bytes }.
export function changedFiles(session, opts = {}) {
  const { walk, to } = versionOf(session, opts);
  let since;
  if (opts.since === undefined) since = walk.record(to).parents[0] || null; // the session reached it with the change
  else since = sinceOf(walk, opts.since);
  const d = diffOf(session, to, since);
  const body = { line: walk.line, change: to, since, added: d.added, changed: d.changed, deleted: d.deleted, hidden: d.hidden };
  const sent = session.send([changesBytes(body)], { kind: 'ci-changes', of: [to] });
  return { line: walk.line, change: to, since, added: d.added, changed: d.changed, deleted: d.deleted, hidden: d.hidden, bytes: sent.bytes };
}

// ── Export ──────────────────────────────────────────────────────────────────

// opts: { line = 'main', change, since, have: [content ids the job holds already],
// format = 'tar.gz' }.
//   since  only what was added or changed since that change (and what was deleted, in the
//          manifest): a second export after one changed file sends only that file
//   have   contents the job holds already are named in the manifest and not sent
//          ("upload only what the other side lacks")
// Returns { line, change, since, format, files, sent, deleted, hidden, leftOut, bytes }.
export function exportArchive(session, opts = {}) {
  const format = formatOf(opts.format, 'tar.gz');
  const have = new Set();
  if (opts.have !== undefined) {
    if (!Array.isArray(opts.have)) fail('USAGE', 'name the contents the job holds already as a list of content ids');
    if (opts.have.length > MAX_HAVE) fail('TOO_BIG', `the job may name at most ${MAX_HAVE} contents it holds; ask for the changes since a version it has instead`);
    for (const id of opts.have) {
      parseId(id, 'content');
      have.add(id);
    }
  }
  const { walk, to } = versionOf(session, opts);
  const since = sinceOf(walk, opts.since);
  const record = walk.record(to);
  const d = diffOf(session, to, since);
  // One list in the order of the paths: what was added and what was changed.
  const listed = [...d.added, ...d.changed].sort((x, y) => Buffer.compare(Buffer.from(x.path), Buffer.from(y.path)));
  const files = [];
  const entries = [];
  const leftOut = { have: 0, gitlink: 0, path: 0, link: 0 };
  for (const f of listed) {
    const row = f.before ? { path: f.path, mode: f.mode, id: f.id, sent: false, before: f.before } : { path: f.path, mode: f.mode, id: f.id, sent: false };
    files.push(row);
    let why = null;
    if (f.mode === 'gitlink') why = 'gitlink';
    else if (archivePathProblem(f.path)) why = 'path';
    else if (have.has(f.id)) why = 'have';
    if (!why) {
      const bytes = session.content(f.id, f.path);
      if (f.mode === 'link') {
        const target = Buffer.from(bytes).toString('utf8');
        // A target that is not UTF-8 would come out changed (replacement characters): left out.
        if (target === '' || target.includes('\0') || !Buffer.from(target, 'utf8').equals(Buffer.from(bytes))) why = 'link';
        else entries.push({ path: f.path, mode: 'link', target });
      } else entries.push({ path: f.path, mode: f.mode === 'exec' ? 'exec' : 'file', bytes });
    }
    if (why) {
      row.why = why;
      leftOut[why] += 1;
    } else row.sent = true;
  }
  const manifest = { line: walk.line, change: to, time: record.time, since, files, deleted: d.deleted, hidden: d.hidden };
  // The time of every entry is the time of the change: the same version gives the same bytes.
  const parts = archiveParts(format, [{ path: MANIFEST_PATH, mode: 'file', bytes: manifestBytes(manifest) }, ...entries], { time: Math.max(0, Math.floor(record.time / 1000)) });
  const sent = session.send(parts, { kind: 'ci-export', of: [to] });
  return { line: walk.line, change: to, since, format, files: files.length, sent: entries.length, deleted: d.deleted.length, hidden: d.hidden, leftOut, bytes: sent.bytes };
}

// ── Fetch by hash ───────────────────────────────────────────────────────────

// opts: { line = 'main', change, ids: [content ids], format = 'tar' }.
// A content is sent when it is a file of the version, or of a change of its history (or the
// reason of such a change): what the session reached. Anything else is refused by the
// outbound check, which writes the refusal down; knowing a hash is never enough.
// Returns { change, ids, bytes }.
export function fetchByHash(session, opts = {}) {
  const format = formatOf(opts.format, 'tar');
  if (!Array.isArray(opts.ids) || opts.ids.length === 0) fail('USAGE', 'name the contents to fetch: a list of content ids');
  if (opts.ids.length > MAX_FETCH) fail('TOO_BIG', `one fetch names at most ${MAX_FETCH} contents; fetch them in several parts`);
  const ids = [];
  const seen = new Set();
  for (const id of opts.ids) {
    parseId(id, 'content');
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  const { walk, to } = versionOf(session, opts);
  const at = new Map();
  for (const f of session.files(to)) if (!at.has(f.hash)) at.set(f.hash, f.path);
  walk.findPaths(ids.filter((id) => !at.has(id)));
  const entries = [];
  for (const id of ids) {
    const path = at.has(id) ? at.get(id) : walk.pathOf.get(id);
    const bytes = path === undefined ? session.content(id) : session.content(id, path);
    entries.push({ path: id, mode: 'file', bytes });
  }
  const sent = session.send(archiveParts(format, entries, { time: 0 }), { kind: 'ci-fetch', of: [to] });
  return { change: to, ids: ids.length, bytes: sent.bytes };
}

// ── Released items ────────────────────────────────────────────────────

// From a notes or internal store, while the owner has the public release path switched on:
// the exact versions that two people released for publishing, whose "not before" time has
// come, and that were not withdrawn. Nothing else of such a store is ever sent. (From a code
// store: no item; its files leave as versions.)
// When two releases name the same path, the newest is the one in the archive.
// opts: { format = 'tar.gz' }. Returns { items, sent, bytes }.
export function exportReleased(session, opts = {}) {
  const format = formatOf(opts.format, 'tar.gz');
  const items = session.released();
  const newest = new Map();
  for (const item of items) newest.set(item.path, item); // oldest first: the last one stays
  const rows = [];
  const entries = [];
  for (const item of items) {
    const row = { release: item.release, path: item.path, id: item.content, kind: session.words(item.kind), batch: item.batch === null || item.batch === undefined ? null : session.words(item.batch), sent: false };
    rows.push(row);
    if (newest.get(item.path) !== item) row.why = 'newer';
    else if (archivePathProblem(item.path)) row.why = 'path';
    else {
      entries.push({ path: item.path, mode: 'file', bytes: session.content(item.content, item.path) });
      row.sent = true;
    }
  }
  const parts = archiveParts(format, [{ path: RELEASED_PATH, mode: 'file', bytes: releasedBytes({ items: rows }) }, ...entries], { time: 0 });
  const sent = session.send(parts, { kind: 'ci-released', of: items.map((i) => i.release) });
  return { items: rows.length, sent: entries.length, bytes: sent.bytes };
}

// ── After a refusal ─────────────────────────────────────────────────────────

// The one message for the job, as plain text with a line end (a CI job reads it as the body
// of a refused answer). Returns the words that were sent.
export function refused(session) {
  return session.no();
}
