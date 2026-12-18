// Reading a folder: the files of a folder on disk become one change in a store.
//
//   - Only files that changed are opened. The folder's own state (.orchard/folder-state, see
//     folder-state.mjs) remembers size, time and file number of every file as it was read.
//   - The change is offered as built on the change the folder was last made equal to, not on
//     whatever the line holds now. So the work of other people that landed meanwhile is
//     merged with it by the door, never overwritten. A folder that does not know what it
//     was built on (it was never checked out, or its state is gone) only adds and changes:
//     it never deletes from the line what it has never seen. To make such a folder the new
//     truth of its line, say so plainly (replace).
//   - Ignore rules as in Git (ignore.mjs). A file that is in the store already is never
//     dropped because a new rule ignores it: it stays, and the report says so.
//   - A symbolic link is never followed. It is stored as a link whose content is where it points.
//   - The executable mark of a file is part of the change. Where the system has no such
//     mark (Windows), a file keeps the mark it has in the store.
//   - Every content goes through the intake of the door (size limit, secret scan) and the
//     change goes through the door, signed by the reader's key.
//   - Nothing is dropped silently. Every name in the folder ends in exactly one list of the
//     report: taken, unchanged, ignored, held or skipped, each with its reason and next step.
//     One bad file never stops the read: the rest is taken.
//   - A file that is written to while it is read lands none of its bytes; the next read takes it.
//   - A read that is cut short loses nothing: what was stored stays stored, and the next read
//     goes on from there.
//
// The folders ".git" and ".orchard" belong to the tools and are never read.

