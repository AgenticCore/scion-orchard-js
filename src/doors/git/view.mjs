// A line of a store, seen as Git: commits, trees and blobs worked out from the changes.
//
// Nothing of this is stored. A Git commit id is a pure function of the store:
//   - the tree is worked out from the files of the change (a file: 100644, an executable:
//     100755, a link: 120000, a gitlink: 160000; folders hold what is below them);
//   - the parents are the commits of the parents of the change;
//   - for a change that was imported from Git, everything after that is the bytes its Git
//     head kept (origin.mjs), so the commit comes out with the id it had;
//   - for a change that was made here, the author and committer are the person who made
//     it, the time is the time of the change, and the message is its reason.
// A file whose content is hidden is left out of the tree and counted (inventory row 129);
// the commit ids differ from there on, which cannot be helped: the bytes are gone.
//
// The view reads through a "reader": the outbound session of the door (boundary/outbound.mjs)
// when the result leaves the company, or an inside reader when it is only compared.
//   reader.change(id) -> { id, parents, author, time, reason, entries, extra, name, person,
//                          reasonHidden, gitHeadHidden }  (an entry with hidden: true has no bytes to give)
//   reader.content(id, path) -> the bytes (path left out for a reason or a Git head)

import { fail } from '../../base/errors.mjs';
import { encodeCommit, encodeTree, gitId } from './objects.mjs';
import { decodeGitHead } from './origin.mjs';

const GIT_MODE = { file: '100644', exec: '100755', link: '120000', gitlink: '160000' };
export const WITHHELD = '[hidden by scion-orchard]';

// A folder of a tree: names -> { mode, hash, gitMode? } (a file) or { dir } (a folder).
// A folder object is never changed once made: versions share what did not change.
const emptyDir = () => ({ names: new Map(), sha: null, body: null });

// The folder with these edits applied: [{ parts, i, entry | null }] (null takes the path away).
function applyAt(dir, edits) {
  const names = new Map(dir.names);
  const below = new Map();
  for (const e of edits) {
    const name = e.parts[e.i];
    if (e.i === e.parts.length - 1) {
      if (e.entry) names.set(name, e.entry);
      else names.delete(name);
    } else {
      if (!below.has(name)) below.set(name, []);
      below.get(name).push({ ...e, i: e.i + 1 });
    }
  }
  for (const [name, sub] of below) {
    const had = names.get(name);
    const child = applyAt(had && had.dir ? had.dir : emptyDir(), sub);
    if (child.names.size) names.set(name, { dir: child });
    else names.delete(name);
  }
  return { names, sha: null, body: null };
}

function entryAt(dir, parts) {
  let at = dir;
  for (let i = 0; i < parts.length; i++) {
    const e = at.names.get(parts[i]);
    if (!e) return null;
    if (i === parts.length - 1) return e;
    if (!e.dir) return null;
    at = e.dir;
  }
  return null;
}

export class GitView {
  constructor(reader) {
    this.reader = reader;
    this.changes = new Map(); // change id -> what the reader gave
    this.commits = new Map(); // change id -> { sha, body, tree, odd, format, imported }
    this.byCommit = new Map(); // commit sha -> change id
    this.blobs = new Map(); // format + content id -> blob sha
    this.byBlob = new Map(); // blob sha -> { hash, path }: the content a Git blob id stands for
    this.byTree = new Map(); // tree sha -> the folder (its bytes: folder.body)
    this.left = 0; // how many files were left out because their content is hidden
  }

  changeOf(id) {
    let c = this.changes.get(id);
    if (!c) this.changes.set(id, (c = this.reader.change(id)));
    return c;
  }

  blobSha(format, hash, path) {
    const key = `${format}:${hash}`;
    let sha = this.blobs.get(key);
    if (!sha) {
      this.blobs.set(key, (sha = gitId('blob', this.reader.content(hash, path), format)));
      this.byBlob.set(sha, { hash, path });
    }
    return sha;
  }

  // The Git id of a folder, and its bytes (kept on the folder object).
  treeOf(dir, format, at = '') {
    if (dir.sha && dir.format === format) return dir.sha;
    const rows = [];
    for (const [name, e] of dir.names) {
      const path = at ? `${at}/${name}` : name;
      if (e.dir) rows.push({ mode: '40000', name, id: this.treeOf(e.dir, format, path) });
      else if (e.mode === 'gitlink') rows.push({ mode: GIT_MODE.gitlink, name, id: this.reader.content(e.hash, path).toString('latin1').trim() });
      else rows.push({ mode: e.gitMode || GIT_MODE[e.mode], name, id: this.blobSha(format, e.hash, path) });
    }
    dir.body = encodeTree(rows);
    dir.format = format;
    dir.sha = gitId('tree', dir.body, format);
    this.byTree.set(dir.sha, dir);
    return dir.sha;
  }

  // The commit of a change: { sha, body, tree, format, imported }. Works out the commits
  // of everything before it first (without recursion: a history can be long).
  commitOf(changeId) {
    const todo = [changeId];
    while (todo.length) {
      const id = todo[todo.length - 1];
      if (this.commits.has(id)) {
        todo.pop();
        continue;
      }
      const c = this.changeOf(id);
      const waiting = c.parents.filter((p) => !this.commits.has(p));
      if (waiting.length) todo.push(...waiting);
      else {
        this.commits.set(id, this.make(c));
        this.byCommit.set(this.commits.get(id).sha, id);
        todo.pop();
      }
    }
    return this.commits.get(changeId);
  }

