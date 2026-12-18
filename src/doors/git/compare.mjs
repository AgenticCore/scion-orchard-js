// The Git door: "verify against Git". Compares a line of the store with a branch of a Git
// repository on this computer, and says exactly what differs.
//
// Nothing is sent anywhere: the store is read from the inside (inside.mjs), the Git
// repository by our own reader (repo-reader.mjs). The answer names commit ids, paths, Git
// modes and Git blob ids; it holds no content of a file.
//
//   compareWithGit(store, 'git/acme', 'C:/work/acme', { branch: 'main' })
//   -> { same, line, branch, commit: { ours, git }, files: { same, onlyOurs, onlyGit, differ },
//        history: { same, ours, git, firstDifferent } }

import { fail } from '../../base/errors.mjs';
import { readRef } from '../../truth/refs.mjs';
import { insideReader } from './inside.mjs';
import { isTreeMode, parseCommit, parseTag, parseTree } from './objects.mjs';
import { GitRepoReader } from './repo-reader.mjs';
import { GitView } from './view.mjs';

const MAX_NAMED = 100; // how many paths of each kind the answer names

export function compareWithGit(store, line, gitDir, opts = {}) {
  const at = readRef(store, line);
  if (!at || !at.target) fail('UNKNOWN', `there is no line named "${String(line).slice(0, 100)}"`);
  const view = new GitView(insideReader(store));
  const ours = view.commitOf(at.target);
  const repo = new GitRepoReader(gitDir);
  try {
    const refs = repo.refs();
    const wanted = opts.branch ? `refs/heads/${opts.branch}` : refs[0].head || null;
    const ref = wanted ? refs.find((r) => r.name === wanted) : null;
    let tip = ref ? ref.id : !opts.branch ? refs[0].id : null;
    if (!tip) fail('UNKNOWN', opts.branch ? `the Git repository has no branch "${String(opts.branch).slice(0, 100)}"` : 'the Git repository has no commit to compare with (HEAD names nothing)');
    const readCommit = (id) => {
      let o = repo.read(id);
      for (let hops = 0; o && o.type === 'tag' && hops < 20; hops++) {
        tip = parseTag(o.body).object;
        o = repo.read(tip);
      }
      if (!o || o.type !== 'commit') fail('DAMAGED', `the Git repository lacks the commit ${id}, or it is not a commit`);
      return parseCommit(o.body);
    };
    const theirs = readCommit(tip);
    // The files of both sides: path -> { mode, id }.
    const mine = view.filesOf(at.target);
    const git = new Map();
    const walk = (treeId, under) => {
      const o = repo.read(treeId);
      if (!o || o.type !== 'tree') fail('DAMAGED', `the Git repository lacks the tree ${treeId}`);
      for (const e of parseTree(o.body, repo.hashLen)) {
        const name = e.name === null ? `(a name that is not text: ${e.nameBytes.toString('hex')})` : e.name;
        const path = under ? `${under}/${name}` : name;
        if (isTreeMode(e.mode)) walk(e.id, path);
        else git.set(path, { mode: e.mode, id: e.id });
      }
    };
    walk(theirs.tree, '');
    const files = { same: 0, onlyOurs: [], onlyGit: [], differ: [] };
    for (const [path, f] of mine) {
      const g = git.get(path);
      if (!g) files.onlyOurs.push(path);
      else if (g.id !== f.id || g.mode !== f.mode) files.differ.push({ path, ours: f, git: g });
      else files.same += 1;
    }
    for (const path of git.keys()) if (!mine.has(path)) files.onlyGit.push(path);
    const counts = { onlyOurs: files.onlyOurs.length, onlyGit: files.onlyGit.length, differ: files.differ.length };
    for (const k of ['onlyOurs', 'onlyGit', 'differ']) files[k] = files[k].sort((a, b) => ((a.path || a) < (b.path || b) ? -1 : 1)).slice(0, MAX_NAMED);
    // The history: the first-parent chains of both, newest first, up to where they are one.
    const history = { same: ours.sha === tip, ours: 0, git: 0, firstDifferent: null };
    if (!history.same) {
      const chainOurs = [];
      for (let id = at.target; id; id = view.changeOf(id).parents[0] || null) chainOurs.push(view.commitOf(id).sha);
      const chainGit = [];
      for (let id = tip; id; ) {
        chainGit.push(id);
        const o = repo.read(id);
        id = o && o.type === 'commit' ? parseCommit(o.body).parents[0] || null : null;
      }
      history.ours = chainOurs.length;
      history.git = chainGit.length;
      // From the oldest commit on: the first place where the two histories are not the same.
      const a = chainOurs.reverse();
      const b = chainGit.reverse();
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
      history.firstDifferent = { number: i + 1, ours: a[i] || null, git: b[i] || null };
    }
    const sameFiles = !counts.onlyOurs && !counts.onlyGit && !counts.differ;
    return { same: history.same && sameFiles, sameFiles, line, branch: wanted ? wanted.replace('refs/heads/', '') : null, format: { ours: ours.format, git: repo.objectFormat() }, commit: { ours: ours.sha, git: tip }, files: { ...files, counts }, history, leftOut: view.left };
  } finally {
    repo.close();
  }
}
