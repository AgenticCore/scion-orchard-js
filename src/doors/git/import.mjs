// The Git door, inbound: Git commits come into a store.
//
// Everything comes in through the one door, as changes signed by the key of the person who
// imports (or who runs the gateway a "git push" comes through): every file passes the
// intake (secrets are masked or held, hidden text is held), every change passes the checks
// of the door (paths, sizes, the rules of the store).
//
//   - Each commit becomes one change. The first-parent history of the branch lands on one
//     line (an import: "git/<name>"); a side branch that a merge brought in lands on a line
//     of its own, "<line>.side-<12 letters of its last commit>", which starts at the change
//     it branched from. A merge is a change with its other parents named.
//   - Each change keeps its Git head (origin.mjs): the bytes of the commit that its files
//     and parents do not give. So the same commit ids come out again (view.mjs).
//   - The read is by our own code (repo-reader.mjs, packfile.mjs): the git program is not needed.
//   - A second run lands nothing: a commit that is a change of these lines already is
//     known by its id.
//   - A file the door does not take is a gap, never a refused commit: the change lands
//     without it, and the report names commit, path and why. A commit message that holds
//     a secret is withheld (the change gets a plain reason, and no Git head). The report
//     says plainly when ids will differ on export because of that: a gap, a masked secret,
//     a withheld message, a file name that is not text.
//
// It also does this:
//   - Only a key that holds the right "door-git" imports.
//     The importer's own key signs every imported change (propose below, signed by
//     opts.signer); there is no shared import key.
//   - Every import ends with ONE import record (act "import-record", door/imports.mjs),
//     signed by the importer: the source and branch (one content), the tip commit, the line,
//     how many changes came in, the old Git authors as written (one content), the old Git
//     signatures checked (oldsig.mjs: checked, failed, not checked), how many commits will
//     not come out with the same id, how many tags came in. An import that is refused part
//     way writes its record for what landed, then refuses.
//   - The tags of the repository come in as named versions (act "named-import"): the same
//     name, on the change of the same commit. An annotated tag keeps its message as the
//     reason and who made it as written, "imported, not proved", and its tag object byte
//     for byte (origin.mjs), so that it goes out as the same tag object. A tag on a commit that did
//     not come in, or a name that is given already, is listed in the report, never made up.
//   - An imported change is never a vote, and an old Git name gives no right: the history
//     shows it "as written, imported, not proved" (work/history.mjs gitAuthorOf).
//
// A SECRET INSIDE AN OLD COMMIT: of the two ways allowed, this door takes "mask the
// secret and mark that commit as not identical on export" (the smaller
// change). A file with a secret value is stored masked (the real value only sealed for the
// admins, never in the clear); a message or Git head with a secret is withheld (the change
// gets a plain reason and keeps no Git head); with "secrets.mode" = "hold" the file does not
// come in at all (a gap). Each such commit is named in the report (notIdentical: commit and
// why) and counted in the import record (odd): its id, and the ids after it, differ on
// export. In no way is a secret stored unmasked.
//
// Not imported: the other branches of the repository (one branch per run).

