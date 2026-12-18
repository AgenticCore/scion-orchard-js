// The command line: a list of words in, { exit, out, err } out.
//
//   run(argv, env)  finds the command in the one command table (commands.mjs), checks the
//                   input against the table, opens what the command needs (the store, your
//                   key), runs it, and turns its result into simple text or JSON (--json).
//
// It never prints and never reads the process: bin\orchard.mjs hands it the words, the
// environment variables, the current folder and the home folder, and prints what comes
// back. So a test can run every command with folders of its own, and nothing ever falls
// back to a real home folder unless the caller handed one in.
//
// A refusal says what was refused, why, and the next step, and gives the exit value of its
// error code (base/errors.mjs). A fault of the program (an error that is not a refusal) is
// FAULT, exit 4. Where in the program it happened is shown only with --debug (or
// ORCHARD_DEBUG=1).
//
//   env: { vars: the environment variables, cwd: the current folder, home: the home folder
//          (only for the default key folder), clock: () => milliseconds (default Date.now),
//          out: (line) => void, for what a long-running command says while it runs,
//          err: (line) => void, where such a line goes with --json (beside the result,
//          never into it; default: nowhere),
//          signal: an AbortSignal that stops a long-running command,
//          input, output: the standard streams, for a command that speaks over them (the
//          AI tool server); nothing is written to output by the command line itself then,
//          table: another command table, for a test (default: COMMANDS) }

import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey } from 'node:crypto';
import { CODES, OrchardError, fail } from '../base/errors.mjs';
import { makeAsk } from '../door/asks.mjs';
import { guardedStore, openLocalView } from '../door/local-view.mjs';
import { makeRequest } from '../door/request.mjs';
import { LINK_SAYS, followServer, linkOfFolder, openLink, remoteOf } from '../server/clone.mjs';
import { answer } from '../server/table.mjs';
import { setCompany } from '../truth/company.mjs';
import { keyFileOf, loadKeyFile } from '../truth/keys.mjs';
import { openStore } from '../truth/store.mjs';
import { workingFolderOf } from '../work/folder-state.mjs';
import { COMMANDS, GLOBAL_OPTIONS, findCommand } from './commands.mjs';
import { noticeLines as graphNotes } from './commands/graph.mjs';
import { countLine } from './count-line.mjs';
import { nearest, toJson, toText } from './format.mjs';
import { commandHelp, programHelp, usageLine } from './help.mjs';
import { checkKeyFileAcl } from './key-acl.mjs';

const GLOBAL = new Map(GLOBAL_OPTIONS.map((o) => [o.name, o]));
// The commands of the kind store: 'read' that ask the server when their folder is a link.
const LINK_READS = new Set(['file show']);

// An environment variable, looked up as Windows does (letter case does not count there).
function varOf(vars, name, platform) {
  if (vars[name] !== undefined) return vars[name];
  if (platform === 'win32') {
    const key = Object.keys(vars).find((k) => k.toUpperCase() === name.toUpperCase());
    if (key) return vars[key];
  }
  return undefined;
}

const usage = (cmd) => (cmd ? `\nUsage: ${usageLine(cmd)}` : '\nSee: orchard help');

// One value of an option, checked against its kind.
function valueOf(spec, raw, cmd, cwd) {
  const name = `--${spec.name}`;
  if (spec.kind === 'number') {
    if (!/^[0-9]{1,15}$/.test(raw)) fail('USAGE', `${name} takes a whole number, not "${raw.slice(0, 40)}"${usage(cmd)}`);
    return Number(raw);
  }
  if (spec.kind === 'time') {
    if (/^[0-9]{1,15}$/.test(raw)) return Number(raw);
    const t = Date.parse(raw);
    if (!Number.isSafeInteger(t) || !/^\d{4}-\d{2}-\d{2}/.test(raw)) fail('USAGE', `${name} takes a time such as 2027-01-31T09:00:00Z (or milliseconds), not "${raw.slice(0, 40)}"${usage(cmd)}`);
    return t;
  }
  if (spec.kind === 'choice') {
    if (!spec.choices.includes(raw)) {
      const near = nearest(raw, spec.choices);
      fail('USAGE', `${name} is one of: ${spec.choices.join(', ')}; not "${raw.slice(0, 40)}"${near ? `. Did you mean "${near}"?` : ''}${usage(cmd)}`);
    }
    return raw;
  }
  if (spec.kind === 'path') {
    if (raw === '') fail('USAGE', `${name} needs a file or folder${usage(cmd)}`);
    return path.resolve(cwd, raw);
  }
  return raw;
}