import fs from 'node:fs';
import path from 'node:path';
import { fail, OrchardError } from '../base/errors.mjs';
import { byBytes } from '../base/paths.mjs';
import { pathDenied, pathProblem, policyAllows } from '../door/checks.mjs';
import { propose } from '../door/via.mjs';
import { keepStaged, knownTo, stageBytes, stageFile, stageReason } from '../door/intake.mjs';
import { makeRequest } from '../door/request.mjs';
import { encodePacket } from '../truth/proposals.mjs';
import { readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { scanSecrets } from '../truth/secrets.mjs';
import { emptyState, inScope, isSame, loadState, nowNs, saveState, stampOf, stateFileOf } from './folder-state.mjs';
import { claimLine, folderAt, noteFolder } from './folders.mjs';
import { IGNORE_FILES, ignoredBy, parseIgnore } from './ignore.mjs';

const TOOL_FOLDERS = new Set(['.git', '.orchard']);
// The name a checkout writes a file under before it is renamed into its place.
export const LEFT_OVER = /\.orchard-[0-9]+\.tmp$/;
export const tmpNameOf = (full, pid) => `${full}.orchard-${pid}.tmp`;
const HAS_EXEC_MARK = process.platform !== 'win32';

// macOS can hand over a name in another Unicode form (NFD: "e" and a separate accent) than
// Windows and Linux use (NFC: one "é"). Its file system takes both forms as the same name,
// so on macOS the name is stored in the usual form, NFC, as Git does with
// core.precomposeUnicode; the file is still opened under its name on disk. On every other
// system a name is stored exactly as it is.
export const storeNameOf = (name, platform = process.platform) => (platform === 'darwin' ? name.normalize('NFC') : name);

// What to do about each reason a file was not taken.
export const NEXT_STEPS = Object.freeze({
  'too-large': 'The file is above the size limit of the store. Make it smaller, leave it out with an ignore rule, or ask the owner to raise "limits.file_bytes".',
  secret: 'The store holds whole files with a secret in them ("secrets.mode" is "hold"). Take the secret out of the file, or ask the owner about the setting.',
  'secret-in-large-file': 'A large file with a secret in it is never rewritten on the way in. Take the secret out of the file and read again.',
  'secret-in-office-file': 'A secret inside an office file: a PowerPoint, Word or Excel file is never rewritten on the way in, so the whole file is held. Take the secret out of the slide, the document or the sheet and read again.',
  'secret-in-media-file': 'A secret inside the text of a picture, film or sound file (its tags, comments, EXIF or XMP fields): such a file is never rewritten on the way in, so the whole file is held. Take the secret out of those fields and read again.',
  'hidden-content': 'This file is one that an admin has hidden in this store, or it holds text that was hidden. Nothing of it is stored. Take the hidden text out of the file, or ask an admin of the store.',
  'changed-during-read': 'The file was written to while it was read. Read again when it is at rest.',
  'bad-name': 'The name cannot be stored (see the detail). Rename the file, or, for names that only Windows or macOS cannot hold, ask the owner to set "paths.portable" to false.',
  'case-clash': 'Two names here differ only in upper and lower case, which Windows and macOS cannot hold. Rename one of them.',
  'not-allowed': 'The rules of the store do not let this key write this path. Ask the owner of the store.',
  'not-a-file': 'This is not a file, a folder or a link (a device, a pipe or a socket). It cannot be stored.',
  unreadable: 'The system did not let the reader open this. Check its access rights and read again.',
  'empty-folder': 'A folder with no file in it is not kept (as in Git). Put a file in it if it must be there.',
  'now-ignored': 'An ignore rule leaves this file out now. It was stored before and stays in the store as it is. Delete it with a change of its own if it should go.',
});

// The text of a link as it is stored. Windows gives "\" between the parts of a path; a link
// that does not start at a drive is stored with "/", so that it means the same on every system.
export function linkText(full) {
  const raw = fs.readlinkSync(full, { encoding: 'buffer' });
  if (process.platform !== 'win32') return raw;
  const text = raw.toString('utf8');
  if (/^[A-Za-z]:|^\\\\/.test(text)) return raw; // a place on this machine: kept as it is
  return Buffer.from(text.replaceAll('\\', '/'), 'utf8');
}

// Walks the folder. Returns { items, ignored, skipped, emptyFolders, protectedDirs }.
//   items: [{ rel, full, kind: 'file' | 'link', stat }]   sorted by path bytes
export function walk(root, useGitignore) {
  const out = { items: [], ignored: [], skipped: [], emptyFolders: [], protectedDirs: [], ignoredDirs: [], ignoredFiles: new Set() };
  const readRules = (dirFull, dirRel, names) => {
    const rules = [];
    for (const name of IGNORE_FILES) {
      if (name === '.gitignore' && !useGitignore) continue;
      if (!names.some((e) => e.name === name && e.isFile())) continue; // not in this folder, or a link (never followed)
      try {
        rules.push(...parseIgnore(fs.readFileSync(path.join(dirFull, name), 'utf8'), dirRel ? `${dirRel}/${name}` : name, dirRel));
      } catch {
        // no such file in this folder
      }
    }
    return rules;
  };
  let base = [];
  if (useGitignore) {
    try {
      base = parseIgnore(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), '.git/info/exclude', '');
    } catch {
      // no such file
    }
  }
  const visit = (dirFull, dirRel, inherited) => {
    let names;
    try {
      names = fs.readdirSync(dirFull, { withFileTypes: true });
    } catch (err) {
      out.skipped.push({ path: dirRel || '.', why: 'unreadable', detail: err.code || 'cannot list the folder' });
      out.protectedDirs.push(dirRel);
      return 1; // not "empty": nothing is known about what is in it
    }
    const own = readRules(dirFull, dirRel, names);
    const rules = own.length ? [...inherited, ...own] : inherited;
    let kept = 0;
    const storeNames = new Set(); // the names of this folder as they are stored
    for (const entry of names.sort((a, b) => byBytes(a.name, b.name))) {
      const name = entry.name.isWellFormed() ? storeNameOf(entry.name) : entry.name;
      const rel = dirRel ? `${dirRel}/${name}` : name;
      const full = path.join(dirFull, entry.name);
      if (storeNames.has(name)) {
        // Only where names are put in the usual form: a disk that is not the Mac's own can
        // hold both forms of one name. Neither is guessed at: the second is left out.
        out.skipped.push({ path: rel, why: 'bad-name', detail: 'two names in this folder are the same letters in two Unicode forms' });
        out.protectedDirs.push(rel);
        kept += 1;
        continue;
      }
      storeNames.add(name);
      if (!dirRel && TOOL_FOLDERS.has(entry.name.toLowerCase())) {
        // The tools' own folders are never read. Under their usual names that goes without
        // saying; under another spelling it is said.
        if (!TOOL_FOLDERS.has(entry.name)) out.ignored.push({ path: `${entry.name}/`, by: '(a folder of the tools)', pattern: entry.name.toLowerCase() });
        continue;
      }
      if (!entry.name.isWellFormed() || entry.name.includes('\0')) {
        out.skipped.push({ path: rel.toWellFormed(), why: 'bad-name', detail: 'the name is not well-formed text' });
        kept += 1;
        continue;
      }
      let stat;
      try {
        stat = fs.lstatSync(full, { bigint: true });
      } catch (err) {
        // Nothing is known about it. What the store holds under this name (a file, or a
        // whole folder) stays as it is.
        out.skipped.push({ path: rel, why: 'unreadable', detail: err.code || 'cannot look at it' });
        out.protectedDirs.push(rel);
        kept += 1;
        continue;
      }
      const isDir = stat.isDirectory();
      // What a checkout that was cut short left of a file it was writing. Never a file of
      // the project; the next checkout takes it away.
      if (!isDir && LEFT_OVER.test(entry.name)) {
        out.ignored.push({ path: rel, by: '(left by a checkout that was cut short)', pattern: '*.orchard-<number>.tmp' });
        out.ignoredFiles.add(rel);
        kept += 1;
        continue;
      }
      const rule = ignoredBy(rules, rel, isDir);
      if (rule) {
        out.ignored.push({ path: isDir ? `${rel}/` : rel, by: `${rule.file}:${rule.line}`, pattern: rule.pattern });
        if (isDir) out.ignoredDirs.push(rel);
        else out.ignoredFiles.add(rel);
        kept += 1;
        continue;
      }
      if (isDir) {
        const inside = visit(full, rel, rules);
        if (inside === 0) out.emptyFolders.push(rel); // nothing in it, or only folders with nothing in them
        kept += inside;
      } else if (stat.isSymbolicLink()) {
        out.items.push({ rel, full, kind: 'link', stat });
        kept += 1;
      } else if (stat.isFile()) {
        out.items.push({ rel, full, kind: 'file', stat });
        kept += 1;
      } else {
        out.skipped.push({ path: rel, why: 'not-a-file', detail: 'a device, a pipe or a socket' });
        out.protectedDirs.push(rel); // a file the store holds under this name stays
        kept += 1;
      }
    }
    return kept;
  };
  visit(root, '', base);
  out.items.sort((a, b) => byBytes(a.rel, b.rel));
  return out;
}

