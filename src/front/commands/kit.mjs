// What the command files share: the small helpers for writing a row of the one
// command table (front/commands.mjs describes a row). Each area keeps its rows in
// a file of its own in this folder and exports them as ROWS; index.mjs puts them together.
//
// How a row works (the same on a store of this machine and on a clone):
//   env.act(kind, payload, { also })   signs the request with your key and hands it to the
//                                      door (or, on a clone, to the server). "at" is added.
//   env.ask(q, args)                   a signed read through the one read check
//   textId(env, text, what)            a typed text (a reason, the words of an item) is kept
//                                      as a content and named in the record by its id, so
//                                      that it is scanned for secrets and can be hidden
// A row never prints: it returns data, and its text(data) makes the lines for a person.

import path from 'node:path';
import { fail, isCode } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { stageBytes } from '../../door/intake.mjs';
import { changeOpenTo } from '../../door/lines.mjs';
import { guardedStore } from '../../door/local-view.mjs';
import { openReader } from '../../door/reading.mjs';
import { privateOwner } from '../../truth/lines.mjs';
import { showPerson } from '../../truth/persons.mjs';
import { listRefs, movesOf, readRef } from '../../truth/refs.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { loadState, stateFileOf, workingFolderOf } from '../../work/folder-state.mjs';
import { historyCounts } from '../../work/history.mjs';

export const opt = (name, kind, about, more = {}) => ({ name, kind, about, need: false, ...more });
export const arg = (name, about, more = {}) => ({ name, about, need: true, many: false, ...more });

// Who may run a command, in the words the help uses.
export const WHO = Object.freeze({
  anyone: 'anyone',
  holder: 'you, on your own computer',
  key: 'any registered key',
  person: 'a person, with their own key',
  builder: 'a builder, with their own key',
  owner: 'the owner',
  admin: 'an admin',
  admins: 'two different admins',
  ownerOrAdmin: 'the owner or an admin',
  manager: 'the manager of the builder (the person they report to)',
  stepUp: 'the person one step up the reporting line (for the top of the tree, the owner)',
  hr: 'a person with the right hr, or the owner',
  auditor: 'the auditor (or the owner, while the owner holds no admin key)',
  door: 'a key that holds the right door-git',
});

// Options that mean the same in every command that has them (one name, one kind in the
// whole table: defineTable checks it).
export const REASON = opt('reason', 'text', 'why, in a sentence');
export const ALSO = opt('also', 'list', 'a further key file of your key folder that signs as well (for an act that needs two people); give it once for each key');
// THE LINE A COMMAND LOOKS AT, when none is given: the line the working folder follows (the
// folder of --folder or ORCHARD_FOLDER, else the current folder), else main. An option with
// follows: true gets it from followsFolder below, in one place for every command; an option
// that is given always wins. Its help says the same sentence everywhere.
export const FOLLOWS = 'default: the line the folder follows, or main';
export const LINE = opt('line', 'text', `the line (${FOLLOWS})`, { follows: true });
export const AT = opt('at', 'text', `a line name or a change id (${FOLLOWS})`, { follows: true });
// The line of a command that looks across the stores of the company (the main knowledge
// base, the Files space, a seed, a Playbook, the register): the folder belongs to one store,
// so these look at main unless told.
export const MAIN_LINE = opt('line', 'text', 'the line (default: main)');
export const LIMIT = opt('limit', 'number', 'show at most this many rows');
export const YES = opt('yes', 'flag', 'do it; without this the command only shows what it would do');

export function needId(text, domain, what) {
  if (!isId(text, domain)) fail('BAD_ID', `"${String(text).slice(0, 80)}" is not ${what}; copy it again from the command that printed it`);
  return text;
}

// An id as the 33 bytes a payload holds.
export const idBytes = (text, domain, what) => idToBytes(needId(text, domain, what), domain);

// A typed text, kept as a content. Returns the 33 bytes of its id for a payload.
// opts: { min, max } in characters.
export function textId(env, text, what, opts = {}) {
  const min = opts.min ?? 1;
  const max = opts.max ?? 4000;
  if (typeof text !== 'string' || [...text.trim()].length < min) fail(min > 1 ? 'NEEDS_REASON' : 'USAGE', `${what} is needed${min > 1 ? `, in at least ${min} characters` : ''}`);
  if (text.length > max) fail('TOO_BIG', `${what} is at most ${max} characters`);
  const out = stageBytes(env.store, Buffer.from(text.trim(), 'utf8'), { path: `(${what})`, now: env.now, who: env.needSigner().keyId });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : 'SECRET', `${what} was not taken (${out.held}); say it in other words`);
  if (out.masked && out.masked.length) fail('SECRET', `${what} holds a secret-looking value (${out.masked[0].rule}); write it without the secret`);
  env.store.flush();
  return idToBytes(out.id, 'content');
}

