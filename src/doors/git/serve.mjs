// The Git door, outbound: what a Git client is answered.
//
// Everything here is given a session of the outbound check (boundary/outbound.mjs) and
// nothing else: no store, no file, no connection. What an answer holds was asked of the
// session, and the bytes of the answer leave through session.send. So nothing leaves the
// company through the Git door that did not pass the outbound check, and every answer is
// one row of the outbound log.
//
//   bundle(session)            one file that "git clone" and "git fetch" read (a Git bundle)
//   advertise(session, svc)    the list of branches, as Git's smart HTTP protocol asks first
//   uploadPack(session, body)  the answer to a clone or a fetch: the objects that are wanted
//   report(session, lines)     the answer to a push (the push itself comes in through receive.mjs)
//   refused(session)           after a refusal: the one message that tells the client so
//
// The lines of the store are the branches: the line "main" is "refs/heads/main". A Git
// repository has one object format, so an answer holds the lines of one format (sha1,
// unless asked otherwise); a line whose commits came from a repository of the other format
// is left out. A line that is held back (a break-glass change that waits for its review)
// is left out as well.
//
// The named versions are the tags: each is "refs/tags/<name>", a plain
// (lightweight) tag on the commit of its change; an annotated tag that came in with an
// import goes out as its own tag object, byte for byte as it came (origin.mjs), and the ref
// names that tag object (advertise adds its peeled value, "NAME^{}", as Git does). The
// caller hands the list in (opts.tags: [{ name, change, object }], tags.mjs gitTagsOf); what leaves is
// asked of the session like every other ref: the name passes the session's check of words,
// and the change must be one the session reached from a line it hands out (a tag on a
// change of no such line is left out and said so, never sent another way).
//
// The protocol is Git's smart HTTP protocol, version 0, in its plainest form: no side
// band, no shallow clones, no filters. Written from the public description of the protocol.

import { fail } from '../../base/errors.mjs';
import { gitId } from './objects.mjs';
import { tagObjectsOf } from './origin.mjs';
import { PackWriter } from './packfile.mjs';
import { FLUSH, pkt, readPkts } from './pktline.mjs';
import { GitView } from './view.mjs';

export const SERVICES = Object.freeze(['git-upload-pack', 'git-receive-pack']);
const AGENT = 'agent=scion-orchard/1';
const HEX = /^[0-9a-f]+$/;
const zeroOf = (format) => '0'.repeat(format === 'sha256' ? 64 : 40);
export const refOf = (line) => `refs/heads/${line}`;
export const tagRefOf = (name) => `refs/tags/${name}`;

// The view of a session: commits worked out from what the session hands out.
export function viewOf(session) {
  return new GitView({ change: (id) => session.change(id), content: (id, path) => session.content(id, path) });
}

