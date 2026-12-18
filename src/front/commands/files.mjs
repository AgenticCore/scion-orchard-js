// The commands of the Files space. The names are those of the
// command list:
//   myfiles        everything you can open, in one list: what you put in, the artifacts you
//                  or your AI actors made, what your teams hold, what was shared with you
//   myfiles open   open one file of that list; the read is checked and written into the
//                  access log of the store the file is in
//   myfiles add    put a file in by hand, through the one door
//
// The view holds nothing: the list is worked out by the server each time (graph/
// files-space.mjs). The further stores of the company are opened with --with FOLDER; a store
// is named by its name on the list of stores (--in NAME).

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { putFile } from '../../door/files-space.mjs';
import { memberByName, memberOf } from '../../truth/company.mjs';
import { SOURCE_CLASSES } from '../../truth/labels.mjs';
import { readRef } from '../../truth/refs.mjs';
import { LIMIT, MAIN_LINE as LINE, REASON, WHO, arg, day, needId, opt, short, table } from './kit.mjs';

export const GROUP = { name: 'files', title: 'The Files space: everything you can open' };

const ROW = { group: 'files', store: 'write', key: true };
const IN = opt('in', 'text', 'the store, by its name on the list of stores (orchard store list); open it with --with FOLDER');
const MAX_FILE = 64 * 1024 * 1024;
const KIND_WORDS = Object.freeze({ mine: 'put in by me', artifact: 'artifact', shared: 'shared with me', team: "my team's", open: 'open to me' });

const nameOfStore = (s) => {
  const row = memberOf(s);
  return row ? row.name : short(s.id);
};

// The store a command names with --in, among the open stores of the company.
function storeIn(env, name) {
  if (!name) return env.store;
  const row = memberByName(env.store, name);
  if (!row) fail('UNKNOWN', `no open store of the company is named "${String(name).slice(0, 60)}"; open it with --with FOLDER (orchard store list shows the names)`);
  return row.store;
}

// A source named on the command line (what the file was made from), as { cls, store,
// content }: STORE:PATH (on the line main) or STORE:PATH@LINE.
function sourceIn(env, text) {
  const raw = String(text).split(':');
  if (raw.length === 3 && SOURCE_CLASSES.includes(raw[0]) && isId(raw[1], 'record') && isId(raw[2], 'content')) return { cls: raw[0], store: raw[1], content: raw[2] };
  const cut = String(text).indexOf(':');
  if (cut < 1) fail('USAGE', `a source is written STORE:PATH or STORE:PATH@LINE (the store by its name on the list of stores); "${String(text).slice(0, 80)}" is not`);
  const row = memberByName(env.store, String(text).slice(0, cut));
  if (!row) fail('UNKNOWN', `no open store of the company is named "${String(text).slice(0, cut)}"; open it with --with FOLDER`);
  let file = String(text).slice(cut + 1);
  let line = 'main';
  const at = file.lastIndexOf('@');
  if (at > 0) {
    line = file.slice(at + 1);
    file = file.slice(0, at);
  }
  const ref = readRef(row.store, line);
  const e = ref && ref.target ? row.store.trees.get(row.store.rootOf(ref.target), file) : null;
  if (!e || typeof e.hash !== 'string' || !e.hash.startsWith('f_')) fail('UNKNOWN', `"${file.slice(0, 200)}" is not a file on the line ${line} of the store "${row.name}"`);
  return { cls: SOURCE_CLASSES.includes(row.store.genesis.cls) ? row.store.genesis.cls : SOURCE_CLASSES[0], store: row.store.id, content: e.hash };
}

function writeNew(file, bytes) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') fail('EXISTS', `the file ${file} exists already; it is never overwritten. Give another name`);
    fail('BAD_PATH', `the file ${file} cannot be written (${err.code || err.message})`);
  }
  return file;
}

function listText(d) {
  if (!d.entries.length) return [`Nothing you can open on the line ${d.line} of: ${d.stores.join(', ') || 'no store'}.`, ...(d.left ? [`${d.left} open store${d.left === 1 ? ' does' : 's do'} not know your key.`] : [])].join('\n');
  const rows = d.entries.map((e) => [KIND_WORDS[e.kind] || e.kind, e.store || short(e.storeId), e.path, e.label, e.by ? `${e.by}${e.actor ? ' (AI actor)' : ''}` : '-', day(e.at), e.kind === 'artifact' ? `piece ${e.piece} (try ${e.try}), phase ${e.phase}, item ${short(e.item)}` : e.team ? `team ${e.team}` : e.share ? `share ${short(e.share)}` : '']);
  return [...table(['KIND', 'STORE', 'PATH', 'LABEL', 'MADE BY', 'WHEN', ''], rows), ...(d.more ? ['More was left out (a limit was reached): give --limit, or one store with --in.'] : []), ...(d.left ? [`${d.left} open store${d.left === 1 ? ' does' : 's do'} not know your key.`] : []), 'This list is a view: it holds no copy. Open a file: orchard myfiles open PATH --in STORE'].join('\n');
}