// A date the user typed (2026-12-31, or 2026-12-31T17:00Z) as milliseconds.
export function dateOf(text, what) {
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(String(text)) ? `${text}T23:59:59Z` : String(text));
  if (!Number.isSafeInteger(t)) fail('USAGE', `${what} is a date such as 2026-12-31`);
  return t;
}

// The line the working folder of this command follows, or null (no folder, a folder of
// another store, or one that follows no line yet).
export function folderLine(env) {
  const store = env.store;
  if (!store || !env.folder) return null;
  try {
    return loadState(stateFileOf(env.folder), store.id).line || null;
  } catch {
    return null;
  }
}

// ── The working folder of a command ─────────────────────────────────────────────
// A command started in a subfolder of a working folder works on the working folder itself
// (work/folder-state.mjs workingFolderOf walks up to the folder that holds ".orchard"). The
// command table hands every row this folder as env.folder (followsFolder below), so no row
// takes a subfolder for a working folder of its own.
function folderEnv(env) {
  if (!env || typeof env.folder !== 'string' || !env.folder) return env;
  const found = workingFolderOf(env.folder);
  if (!found || found === path.resolve(env.folder)) return env;
  // standsIn: the subfolder the command was given or started in (for pathFromHere).
  return Object.create(env, { folder: { value: found, enumerable: true }, standsIn: { value: path.resolve(env.folder) } });
}

// A path of the working folder as the person typed it, as a path of the project: understood
// from where the person stands. Standing in the subfolder "sub" (started there, or given it
// with --folder or ORCHARD_FOLDER), "b.txt" is "sub/b.txt"; an absolute path is taken inside
// the working folder. Standing in the working folder itself or outside it, the path is a
// path of the project, as it always was. A trailing "/" (a folder) stays.
const below = (root, p) => {
  const rel = path.relative(root, p);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) ? rel : null;
};
export function pathFromHere(env, word) {
  const text = String(word);
  const root = path.resolve(env.folder);
  const cwd = path.resolve(env.cwd || root);
  const given = env.standsIn || null;
  const here = given && cwd !== given && !below(given, cwd) ? given : cwd;
  // Typed in the working folder itself or outside it: a path of the project, as always.
  if (!path.isAbsolute(text) && !below(root, here)) return text;
  const rel = below(root, path.resolve(here, text));
  if (rel === null) {
    if (path.isAbsolute(text)) return text; // the command itself says what is wrong with it
    fail('BAD_PATH', `"${text.slice(0, 200)}" is not inside the working folder ${root} (you are in ${here})`);
  }
  return `${rel.split(path.sep).join('/')}${/[\\/]$/.test(text) ? '/' : ''}`;
}

// The options and words of a row that name files of the working folder (row.folderPaths).
// A content id (f_…) or a change id given in their place stays as it is.
function pathsFromHere(row, input, env) {
  const names = row.folderPaths || [];
  if (!names.length) return input;
  const one = (v) => (typeof v === 'string' && !/^[a-z]_[0-9a-f]{64}$/.test(v) ? pathFromHere(env, v) : v);
  const out = { ...input };
  for (const n of names) {
    if (Array.isArray(out[n])) out[n] = out[n].map(one);
    else if (out[n] !== undefined && out[n] !== null) out[n] = one(out[n]);
  }
  return out;
}

// ── A change named by its id ───────────────────────────────────────────────────
// A change that stands only on the private line of another person (a shelf, an automatic
// save, the line of an AI actor) is not there for this person, whatever the command: by the
// name of its line it is refused, and by its id it is answered exactly as a change the store
// does not hold ("there is no change c_…", as truth/refs.mjs resolve says it), so that an id
// cannot be tried out. A change that also stands on a line the person may read is open.
// Asked once for every row (followsFolder below), for every word and option that is a change
// id. The door asks the same for what is built on a change (door/checks.mjs, door/lines.mjs).
const CHANGE_ID = /^c_[0-9a-f]{64}$/;

// The person of the key that runs the command, or null (no key at hand).
function personOfEnv(env) {
  try {
    const signer = env.signer || env.needSigner();
    const k = registerOf(env.store).get(signer.keyId);
    return k ? k.person : null;
  } catch {
    return null;
  }
}

// May the person of this command see the change? (A change the store does not hold: yes,
// the command itself then says it is not there.)
export function changeShown(env, id) {
  const store = env.store;
  if (!store || store.link || !CHANGE_ID.test(String(id))) return true;
  let held = null;
  try {
    held = store.change(id);
  } catch {
    return true; // a store whose records are not here: the command says the rest
  }
  if (!held) return true;
  let person;
  let known = false;
  const may = (point) => {
    if (!known) {
      person = personOfEnv(env);
      known = true;
    }
    const owner = privateOwner(String(point.id));
    return owner === null || owner === person;
  };
  return changeOpenTo(store, may, id);
}