import { isUtf8 } from 'node:buffer';
import { OrchardError, fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { actOf } from '../../door/acts.mjs';
import { pathProblem } from '../../door/checks.mjs';
import { forwardOf } from '../../door/forward.mjs';
import { propose, withdraw } from '../../door/via.mjs';
import { DOOR_GIT } from '../../door/imports.mjs';
import { duringImport, takeImportPass } from '../../door/named.mjs';
import { scanOptions, stageBytes, stageReason } from '../../door/intake.mjs';
import { makeRequest } from '../../door/request.mjs';
import { namedOf, tagNameProblem } from '../../truth/named.mjs';
import { encodePacket } from '../../truth/proposals.mjs';
import { listRefs, readRef } from '../../truth/refs.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { rulesOf } from '../../truth/rulebook.mjs';
import { inspectSecrets } from '../../truth/secrets.mjs';
import { insideReader } from './inside.mjs';
import { encodeCommit, isTreeMode, parseCommit, parseTag, parseTree } from './objects.mjs';
import { checkOldSignature, commitSignature, signerKeys } from './oldsig.mjs';
import { encodeGitHead, encodeGitTag } from './origin.mjs';
import { GitRepoReader } from './repo-reader.mjs';
import { GitView } from './view.mjs';

// The pass that lets the tags of an import come in (door/named.mjs), taken once, here.
const IMPORT_PASS = takeImportPass();

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const OUR_MODE = { 100644: 'file', 100755: 'exec', 120000: 'link', 160000: 'gitlink' };

export const lineOf = (name) => `git/${name}`;
const sideOf = (line, sha) => `${line}.side-${sha.slice(0, 12)}`;
const isSideOf = (line, name) => name.startsWith(`${line}.side-`);

// The commits that are changes of these lines already: Map commit id -> change id.
// lines: the names of the lines to look at (their whole history: also what their merges
// brought in).
export function knownCommits(store, view, lines) {
  const known = new Map();
  for (const name of lines) {
    const r = readRef(store, name);
    if (!r || !r.target) continue;
    view.commitOf(r.target); // works out every commit before it as well
    const todo = [r.target];
    while (todo.length) {
      const cur = todo.pop();
      const sha = view.commitOf(cur).sha;
      if (known.has(sha)) continue;
      known.set(sha, cur);
      todo.push(...view.changeOf(cur).parents);
    }
  }
  return known;
}

// Imports one branch of a Git repository.
//   gitDir       the repository (its .git folder, a bare repository, or a work folder)
//   opts.signer  the key that imports (registered in the store)
//   opts.name    a short name for the import: its changes land on "git/<name>"
//   opts.branch  the branch to import (default: the one HEAD names)
//   opts.now     the time, in milliseconds
//   opts.source  the words the person typed for where the history comes from (kept in the
//                import record as content; default: the folder given)
//   opts.signerKeys  [{ name, bytes }]: public key files to check old Git signatures with
// Returns { line, head, branch, commit, format, commits, landed, upToDate, sideLines, gaps:
// [{ commit, path, why }], masked, withheld, sameIds, notIdentical: [{ commit, why }],
// signatures: { checked, failed, notChecked, unsigned, keys }, authors, tags: { found,
// in: [{ name, change }], already: [names], left: [{ name, why }] }, record }.
export function importGit(store, gitDir, opts = {}) {
  const { signer, name } = opts;
  if (!signer || typeof name !== 'string' || !NAME.test(name)) fail('USAGE', 'an import needs the key that imports and a short name (lower-case letters, digits, "-" and "_")');
  if (!Number.isSafeInteger(opts.now)) fail('USAGE', 'an import needs the time');
  // ON A CLONE an import is refused, plainly. An import reads the
  // import records and the named versions (logs of the ledger, which a clone does not hold),
  // gives every commit a time of its own one tick after the last (the server judges a
  // request by its own clock) and takes a held change back again: none of it is right
  // through the forward, and until now the commits were written into the clone's own copy
  // and never reached the server. So it runs where the store is.
  if (forwardOf(store) || store.replica) fail('NOT_ALLOWED', 'a Git history is imported on the machine that holds the store, not on a clone: an import reads the import records and the named versions, which a clone does not hold. Run "orchard git import" with --store on the folder of the server\'s store (the key needs the right door-git there); the clone then fetches the imported line (orchard server fetch)');
  // Only a key with the right door-git imports. Asked before anything is read.
  const who = registerOf(store).live(signer.keyId);
  if (!who.rights.includes(DOOR_GIT)) fail('NOT_ALLOWED', `the key "${who.name}" does not hold the right "${DOOR_GIT}"; only a key with that right imports from Git. An admin gives it, like any other right`);
  const keys = signerKeys(opts.signerKeys || []);
  const repo = new GitRepoReader(gitDir);
  try {
    const refs = repo.refs();
    const head = refs[0];
    const wanted = opts.branch ? `refs/heads/${opts.branch}` : head.head || null;
    const ref = wanted ? refs.find((r) => r.name === wanted) : null;
    const tip = ref ? ref.id : !opts.branch && head.id ? head.id : null;
    if (!tip) fail('UNKNOWN', opts.branch ? `the Git repository has no branch "${String(opts.branch).slice(0, 100)}"` : 'the Git repository has no commit to import (HEAD names nothing)');
    const branch = wanted ? wanted.replace('refs/heads/', '') : null;
    const line = lineOf(name);
    const view = new GitView(insideReader(store));
    const lines = listRefs(store, line).map((r) => r.name).filter((n) => n === line || isSideOf(line, n));
    const source = { read: (id) => repo.read(id), hashLen: repo.hashLen, format: repo.objectFormat() };
    const where = { source: typeof opts.source === 'string' && opts.source.trim() ? opts.source.trim() : String(gitDir), branch };
    let out;
    try {
      out = importCommits(store, source, tip, { signer, line, now: opts.now, known: knownCommits(store, view, lines), signerKeys: keys });
    } catch (err) {
      // Refused part way: what landed stays landed, and gets its record too.
      const so = err instanceof OrchardError ? err.landedSoFar : null;
      if (so && so.landed > 0 && so.facts && so.facts.lastCommit) {
        try {
          const at = readRef(store, line);
          writeRecord(store, signer, opts.now, { ...where, tip: so.facts.lastCommit, line, head: at ? at.target : null, count: so.landed, facts: so.facts, tags: 0 });
        } catch (recordErr) {
          if (!(recordErr instanceof OrchardError)) throw recordErr;
        }
      }
      throw err;
    }
    const { changes, landedNow, facts, ...report } = out;
    // The tags of the repository, as named versions on the changes of their commits.
    // (Inside the pass of this import: the act named-import is taken for the changes this
    // import found on its lines or brought in, and at no other time.)
    const tags = duringImport(IMPORT_PASS, { store, key: signer.keyId, changes: changes.values() }, () => tagsIn(store, repo, refs, changes, { signer, line, now: opts.now }));
    const record = writeRecord(store, signer, opts.now, { ...where, tip: report.commit, line, head: report.head, count: report.landed, facts, tags: tags.in.length });
    return {
      ...report,
      branch,
      signatures: { ...facts.sigs, unsigned: facts.unsigned, keys: keys.given },
      authors: facts.authors.size,
      tags,
      record,
    };
  } finally {
    repo.close();
  }
}

// A typed text (or a text the door writes) kept as a content: its id. A text the intake
// does not take is replaced by a plain one; a secret in it is kept masked.
function contentOfText(store, text, what, who, now) {
  let out = stageBytes(store, Buffer.from(text, 'utf8'), { path: `(${what})`, now, who });
  if (out.held) out = stageBytes(store, Buffer.from(`(${what}: not taken by the door, ${out.held})`, 'utf8'), { path: `(${what})`, now, who });
  if (out.held) fail('NOT_ALLOWED', `${what} could not be kept (${out.held})`);
  return out.id;
}

// The one import record of this import (door/imports.mjs). Returns its id.
function writeRecord(store, signer, now, r) {
  const who = signer.keyId;
  const sourceId = contentOfText(store, `source: ${r.source}\nbranch: ${r.branch || '(the one HEAD names)'}\n`, 'the source of the import', who, now);
  const authors = [...r.facts.authors].sort();
  const authorsId = authors.length ? contentOfText(store, `${authors.join('\n')}\n`, 'the old Git authors', who, now) : null;
  store.flush();
  const payload = {
    source: idToBytes(sourceId, 'content'),
    tip: Buffer.from(String(r.tip), 'hex'),
    line: r.line,
    head: r.head ? idToBytes(r.head, 'change') : null,
    count: r.count,
    authors: authorsId ? idToBytes(authorsId, 'content') : null,
    sigs: [r.facts.sigs.checked, r.facts.sigs.failed, r.facts.sigs.notChecked],
    odd: r.facts.odd,
    tags: r.tags,
    at: now,
  };
  return actOf('import-record')(store, makeRequest(signer, 'import-record', store.id, payload), now).id;
}

// The words of a tag message without the signature that a signed tag carries at its end.
function tagWords(message) {
  let text = Buffer.from(message).toString('utf8');
  for (const mark of ['-----BEGIN PGP SIGNATURE-----', '-----BEGIN SSH SIGNATURE-----', '-----BEGIN SIGNED MESSAGE-----']) {
    const at = text.indexOf(mark);
    if (at >= 0) text = text.slice(0, at);
  }
  return text.trim();
}

// The tags of a repository brought in as named versions (act "named-import",
// door/named.mjs): the same name, on the change of the same commit, with who made an
// annotated tag as written ("imported, not proved"). These tags are part of the history
// that comes in, not a new decision of the importer, so a machine key with the right
// door-git brings them in too. An annotated tag keeps its tag object byte for byte (field
// "object"). Returns { found, in: [{ name, change, annotated }], already: [names], left:
// [{ name, why }], plain: [{ name, why }]: annotated tags that came in and will go out as
// plain tags }.
// Runs only inside duringImport (door/named.mjs): the act named-import is taken only then.
function tagsIn(store, repo, refs, changes, { signer, line, now }) {
  const out = { found: 0, in: [], already: [], left: [], plain: [] };
  const add = actOf('named-import');
  for (const r of refs) {
    if (!r.name.startsWith('refs/tags/')) continue;
    out.found += 1;
    const name = r.name.slice('refs/tags/'.length);
    const problem = tagNameProblem(name);
    if (problem) {
      out.left.push({ name, why: `not a name for a version here: ${problem}` });
      continue;
    }
    // A tag names a commit, or an annotated tag object that names one (or another tag).
    let id = r.id;
    let message = null;
    let tagger = null;
    let o = repo.read(id);
    // The tag objects on the way, each without its first line ("object <id>"), the one the
    // name points to first; null when one of them cannot be given again byte for byte.
    let rests = [];
    for (let hops = 0; o && o.type === 'tag' && hops < 20; hops++) {
      const t = parseTag(o.body);
      if (message === null) {
        message = t.message;
        const h = t.headers.find((x) => x.key === 'tagger');
        tagger = h ? Buffer.from(h.value).toString('utf8') : null;
      }
      const body = Buffer.from(o.body);
      const first = body.indexOf(0x0a) + 1;
      const rest = body.subarray(first);
      if (rests && Buffer.from(`object ${t.object}\n`, 'latin1').equals(body.subarray(0, first)) && isUtf8(rest)) rests.push(rest);
      else rests = null;
      id = t.object;
      o = repo.read(id);
    }
    if (!o || o.type !== 'commit') {
      out.left.push({ name, why: 'it does not name a commit' });
      continue;
    }
    const change = changes.get(id);
    if (!change) {
      out.left.push({ name, why: `its commit ${id} did not come in with this import (it is not in the history of the branch)` });
      continue;
    }
    const there = namedOf(store, name);
    if (there) {
      if (there.change === change) out.already.push(name);
      else out.left.push({ name, why: `the name is given already, to the change ${there.change}` });
      continue;
    }
    try {
      const words = message !== null ? tagWords(message) : '';
      const why = contentOfText(store, words || `The Git tag "${name}", brought in by the import onto "${line}".`, 'the reason', signer.keyId, now);
      const by = tagger ? contentOfText(store, tagger, 'who made the tag in Git', signer.keyId, now) : null;
      // The tag object itself, kept byte for byte (origin.mjs encodeGitTag), so that it goes
      // out as the same tag object. One that holds a secret, or text hidden here, is not
      // kept: the tag then goes out as a plain tag on its commit, and the report says so.
      let object = null;
      if (rests && rests.length) {
        const kept = stageBytes(store, encodeGitTag({ format: repo.objectFormat(), chain: [...rests].reverse() }), { path: '(the Git tag)', now, who: signer.keyId });
        if (kept.held || kept.masked.length) out.plain.push({ name, why: 'its tag object holds a secret, or text hidden here, and is not kept' });
        else object = kept.id;
      } else if (rests === null) out.plain.push({ name, why: 'its tag object is not in a form that can be given again byte for byte' });
      store.flush();
      add(store, makeRequest(signer, 'named-import', store.id, { name, change: idToBytes(change, 'change'), why: idToBytes(why, 'content'), tagger: by ? idToBytes(by, 'content') : null, object: object ? idToBytes(object, 'content') : null, at: now }), now);
      out.in.push({ name, change, annotated: object !== null });
    } catch (err) {
      if (!(err instanceof OrchardError) || ['FAULT', 'DAMAGED', 'READ_ONLY', 'BUSY'].includes(err.code)) throw err;
      out.left.push({ name, why: `${err.code}: ${err.message}` });
    }
  }
  return out;
}

// Lands the commits that a tip reaches and that are not changes yet.
//   source       { read(id) -> { type, body } | null, hashLen, format }: the Git objects
//   tip          the id of the commit (or of a tag of it) to bring in
//   opts.signer  the key that signs the changes
//   opts.line    the line the first-parent history lands on
//   opts.known   Map commit id -> change id: the commits that are changes already
//   opts.now     the time, in milliseconds
//   opts.exact   refuse a commit that cannot come in exactly as it is (a push)
//   opts.signerKeys  the public keys to check old Git signatures with (oldsig.mjs signerKeys)
// Returns { line, head, commit, format, commits (how many were new), landed, upToDate,
// sideLines, gaps, masked, withheld, sameIds, notIdentical: [{ commit, why }], changes: Map
// commit id -> change id (also the known ones), landedNow: the change ids this call landed,
// in order, facts: { sigs: { checked, failed, notChecked }, unsigned, authors: Set of the old
// authors as written, odd, lastCommit } }. When a commit is refused, the ones before it stay
// landed and the refusal carries err.landedSoFar (with its facts so far).
export function importCommits(store, source, tip, opts) {
  const { signer, line, now } = opts;
  const who = registerOf(store).live(signer.keyId);
  const rules = rulesOf(store);
  const format = source.format;
  const changeFor = new Map(opts.known || []);

  // ── 1. The commits the tip reaches and that are new, parents before children ─
  // (Without recursion: a history can be long. A commit is looked at twice: first its
  // parents are put on top of it, then, when they are done, it is done. A loop cannot be:
  // the id of a commit is a hash over the ids of its parents.)
  let tipId = tip;
  for (let hops = 0, o = source.read(tipId); o && o.type === 'tag' && hops < 20; hops++) {
    tipId = parseTag(o.body).object; // a ref that points at a tag
    o = source.read(tipId);
  }
  const readCommit = (id) => {
    const o = source.read(id);
    if (!o || o.type !== 'commit') fail('DAMAGED', `the Git repository lacks the commit ${String(id).slice(0, 64)}, or it is not a commit`);
    return parseCommit(o.body);
  };
  const commits = new Map(); // sha -> parsed commit (only those that are new)
  const order = [];
  const seen = new Map(); // sha -> 1 (its parents are being done) | 2 (done)
  const todo = [tipId];
  while (todo.length) {
    const id = todo[todo.length - 1];
    if (seen.get(id) === 2 || changeFor.has(id)) {
      todo.pop();
      continue;
    }
    if (!commits.has(id)) commits.set(id, readCommit(id));
    const waiting = commits.get(id).parents.filter((p) => seen.get(p) !== 2 && !changeFor.has(p));
    if (seen.get(id) === 1 || !waiting.length) {
      seen.set(id, 2);
      order.push(id);
      todo.pop();
    } else {
      seen.set(id, 1);
      for (let i = waiting.length - 1; i >= 0; i--) todo.push(waiting[i]); // the first parent first
    }
  }

  // ── 2. Which line each new commit lands on ─────────────────────────────────
  // The history of a line is the first parents of its head, in Git and here.
  const lineFor = new Map(); // sha -> line name
  const chain = (from, name) => {
    for (let id = from; id && commits.has(id) && !lineFor.has(id); id = commits.get(id).parents[0]) lineFor.set(id, name);
  };
  chain(tipId, line);
  // A side branch: from another parent of a merge, along first parents, until a commit
  // that has its line. (Children before parents, so that it is named after its last commit.)
  for (let i = order.length - 1; i >= 0; i--) {
    for (const p of commits.get(order[i]).parents.slice(1)) if (commits.has(p) && !lineFor.has(p)) chain(p, sideOf(line, p));
  }

  // ── 3. Land what is new, in order ──────────────────────────────────────────
  const report = { line, commit: tipId, format, commits: order.length, landed: 0, upToDate: order.length === 0, sideLines: [], gaps: [], masked: 0, withheld: 0, sameIds: true, notIdentical: [] };
  // What the import record keeps: the old signatures, the old authors as
  // written, how many commits will not come out the same, the last commit that landed.
  const facts = { sigs: { checked: 0, failed: 0, notChecked: 0 }, unsigned: 0, authors: new Set(), odd: 0, lastCommit: null };
  const SIG_FIELD = { checked: 'checked', failed: 'failed', 'not-checked': 'notChecked' };
  const blobs = new Map(); // blob sha (and whether it is a gitlink) -> { id, masked } | { gap }
  const oddOf = new Map(); // tree sha -> [[path below it, mode]]
  const trees = new Map(); // tree sha -> parsed entries
  const treeOf = (id) => {
    let t = trees.get(id);
    if (!t) {
      const o = source.read(id);
      if (!o || o.type !== 'tree') fail('DAMAGED', `the Git repository lacks the tree ${id}`);
      t = parseTree(o.body, source.hashLen);
      if (trees.size > 5000) trees.clear();
      trees.set(id, t);
    }
    return t;
  };
  // The files of a tree whose mode is not one of the four usual ones.
  const oddModes = (id) => {
    let list = oddOf.get(id);
    if (list) return list;
    list = [];
    for (const e of treeOf(id)) {
      if (e.name === null) continue;
      if (isTreeMode(e.mode)) for (const [p, m] of oddModes(e.id)) list.push([`${e.name}/${p}`, m]);
      else if (!OUR_MODE[e.mode]) list.push([e.name, e.mode]);
    }
    if (oddOf.size > 5000) oddOf.clear();
    oddOf.set(id, list);
    return list;
  };
  // The tree a commit has: of a new commit, or of one that is a change already.
  const treeIdOf = (sha) => (commits.has(sha) ? commits.get(sha).tree : readCommit(sha).tree);
  // The files that differ between two trees: each(path, entry | null, folder).
  // (path is null for a name that is not UTF-8 text.)
  const diff = (a, b, at, each) => {
    if (a === b) return;
    const before = new Map(a ? treeOf(a).map((e) => [e.nameBytes.toString('latin1'), e]) : []);
    const after = new Map(b ? treeOf(b).map((e) => [e.nameBytes.toString('latin1'), e]) : []);
    for (const [key, e] of after) {
      const was = before.get(key) || null;
      before.delete(key);
      if (was && was.id === e.id && was.mode === e.mode) continue;
      if (e.name === null) {
        each(null, e, at);
        continue;
      }
      const path = at ? `${at}/${e.name}` : e.name;
      const dirNow = isTreeMode(e.mode);
      const dirWas = Boolean(was && isTreeMode(was.mode));
      if (dirNow) {
        if (was && !dirWas) each(path, null, at);
        diff(dirWas ? was.id : null, e.id, path, each);
      } else {
        if (dirWas) diff(was.id, null, path, each);
        each(path, e, at);
      }
    }
    for (const [, was] of before) {
      if (was.name === null) continue;
      const path = at ? `${at}/${was.name}` : was.name;
      if (isTreeMode(was.mode)) diff(was.id, null, path, each);
      else each(path, null, at);
    }
  };
  const scan = scanOptions(store, rules);
  const minReason = rules['reason.min_chars'];
  let tick = 0;
  // The commits that landed so far stay landed (each is a change of its own). When one is
  // refused, the refusal says how far the import came: err.landedSoFar = { landed, commits,
  // commit (the one refused), changes (the change ids that landed, in order) }.
  const landedNow = [];
  let current = null;
  try {
    for (const sha of order) {
      current = sha;
      const c = commits.get(sha);
      const onLine = lineFor.get(sha);
      const base = c.parents[0] ? changeFor.get(c.parents[0]) || null : null;
      const baseRoot = base ? store.rootOf(base) : null;
      // Why this commit will not come out with the same id on export, when it will not.
      let odd = null;
      const gap = (path, why) => {
        report.gaps.push({ commit: sha, path, why });
        report.sameIds = false;
        if (!odd) odd = `the file "${path}" did not come in (${why})`;
      };
      // The old Git signature (checked only against the keys given) and the old author.
      const sig = commitSignature(encodeCommit({ tree: c.tree, parents: c.parents, rest: c.rest }), format);
      if (sig) facts.sigs[SIG_FIELD[checkOldSignature(sig, opts.signerKeys)]] += 1;
      else facts.unsigned += 1;
      const authorHead = c.headers.find((h) => h.key === 'author');
      const authorLine = authorHead ? /^(.*) (\d+) ([+-]\d{4})$/.exec(authorHead.value.toString('utf8')) : null;
      if (authorLine && authorLine[1].trim()) facts.authors.add(authorLine[1].trim());
      // The files.
      const entries = new Map(); // path -> entry
      diff(c.parents[0] ? treeIdOf(c.parents[0]) : null, c.tree, '', (path, e, at) => {
        if (path === null) {
          gap(`${at ? `${at}/` : ''}(a name that is not text)`, 'the name of the file is not valid UTF-8 text');
          return;
        }
        const have = baseRoot ? store.trees.get(baseRoot, path) : null;
        const here = Boolean(have && have.mode !== 'dir');
        if (!e) {
          if (here) entries.set(path, { path }); // (a file that was a gap is not here to be deleted)
          return;
        }
        const mode = OUR_MODE[e.mode] || 'file';
        const bad = pathProblem(path, rules['paths.portable']);
        if (bad) {
          gap(path, bad);
          if (here) entries.set(path, { path });
          return;
        }
        const memo = `${e.id}:${mode === 'gitlink' ? 'g' : 'b'}`;
        let staged = blobs.get(memo);
        if (!staged) {
          let bytes;
          if (mode === 'gitlink') bytes = Buffer.from(`${e.id}\n`, 'latin1'); // a link to a commit of another repository: its id is the content
          else {
            const o = source.read(e.id);
            if (!o || o.type !== 'blob') fail('DAMAGED', `the Git repository lacks the file content ${e.id} ("${path}")`);
            bytes = o.body;
          }
          const out = stageBytes(store, bytes, { path, now, who: who.id });
          staged = out.held ? { gap: `the door does not take it (${out.held})` } : { id: out.id, masked: out.masked.length };
          if (blobs.size > 200000) blobs.clear();
          blobs.set(memo, staged);
        }
        if (staged.gap) {
          gap(path, staged.gap);
          if (here) entries.set(path, { path });
          return;
        }
        if (staged.masked) {
          report.masked += staged.masked;
          report.sameIds = false;
          if (!odd) odd = `a secret value in "${path}" is kept masked`;
        }
        if (!(have && have.mode === mode && have.hash === staged.id)) entries.set(path, { path, mode, hash: staged.id });
      });
      // The message: the reason of the change. And the Git head: what makes the commit id.
      let withheld = inspectSecrets(c.rest, { ...scan, force: true }).findings.length > 0;
      let words = c.message.toString('utf8').trim();
      if (withheld) words = `(the message of the Git commit ${sha} is withheld: it holds a secret)`;
      else if ([...words].length < minReason) words = `${words || '(no message)'} [Git commit ${sha}]`;
      let reason = stageReason(store, words, { now, who: who.id });
      if (reason.held || reason.masked.length) {
        withheld = true;
        reason = stageReason(store, `(the message of the Git commit ${sha} is withheld: the door does not take it)`, { now, who: who.id });
      }
      const extra = {};
      if (!withheld) {
        const g = stageBytes(store, encodeGitHead({ format, rest: c.rest, modes: oddModes(c.tree) }), { path: '(the Git head)', now, who: who.id });
        if (g.held || g.masked.length) withheld = true;
        else extra.g = g.id;
      }
      // The commit is marked as not identical on export (the way this door takes for a
      // secret in an old commit; see the top of this file).
      if (withheld) odd = 'its message or its Git head holds a secret (or text hidden here), and is withheld';
      if (odd) {
        report.notIdentical.push({ commit: sha, why: odd });
        facts.odd += 1;
      }
      if (withheld) {
        report.withheld += 1;
        report.sameIds = false;
        // Without its Git head the change is one that was made here: it must change a file.
        // An empty commit (or a merge that changed nothing) is then left out; what was built
        // on it is built on the change before it.
        if (!entries.size && !opts.exact) {
          if (base) changeFor.set(sha, base);
          continue;
        }
      } else if (c.parents.length > 1 && base) {
        const more = [...new Set(c.parents.slice(1).map((p) => changeFor.get(p)).filter((id) => id && id !== base))];
        if (more.length) extra.m = more;
      }
      // A push must come in as it is: its sender keeps the commit, and would not have the
      // same history as the store afterwards. (An import says what differs in its report.)
      if (opts.exact && !report.sameIds) {
        const g = report.gaps[report.gaps.length - 1];
        fail('NOT_ALLOWED', `the Git commit ${sha} cannot come in as it is: ${g && g.commit === sha ? `"${g.path}": ${g.why}` : withheld ? 'its message or head holds a secret, or text that was hidden here' : 'a file of it holds a secret value (it would be kept masked, and the commit would not be the same one any more)'}. Take that out of the commit and send it again`);
      }
      // A commit lands on its line only as the next one: its first parent is the head of the
      // line. Otherwise the line moved on, or the history that comes in is another one than
      // the line has (also: one that merged the line in as its second parent).
      const at = readRef(store, onLine);
      const lineHead = at ? at.target : null;
      if (lineHead !== null && lineHead !== base) {
        fail('STALE', `the Git commit ${sha} is not built on the line "${onLine}" as it is now (the line moved on, or the history that comes in is another one). Fetch the line and put your commits on top of it ("git pull --rebase"), then send them again`);
      }
      const list = [...entries.values()].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
      const packet = encodePacket({ storeId: store.id, ref: onLine, base, author: who.id, reason: reason.id, entries: list, extra, flags: {} });
      let answer;
      try {
        answer = propose(store, makeRequest(signer, 'propose', store.id, { packet: packet.bytes }), now + (tick += 1));
      } catch (err) {
        if (!(err instanceof OrchardError) || ['FAULT', 'DAMAGED', 'READ_ONLY', 'BUSY'].includes(err.code)) throw err;
        fail(err.code, `the Git commit ${sha} was not taken by the door: ${err.message}`);
      }
      if (answer.state !== 'landed') {
        // Nothing is left waiting: a commit that waits for votes while the commits after it
        // cannot come in is of no use to anybody.
        if (answer.state === 'held') withdraw(store, makeRequest(signer, 'withdraw', store.id, { proposal: idToBytes(answer.proposal) }), now + (tick += 1));
        fail('NOT_ALLOWED', `the change for the Git commit ${sha} did not land on "${onLine}" (it is ${answer.state}). Git commits come in on a line where the key that brings them lands by itself; a guarded line takes a change only after another person approved it`);
      }
      changeFor.set(sha, answer.change);
      landedNow.push(answer.change);
      report.landed += 1;
      facts.lastCommit = sha;
      if (onLine !== line && !report.sideLines.includes(onLine)) report.sideLines.push(onLine);
    }
  } catch (err) {
    if (err instanceof OrchardError) err.landedSoFar = { landed: report.landed, commits: order.length, commit: current, changes: [...landedNow], facts };
    throw err;
  }
  report.landedNow = landedNow;
  report.facts = facts;
  const head = readRef(store, line);
  report.head = head ? head.target : null;
  report.sideLines.sort();
  report.changes = changeFor;
  return report;
}