// The lines as Git branches, and the named versions as Git tags: { refs: [{ name, line,
// change, sha } | { name, tag, change, sha }], head: the branch HEAD names (or null),
// leftOut: [{ line, why } | { tag, why }] }. Sorted as Git sorts refs.
//   tags  [{ name, change }]: the named versions (truth/named.mjs namedVersions)
export function gitRefs(session, view, format = 'sha1', tags = []) {
  const refs = [];
  const leftOut = [];
  for (const l of session.lines()) {
    if (!l.head) {
      leftOut.push({ line: l.name, why: 'held back until a break-glass change is reviewed' });
      continue;
    }
    const commit = view.commitOf(l.head);
    if (commit.format !== format) {
      leftOut.push({ line: l.name, why: `its commits have the object format ${commit.format}` });
      continue;
    }
    refs.push({ name: refOf(l.name), line: l.name, change: l.head, sha: commit.sha });
  }
  // A tag goes out only on a commit of the history of a line that goes out (the view worked
  // those out above, through the session).
  for (const t of Array.isArray(tags) ? tags : []) {
    if (!t || typeof t.name !== 'string' || typeof t.change !== 'string') continue;
    const commit = view.commits.get(t.change);
    if (!commit) {
      leftOut.push({ tag: t.name, why: 'its change is not in the history of a line that goes out' });
      continue;
    }
    if (commit.format !== format) {
      leftOut.push({ tag: t.name, why: `its commit has the object format ${commit.format}` });
      continue;
    }
    session.words(t.name);
    // An imported annotated tag goes out as its own tag object (or chain of them), byte for
    // byte as it came in; its words pass the session's check of words first. sha is then the
    // id of the tag object, peeled the id of the commit (as Git shows it with "^{}").
    const objects = t.object && t.object.format === format ? tagObjectsOf(t.object, commit.sha, gitId) : null;
    if (objects) {
      for (const rest of t.object.chain) session.words(rest.toString('utf8'));
      refs.push({ name: tagRefOf(t.name), tag: t.name, change: t.change, sha: objects[objects.length - 1].sha, peeled: commit.sha, objects });
    } else refs.push({ name: tagRefOf(t.name), tag: t.name, change: t.change, sha: commit.sha });
  }
  refs.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
  const head = refs.find((r) => r.line === 'main') || refs.find((r) => r.line) || null;
  return { refs, head, leftOut };
}

// The changes that the history of these changes holds (themselves included).
function reachOf(view, heads) {
  const seen = new Set();
  const todo = [...heads];
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    todo.push(...view.changeOf(id).parents);
  }
  return seen;
}

// The pack with the objects a client needs: the commits of `wants` (change ids) and what
// is before them, without what the commits in `have` (commit ids) reach. Returns the
// parts of the pack (a list of buffers).
// tags: the tag objects to put in as well ([{ sha, body }], after the commits they name).
function packOf(view, wants, have, format, tags = []) {
  const objects = view.objectsFor(wants, have);
  const pack = new PackWriter({ algo: format });
  for (const o of objects) pack.add({ type: o.type, body: typeof o.body === 'function' ? o.body() : o.body });
  const put = new Set();
  for (const t of tags) {
    if (put.has(t.sha)) continue;
    put.add(t.sha);
    pack.add({ type: 'tag', body: t.body });
  }
  return pack.parts();
}

// The tag objects of these refs (annotated tags), each once, inner ones first.
const tagObjectsIn = (refs) => refs.flatMap((r) => r.objects || []);

// A Git bundle of lines of the store: one response.
//   opts.lines   the names of the lines (default: every line)
//   opts.format  'sha1' (default) or 'sha256'
//   opts.tags    the named versions, [{ name, change }] (see gitRefs); with opts.lines only
//                those on the history of the chosen lines go in
// Returns { refs: [{ name, sha }], head: { line, sha } (what HEAD names), leftOut, bytes }.
export function bundle(session, opts = {}) {
  const format = opts.format || 'sha1';
  const view = viewOf(session);
  const all = gitRefs(session, view, format, opts.tags);
  let refs = all.refs;
  if (opts.lines) {
    const heads = all.refs.filter((r) => r.line && opts.lines.includes(r.line));
    const reach = reachOf(view, heads.map((r) => r.change));
    refs = all.refs.filter((r) => (r.line ? opts.lines.includes(r.line) : reach.has(r.change)));
  }
  if (opts.lines) for (const line of opts.lines) if (!refs.some((r) => r.line === line)) fail('UNKNOWN', `the line "${String(line).slice(0, 100)}" is not one that can be put into a Git bundle of the format ${format} (no such line, or it is held back, or its commits have the other object format)`);
  if (!refs.some((r) => r.line)) fail('UNKNOWN', 'there is no line to put into a Git bundle');
  // The bundle names a HEAD, as "git bundle create FILE HEAD BRANCH" does, so that a plain
  // "git clone FILE" knows what to check out: the commit of the line "main" when it is in
  // the bundle, else of the first line asked for, else of the first line in Git's order of
  // names. Without a HEAD the clone comes out empty. (A bundle names HEAD by its commit
  // only; Git checks out a branch that has that commit.)
  const carried = refs.filter((r) => r.line);
  const chosen = carried.find((r) => r.line === 'main') || (opts.lines ? carried.find((r) => r.line === opts.lines[0]) : null) || carried[0];
  const head = [format === 'sha256' ? '# v3 git bundle\n@object-format=sha256\n' : '# v2 git bundle\n'];
  head.push(`${chosen.sha} HEAD\n`);
  for (const r of refs) head.push(`${r.sha} ${r.name}\n`);
  head.push('\n');
  const wanted = [...new Set(refs.map((r) => r.change))];
  const parts = [Buffer.from(head.join(''), 'utf8'), ...packOf(view, wanted, new Set(), format, tagObjectsIn(refs))];
  const sent = session.send(parts, { kind: 'git-bundle', of: wanted });
  return { refs: refs.map((r) => ({ name: r.name, sha: r.sha })), head: { line: chosen.line, sha: chosen.sha }, leftOut: all.leftOut, bytes: sent.bytes };
}