const under = (rel, dirs) => dirs.some((d) => d === '' || rel === d || rel.startsWith(`${d}/`));

// Reads `folder` into `store`, as one change on the line `ref` (several changes when there
// are more files than one change may hold).
//   opts.signer     the key that reads (a signer of keys.mjs); it must be registered in the store
//   opts.ref        the line the change goes to
//   opts.reason     why (a text); a plain one is made when none is given
//   opts.now        the time of the change, in milliseconds
//   opts.gitignore  false: do not follow ".gitignore" files (".orchardignore" still counts)
//   opts.statCache  false: open every file, trust nothing remembered
//   opts.stateFile  where the folder's state is kept (default: <folder>/.orchard/folder-state)
//   opts.only       a list of paths (files or folders, with "/"): only the changed files under
//                   them go into the change; report.left lists the changed files left out
//   opts.leaveOut   a list of exact paths that stay out of the change (report.leftOutSides)
// Returns the report (see the top of this file). report.behind: true when the line holds
// work the folder does not have (update the folder with a checkout to see it).
export function readFolder(store, folder, opts) {
  const root = path.resolve(folder);
  let rootStat;
  try {
    rootStat = fs.statSync(root);
  } catch {
    fail('UNKNOWN', `there is no folder ${root}`);
  }
  if (!rootStat.isDirectory()) fail('USAGE', `${root} is not a folder`);
  const { signer, ref } = opts;
  if (!signer || typeof ref !== 'string') fail('USAGE', 'a read needs the key that reads and the line it reads to');
  if (!Number.isSafeInteger(opts.now)) fail('USAGE', 'a read needs the time of its change');
  const now = opts.now;
  const rules = rulesOf(store);
  const who = registerOf(store).live(signer.keyId);
  const portable = rules['paths.portable'];
  const useCache = opts.statCache !== false;
  const stateFile = opts.stateFile || stateFileOf(root);
  // The folder's own state lives in <folder>/.orchard. A file of that name is in the way.
  const stateDir = path.dirname(stateFile);
  if (opts.statCache !== false && fs.existsSync(stateDir) && !fs.statSync(stateDir).isDirectory()) fail('USAGE', `${stateDir} is a file; the folder keeps its own state in a folder of that name. Move the file away and read again`);
  const state = loadState(stateFile, store.id);
  // A checkout that was cut short left the folder part old, part new. Read now, the old
  // files would be taken for changes of the user, and would land over the newer work of
  // other people.
  if (state.pending) {
    fail('DIRTY', `a checkout of ${root} to the version ${state.pending.change} was cut short: some of its files are of that version, some are not yet. Nothing was read. Run the checkout again (it goes on where it stopped), then read`);
  }
  // A read-only view is never read into the store.
  if (state.readOnly) fail('NOT_ALLOWED', `${root} is a read-only view (made with "orchard checkout --read-only"); nothing is read from it into the store. Make your change in a folder that edits the line`);
  // One line, one editing folder on this computer (folders.mjs).
  claimLine(store, ref, root);
  // The short name the person gave this folder, when it is listed: the change names its
  // folder by it (a tag "folder:<name>"), never by a path on disk.
  const listed = folderAt(store, root);
  const folderName = listed ? listed.name : null;
  const cache = useCache ? state : emptyState();
  const scope = state.scope;
  const absent = new Set(state.absent || []);
  const started = process.hrtime.bigint();
  // Only to judge "was this file touched since it was looked at". (opts.nowNs: for tests,
  // which cannot wait two seconds; they say that the read happens later than it does.)
  const seenNow = opts.nowNs ?? nowNs();

  // What the line holds now, and what the folder was built on. A folder that knows its
  // base (and whose base is still in the store, and follows this line) offers its changes
  // against that base. Any other folder is taken as the new truth of the line as it is now.
  const headRef = readRef(store, ref);
  const head = headRef ? headRef.target : null;
  // (opts.replace: the folder is the new truth of the line: what the line holds and the
  // folder does not is deleted. Without it, a folder that does not know what it was built
  // on only adds and changes: it never deletes what it has never seen.)
  const knows = state.known && state.line === ref && (state.base === null || Boolean(store.change(state.base)));
  // A side line: the line does not exist yet, and the folder knows a change the store holds
  // (it was checked out from another line). Then the new line STARTS AT THAT CHANGE, as a
  // branch: the change is built on it and holds only what differs from it, so the new line
  // shares its history with the line the folder came from and can be offered back to it.
  // Before, such a read started the line from nothing, and it could never meet the other
  // line.
  const branches = !knows && !head && state.known && Boolean(state.base) && Boolean(store.change(state.base));
  const base = knows || branches ? state.base : opts.replace ? head : null;
  const have = new Map();
  if (base) for (const f of store.trees.list(store.rootOf(base))) have.set(f.path, { mode: f.mode, hash: f.hash });
  const headRoot = head ? store.rootOf(head) : null;

  const found = walk(root, opts.gitignore !== false);
  const report = {
    folder: root,
    ref,
    state: 'nothing-to-do',
    changes: [],
    // seen: files and links found (not ignored); each is unchanged, taken, held or skipped.
    // opened: how many were read from disk; taken: read and stored without a complaint.
    counts: { seen: found.items.length, opened: 0, unchanged: 0, taken: 0, added: 0, changed: 0, deleted: 0, links: 0, bytes: 0, notHere: 0 },
    held: [],
    skipped: found.skipped.map((s) => ({ ...s, next: NEXT_STEPS[s.why] })),
    ignored: found.ignored,
    notKept: found.emptyFolders.sort(byBytes).map((p) =>({ path: `${p}/`, why: 'empty-folder', next: NEXT_STEPS['empty-folder'] })),
    nowIgnored: [],
    masked: [],
    // newLine: the line is not there yet (this read starts it, or nothing was offered and no
    // line was made); startsFrom: the line the folder came from, whose head it starts at.
    newLine: !head,
    startsFrom: branches ? state.line : null,
  };
  const hold = (rel, why, detail) => report.held.push({ path: rel, why, detail: detail || '', next: NEXT_STEPS[why] });
  const skip = (rel, why, detail) => report.skipped.push({ path: rel, why, detail: detail || '', next: NEXT_STEPS[why] });
  const allowed = (rel) => !pathDenied(rules, rel) && policyAllows(rules.policy, who.person, rel, portable);

  // Every file on disk: what it is in the store after this read ({ mode, hash }), or why not.
  const now_ = new Map(); // rel -> { mode, hash }
  const kept = new Set(); // paths whose stored version stays as it is (held, skipped)
  const nextCache = new Map();
  const spelled = new Map(); // lower-case path start -> its spelling (for names that differ only in case)
  for (const item of found.items) {
    const rel = item.rel;
    // A name that looks like a secret is kept in no record. (The door would refuse the whole
    // change for it; one such file must not stop the read. The report does not repeat the name.)
    if (scanSecrets(Buffer.from(rel, 'utf8'), { force: true }).length) {
      const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : '';
      hold(`${scanSecrets(Buffer.from(dir, 'utf8'), { force: true }).length ? '' : dir}(a file whose name looks like a secret)`, 'bad-name', 'the name holds a secret-looking value; rename the file');
      kept.add(rel);
      continue;
    }
    const bad = pathProblem(rel, portable);
    if (bad) {
      hold(rel, 'bad-name', bad);
      kept.add(rel);
      continue;
    }
    if (portable) {
      let clash = null;
      let at = '';
      for (const part of rel.split('/')) {
        at = at ? `${at}/${part}` : part;
        const first = spelled.get(at.toLowerCase());
        if (first !== undefined && first !== at) clash = first;
      }
      if (clash) {
        hold(rel, 'case-clash', `it clashes with "${clash}"`);
        kept.add(rel);
        continue;
      }
      at = '';
      for (const part of rel.split('/')) {
        at = at ? `${at}/${part}` : part;
        spelled.set(at.toLowerCase(), at);
      }
    }
    if (!allowed(rel)) {
      hold(rel, 'not-allowed', '');
      kept.add(rel);
      continue;
    }
    const old = have.get(rel);
    const stamp = stampOf(item.stat);
    const c = cache.files.get(rel);
    // A link that this system could not make was written as a plain file by the checkout.
    // While that file is as it was written, it still stands for the link.
    const standsForLink = item.kind === 'file' && Boolean(c && c.asFile);
    let mode = item.kind === 'link' ? 'link' : 'file';
    if (item.kind === 'file') {
      if (HAS_EXEC_MARK) mode = Number(item.stat.mode) & 0o111 ? 'exec' : 'file';
      else {
        // No such mark on this system: the stored one is kept (from what the folder was
        // built on, or, for a folder that does not know that, from the line as it is).
        const known = old || (headRoot ? store.trees.get(headRoot, rel) : null);
        if (known && known.mode === 'exec') mode = 'exec';
      }
    }
    // Unchanged since it was read? Then it is not opened. (A file that was written in the
    // very moment of that read is not trusted: its time could not tell.)
    // Proof of possession (door/intake.mjs): a file that is not opened is trusted only when
    // it will not be named by the change (it is as the folder's base has it), or when this
    // key staged or vouched for that content before. Any other file is opened and staged:
    // a file a checkout wrote here, read into another line, is sent by the key that reads.
    if (isSame(c, item.stat) && (standsForLink || (c.mode === 'link') === (mode === 'link')) && store.content.has(c.hash) && ((old && old.hash === c.hash) || knownTo(store, who, c.hash))) {
      if (standsForLink) mode = 'link';
      nextCache.set(rel, { ...c, mode });
      report.counts.unchanged += 1;
      // A file the checkout did not write here (its newest version is hidden, or has a name
      // this system cannot hold) and that nobody touched since: what lies under its name
      // is an older version, not a change of the user. It is "not here".
      // (Fixed: the old version landed over the hidden one.)
      if (absent.has(rel) && c.landed) {
        kept.add(rel);
        report.counts.notHere += 1;
        continue;
      }
      now_.set(rel, { mode, hash: c.hash });
      continue;
    }
    report.counts.opened += 1;
    let out;
    try {
      if (item.kind === 'link') {
        out = stageBytes(store, linkText(item.full), { path: rel, now, who: who.id });
      } else {
        out = stageFile(store, item.full, { path: rel, base: old && old.mode !== 'link' ? old.hash : undefined, now, who: who.id, hook: opts.hook ? (where) => opts.hook(where, rel) : null });
        if (out.changed) {
          skip(rel, 'changed-during-read', '');
          kept.add(rel);
          continue;
        }
        // What is remembered is the file as it was when its bytes were read.
        if (out.stat) Object.assign(stamp, { size: out.stat.size, mtime: String(out.stat.mtimeNs), ctime: String(out.stat.ctimeNs), ino: String(out.stat.ino) });
      }
    } catch (err) {
      if (err instanceof OrchardError) throw err;
      skip(rel, 'unreadable', err.code || err.message);
      kept.add(rel);
      continue;
    }
    if (out.held) {
      hold(rel, out.held, out.masked ? out.masked.map((m) => m.rule).join(', ') : `${out.size} bytes`);
      kept.add(rel);
      continue;
    }
    for (const m of out.masked) report.masked.push({ path: rel, rule: m.rule, line: m.line });
    report.counts.bytes += stamp.size;
    report.counts.taken += 1;
    // The plain file that stands for a link still holds the link's text: it is the link.
    const stillLink = standsForLink && out.id === c.hash;
    if (stillLink) mode = 'link';
    const untouched = Boolean(c && c.landed && c.hash === out.id);
    nextCache.set(rel, { ...stamp, mode, hash: out.id, seen: String(seenNow), asFile: stillLink, landed: untouched, masked: out.masked.length > 0 });
    if (absent.has(rel) && untouched) {
      kept.add(rel); // as above: an older version under the name of a file that is "not here"
      report.counts.notHere += 1;
      continue;
    }
    now_.set(rel, { mode, hash: out.id });
  }

  // The entries of the change: what differs from what the folder was built on, and what is
  // gone from the folder.
  const entries = [];
  for (const [rel, f] of now_) {
    const old = have.get(rel);
    if (old && old.mode === f.mode && old.hash === f.hash) continue;
    entries.push({ path: rel, mode: f.mode, hash: f.hash });
    if (f.mode === 'link') report.counts.links += 1;
    if (old) report.counts.changed += 1;
    else report.counts.added += 1;
  }
  for (const rel of have.keys()) {
    if (now_.has(rel) || kept.has(rel)) continue;
    if (!inScope(scope, rel) || absent.has(rel)) {
      report.counts.notHere += 1; // not in the part of the project this folder holds, or a file a checkout could not write here: not here, never "deleted"
      continue;
    }
    if (found.ignoredFiles.has(rel) || under(rel, found.ignoredDirs)) {
      report.nowIgnored.push({ path: rel, next: NEXT_STEPS['now-ignored'] });
      continue;
    }
    if (under(rel, found.protectedDirs)) continue; // its folder could not be listed: nothing is known about it
    if (TOOL_FOLDERS.has(rel.split('/')[0].toLowerCase())) continue;
    if (!allowed(rel)) {
      hold(rel, 'not-allowed', 'the file is gone from the folder, and this key may not delete it in the store');
      continue;
    }
    entries.push({ path: rel });
    report.counts.deleted += 1;
  }
  entries.sort((a, b) => byBytes(a.path, b.path));
  // Only chosen files into the change (opts.only; no staging area): the change
  // holds exactly the changed files under the paths given (a file, or a folder and all in
  // it). The other changed files stay changed in the folder: they are not in the change,
  // and the folder does not remember them as landed.
  const leftOut = new Set();
  if (opts.only) {
    const wanted = [...opts.only].map((p) => String(p).replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '')).filter(Boolean);
    if (!wanted.length) fail('USAGE', 'name at least one file or folder of the working folder: --only PATH');
    const picked = (rel) => wanted.some((p) => p === '.' || rel === p || rel.startsWith(`${p}/`));
    const keep = [];
    for (const e of entries) {
      if (picked(e.path)) keep.push(e);
      else leftOut.add(e.path);
    }
    entries.splice(0, entries.length, ...keep);
    report.counts.added = 0;
    report.counts.changed = 0;
    report.counts.deleted = 0;
    report.counts.links = 0;
    for (const e of entries) {
      if (!e.hash) report.counts.deleted += 1;
      else if (have.has(e.path)) report.counts.changed += 1;
      else report.counts.added += 1;
      if (e.mode === 'link') report.counts.links += 1;
    }
    report.only = wanted;
    report.left = [...leftOut].sort(byBytes);
    report.notChanged = wanted.filter((p) => p !== '.' && !entries.some((e) => e.path === p || e.path.startsWith(`${p}/`)));
  }
  // Files left out on purpose (opts.leaveOut: exact paths; the front hands in the side files
  // of a conflict that is still open, which "conflict write" put beside the file in
  // conflict). They stay in the folder as they are, out of the change, as the files that
  // --only leaves out: report.leftOutSides names them.
  if (opts.leaveOut && opts.leaveOut.length) {
    const out = new Set(opts.leaveOut);
    const gone = entries.filter((e) => out.has(e.path));
    if (gone.length) {
      entries.splice(0, entries.length, ...entries.filter((e) => !out.has(e.path)));
      for (const e of gone) {
        leftOut.add(e.path);
        if (e.mode === 'link') report.counts.links -= 1;
        if (!e.hash) report.counts.deleted -= 1;
        else if (have.has(e.path)) report.counts.changed -= 1;
        else report.counts.added -= 1;
      }
      report.leftOutSides = gone.map((e) => e.path);
    }
  }
  store.flush();
  // What this key staged is remembered beyond this run (a change that waits for votes is
  // offered again by the next read without opening its files again).
  keepStaged(store);
  // What the folder remembers. Its base moves on only when the line holds exactly what the
  // folder holds (see below); until then the next read offers its changes on the same base.
  // landedAll: every file that was read is in a landed change now. Otherwise only the files
  // that are as the base has them are (the others were offered, and are the user's alone).
  const onDisk = new Set(found.items.map((item) => item.rel));
  const deleted = new Set(entries.filter((e) => !e.hash).map((e) => e.path));
  const remember = (newBase, landedAll = false) => {
    for (const [rel, row] of nextCache) {
      const b = have.get(rel);
      row.landed = (landedAll && !leftOut.has(rel)) || Boolean(b && b.hash === row.hash) || Boolean(row.landed);
    }
    // A file the folder had (landed) and that is gone from it now: the user deleted it.
    // Until that deletion has landed, the folder remembers the file, so that a checkout
    // does not bring it back. (A file that this folder landed while the line had moved on
    // is not in what the folder was built on: this read could not offer its deletion; the
    // read after the next checkout does. Found by the stronger two-writers test of 1.8.)
    for (const [rel, row] of cache.files) {
      if (row.landed && !nextCache.has(rel) && !onDisk.has(rel) && !(landedAll && deleted.has(rel))) nextCache.set(rel, row);
    }
    // A deletion that has landed now is remembered no longer. (This is called twice in one
    // read: once before the change is offered, when the deleted file is still remembered,
    // and once after it landed. The second call left the row of the first in place, so the
    // status kept saying "gone" after the deletion had landed, and a checkout, also the one
    // of "shelf put", kept the file deleted. Fault 11 of the fix pass.)
    if (landedAll) for (const rel of deleted) if (!onDisk.has(rel)) nextCache.delete(rel);
    // A branch with nothing to offer makes no line: the folder keeps following the line it
    // came from, not one that has no change.
    const follows = branches && !entries.length ? state.line : ref;
    if (useCache) saveState(stateFile, store.id, { line: follows, base: newBase, scope, absent: state.absent || [], seen: seenNow, files: nextCache, readOnly: false });
    if (folderName) noteFolder(store, root, { line: follows });
    report.folderName = folderName;
    const headNow = readRef(store, ref);
    report.base = newBase;
    // (A line that is not there holds no work: nothing to bring in. Before, a read onto a
    // line that did not exist said that it held work this folder did not have.)
    report.behind = Boolean(headNow && headNow.target) && headNow.target !== newBase;
    report.ms = Number(process.hrtime.bigint() - started) / 1e6;
    return report;
  };
  if (!entries.length) return remember(base);
  remember(base);

  // Through the door, in as many changes as the store's limit for one change asks for.
  const limit = rules['limits.entries'];
  const parts = Math.ceil(entries.length / limit);
  // The folder's files as a folder listing: when the landed change has exactly this
  // listing, nothing was merged in, and the folder is equal to the line.
  const mine = store.trees.apply(base ? store.rootOf(base) : null, entries);
  let on = base;
  for (let n = 0; n < parts; n++) {
    const slice = entries.slice(n * limit, (n + 1) * limit);
    const words = opts.reason || `Read the folder: ${report.counts.added} new, ${report.counts.changed} changed, ${report.counts.deleted} deleted`;
    const reason = stageReason(store, parts > 1 ? `${words} (part ${n + 1} of ${parts})` : words, { now, who: who.id });
    if (reason.held) fail('NO_REASON', `the reason of the read was held (${reason.held}); give another reason`);
    const packet = encodePacket({ storeId: store.id, ref, base: on, author: who.id, reason: reason.id, entries: slice, extra: folderName ? { t: [`folder:${folderName}`] } : {}, flags: {} });
    const answer = propose(store, makeRequest(signer, 'propose', store.id, { packet: packet.bytes }), now + n);
    report.changes.push(answer);
    // (already: everything of it was in the line already; nothing new landed.)
    report.state = answer.already && report.state !== 'landed' ? 'nothing-to-do' : answer.state;
    if (answer.state !== 'landed') {
      // Held for the approval of other persons, in conflict, or closed: the rest waits for it.
      if (n + 1 < parts) report.waiting = { parts: parts - n - 1, why: `part ${n + 1} must land first; read again after it has` };
      return remember(base);
    }
    on = answer.change;
  }
  // Landed. Is the line now exactly what the folder holds? Then the folder is built on it.
  // If the door merged other people's work in, the folder lacks that work: its base stays,
  // and a checkout brings the folder up to the line.
  return remember(store.rootOf(on) === mine ? on : base, true);
}