// Splits the words into the command, its input and the options of every command.
// Returns { cmd, input, globals, help }. cmd is null for the help of the whole program.
export function parseArgs(argv, opts = {}) {
  const table = opts.table || COMMANDS;
  const cwd = opts.cwd || '.';
  const words = [...argv];
  const globals = {};
  let help = false;
  let i = 0;
  const takeGlobal = (spec, inline, cmd) => {
    if (spec.kind === 'flag') {
      if (inline !== undefined) fail('USAGE', `--${spec.name} takes no value${usage(cmd)}`);
      if (spec.name === 'help') help = true;
      else globals[spec.name] = true;
      return;
    }
    let raw = inline;
    if (raw === undefined) {
      if (i >= words.length || words[i].startsWith('--')) fail('USAGE', `--${spec.name} needs a value${usage(cmd)}`);
      raw = words[i];
      i += 1;
    }
    if (spec.kind === 'list') {
      (globals[spec.name] ||= []).push(valueOf(spec, raw, cmd, cwd));
      return;
    }
    if (globals[spec.name] !== undefined) fail('USAGE', `--${spec.name} is given twice${usage(cmd)}`);
    globals[spec.name] = valueOf(spec, raw, cmd, cwd);
  };
  const split = (word) => {
    const at = word.indexOf('=');
    return at < 0 ? [word.slice(2), undefined] : [word.slice(2, at), word.slice(at + 1)];
  };

  // Options of every command may stand before the command.
  while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
    const word = words[i];
    i += 1;
    if (word === '-h') {
      help = true;
      continue;
    }
    if (!word.startsWith('--')) fail('USAGE', `"${word.slice(0, 40)}" is not an option; options start with "--"${usage(null)}`);
    const [name, inline] = split(word);
    const spec = GLOBAL.get(name);
    if (!spec) {
      const near = nearest(name, [...GLOBAL.keys()]);
      fail('USAGE', `there is no option --${name.slice(0, 40)} before a command${near ? `; did you mean --${near}?` : ''} The options of a command come after the command${usage(null)}`);
    }
    takeGlobal(spec, inline, null);
  }
  const rest = words.slice(i);
  if (!rest.length) return { cmd: null, input: {}, globals, help: true };
  // "orchard help" and "orchard help COMMAND".
  if (rest[0] === 'help') {
    if (rest.length === 1) return { cmd: null, input: {}, globals, help: true };
    const [cmd, used] = findCommand(rest.slice(1), table);
    if (!cmd || used !== rest.length - 1) {
      const near = nearest(rest.slice(1).join(' '), table.map((c) => c.name));
      fail('USAGE', `there is no command "${rest.slice(1).join(' ').slice(0, 60)}"${near ? `. Did you mean "${near}"?` : ''}${usage(null)}`);
    }
    return { cmd, input: {}, globals, help: true };
  }
  const [cmd, used] = findCommand(rest, table);
  if (!cmd) {
    const tried = rest.slice(0, 2).filter((w) => !w.startsWith('-')).join(' ');
    const near = nearest(tried, table.map((c) => c.name)) || nearest(rest[0], table.map((c) => c.name));
    fail('USAGE', `there is no command "${tried.slice(0, 60)}"${near ? `. Did you mean "${near}"?` : ''}${usage(null)}`);
  }
  i += used;

  const own = new Map((cmd.options || []).map((o) => [o.name, o]));
  const input = {};
  const positional = [];
  let onlyArgs = false;
  while (i < words.length) {
    const word = words[i];
    i += 1;
    if (onlyArgs || !word.startsWith('-') || word === '-') {
      positional.push(word);
      continue;
    }
    if (word === '--') {
      onlyArgs = true;
      continue;
    }
    if (word === '-h') {
      help = true;
      continue;
    }
    if (!word.startsWith('--')) {
      positional.push(word); // a word that starts with one "-" is a value
      continue;
    }
    const [name, inline] = split(word);
    const spec = own.get(name);
    if (!spec) {
      const g = GLOBAL.get(name);
      if (g) {
        takeGlobal(g, inline, cmd);
        continue;
      }
      const near = nearest(name, [...own.keys(), ...GLOBAL.keys()]);
      fail('USAGE', `"${cmd.name}" has no option --${name.slice(0, 40)}${near ? `; did you mean --${near}?` : ''}${usage(cmd)}`);
    }
    if (spec.kind === 'flag') {
      if (inline !== undefined) fail('USAGE', `--${name} takes no value${usage(cmd)}`);
      if (input[name] !== undefined) fail('USAGE', `--${name} is given twice${usage(cmd)}`);
      input[name] = true;
      continue;
    }
    let raw = inline;
    if (raw === undefined) {
      if (i >= words.length || words[i].startsWith('--')) fail('USAGE', `--${name} needs a value (a value that starts with "--" is written --${name}=VALUE)${usage(cmd)}`);
      raw = words[i];
      i += 1;
    }
    const value = valueOf(spec, raw, cmd, cwd);
    if (spec.kind === 'list') (input[name] ||= []).push(value);
    else if (input[name] !== undefined) fail('USAGE', `--${name} is given twice${usage(cmd)}`);
    else input[name] = value;
  }
  if (help) return { cmd, input, globals, help };

  const args = cmd.args || [];
  for (const [n, a] of args.entries()) {
    if (a.many) {
      const all = positional.slice(n);
      if (all.length) input[a.name] = all;
      else if (a.need) fail('USAGE', `"${cmd.name}" needs ${a.name.toUpperCase()}: ${a.about}${usage(cmd)}`);
      positional.length = n;
      break;
    }
    if (n < positional.length) input[a.name] = positional[n];
    else if (a.need) fail('USAGE', `"${cmd.name}" needs ${a.name.toUpperCase()}: ${a.about}${usage(cmd)}`);
  }
  if (!args.some((a) => a.many) && positional.length > args.length) fail('USAGE', `"${cmd.name}" takes ${args.length ? `only ${args.map((a) => a.name.toUpperCase()).join(' ')}` : 'no words after it'}; "${positional[args.length].slice(0, 40)}" is one too many${usage(cmd)}`);
  for (const o of cmd.options || []) if (o.need && input[o.name] === undefined) fail('USAGE', `"${cmd.name}" needs --${o.name}: ${o.about}${usage(cmd)}`);
  return { cmd, input, globals, help: false };
}