// The first answer of the smart HTTP protocol: the branches and what this door can do.
//   service: 'git-upload-pack' (clone, fetch) or 'git-receive-pack' (push)
//   opts.tags  the named versions, [{ name, change }] (see gitRefs)
// Returns { refs, bytes }.
export function advertise(session, service, opts = {}) {
  if (!SERVICES.includes(service)) fail('USAGE', `the Git door answers ${SERVICES.join(' and ')}`);
  const format = opts.format || 'sha1';
  const view = viewOf(session);
  const { refs, head } = gitRefs(session, view, format, opts.tags);
  const caps = service === 'git-upload-pack' ? [...(head ? [`symref=HEAD:${head.name}`] : []), `object-format=${format}`, AGENT] : ['report-status', 'no-thin', `object-format=${format}`, AGENT];
  const lines = [pkt(`# service=${service}\n`), FLUSH];
  // An annotated tag is followed by its peeled value, "<commit> refs/tags/NAME^{}", as Git
  // advertises it to a clone or a fetch.
  const listed = service === 'git-upload-pack' ? refs.flatMap((r) => (r.peeled ? [r, { name: `${r.name}^{}`, sha: r.peeled }] : [r])) : refs;
  const rows = service === 'git-upload-pack' && head ? [{ name: 'HEAD', sha: head.sha }, ...listed] : listed;
  if (!rows.length) lines.push(pkt(`${zeroOf(format)} capabilities^{}\0${caps.join(' ')}\n`));
  rows.forEach((r, i) => lines.push(pkt(i === 0 ? `${r.sha} ${r.name}\0${caps.join(' ')}\n` : `${r.sha} ${r.name}\n`)));
  lines.push(FLUSH);
  const sent = session.send(lines, { kind: 'git-refs', of: refs.map((r) => r.change) });
  return { refs: refs.map((r) => ({ name: r.name, sha: r.sha })), bytes: sent.bytes };
}

// Reads the request of a clone or a fetch: { wants: [commit ids], haves: [commit ids], done }.
export function readUploadRequest(body, format = 'sha1') {
  const len = zeroOf(format).length;
  const wants = [];
  const haves = [];
  let done = false;
  for (const p of readPkts(body).pkts) {
    if (p.kind !== 'data') continue;
    const text = p.data.toString('latin1').replace(/\n$/, '');
    const [word, id] = text.split(' ');
    if (word === 'want' || word === 'have') {
      if (typeof id !== 'string' || id.length !== len || !HEX.test(id)) fail('USAGE', `the Git request names an id that is not one of the object format ${format}`);
      (word === 'want' ? wants : haves).push(id);
    } else if (word === 'done') done = true;
    else if (word === 'shallow' || word === 'deepen' || word === 'deepen-since' || word === 'deepen-not' || word === 'filter') fail('NOT_ALLOWED', 'the Git door gives whole histories: a shallow or filtered clone is not answered. Clone without --depth and without --filter');
    else fail('USAGE', `the Git request holds a line this door does not know ("${word.slice(0, 20)}")`);
  }
  return { wants, haves, done };
}