  make(c) {
    const parents = c.parents.map((p) => this.commits.get(p));
    const base = parents[0] || { tree: emptyDir(), odd: new Map(), format: null };
    const head = c.extra.g && !c.gitHeadHidden ? decodeGitHead(this.reader.content(c.extra.g)) : null;
    const format = head ? head.format : base.format || 'sha1';
    // The files.
    const edits = [];
    const touched = new Set();
    for (const e of c.entries) {
      touched.add(e.path);
      const parts = e.path.split('/');
      if (e.hash && e.hidden) this.left += 1;
      edits.push({ parts, i: 0, entry: e.hash && !e.hidden ? { mode: e.mode || 'file', hash: e.hash } : null });
    }
    let tree = edits.length ? applyAt(base.tree, edits) : base.tree;
    // Files with a Git mode of their own: an imported commit says which its tree has; a
    // change made here keeps those of the files it did not touch.
    const odd = new Map();
    if (head) for (const [path, mode] of head.modes) odd.set(path, mode);
    else for (const [path, mode] of base.odd) if (!touched.has(path)) odd.set(path, mode);
    const modeEdits = [];
    for (const path of new Set([...base.odd.keys(), ...odd.keys()])) {
      const parts = path.split('/');
      const e = entryAt(tree, parts);
      if (!e || e.dir) {
        odd.delete(path);
        continue;
      }
      const want = odd.get(path) || null;
      if ((e.gitMode || null) !== want) modeEdits.push({ parts, i: 0, entry: want ? { ...e, gitMode: want } : { mode: e.mode, hash: e.hash } });
    }
    if (modeEdits.length) tree = applyAt(tree, modeEdits);
    const treeSha = this.treeOf(tree, format);
    // The commit itself.
    let body;
    if (head) body = encodeCommit({ tree: treeSha, parents: parents.map((p) => p.sha), rest: head.rest });
    else {
      const who = `${c.name || c.person || 'unknown'} <${c.person || 'unknown'}@scion-orchard.invalid> ${Math.floor(c.time / 1000)} +0000`;
      const message = c.reasonHidden ? WITHHELD : this.reader.content(c.reason).toString('utf8');
      body = encodeCommit({ tree: treeSha, parents: parents.map((p) => p.sha), rest: Buffer.from(`author ${who}\ncommitter ${who}\n\n${message.endsWith('\n') ? message : `${message}\n`}`, 'utf8') });
    }
    return { sha: gitId('commit', body, format), body, tree, odd, format, imported: Boolean(head) };
  }

  // The objects a Git client needs to get these changes, when it has the commits `have`
  // (commit ids) and everything they reach. Returns [{ type, sha, body }] with commits
  // after their parents; the body of a blob is loaded when asked: body().
  objectsFor(wantChanges, have = new Set()) {
    // The commits to send: everything the wants reach, down to what the client has.
    const order = [];
    const seen = new Set();
    const todo = [...wantChanges];
    while (todo.length) {
      const id = todo[todo.length - 1];
      if (seen.has(id)) {
        todo.pop();
        continue;
      }
      const commit = this.commitOf(id);
      if (have.has(commit.sha)) {
        seen.add(id);
        todo.pop();
        continue;
      }
      const waiting = this.changeOf(id).parents.filter((p) => !seen.has(p));
      if (waiting.length) todo.push(...waiting);
      else {
        seen.add(id);
        order.push(id);
        todo.pop();
      }
    }
    const out = [];
    const sent = new Set();
    const put = (type, sha, body) => {
      if (sent.has(sha)) return;
      sent.add(sha);
      out.push({ type, sha, body });
    };
    // What a folder holds that the folder before it (of the first parent) did not.
    const walk = (dir, before, format, at) => {
      if (before && dir === before) return;
      for (const [name, e] of dir.names) {
        const path = at ? `${at}/${name}` : name;
        const b = before ? before.names.get(name) : null;
        if (e.dir) walk(e.dir, b && b.dir ? b.dir : null, format, path);
        else if (e.mode !== 'gitlink' && !(b && !b.dir && b.hash === e.hash)) put('blob', this.blobSha(format, e.hash, path), () => this.reader.content(e.hash, path));
      }
      put('tree', this.treeOf(dir, format, at), dir.body);
    };
    for (const id of order) {
      const commit = this.commits.get(id);
      const first = this.changeOf(id).parents[0];
      walk(commit.tree, first ? this.commits.get(first).tree : null, commit.format, '');
      put('commit', commit.sha, commit.body);
    }
    return out;
  }

  // The files of a commit as Git lists them: Map path -> { mode, id } (for comparing).
  filesOf(changeId) {
    const commit = this.commitOf(changeId);
    const out = new Map();
    const walk = (dir, at) => {
      for (const [name, e] of dir.names) {
        const path = at ? `${at}/${name}` : name;
        if (e.dir) walk(e.dir, path);
        else out.set(path, { mode: e.gitMode || GIT_MODE[e.mode], id: e.mode === 'gitlink' ? this.reader.content(e.hash, path).toString('latin1').trim() : this.blobSha(commit.format, e.hash, path) });
      }
    };
    walk(commit.tree, '');
    return out;
  }
}

// The change a Git commit id stands for among the changes the view has worked out, or a refusal.
export function changeOfCommit(view, sha) {
  const id = view.byCommit.get(sha);
  if (!id) fail('UNKNOWN', `no change of the lines that were looked at is the Git commit ${String(sha).slice(0, 64)}`);
  return id;
}