// ── Key files ────────────────────────────────────────────────────────────────

// Where the key files of the person live: --keys, else ORCHARD_KEYS, else .orchard-keys in
// the home folder (only when the caller handed a home folder in).
export function keyFolderOf(globals, ctx) {
  const given = globals.keys || varOf(ctx.vars, 'ORCHARD_KEYS', ctx.platform);
  if (given) return path.resolve(ctx.cwd, given);
  if (!ctx.home) fail('USAGE', 'say where your key files are: --keys FOLDER (or set ORCHARD_KEYS)');
  return path.join(ctx.home, '.orchard-keys');
}

// The signing key files of a key folder (their names, without ".pem").
function signingKeys(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.pem') && !n.endsWith('.vault.pem'))
      .map((n) => n.slice(0, -4))
      .sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    fail('USAGE', `the key folder ${dir} cannot be read (${err.code || err.message}); give the folder of your key files: --keys FOLDER`);
  }
}

// The name of the key file that signs: --key, else ORCHARD_KEY, else the only one there is.
function keyNameOf(globals, ctx, dir) {
  const given = globals.key || varOf(ctx.vars, 'ORCHARD_KEY', ctx.platform);
  if (given) return given;
  const names = signingKeys(dir);
  if (!names.length) fail('USAGE', `there is no key file in ${dir}. Make one: orchard key make <name> (or say where your key files are: --keys FOLDER)`);
  if (names.length > 1) fail('USAGE', `say which of your keys signs: --key NAME (or set ORCHARD_KEY). The key files in ${dir} are: ${names.join(', ')}`);
  return names[0];
}