export const ROWS = [
  {
    ...ROW,
    name: 'myfiles',
    summary: 'See everything you can open, in one list: what you put in, the artifacts you or your AI actors made, what your teams hold, what was shared with you. It is a view and holds no copy.',
    who: WHO.key,
    args: [],
    options: [LINE, IN, opt('all', 'flag', 'also every other file you may read (open to you by a right of your own or of everyone)'), LIMIT],
    run(input, env) {
      const args = { line: input.line || 'main' };
      if (input.in) args.store = input.in;
      if (input.all) args.all = true;
      if (input.limit) args.limit = input.limit;
      return env.ask('files.list', args);
    },
    text: listText,
  },
  {
    ...ROW,
    name: 'myfiles open',
    summary: 'Open one file from your Files list. The read is checked and written into the access log of the store the file is in.',
    who: WHO.key,
    args: [arg('path', 'the path of the file in its store, as "orchard myfiles" shows it')],
    options: [IN, LINE, opt('change', 'text', 'the change that holds the file (for an artifact on a side line: as "orchard myfiles --json" shows it)'), opt('out', 'path', 'the new file the bytes are written into (it must not exist)')],
    run(input, env) {
      const args = { path: input.path, line: input.line || 'main' };
      if (input.in) args.store = input.in;
      if (input.change) args.change = idToBytes(needId(input.change, 'change', 'the id of a change (c_…)'), 'change');
      if (input.out) args.raw = true;
      const d = env.ask('files.open', args);
      const { bytes, ...rest } = d;
      if (input.out) return { ...rest, text: null, out: writeNew(path.resolve(env.cwd, input.out), Buffer.from(bytes || [])) };
      if (rest.text === null) fail('USAGE', `"${rest.path}" is not text (${rest.size} bytes); write it into a file instead: --out FILE`);
      return { ...rest, out: null };
    },
    text: (d) => (d.out ? `Wrote ${d.size} bytes of "${d.path}" (store ${d.store || short(d.storeId)}, label ${d.label}) into ${d.out}.` : d.text),
  },
  {
    ...ROW,
    name: 'myfiles add',
    summary: 'Put a file in by hand through the one door. It is checked for secrets and gets its label.',
    who: WHO.key,
    args: [arg('file', 'the file on this computer')],
    options: [
      opt('as', 'text', 'the path of the file in the store (default: the name of the file)'),
      IN,
      opt('line', 'text', 'the line the change goes to (default: main)'),
      opt('source', 'list', 'what it was made from: a file of a store of the company, as STORE:PATH or STORE:PATH@LINE; give it once for each. The label is the tightest class of the sources (with none: the class of the store)'),
      REASON,
    ],
    run(input, env) {
      const s = storeIn(env, input.in);
      const full = path.resolve(env.cwd, input.file);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        fail('UNKNOWN', `there is no file ${full}`);
      }
      if (!stat.isFile()) fail('USAGE', `${full} is not a file`);
      if (stat.size > MAX_FILE) fail('TOO_BIG', `a file put in by this command is at most ${MAX_FILE} bytes; read a larger one into the store from a working folder: orchard read --only PATH`);
      const sources = (input.source || []).map((text) => sourceIn(env, text));
      const d = putFile(s, env.needSigner(), { bytes: fs.readFileSync(full), as: input.as || path.basename(full), line: input.line || 'main', reason: input.reason, sources, now: env.now });
      return { state: d.state, change: d.change || null, proposal: d.proposal || null, needed: d.needed ?? null, store: nameOfStore(s), path: d.path, line: d.line, content: d.content, size: d.size, label: d.label, made: d.made, masked: d.masked.length };
    },
    exit: (d) => (d.state === 'conflict' ? 2 : 0),
    text: (d) =>
      [
        d.state === 'landed' ? `Put in ${d.path} (${d.size} bytes) on the line ${d.line} of the store "${d.store}", as the change ${d.change}.` : `Offered ${d.path} for the line ${d.line} of the store "${d.store}": the change is ${d.state} (proposal ${d.proposal}); it is in your list once it has landed.`,
        `Its label is "${d.label}"${d.made ? `, made from ${d.made} source${d.made === 1 ? '' : 's'}` : ' (the class of the store: it names no source)'}.`,
        ...(d.masked ? [`${d.masked} secret-looking value${d.masked === 1 ? ' was' : 's were'} stored masked.`] : ['It passed the check for secrets.']),
      ].join('\n'),
  },
];