// The answer to a clone or a fetch. body: the bytes of the request ("want", "have", "done").
// Returns { wants, common, objects: sent or not, bytes }.
export function uploadPack(session, body, opts = {}) {
  const format = opts.format || 'sha1';
  const { wants, haves, done } = readUploadRequest(body, format);
  const view = viewOf(session);
  const { refs } = gitRefs(session, view, format, opts.tags);
  // What is wanted is a commit of the history of a branch that was offered, or the tag
  // object of an annotated tag that was offered (opts.tags, as for advertise).
  const tagged = new Map();
  for (const r of refs) for (const o of r.objects || []) tagged.set(o.sha, r);
  const changes = [];
  const tags = [];
  for (const sha of wants) {
    const tag = tagged.get(sha);
    if (tag) {
      changes.push(tag.change);
      tags.push(...tag.objects);
      continue;
    }
    const change = view.byCommit.get(sha);
    if (!change) fail('UNKNOWN', `the Git request wants the commit ${sha}, which is not in the history of a branch of this store`);
    changes.push(change);
  }
  const common = haves.filter((sha) => view.byCommit.has(sha));
  const lines = [];
  if (common.length) lines.push(pkt(`ACK ${common[0]}\n`));
  else if (wants.length) lines.push(pkt('NAK\n'));
  if (!wants.length || !done) {
    // Nothing is wanted, or the client is still saying what it has: the answer ends here.
    const sent = session.send(lines.length ? lines : [FLUSH], { kind: 'git-talk', of: refs.map((r) => r.change) });
    return { wants: wants.length, common: common.length, objects: false, bytes: sent.bytes };
  }
  const parts = [...lines, ...packOf(view, changes, new Set(common), format, tags)];
  const sent = session.send(parts, { kind: 'git-pack', of: changes });
  return { wants: wants.length, common: common.length, objects: true, bytes: sent.bytes };
}

// The answer to a push. results: [{ ref, ok: true, changes } | { ref, ok: false, why,
// changes }] (receive.mjs); unpack: 'ok' or the reason the pack could not be read. The
// reasons are words of this answer: they pass the outbound check like every word.
// A push that landed is answered "ok", also when its line is held from leaving (a
// break-glass change that waits for its review is in its history): the head of the line is
// not asked for. The row of the log names (in "of") only changes this push itself landed,
// and of those only the ones the session hands out without a refusal: the heads of lines
// that may leave. A change of a held line is not named, and nothing of it goes out.
export function report(session, { unpack = 'ok', results = [] }) {
  const one = (text) => String(text).replace(/[\r\n\0]+/g, ' ').slice(0, 1000);
  const lines = [pkt(`unpack ${session.words(one(unpack))}\n`)];
  const landed = new Set(results.flatMap((r) => r.changes || []));
  for (const r of results) {
    if (r.ok) lines.push(pkt(`ok ${session.words(r.ref)}\n`));
    else lines.push(pkt(`ng ${session.words(r.ref)} ${session.words(one(r.why))}\n`));
  }
  lines.push(FLUSH);
  // (lines() does not refuse a held line: it gives it with head null.)
  const of = landed.size ? [...new Set(session.lines().filter((l) => l.head && landed.has(l.head)).map((l) => l.head))] : [];
  return session.send(lines, { kind: 'git-push-report', of });
}

// After a refusal of the outbound check: the one message for the client, as Git shows an
// error of the other side. Returns the words that were sent.
export function refused(session) {
  return session.no((text) => pkt(`ERR ${text}\n`));
}