// True when the file lies inside the folder, asked of the file system (links, junctions
// and letter case are followed), as loadKeyFile does it.
function liesInside(file, dir) {
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const same = (a, b) => {
    if (a === b) return true;
    try {
      const x = fs.statSync(a, { bigint: true });
      const y = fs.statSync(b, { bigint: true });
      return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
    } catch {
      return false;
    }
  };
  const top = real(dir);
  for (let cur = real(file); ; ) {
    if (same(cur, top)) return true;
    const up = path.dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

// The store folders and working folders a path lies in, known by their marks: a store holds
// store.json, a working folder .orchard/folder-state.
function markedFoldersAbove(file) {
  const out = [];
  for (let cur = path.dirname(path.resolve(file)); ; ) {
    if (fs.existsSync(path.join(cur, 'store.json')) || fs.existsSync(path.join(cur, '.orchard', 'folder-state'))) out.push(cur);
    const up = path.dirname(cur);
    if (up === cur) return out;
    cur = up;
  }
}

// A file that plain bytes are written into (the sealed copy of hidden content, the value of a
// secret): the same rule as for a private key. It never lies inside a store folder or a
// project's working folder, where it could be read in again or lie beside the store: the
// folders the command was given, and any store or working folder above the file.
function checkPlainFile(file, notInside) {
  for (const dir of [...notInside, ...markedFoldersAbove(file)]) {
    if (dir && liesInside(file, dir)) fail('BAD_PATH', `the file ${file} lies inside ${dir}; plain bytes of hidden content or of a secret never lie in a project or a store. Name a new file outside every store folder and working folder`);
  }
  return file;
}

// The checks of a private key file, for a vault key (loadKeyFile does the same for a
// signing key, and refuses a vault key as "another kind of key").
function loadVaultFile(file, { passphrase, notInside, platform, systemRoot }) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    fail('UNKNOWN', `there is no vault key file ${file}; it is made with "orchard key make NAME --with-vault"`);
  }
  if (stat.isSymbolicLink()) fail('KEY_UNSAFE', `the key file ${file} is a symbolic link`);
  if (!stat.isFile()) fail('KEY_UNSAFE', `${file} is not a plain file`);
  if (stat.nlink > 1) fail('KEY_UNSAFE', `the key file ${file} has ${stat.nlink} names (hard links); keep one copy only, in your own key folder`);
  if (platform !== 'win32' && (stat.mode & 0o077) !== 0) fail('KEY_UNSAFE', `the key file ${file} can be read by other users; run: chmod 600 "${file}"`);
  for (const dir of notInside) if (dir && liesInside(file, dir)) fail('KEY_UNSAFE', `the key file ${file} lies inside ${dir}; a private key never lives in a project or a store`);
  if (platform === 'win32') checkKeyFileAcl(file, { systemRoot });
  let key;
  try {
    key = createPrivateKey({ key: fs.readFileSync(file), format: 'pem', passphrase });
  } catch {
    fail('BAD_SIGNATURE', `the key file ${file} cannot be opened: wrong passphrase (ORCHARD_KEY_PASSPHRASE), or not a key file`);
  }
  if (key.asymmetricKeyType !== 'x25519') fail('BAD_SIGNATURE', `the key file ${file} is not a vault key`);
  return key;
}

// ── Running a command ────────────────────────────────────────────────────────

function refusalOut(err, { json, debug }) {
  const known = err instanceof OrchardError;
  const e = known ? err : new OrchardError('FAULT', `a fault inside scion-orchard: ${err && err.message ? err.message : String(err)}`);
  const why = CODES[e.code].meaning;
  if (json) {
    const body = { ok: false, error: { code: e.code, message: e.message, why, next: e.next, retry: e.retry, exit: e.exit } };
    if (e.detail !== undefined) body.error.detail = e.detail;
    if (debug && err && err.stack) body.error.stack = String(err.stack);
    return { exit: e.exit, out: toJson(body), err: '' };
  }
  // A sentence for the screen: a capital at the start, a full stop at the end of its first line.
  const [head, ...more] = e.message.split('\n');
  const first = head.charAt(0).toUpperCase() + head.slice(1);
  const text = [/[.?!]$/.test(first) ? first : `${first}.`, ...more].join('\n');
  const lines = [`Refused (${e.code}): ${text}`, `Why: ${why}`, `Next: ${e.next}`];
  if (debug && err && err.stack) lines.push('', String(err.stack));
  return { exit: e.exit, out: '', err: `${lines.join('\n')}\n` };
}

