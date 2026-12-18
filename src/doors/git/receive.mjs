// The Git door, inbound by "git push": the commits a Git client sends become changes.
//
// They come in like an import (import.mjs): through the one door, signed by the key of
// the person who runs the gateway, each commit one change, with its Git head, so that the
// same commit ids come out again. Nothing of the pack is stored as it is.
//
// What a push can do:
//   - move a line forward by commits that are built on it (or that merge it in);
//   - start a new line, with its first commits.
// What it cannot do, each with its reason in the answer:
//   - move a guarded line (in a code store: "main"): a change reaches it only after
//     another person approved it. Push to another line, and offer the change inside;
//   - rewrite a line (a forced push), or delete one: history is not taken away.
// A tag: a NEW tag becomes a named version (act "named-add", door/named.mjs)
// on the change of its commit, when the pushing key may add one (the owner, or in a code
// store a person with the right "code"). Moving or deleting a tag by push is refused unless
// the key is the owner's (then "named-move" and "named-remove"). A tag comes in as a name on
// a commit: an annotated tag object is not kept, and it goes out again as a plain
// (lightweight) tag on the same commit.
//
// This file reads what came in and lands it. The answer to the client is written by
// serve.mjs (report), through the session of the outbound check.

import { OrchardError, fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { actOf } from '../../door/acts.mjs';
import { stageReason } from '../../door/intake.mjs';
import '../../door/named.mjs';
import { makeRequest } from '../../door/request.mjs';
import { gitTagNameProblem, namedOf, tagNameProblem } from '../../truth/named.mjs';
import { checkRefName, listRefs, readRef } from '../../truth/refs.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { importCommits, knownCommits } from './import.mjs';
import { insideReader } from './inside.mjs';
import { parseTag } from './objects.mjs';
import { readPack } from './packfile.mjs';
import { readPkts } from './pktline.mjs';
import { GitView } from './view.mjs';

const HEADS = 'refs/heads/';
const TAGS = 'refs/tags/';
const isZero = (id) => /^0+$/.test(id);

// Reads the request of a push: { commands: [{ old, new, ref }], pack: bytes }.
export function readPushRequest(body, format = 'sha1') {
  const len = format === 'sha256' ? 64 : 40;
  const { pkts, pos } = readPkts(body, { untilFlush: true });
  const commands = [];
  for (const p of pkts) {
    if (p.kind !== 'data') continue;
    const text = p.data.toString('utf8').replace(/\n$/, '').split('\0')[0];
    const [old, next, ...name] = text.split(' ');
    const ok = (id) => typeof id === 'string' && id.length === len && /^[0-9a-f]+$/.test(id);
    if (old === 'shallow' || old === 'push-cert') fail('NOT_ALLOWED', 'the Git door takes a plain push: no shallow push and no signed push certificate');
    if (!ok(old) || !ok(next) || !name.length) fail('USAGE', `a line of the push is not "<old id> <new id> <branch>", with ids of the object format ${format}`);
    commands.push({ old, new: next, ref: name.join(' ') });
  }
  if (!commands.length) fail('USAGE', 'the push names no branch');
  return { commands, pack: Buffer.from(body.subarray(pos)) };
}

// Lands what a push brings.
//   body         the bytes of the request (the commands, then the pack)
//   opts.signer  the key that signs the changes (the person who runs the gateway)
//   opts.now     the time, in milliseconds
// Returns { unpack: 'ok' | reason, results: [{ ref, line, ok: true, landed, gaps, sameIds,
// changes } | { ref, ok: false, why } | { ref, line, ok: false, why, landed, changes }] }:
// what serve.mjs/report tells the client. changes: the change ids this push landed on that
// line, in order (the last one is the head it moved the line to). A push of several commits
// lands them one by one; when a later one is refused, the earlier ones stay landed, and the
// answer says how many.
export function receivePack(store, body, opts = {}) {
  const { signer, now } = opts;
  if (!signer || !Number.isSafeInteger(now)) fail('USAGE', 'a push needs the key that signs for it, and the time');
  const format = opts.format || 'sha1';
  const { commands, pack } = readPushRequest(body, format);
  // What the store has already, as Git objects: to read a pack that leans on them, and to
  // know the commits that need not come in again.
  const view = new GitView(insideReader(store));
  const lines = listRefs(store).filter((r) => r.target).map((r) => r.name);
  const known = knownCommits(store, view, lines);
  const fromStore = (id) => {
    const change = view.byCommit.get(id);
    if (change) return { type: 'commit', body: view.commits.get(change).body };
    const dir = view.byTree.get(id);
    if (dir) return { type: 'tree', body: dir.body };
    const blob = view.byBlob.get(id);
    if (blob) return { type: 'blob', body: view.reader.content(blob.hash, blob.path) };
    return null;
  };
  const sent = new Map();
  if (pack.length) {
    try {
      for (const o of readPack(pack, { algo: format, resolve: fromStore })) sent.set(o.id, { type: o.type, body: o.body });
    } catch (err) {
      if (!(err instanceof OrchardError)) throw err;
      return { unpack: `the pack could not be read (${err.code})`, results: commands.map((c) => ({ ref: c.ref, ok: false, why: 'the pack could not be read' })) };
    }
  }
  const source = { read: (id) => sent.get(id) || fromStore(id), hashLen: format === 'sha256' ? 32 : 20, format };
  const results = [];
  const tagged = []; // [{ c, slot }]: the tags, done after the branches they may name
  let tick = 0;
  for (const c of commands) {
    const no = (why) => results.push({ ref: c.ref, ok: false, why });
    if (c.ref.startsWith(TAGS)) {
      const slot = { ref: c.ref, ok: false, why: '' };
      results.push(slot);
      tagged.push({ c, slot });
      continue;
    }
    if (!c.ref.startsWith(HEADS)) {
      no('only branches (refs/heads/…) and tags (refs/tags/…) can be pushed');
      continue;
    }
    const line = c.ref.slice(HEADS.length);
    try {
      checkRefName(line);
    } catch {
      no('this is not a name a line of the store can have (letters, digits, ".", "_", "-", and "/" between parts)');
      continue;
    }
    if (isZero(c.new)) {
      no('a line is not deleted through the Git door: history is not taken away');
      continue;
    }
    const at = readRef(store, line);
    const head = at && at.target ? view.commitOf(at.target).sha : null;
    if ((head || null) !== (isZero(c.old) ? null : c.old)) {
      no(head ? 'the line moved on since you fetched it: fetch first, then push again' : 'there is no such line here (yet); push it as a new branch');
      continue;
    }
    if (c.new === head) {
      results.push({ ref: c.ref, line, ok: true, landed: 0, gaps: [], sameIds: true });
      continue;
    }
    if (known.has(c.new)) {
      no(head ? 'this would move the line to a commit that is in the store already, without a new commit: a line only moves forward, by new commits' : 'a new line starts with a new commit: this commit is in the store already, on another line');
      continue;
    }
    try {
      const out = importCommits(store, source, c.new, { signer, line, now: now + (tick += 1000), known, exact: true });
      for (const [sha, change] of out.changes) known.set(sha, change);
      results.push({ ref: c.ref, line, ok: true, landed: out.landed, gaps: out.gaps, sameIds: out.sameIds, changes: out.landedNow });
    } catch (err) {
      if (!(err instanceof OrchardError) || ['FAULT', 'READ_ONLY', 'BUSY'].includes(err.code)) throw err;
      // The commits before the refused one landed, each a change of its own, and stay on
      // the line: the answer says so, and which commit was refused.
      const so = err.landedSoFar;
      if (so && so.landed > 0) {
        results.push({ ref: c.ref, line, ok: false, why: `${so.landed} of ${so.commits} commits landed and are on the line; commit ${String(so.commit).slice(0, 12)} was refused: ${err.code}: ${err.message.replace(/\.$/, '')}. Fetch, then push the rest.`, landed: so.landed, changes: so.changes });
      } else no(`${err.code}: ${err.message}`);
    }
  }
  for (const { c, slot } of tagged) Object.assign(slot, pushTag(store, c, { signer, now: now + (tick += 1000), known, view, read: source.read }));
  return { unpack: 'ok', results };
}

// The commit a pushed id names: itself, or what an annotated tag (or a chain of them)
// names. Returns { commit, message } or null.
function peel(read, id) {
  let message = null;
  let o = read(id);
  let at = id;
  for (let hops = 0; o && o.type === 'tag' && hops < 20; hops++) {
    const t = parseTag(o.body);
    if (message === null) message = Buffer.from(t.message).toString('utf8').split('-----BEGIN ')[0].trim();
    at = t.object;
    o = read(at);
  }
  return o && o.type === 'commit' ? { commit: at, message } : null;
}

// One pushed tag: a new one becomes a named version; moving or deleting one needs the
// owner's key. Returns the result for the answer: { ok: true, ref, named } or { ok: false, why }.
function pushTag(store, c, { signer, now, known, view, read }) {
  const name = c.ref.slice(TAGS.length);
  const no = (why) => ({ ok: false, why });
  // A new name passes the one check of a new named version; a name that is there already
  // (moved or deleted by the owner) only the rules of Git.
  const there = gitTagNameProblem(name) ? null : namedOf(store, name);
  const problem = there ? gitTagNameProblem(name) : tagNameProblem(name);
  if (problem) return no(`this is not a name a named version can have: ${problem}`);
  const who = registerOf(store).live(signer.keyId);
  const owner = who.roles.includes('owner');
  const target = () => {
    const p = peel(read, c.new);
    if (!p) return { why: 'the tag does not name a commit' };
    const change = known.get(p.commit);
    if (!change) return { why: 'the tag names a commit that is on no line of the store; push its branch first, then the tag' };
    return { change, message: p.message };
  };
  const reason = (text) => {
    const r = stageReason(store, text, { now, who: who.id });
    const id = r.held ? stageReason(store, `A tag of a Git push (its words were not taken: ${r.held}).`, { now, who: who.id }).id : r.id;
    store.flush();
    return idToBytes(id, 'content');
  };
  const act = (kind, payload) => {
    try {
      return { id: actOf(kind)(store, makeRequest(signer, kind, store.id, { ...payload, at: now }), now).id };
    } catch (err) {
      if (!(err instanceof OrchardError) || ['FAULT', 'DAMAGED', 'READ_ONLY', 'BUSY'].includes(err.code)) throw err;
      return { why: `${err.code}: ${err.message}` };
    }
  };
  if (isZero(c.old)) {
    if (isZero(c.new)) return no('there is nothing to push for this tag');
    if (there) return no('there is a named version of this name already; fetch first');
    const t = target();
    if (t.why) return no(t.why);
    const done = act('named-add', { name, change: idToBytes(t.change, 'change'), why: reason(t.message || `The Git tag "${name}", pushed through the Git door.`) });
    return done.why ? no(done.why) : { ok: true, named: done.id, landed: 0, gaps: [], sameIds: true };
  }
  if (!there) return no('there is no named version of this name here; fetch first');
  if (view.commitOf(there.change).sha !== c.old) return no('the named version moved since you fetched it; fetch first');
  if (!owner) return no('a tag is moved or deleted by push only with the key of the owner (a named version is guarded)');
  if (isZero(c.new)) {
    const done = act('named-remove', { name, why: reason(`The Git tag "${name}" was deleted by a Git push of the owner.`) });
    return done.why ? no(done.why) : { ok: true, named: done.id, landed: 0, gaps: [], sameIds: true };
  }
  const t = target();
  if (t.why) return no(t.why);
  const done = act('named-move', { name, change: idToBytes(t.change, 'change'), why: reason(t.message || `The Git tag "${name}" was moved by a Git push of the owner.`) });
  return done.why ? no(done.why) : { ok: true, named: done.id, landed: 0, gaps: [], sameIds: true };
}