function hideOthersChanges(input, env) {
  const ids = [];
  for (const v of Object.values(input || {})) {
    for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string' && CHANGE_ID.test(x)) ids.push(x);
  }
  for (const id of ids) if (!changeShown(env, id)) fail('UNKNOWN', `there is no change ${id}`);
}

// ── The line a folder follows, when it was removed ─────────────────────────────
// The folder still names the line; the line is gone. Said as it is, with the two ways on.
// Returns { line, time, by } or null.
export function removedLineOf(env) {
  const line = folderLine(env);
  if (!line) return null;
  let ref = null;
  try {
    ref = readRef(env.store, line);
  } catch {
    return null;
  }
  if (!ref || ref.target) return null;
  let drop = null;
  try {
    for (const m of movesOf(env.store, line)) if (m.kind === 'drop') drop = m;
  } catch {
    drop = null;
  }
  let by = '?';
  if (drop && drop.who) {
    try {
      const person = registerOf(env.store).personOf(drop.who);
      by = person ? showPerson(env.store, person) : drop.who;
    } catch {
      by = drop.who;
    }
  }
  return { line, time: drop ? drop.time : null, by };
}

// ── A proposal that starts a line ──────────────────────────────────────────────
// A proposal onto a line that is not there yet names no file of its own: the new line starts
// at a change of the line the work comes from, with every file of that change and its whole
// history (front/commands.mjs packetFrom). One yes vote lands all of it, so a voter is told
// that, not "0 files": which line it starts, at which change, of which line, how many files
// and how many changes of history (and the first files, up to START_FILES_SHOWN).
//   keep(list): the files the person may read (a list of { path }); the others are not named
//   and not counted.
// Returns null for any other proposal.
export const START_FILES_SHOWN = 20;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export function startsOf(env, packet, keep = (list) => list) {
  const store = env.store;
  if (!store || store.link || !packet || packet.entries.length || !packet.base || packet.extra.g !== undefined) return null;
  try {
    if (!store.change(packet.base)) return null;
    const ref = readRef(store, packet.ref);
    const files = keep([...store.trees.list(store.rootOf(packet.base))]).map((f) => f.path);
    const changes = historyCounts(store, packet.base).all;
    // The line the work comes from: one that points to that change now, else one whose
    // history holds it (a private line of another person is never named).
    const person = personOfEnv(env);
    const open = listRefs(store).filter((r) => r.target && r.name !== packet.ref && (privateOwner(r.name) === null || privateOwner(r.name) === person));
    let from = (open.find((r) => r.target === packet.base) || {}).name || null;
    for (const r of from ? [] : open) {
      let cur = r.target;
      for (let steps = 0; cur && cur !== packet.base && steps < 5000; steps += 1) cur = (store.change(cur) || { parents: [] }).parents[0] || null;
      if (cur === packet.base) {
        from = r.name;
        break;
      }
    }
    const s = { line: packet.ref, at: packet.base, from, files: files.length, firstFiles: files.slice(0, START_FILES_SHOWN), moreFiles: Math.max(0, files.length - START_FILES_SHOWN), changes, there: Boolean(ref && ref.target) };
    return { says: startsSays(s), ...s };
  } catch {
    return null; // a store whose records are not all here: the proposal is shown as it is
  }
}

export const startsSays = (s) => `starts the line "${s.line}" at ${s.at}${s.from ? ` of the line "${s.from}"` : ''}: ${plural(s.files, 'file')}, ${plural(s.changes, 'change')} of history${s.there ? ` (the line "${s.line}" is there now, so it cannot land; offer the work again onto the line)` : ''}`;

// The lines that name the first files a new line starts with.
export const startsFileLines = (s) => (s ? [`  ${s.firstFiles.join(', ')}${s.moreFiles ? `, and ${s.moreFiles} more` : ''}`] : []);

// The files a person may read, for a command that is not a checked local read (a vote, the
// To-do board): asked of the one read check, without a row of the access log.
export function readableFor(env) {
  const store = env.store;
  try {
    if (!store || store.link || !guardedStore(store)) return (list) => list;
    const signer = env.signer || env.needSigner();
    const reader = openReader(store, registerOf(store).live(signer.keyId), env.now);
    return (list) => list.filter((e) => reader.may({ kind: 'file', id: e.path }));
  } catch {
    return () => [];
  }
}

export const removedLineSays = (r) => `the line this folder follows, "${r.line}", was removed on ${day(r.time)} by ${r.by}; bring it back with "orchard line restore ${r.line}", or follow another line with "orchard checkout --at NAME"`;