// Runs one command line. Returns a promise of { exit, out, err }.
// A command that speaks over standard input and output itself (a row with streams: true)
// gets nothing on standard output from here: its result and its refusal go to err.
export async function run(argv, env = {}) {
  graphNotes(); // (what an earlier command of this process left behind is not told again)
  const result = await runCommand(argv, env);
  // A question that had to build the whole graph again first says so in one line, beside
  // the answer (never in it: an answer in JSON stays clean).
  const notes = graphNotes();
  const err = notes.length ? `${notes.join('\n')}\n${result.err}` : result.err;
  if (!result.streams) return { exit: result.exit, out: result.out, err };
  return { exit: result.exit, out: '', err: `${err}${result.out}` };
}

async function runCommand(argv, env) {
  const vars = env.vars || {};
  const platform = env.platform || process.platform;
  const ctx = { vars, platform, cwd: path.resolve(env.cwd || '.'), home: env.home || null };
  const words = Array.isArray(argv) ? argv.map(String) : [];
  const json = words.includes('--json');
  const debug = words.includes('--debug') || varOf(vars, 'ORCHARD_DEBUG', platform) === '1';
  let store = null;
  let view = null;
  const others = []; // the further stores of the company, opened for --with
  let streams = false;
  try {
    // env.table: another table (made with defineTable), so a test can run a row of its own.
    const { cmd: row, input, globals, help } = parseArgs(words, { cwd: ctx.cwd, table: env.table });
    streams = Boolean(row && row.streams && !help);
    if (help) return { exit: 0, out: row ? commandHelp(row) : programHelp(env.table), err: '' };
    // A row whose need of a store and a key depends on one of its options (storeWhen: { option,
    // store, key }), such as "tools list --persona": with that option given, it needs them.
    const when = row ? row.storeWhen : null;
    const cmd = when && input[when.option] !== undefined && input[when.option] !== null ? { ...row, store: when.store, key: when.key } : row;
    const clock = env.clock || Date.now;
    const now = clock();
    const passphrase = varOf(vars, 'ORCHARD_KEY_PASSPHRASE', platform) || undefined;
    const systemRoot = varOf(vars, 'SystemRoot', platform) || undefined;

    let storeDir = null;
    if (cmd.store !== 'none') {
      const given = globals.store || varOf(vars, 'ORCHARD_STORE', platform);
      if (!given) fail('USAGE', `say which store: --store FOLDER (or set ORCHARD_STORE)${usage(cmd)}`);
      storeDir = path.resolve(ctx.cwd, given);
    }
    const folderGiven = globals.folder || varOf(vars, 'ORCHARD_FOLDER', platform);
    const folder = path.resolve(ctx.cwd, folderGiven || '.');
    // The working folder itself: a command started in a subfolder of it works on the folder
    // that holds ".orchard" (the same walk up the command table makes, commands/kit.mjs).
    const workFolder = workingFolderOf(folder) || folder;
    // A private key never lives in the store or in the working folder of this command.
    const withDirs = (globals.with || []).map((dir) => path.resolve(ctx.cwd, dir));
    // (A row that names its working folder as one of its words, folderFrom, has that folder
    // judged, not the folder the command is run from: "folder add NAME PATH".)
    const named = cmd.folderFrom && typeof input[cmd.folderFrom] === 'string' ? path.resolve(ctx.cwd, input[cmd.folderFrom]) : null;
    const notInside = [storeDir, ...withDirs, cmd.folder ? named || workFolder : null].filter(Boolean);
    let keysDir = null;
    const keysNeeded = () => (keysDir ||= keyFolderOf(globals, ctx));
    const signerOf = (name) => {
      const file = keyFileOf(keysNeeded(), name);
      if (!fs.existsSync(file)) fail('UNKNOWN', `there is no key file "${name}" in ${keysDir}; see "orchard key files", or make one: orchard key make ${name}`);
      const signer = loadKeyFile(file, { passphrase, notInside });
      if (platform === 'win32') checkKeyFileAcl(file, { systemRoot });
      return signer;
    };
    const vaultKeyOf = (name) => loadVaultFile(keyFileOf(keysNeeded(), name), { passphrase, notInside, platform, systemRoot });
    // A file of plain bytes: not in the store, not in the working folder that was named, not
    // in any other store or working folder.
    const plainFile = (file) => checkPlainFile(path.resolve(ctx.cwd, file), [storeDir, folderGiven ? workFolder : null].filter(Boolean));

    let keyName = null;
    let signer = null;
    if (cmd.key) {
      keyName = keyNameOf(globals, ctx, keysNeeded());
      signer = signerOf(keyName);
    }
    // A clone (a copy of a server's store) is opened for writing also by a
    // command that only reads: what it lacks is fetched and kept. Its door hands every
    // request on to its server, and what the server wrote is fetched back.
    // A LINK (server/clone.mjs): a folder that holds only the id of the store and the
    // way to its server, for a key that makes no clone (a right to one folder, a share, an
    // outside asker). THIS IS THE ONE PLACE where a command gets its store: for a link it
    // gets a store object that can only forward. Every ask and every act works as on a
    // clone; whatever reads the records of the store refuses with the one sentence.
    const linked = storeDir && cmd.store !== 'none' ? linkOfFolder(storeDir) : null;
    // A command that only reads what the folder holds (store: 'read') or that opens the store
    // folder itself needs the records: refused here, before it runs, with the one sentence
    // (so that no command takes "nothing is here" for damage). The one exception reads
    // through the server on a link: "file show". A command that asks or acts (store:
    // 'write') runs; where it reaches for the records, the store object refuses the same way.
    if (linked && cmd.store !== 'write' && !(cmd.store === 'read' && LINK_READS.has(cmd.name))) fail('NOT_LOCAL', LINK_SAYS);
    const remote = linked || (storeDir && (cmd.store === 'read' || cmd.store === 'write') ? remoteOf(storeDir) : null);
    if (linked) store = openLink(storeDir, linked);
    else if (cmd.store === 'read' || cmd.store === 'write') store = openStore(storeDir, { readOnly: cmd.store === 'read' && !remote });
    // The key, for what asks for one only when it is needed (a fetch from the server).
    const needSigner = () => {
      if (!signer) {
        keyName = keyNameOf(globals, ctx, keysNeeded());
        signer = signerOf(keyName);
      }
      return signer;
    };
    // THE READABLE VIEW OF A LOCAL READ (door/local-view.mjs). A command that reads files,
    // names or changed lines of a line from the store folder of this computer (a row with
    // local: true) gets its view here, and nowhere else. While the store has no right and no
    // restricted mark, nothing changes. From the first one on, the command needs your key,
    // every path goes through the one read check, and each path judged is a row of the
    // access log: so the store is opened for writing then, as for any other checked read.
    if (store && !linked && cmd.local && guardedStore(store)) {
      let reads;
      try {
        reads = needSigner();
      } catch (err) {
        if (!(err instanceof OrchardError) || (err.code !== 'USAGE' && err.code !== 'UNKNOWN')) throw err;
        fail('NOT_ALLOWED', `this store has rights set, so "${cmd.name}" needs your key: every file it reads is checked against what your key may read. ${err.message}`);
      }
      if (store.readOnly && !store.damaged) {
        store.close();
        store = null;
        store = openStore(storeDir, { readOnly: false });
      }
      view = openLocalView(store, reads.keyId, now);
    }
    const follow = remote && store && store.replica ? followServer(store, remote, needSigner, clock) : null;
    // The further stores of the same company (truth/company.mjs): --with FOLDER,
    // once for each. The store of --store is the home store, which holds the list of stores.
    // (A row with ownWith: true opens its store itself and the further stores too: it is
    // handed their folders as env.withDirs. That is the AI tool server, whose session must
    // see the Playbook store to know the phase of a run.)
    if (withDirs.length && !store && !cmd.ownWith) fail('USAGE', `"${cmd.name}" opens no store, so it takes no --with${usage(cmd)}`);
    if (linked && withDirs.length) fail('USAGE', 'a link reaches one store on its server; it takes no --with (the server opens the stores of the company itself)');
    for (const dir of store ? withDirs : []) {
      if (dir === storeDir) fail('USAGE', `--with names the folder of --store itself (${dir}); it names the other stores of the company`);
      const far = remoteOf(dir);
      const other = openStore(dir, { readOnly: cmd.store === 'read' && !far });
      others.push(other);
      if (far && other.replica) followServer(other, far, needSigner, clock);
    }
    if (store) setCompany([store, ...others]);
    // One way to ask the door or the server for anything (server/table.mjs): the same call
    // works on a store of this machine and on a clone.
    //   act(kind, payload, { also: [names of further key files that sign as well] })
    //   ask(q, args)
    const needStore = () => store || fail('USAGE', `"${cmd.name}" needs a store: --store FOLDER (or set ORCHARD_STORE)`);
    // (more.store: another open store of the company, one of env.with, instead of the store
    // of --store.)
    const act = (kind, payload = {}, more = {}) => {
      const s = more.store || needStore();
      const signers = [needSigner(), ...(more.also || []).map((name) => signerOf(name))];
      return answer(s, 'act', makeRequest(signers, kind, s.id, { ...payload, at: now }), now);
    };
    const ask = (q, args = {}, more = {}) => {
      const s = more.store || needStore();
      return answer(s, 'ask', makeAsk(needSigner(), s.id, q, args, now), now);
    };
    const runEnv = Object.freeze({
      store,
      storeDir,
      with: Object.freeze([...others]),
      withDirs: Object.freeze([...withDirs]),
      remote,
      follow,
      act,
      ask,
      needSigner,
      folder,
      get keysDir() {
        return keysNeeded();
      },
      get keyName() {
        return keyName;
      },
      get signer() {
        return signer;
      },
      signerOf,
      vaultKeyOf,
      plainFile,
      passphrase,
      now,
      clock,
      cwd: ctx.cwd,
      // What a long-running command says while it runs. With --json the standard output is
      // the JSON answer and nothing else, so that a program can read it: such a line goes
      // beside the result then (env.err), as the count line does. (Fault 20 of the fix pass:
      // "server start --json" printed "The server listens at …" before the JSON.)
      out: typeof (globals.json ? env.err : env.out) === 'function' ? (globals.json ? env.err : env.out) : () => {},
      signal: env.signal || null,
      platform,
      systemRoot,
      // Getters, so that standard input is touched only by the command that reads it.
      get input() {
        return env.input || null;
      },
      get output() {
        return env.output || null;
      },
    });
    const data = await cmd.run(input, runEnv);
    // The rows of a checked local read are written before the answer leaves.
    if (view) {
      const done = view;
      view = null;
      done.close();
    }
    const exit = cmd.exit ? cmd.exit(data) : 0;
    // The count line: one line when something waits for the builder who ran the
    // command. It goes beside the result (to err), never into it, and a fault in working it
    // out never turns a command that worked into one that failed.
    let waits = '';
    try {
      const line = store && signer && !streams ? countLine(runEnv, cmd) : null;
      if (line) waits = `${line}\n`;
    } catch {
      waits = '';
    }
    if (globals.json) return { exit, out: toJson({ ok: exit === 0, command: cmd.name, result: data }), err: waits, streams };
    const text = cmd.text ? cmd.text(data) : toText(data);
    return { exit, out: text.endsWith('\n') ? text : `${text}\n`, err: waits, streams };
  } catch (err) {
    return { ...refusalOut(err, { json, debug }), streams };
  } finally {
    for (const other of others) other.close();
    // After a refusal too: what was read before it is written down.
    if (view) {
      try {
        view.close();
      } catch {
        // The refusal of the command itself is what is told.
      }
    }
    if (store) store.close();
  }
}