// The refusal "there is no line named main", with the lines of the store (a private line of
// a person is not named), for a command that took main because nothing else was given.
function noMain(store, option, err) {
  let names = [];
  try {
    names = listRefs(store).filter((r) => r.target && privateOwner(r.name) === null).map((r) => r.name);
  } catch {
    throw err; // a store that cannot list its lines here (a link): its own words stand
  }
  if (!names.length) throw err;
  fail('UNKNOWN', `there is no line named "main". Lines of this store: ${names.slice(0, 12).join(', ')}${names.length > 12 ? `, and ${names.length - 12} more` : ''}. Give one with --${option}`);
}

// Used once, for the whole command table. Before a row runs:
//   - its env.folder is the working folder the command runs in (folderEnv above);
//   - the paths of the working folder it names are understood from where the person stands
//     (row.folderPaths: the names of those options and words);
//   - a change id it names is asked of changeShown (hideOthersChanges above);
//   - its options of a line (follows: true) that were not given get the line of its folder
//     (folderLine), else main. A row that moves a line (row.changesLine) does not take main
//     by itself: outside a working folder it asks for --line. When the folder follows a line
//     that was removed, that is said, with the two ways on.
export function followsFolder(row) {
  const names = (row.options || []).filter((o) => o.follows).map((o) => o.name);
  const run = row.run;
  return {
    ...row,
    run(given, envGiven) {
      const env = folderEnv(envGiven);
      const input = pathsFromHere(row, given, env);
      if (env && env.store) hideOthersChanges(input, env);
      const missing = names.filter((n) => input[n] === undefined || input[n] === null);
      if (!missing.length) return run.call(this, input, env);
      // Asked about another store (--in): the folder belongs to this one, so main there.
      const own = input.in !== undefined && input.in !== null ? null : folderLine(env);
      if (own) {
        const gone = removedLineOf(env);
        if (gone) fail('UNKNOWN', removedLineSays(gone));
      }
      if (!own && row.changesLine && (input.in === undefined || input.in === null)) {
        const found = env && env.folder ? workingFolderOf(env.folder) : null;
        fail('USAGE', found ? `the working folder ${found} follows no line of this store, so it is not known which line "${row.name}" should change; give --${missing[0]} LINE` : `this is not inside a working folder, so it is not known which line "${row.name}" should change; give --${missing[0]} LINE (such as --${missing[0]} main)`);
      }
      const filled = { ...input, ...Object.fromEntries(missing.map((n) => [n, own || 'main'])) };
      if (own) return run.call(this, filled, env);
      // main was taken because nothing else was given: when it is not there, say what is.
      const missed = (err) => (isCode(err, 'UNKNOWN') && /there is no line[^"]*"main"/i.test(err.message) ? noMain(env.store, missing[0], err) : err);
      let out;
      try {
        out = run.call(this, filled, env);
      } catch (err) {
        throw missed(err);
      }
      return out && typeof out.then === 'function'
        ? out.then(null, (err) => {
            throw missed(err);
          })
        : out;
    },
  };
}

export const day = (ms) => (Number.isSafeInteger(ms) ? new Date(ms).toISOString().slice(0, 10) : '-');
export const short = (id) => (typeof id === 'string' && id.length > 14 ? `${id.slice(0, 14)}…` : String(id ?? '-'));

// A table of lines for the screen: rows of cells, padded to the widest cell of each column.
export function table(head, rows) {
  const all = [head, ...rows].map((r) => r.map((c) => String(c ?? '-')));
  const widths = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  return all.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  ').trimEnd());
}

// Waits until a long-running command is stopped: by the signal of the command line (Ctrl+C),
// by the end of standard input, or by its time. Returns 'stopped' | 'input' | 'time'.
export function untilStopped(env, seconds) {
  return new Promise((done) => {
    let timer = null;
    const stdin = env.input;
    const drop = () => {};
    const finish = (why) => {
      if (timer) clearTimeout(timer);
      if (env.signal) env.signal.removeEventListener('abort', onAbort);
      if (stdin && typeof stdin.on === 'function') {
        stdin.removeListener('end', onEnd);
        stdin.removeListener('close', onEnd);
        stdin.removeListener('data', drop);
        if (typeof stdin.pause === 'function') stdin.pause();
      }
      done(why);
    };
    const onAbort = () => finish('stopped');
    const onEnd = () => finish('input');
    if (env.signal) {
      if (env.signal.aborted) return void finish('stopped');
      env.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (stdin && typeof stdin.on === 'function') {
      stdin.on('end', onEnd);
      stdin.on('close', onEnd);
      stdin.on('data', drop);
      if (typeof stdin.resume === 'function') stdin.resume();
      if (stdin.readableEnded || stdin.destroyed) return void finish('input');
    }
    if (seconds) timer = setTimeout(() => finish('time'), seconds * 1000);
    return undefined;
  });
}
