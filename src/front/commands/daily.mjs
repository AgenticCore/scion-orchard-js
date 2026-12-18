// The daily commands a developer expects:
//   file diff, blame, change show, history summary, revert          (group history)
//   bisect, shelf put/list/bring/drop, tidy plan, tidy, skipped show (group work)
//   line list/make/remove/restore/moves, named add/list/move/remove,
//   pick, about                                                      (group lines)
// and "read --only" (the row "read" of commands.mjs).
//
// The reading commands read what the store holds locally (store "read", like "history");
// on a clone a content the clone lacks is fetched when it is needed. The acts
// (lines, named versions) go through env.act; a change (revert, pick, shelf put) through
// the one door (propose). A version is named by a line, a named version or a change id
// (truth/named.mjs resolveAny). A shelf ("shelf/<person>/…") is read by its own builder only.

import fs from 'node:fs';
import path from 'node:path';
import { ENCODING_FORMAT } from '../../base/enc.mjs';
import { fail } from '../../base/errors.mjs';
import { CHAIN_FORMAT, HASH_FORMAT, MARK_FORMAT, idToBytes } from '../../base/hash.mjs';
import { SECRET_RECORD_FORMAT } from '../../door/intake.mjs';
import { REQUEST_FORMAT } from '../../door/request.mjs';
import { GITHEAD_FORMAT } from '../../doors/git/origin.mjs';
import { WIRE_FORMAT } from '../../server/wire.mjs';
import { CHUNKER_FORMAT } from '../../storage/chunker.mjs';
import { MANIFEST_FORMAT } from '../../storage/content.mjs';
import { DELTA_FORMAT } from '../../storage/delta.mjs';
import { ACCESS_FORMAT } from '../../truth/access-rows.mjs';
import { ADMIN_FORMAT } from '../../truth/admin-rows.mjs';
import { CHANGE_FORMAT } from '../../truth/change.mjs';
import { show } from '../../truth/gate.mjs';
import { SIGNATURE_FORMAT } from '../../truth/keys.mjs';
import { LEDGER_FORMAT } from '../../truth/ledger.mjs';
import { lineMoves, lineRecords, makerOf, shelfOwner } from '../../truth/lines.mjs';
import { namedHistory, namedOf, namedVersions, resolveAny } from '../../truth/named.mjs';
import { OUTBOUND_FORMAT } from '../../truth/outbound-rows.mjs';
import { showPerson } from '../../truth/persons.mjs';
import { PACKET_FORMAT, PROPOSAL_EVENT_FORMAT } from '../../truth/proposals.mjs';
import { MOVE_FORMAT, REF_FORMAT, listRefs, readRef } from '../../truth/refs.mjs';
import { KEY_EVENT_FORMAT, registerOf } from '../../truth/registry.mjs';
import { RULEBOOK_FORMAT, isGuarded, rulesOf } from '../../truth/rulebook.mjs';
import { SEAL_FORMAT } from '../../truth/seal.mjs';
import { SCANNER_FORMAT } from '../../truth/secrets.mjs';
import { STORE_FORMAT } from '../../truth/store.mjs';
import { TREE_FORMAT } from '../../truth/tree.mjs';
import { BACKUP_FORMAT } from '../../upkeep/backup.mjs';
import { bisectMark, bisectReset, bisectStart, bisectStatus } from '../../work/bisect.mjs';
import { blame } from '../../work/blame.mjs';
import { fileDiff } from '../../work/diff.mjs';
import { renameBetween, versionsFollowing } from '../../work/follow.mjs';
import { historySummary } from '../../work/history.mjs';
import { whyIgnored } from '../../work/ignore.mjs';
import { pickChange } from '../../work/pick.mjs';
import { LEFT_OVER } from '../../work/read.mjs';
import { revertChange } from '../../work/revert.mjs';
import { shelfBring, shelfForget, shelfList, shelfOf, shelfPut } from '../../work/shelf.mjs';
import { showChange } from '../../work/show-change.mjs';
import { tidyFolder, tidyPlan } from '../../work/tidy.mjs';
import { count, firstLine, when } from '../format.mjs';
import { FOLLOWS, REASON, WHO, YES, arg, opt, table, textId } from './kit.mjs';

export const GROUP = { name: 'lines', title: 'Lines and named versions' };

// ── Small helpers ────────────────────────────────────────────────────────────

// (follows: when not given, the line the working folder follows, else main: kit.mjs followsFolder.)
// A version is named the same way in every command (truth/named.mjs resolveAny, the one lookup).
const VERSION_WORDS = 'a line name, a named version or a change id';
const AT = opt('at', 'text', `${VERSION_WORDS} (${FOLLOWS})`, { follows: true });
const FROM = opt('from', 'text', `the older version: ${VERSION_WORDS} (default: the change before --to)`);
const TO = opt('to', 'text', `the newer version: ${VERSION_WORDS} (${FOLLOWS})`, { follows: true });
const CONTEXT = opt('context', 'number', 'how many unchanged lines are shown around each change (default: 3)');
const NEEDED_REASON = { ...REASON, need: true };

// The person word of the key that runs the command, when there is one (else null).
function me(env) {
  try {
    const signer = env.signer || env.needSigner();
    const k = registerOf(env.store).get(signer.keyId);
    return k ? k.person : null;
  } catch {
    return null;
  }
}

// A shelf of another builder is not read.
function notOthersShelf(env, line) {
  const owner = shelfOwner(line);
  if (owner !== null && owner !== me(env)) fail('NOT_ALLOWED', 'a shelf is read by its own builder only');
}

// The change a person named: a line, a named version or a change id.
function atOf(env, word) {
  const w = word || 'main';
  notOthersShelf(env, w);
  return resolveAny(env.store, w);
}

// The first line of a text kept as a content (a reason), through the gate.
function textOf(store, id) {
  if (!id) return null;
  const s = show(store, id);
  return s.bytes ? firstLine(s.bytes.toString('utf8'), 200) : null;
}

const personOf = (register, keyId) => (keyId ? register.personOf(keyId) || keyId : '-');

function answerText(a) {
  if (!a) return 'Nothing was offered.';
  if (a.state === 'landed') return a.already ? 'Everything of it was on the line already; nothing new landed.' : `Landed as ${a.change}.${a.merged && a.merged.length ? ` (Merged by lines: ${a.merged.join(', ')}.)` : ''}`;
  if (a.state === 'held') return `Held: it waits for ${a.needed ?? 'the'} approval${a.needed === 1 ? '' : 's'} (proposal ${a.proposal}). See: orchard proposal show ${a.proposal}`;
  if (a.state === 'conflict') return [`In conflict with the line (proposal ${a.proposal}); both sides are kept, nothing landed:`, ...(a.conflicts || []).map((c) => `  ${c.path || '(the whole change)'}: ${c.kind}${c.why ? ` (${c.why})` : ''}`), `See: orchard conflict show ${a.proposal}`].join('\n');
  return `State: ${a.state}${a.proposal ? ` (proposal ${a.proposal})` : ''}${a.why ? `: ${a.why}` : ''}`;
}

// A tag that came in with a Git history: who made it is shown as written, never proved.
const GIT_TAG_NOTE = 'imported, not proved';
// The name and mail of a Git tagger line as written ("Name <mail> 1700000000 +0100").
const taggerName = (line) => String(line).replace(/ \d+ [+-]\d{4}$/, '');

const importedText = (imp) => (imp ? `  [Git author: ${imp.author}, ${when(imp.time)} ${imp.zone}; ${imp.note}]` : '');

// The version of the program, read relative to this source file.
function programVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
    return { name: pkg.name || null, version: pkg.version || null };
  } catch {
    return { name: null, version: null };
  }
}

// The stored formats the program writes (each "…_FORMAT" constant that can be imported here).
const FORMATS = Object.freeze({
  encoding: ENCODING_FORMAT,
  hash: HASH_FORMAT,
  chain: CHAIN_FORMAT,
  mark: MARK_FORMAT,
  store: STORE_FORMAT,
  change: CHANGE_FORMAT,
  tree: TREE_FORMAT,
  ref: REF_FORMAT,
  move: MOVE_FORMAT,
  packet: PACKET_FORMAT,
  'proposal-event': PROPOSAL_EVENT_FORMAT,
  request: REQUEST_FORMAT,
  signature: SIGNATURE_FORMAT,
  'key-event': KEY_EVENT_FORMAT,
  rulebook: RULEBOOK_FORMAT,
  ledger: LEDGER_FORMAT,
  admin: ADMIN_FORMAT,
  access: ACCESS_FORMAT,
  outbound: OUTBOUND_FORMAT,
  'secret-record': SECRET_RECORD_FORMAT,
  seal: SEAL_FORMAT,
  scanner: SCANNER_FORMAT,
  manifest: MANIFEST_FORMAT,
  chunker: CHUNKER_FORMAT,
  delta: DELTA_FORMAT,
  githead: GITHEAD_FORMAT,
  backup: BACKUP_FORMAT,
  wire: WIRE_FORMAT,
});

// ── History ──────────────────────────────────────────────────────────────────

const HISTORY_ROWS = [
  {
    name: 'file diff',
    group: 'history',
    summary: 'Show the changed lines of one file between two versions, as "git diff" shows them.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('path', 'the path of the file in the project (with "/")')],
    options: [FROM, TO, CONTEXT],
    run(input, env) {
      const to = atOf(env, input.to);
      const from = input.from ? atOf(env, input.from) : env.store.change(to).parents[0] || null;
      // A file renamed between the two versions is compared with its old path, paired as
      // "diff" pairs it (work/follow.mjs).
      const fromPath = renameBetween(env.store, from, to, input.path) || undefined;
      return fileDiff(env.store, from, to, input.path, { context: input.context, fromPath });
    },
    text: (d) => {
      if (d.what === 'same') return `"${d.path}" is the same in both versions.`;
      const lines = [...d.text];
      if (d.hidden.length) lines.push('(A version of this file was hidden in this store: its placeholder is shown, never its content.)');
      return lines.join('\n');
    },
  },
  {
    name: 'blame',
    group: 'history',
    summary: 'Show, for each line of a file, the change that last changed it, with who and why. It follows the file across a rename.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('path', 'the path of the file in the project (with "/")')],
    options: [AT],
    run(input, env) {
      // Who made a line is shown through the one function that shows a person.
      const d = blame(env.store, atOf(env, input.at), input.path);
      return d.lines ? { ...d, lines: d.lines.map((l) => (l.person ? { ...l, person: showPerson(env.store, l.person) } : l)) } : d;
    },
    text: (d) => {
      if (d.binary) return `"${d.path}" is not text; it has no lines to show.`;
      const rows = d.lines.map((l) => `${l.change}  ${(l.person || '?').padEnd(12)} ${when(l.time).slice(0, 10)} ${String(l.line).padStart(5)}) ${l.text}`);
      const seen = new Map();
      for (const l of d.lines) if (!seen.has(l.change)) seen.set(l.change, l);
      const legend = [...seen.values()].map((l) => `  ${l.change}  ${l.person || '?'}  ${when(l.time)}  ${l.why || '(no reason)'}${l.path !== d.path ? `  (as "${l.path}")` : ''}${importedText(l.imported)}`);
      return [...rows, '', `${count(seen.size, 'change')} made these lines:`, ...legend, ...(d.hidden ? ['(The file was hidden in this store: its placeholder is shown.)'] : [])].join('\n');
    },
  },
  {
    name: 'change show',
    group: 'history',
    summary: 'Show one landed change in full: its reason, who made it, its signature facts, its files and their changed lines.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('change', 'a change id (or a line or a named version: its newest change)')],
    options: [CONTEXT],
    run(input, env) {
      const d = showChange(env.store, atOf(env, input.change), { context: input.context });
      const shown = (x) => (x && x.person ? { ...x, person: showPerson(env.store, x.person) } : x);
      const s = d.signed;
      return { ...d, signed: { ...shown(s), votes: s.votes.map(shown), signatures: s.signatures.map(shown), review: s.review ? { ...s.review, reviews: s.review.reviews.map(shown) } : s.review } };
    },
    text: (d) => {
      const s = d.signed;
      const lines = [`Change ${d.change}`, `  made by ${s.person || '?'} (key ${s.author}${s.revoked ? ', revoked since' : ''})  ${when(d.time)}${d.kind ? `  (${d.kind})` : ''}`];
      if (d.imported) lines.push(`  Git author: ${d.imported.author}, ${when(d.imported.time)} ${d.imported.zone} (${d.imported.note})`);
      lines.push(`  built on ${d.parents.length ? d.parents.join(', ') : '(nothing: the first change)'}${d.builtOn ? `; made on ${d.builtOn}` : ''}`);
      lines.push('', ...(d.reason || '(no reason)').split('\n').map((l) => `    ${l}`), '');
      for (const say of s.says) lines.push(`  ${say}`);
      if (s.proposal) lines.push(`  proposal ${s.proposal}`);
      for (const v of s.votes) lines.push(`    vote ${v.verdict} by ${v.person || v.voter}${v.counted ? ' (counted)' : ''}  ${when(v.time)}`);
      for (const g of s.signatures) lines.push(`    signed by ${g.person || g.key} (key ${g.key})`);
      if (s.review) lines.push(`  review: ${s.review.state} (${s.review.why})${s.review.reviews.map((r) => `; ${r.verdict} by ${r.person || r.reviewer}`).join('')}`);
      lines.push('', `${count(d.files.length, 'file')}:`);
      for (const f of d.files) lines.push(`  ${f.what.padEnd(8)} ${f.renamedFrom ? `${f.renamedFrom.path} -> ` : ''}${f.path}  (+${f.added} -${f.removed})`);
      for (const f of d.files) if (f.text && f.text.length) lines.push('', ...f.text);
      return lines.join('\n');
    },
  },
  {
    name: 'history summary',
    group: 'history',
    summary: 'Show how many changes each person made on a line, or between two versions, with the first and the last date.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [AT, opt('from', 'text', `count only the changes after this version: ${VERSION_WORDS}, of the history of --at`)],
    run(input, env) {
      const head = atOf(env, input.at);
      const from = input.from ? atOf(env, input.from) : null;
      const d = historySummary(env.store, head, { from });
      // A row of a person is shown through the one function that shows a person.
      return { ...d, rows: d.rows.map((r) => (r.kind === 'person' && showPerson(env.store, r.who) !== r.who ? { ...r, who: showPerson(env.store, r.who), note: 'name removed' } : r)), at: input.at || 'main', from: input.from || null };
    },
    text: (d) => {
      if (!d.rows.length) return 'No change is counted.';
      return [`${count(d.changes, 'change')} on ${d.at}${d.from ? ` after ${d.from}` : ''}:`, ...table(['WHO', 'CHANGES', 'FIRST', 'LAST', ''], d.rows.map((r) => [r.who, r.changes, when(r.first).slice(0, 10), when(r.last).slice(0, 10), r.note ? `(${r.note})` : ''])).map((l) => `  ${l}`)].join('\n');
    },
  },
  {
    name: 'revert',
    group: 'history',
    summary: 'Undo one chosen change by a new change: the files go back to what they were before it. Nothing is erased; it passes the one door.',
    who: WHO.key,
    store: 'write',
    key: true,
    // Outside a working folder it asks for --line; it never takes main by itself (kit.mjs).
    changesLine: true,
    args: [arg('change', 'the change to undo (a change id)')],
    options: [opt('line', 'text', `the line the undo lands on (${FOLLOWS})`, { follows: true }), REASON],
    run(input, env) {
      const line = input.line || 'main';
      notOthersShelf(env, line);
      return revertChange(env.store, atOf(env, input.change), { signer: env.signer, line, reason: input.reason, now: env.now });
    },
    exit: (d) => (d.answer && d.answer.state === 'conflict' ? 2 : 0),
    text: (d) => [`Offered the undo of ${d.change} on "${d.line}" (${count(d.entries, 'file')}).`, answerText(d.answer)].join('\n'),
  },
];

// ── The working folder ───────────────────────────────────────────────────────

const shelfNumber = (word) => {
  const n = Number(word);
  if (!/^[0-9]{1,9}$/.test(String(word)) || n < 1) fail('USAGE', 'a shelf is named by its number, as "orchard shelf list" prints it');
  return n;
};

const WORK_ROWS = [
  {
    name: 'bisect',
    group: 'work',
    summary: 'Find the change that broke something by halving the history: start --good A --bad B, then good, bad or skip for each version it checks out, then reset.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    folder: true,
    args: [arg('step', 'start, good, bad, skip, status or reset'), arg('change', 'with good, bad or skip: the version (default: the one the search checked out)', { need: false })],
    options: [opt('good', 'text', `with start: a version that works: ${VERSION_WORDS}`), opt('bad', 'text', `with start: a version that is broken: ${VERSION_WORDS} (default: main)`)],
    run(input, env) {
      const word = input.step;
      if (word === 'start') {
        if (!input.good) fail('USAGE', 'a search starts with a version that works: orchard bisect start --good A --bad B');
        return { step: word, ...bisectStart(env.store, env.folder, { good: atOf(env, input.good), bad: atOf(env, input.bad) }) };
      }
      if (word === 'good' || word === 'bad' || word === 'skip') return { step: word, ...bisectMark(env.store, env.folder, word, input.change ? atOf(env, input.change) : null) };
      if (word === 'status') return { step: word, ...bisectStatus(env.store, env.folder) };
      if (word === 'reset') return { step: word, ...bisectReset(env.store, env.folder) };
      fail('USAGE', `"${String(word).slice(0, 20)}" is not a step of bisect: start, good, bad, skip, status or reset`);
    },
    text: (d) => {
      if (d.step === 'reset') return [d.found ? `The first bad change was ${d.found} (${count(d.steps, 'step')}).` : d.among ? `The first bad change is one of: ${d.among.join(', ')}.` : 'The search was ended before it was over.', d.back ? `The folder is back at ${d.back}.` : 'The folder was left as it is.'].join('\n');
      if (d.step === 'status' && !d.running) return 'No search is under way in this folder.';
      if (d.found) return `The first bad change is ${d.found} (found in ${count(d.steps, 'step')}). See it: orchard change show ${d.found}\nEnd the search: orchard bisect reset`;
      if (d.among) return `Only versions that could not be told are left. The first bad change is one of:\n${d.among.map((c) => `  ${c}`).join('\n')}\nEnd the search: orchard bisect reset`;
      return [`Checked out ${d.current} (step ${d.steps}; ${count(d.left, 'version')} left, about ${count(d.more, 'more step')}).`, 'Try it, then say: orchard bisect good   or   orchard bisect bad   (or skip)'].join('\n');
    },
  },
  {
    name: 'shelf put',
    group: 'work',
    summary: 'Put half-done work aside: the changed files of this folder are saved to a private side line and the folder equals its last checkout again.',
    who: WHO.key,
    store: 'write',
    key: true,
    folder: true,
    args: [],
    options: [REASON],
    run(input, env) {
      return shelfPut(env.store, env.folder, { signer: env.signer, reason: input.reason, now: env.now });
    },
    text: (d) => [`Put ${count(d.files, 'file')} aside as shelf ${d.n} (${d.line}, change ${d.change}).`, `The folder equals its last checkout again (${d.checkout.written} written, ${d.checkout.removed} removed).`, ...(d.held.length ? [`Not taken, still in the folder: ${d.held.join(', ')}`] : []), ...(d.kept.length ? [`Still changed in the folder: ${d.kept.join(', ')}`] : []), `Bring it back: orchard shelf bring ${d.n}`].join('\n'),
  },
  {
    name: 'shelf list',
    group: 'work',
    summary: 'List the work you have put aside from this folder.',
    who: WHO.key,
    store: 'read',
    key: true,
    folder: true,
    args: [],
    options: [opt('all', 'flag', 'also the shelves of your other folders, and the ones you dropped')],
    run(input, env) {
      return { shelves: shelfList(env.store, env.folder, env.signer, { all: Boolean(input.all), removed: Boolean(input.all) }) };
    },
    text: (d) => (d.shelves.length ? table(['N', 'WHEN', 'FILES', 'FROM', 'LINE', ''], d.shelves.map((s) => [s.here ? s.n : '-', when(s.time), s.files, s.from || '-', s.line, s.removed ? '(dropped)' : ''])).join('\n') : 'Nothing is put aside from this folder.'),
  },
  {
    name: 'shelf bring',
    group: 'work',
    summary: 'Bring work you put aside back into this folder, byte for byte as it was. Nothing lands.',
    who: WHO.key,
    store: 'read',
    key: true,
    folder: true,
    args: [arg('number', 'the number of the shelf, as "orchard shelf list" prints it')],
    options: [],
    run(input, env) {
      return shelfBring(env.store, env.folder, env.signer, shelfNumber(input.number));
    },
    text: (d) => `Brought ${count(d.files, 'file')} back from ${d.line}; they are your changes to ${d.base || 'the first version'} now (${d.written} written, ${d.removed} removed). The shelf stays until you drop it.`,
  },
  {
    name: 'shelf drop',
    group: 'work',
    summary: 'Drop work you put aside and no longer want. No history is erased: the shelf\'s change and its moves stay.',
    who: WHO.key,
    store: 'write',
    key: true,
    folder: true,
    args: [arg('number', 'the number of the shelf, as "orchard shelf list" prints it')],
    options: [REASON],
    run(input, env) {
      const n = shelfNumber(input.number);
      const { line, ref } = shelfOf(env.store, env.folder, env.signer, n);
      if (!ref.target) fail('STALE', `the shelf ${n} was dropped already`);
      const why = textId(env, input.reason || `Drop the shelf ${n}`, 'the reason', { min: 3 });
      const out = env.act('line-remove', { name: line, why });
      shelfForget(env.store, env.folder, n);
      return { n, line, ...out };
    },
    text: (d) => `Dropped the shelf ${d.n} (${d.line}). Its change stays in the history; "orchard line restore ${d.line}" brings it back.`,
  },
  {
    name: 'tidy plan',
    group: 'work',
    summary: 'List the files in your folder that the project does not know. Nothing is removed.',
    who: WHO.holder,
    store: 'read',
    key: false,
    folder: true,
    args: [],
    options: [],
    run(input, env) {
      return tidyPlan(env.store, env.folder);
    },
    text: (d) => (d.files.length ? [`${count(d.files.length, 'file')} in ${d.folder} that the project does not know (nothing was removed):`, ...d.files.map((f) => `  ${f.path}${f.kind === 'link' ? '  (a link)' : ''}`), 'Remove them: orchard tidy --yes'].join('\n') : `The project knows every file in ${d.folder} (files that an ignore rule protects are not counted).`),
  },
  {
    name: 'tidy',
    group: 'work',
    summary: 'Remove from your folder the files the project does not know, only with --yes; without it, only list them. Never a file an ignore rule protects.',
    who: WHO.holder,
    store: 'read',
    key: false,
    folder: true,
    args: [],
    options: [YES],
    run(input, env) {
      if (!input.yes) return { asked: false, ...tidyPlan(env.store, env.folder) };
      return { asked: true, ...tidyFolder(env.store, env.folder) };
    },
    text: (d) => {
      if (!d.asked) return d.files.length ? [`${count(d.files.length, 'file')} would be removed (nothing was removed; say --yes to remove them):`, ...d.files.map((f) => `  ${f.path}`)].join('\n') : 'There is nothing to remove.';
      return [`Removed ${count(d.removed.length, 'file')}${d.removed.length ? ':' : '.'}`, ...d.removed.map((p) => `  ${p}`), ...d.notRemoved.map((n) => `Not removed: ${n.path} (${n.why}).`)].join('\n');
    },
  },
  {
    name: 'skipped show',
    group: 'work',
    summary: 'Say which rule made the reading skip a file: the ignore file, the line and the pattern, or "not ignored".',
    who: WHO.holder,
    store: 'none',
    key: false,
    folder: true,
    // The path is understood from where you stand in the working folder (kit.mjs).
    folderPaths: ['path'],
    args: [arg('path', 'the path of the file in the working folder')],
    options: [opt('no-gitignore', 'flag', 'do not follow .gitignore files (.orchardignore still counts)')],
    run(input, env) {
      const root = env.folder;
      let rel = String(input.path);
      if (path.isAbsolute(rel)) rel = path.relative(root, rel);
      rel = rel.split(path.sep).join('/');
      if (rel.startsWith('../') || rel === '..') fail('BAD_PATH', `${input.path} is not inside the working folder ${root}`);
      const out = whyIgnored(root, rel, { gitignore: !input['no-gitignore'] });
      if (!out.ignored && LEFT_OVER.test(out.path)) return { ...out, ignored: true, leftOver: true, pattern: '*.orchard-<number>.tmp' };
      return out;
    },
    text: (d) => {
      if (d.tool) return `${d.path}: never read (${d.pattern} is a folder of the tools).`;
      if (d.leftOver) return `${d.path}: skipped (a file left by a checkout that was cut short; the next checkout takes it away).`;
      if (d.ignored) return `${d.file}:${d.line}:${d.pattern}\t${d.path}${d.folder ? `   (the folder ${d.folder} is ignored)` : ''}`;
      return d.takenBack ? `${d.path}: not ignored (taken back in by ${d.takenBack.file}:${d.takenBack.line}:${d.takenBack.pattern}).` : `${d.path}: not ignored.`;
    },
  },
];

// ── Lines and named versions ─────────────────────────────────────────────────

const LINE_ROWS = [
  {
    name: 'line list',
    group: 'lines',
    summary: 'List the lines of work of the store (Git calls them branches), with the change each points to.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [opt('all', 'flag', 'also the lines that were removed')],
    run(input, env) {
      const register = registerOf(env.store);
      const rules = rulesOf(env.store);
      const mine = me(env);
      const lines = listRefs(env.store)
        .filter((r) => {
          const owner = shelfOwner(r.name);
          return owner === null || owner === mine;
        })
        .filter((r) => input.all || r.target)
        .map((r) => ({ name: r.name, change: r.target, removed: !r.target, moves: r.moves, guarded: isGuarded(rules, r.name), maker: makerOf(env.store, register, r.name) }));
      return { lines };
    },
    text: (d) => (d.lines.length ? table(['LINE', 'CHANGE', 'MOVES', 'MADE BY', ''], d.lines.map((l) => [l.name, l.change || '-', l.moves, l.maker || '-', [l.guarded ? 'guarded' : '', l.removed ? 'removed' : ''].filter(Boolean).join(', ')])).join('\n') : 'The store has no line yet.'),
  },
  {
    name: 'line make',
    group: 'lines',
    summary: 'Start a new line of work at a version, so you can work without touching the main line.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('name', 'the name of the new line, such as side/ann/fix-login')],
    options: [opt('from', 'text', `the version it starts at: ${VERSION_WORDS} (${FOLLOWS})`, { follows: true }), NEEDED_REASON],
    run(input, env) {
      const from = atOf(env, input.from);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('line-make', { name: input.name, from: idToBytes(from, 'change'), why });
    },
    text: (d) => `Made the line "${d.name}" at ${d.change} (record ${d.id}). Work on it: orchard checkout --at ${d.name}`,
  },
  {
    name: 'line remove',
    group: 'lines',
    summary: 'Remove a line of work you no longer need. Its history is never erased; "line restore" brings it back.',
    who: 'the person who made the line, or the owner (a guarded line: only the owner)',
    store: 'write',
    key: true,
    args: [arg('name', 'the name of the line')],
    options: [NEEDED_REASON],
    run(input, env) {
      notOthersShelf(env, input.name);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('line-remove', { name: input.name, why });
    },
    text: (d) => `Removed the line "${d.name}"; it pointed to ${d.was}. Its changes and moves stay. Bring it back: orchard line restore ${d.name}`,
  },
  {
    name: 'line restore',
    group: 'lines',
    summary: 'Bring a removed line of work back, at the change it pointed to, with its history.',
    who: 'the person who made the line, or the owner (a guarded line: only the owner)',
    store: 'write',
    key: true,
    args: [arg('name', 'the name of the removed line')],
    options: [NEEDED_REASON],
    run(input, env) {
      notOthersShelf(env, input.name);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('line-restore', { name: input.name, why });
    },
    text: (d) => `The line "${d.name}" is back at ${d.change}.`,
  },
  {
    name: 'line moves',
    group: 'lines',
    summary: 'Show where a line of work pointed in the past, with who moved it, when and why.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('name', 'the name of the line')],
    options: [],
    run(input, env) {
      notOthersShelf(env, input.name);
      const register = registerOf(env.store);
      const moves = lineMoves(env.store, register, input.name).map((m) => ({ ...m, reason: textOf(env.store, m.why) }));
      if (!moves.length) fail('UNKNOWN', `there is no line named "${String(input.name).slice(0, 80)}", and there never was`);
      const ref = readRef(env.store, input.name);
      return { name: input.name, now: ref ? ref.target : null, moves, records: lineRecords(env.store, input.name).length };
    },
    text: (d) => [
      `The line "${d.name}" ${d.now ? `points to ${d.now}` : 'is removed'}; ${count(d.moves.length, 'move')}, oldest first:`,
      ...d.moves.map((m) => `  ${String(m.seq).padStart(6)}  ${m.kind.padEnd(7)} ${m.to || '(nothing)'}  ${m.person || m.who || '?'}  ${when(m.time)}${m.reason ? `  ${m.reason}` : m.kind === 'land' || m.kind === 'import' ? '  (a landing: its reason is the change\'s)' : '  (no reason is kept for this move)'}`),
    ].join('\n'),
  },
  {
    name: 'named add',
    group: 'lines',
    summary: 'Give a landed change a name, such as v1.2, so a release can be found again. Git sees it as a tag. Once set, only the owner moves or removes it.',
    who: 'the owner; in a code store also a person who holds the right code',
    store: 'write',
    key: true,
    args: [arg('name', 'the name, such as v1.2 (Git\'s rules for a tag name)'), arg('change', 'the change it points to: a change id, a line or a named version (default: main)', { need: false })],
    options: [NEEDED_REASON],
    run(input, env) {
      const change = atOf(env, input.change);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('named-add', { name: input.name, change: idToBytes(change, 'change'), why });
    },
    text: (d) => `"${d.name}" names ${d.change} now.`,
  },
  {
    name: 'named list',
    group: 'lines',
    summary: 'List the named versions of the store and the change each points to.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [opt('name', 'text', 'show the whole history of this one name: added, moved, removed')],
    run(input, env) {
      if (input.name) {
        const register = registerOf(env.store);
        const events = namedHistory(env.store, input.name).map((e) => ({ ...e, person: showPerson(env.store, personOf(register, e.who)), reason: textOf(env.store, e.why) }));
        if (!events.length) fail('UNKNOWN', `there is no named version "${String(input.name).slice(0, 80)}", and there never was`);
        return { name: input.name, now: namedOf(env.store, input.name), events };
      }
      // A tag brought in from a Git history shows who made it there, as written.
      return { named: namedVersions(env.store).map((n) => (n.imported ? { ...n, imported: { tagger: textOf(env.store, n.imported.tagger), note: GIT_TAG_NOTE } } : n)) };
    },
    text: (d) => {
      if (d.events) return [`"${d.name}" ${d.now ? `names ${d.now.change}` : 'is removed'}:`, ...d.events.map((e) => `  ${e.kind.padEnd(12)} ${e.change || '-'}  ${e.person}  ${when(e.time)}  ${e.reason || ''}`.trimEnd())].join('\n');
      return d.named.length ? table(['NAME', 'CHANGE', 'BY', 'WHEN', ''], d.named.map((n) => [n.name, n.change, n.by || n.key, when(n.time), n.imported ? `(a Git tag${n.imported.tagger ? ` made by ${taggerName(n.imported.tagger)}` : ''}; ${n.imported.note})` : ''])).join('\n') : 'The store has no named version yet.';
    },
  },
  {
    name: 'named move',
    group: 'lines',
    summary: 'Point a named version at another change. Only the owner can; a name never moves by itself.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('name', 'the name, such as v1.2'), arg('change', 'the change it points to from now on: a change id, a line or a named version')],
    options: [NEEDED_REASON],
    run(input, env) {
      const change = atOf(env, input.change);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('named-move', { name: input.name, change: idToBytes(change, 'change'), why });
    },
    text: (d) => `"${d.name}" names ${d.change} now (it named ${d.was}).`,
  },
  {
    name: 'named remove',
    group: 'lines',
    summary: 'Remove a named version. Only the owner can; the change it pointed to stays.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('name', 'the name, such as v1.2')],
    options: [NEEDED_REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('named-remove', { name: input.name, why });
    },
    text: (d) => `Removed the name "${d.name}"; the change ${d.was} stays.`,
  },
  {
    name: 'pick',
    group: 'lines',
    summary: 'Take one change from one line of work onto another line, through the one door. On a guarded line it waits for its approval like any other.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [arg('change', 'the change to take (a change id)')],
    options: [opt('line', 'text', 'the line the change is taken onto', { need: true }), REASON],
    run(input, env) {
      notOthersShelf(env, input.line);
      return pickChange(env.store, atOf(env, input.change), { signer: env.signer, line: input.line, reason: input.reason, now: env.now });
    },
    exit: (d) => (d.state === 'conflict' || (d.answer && d.answer.state === 'conflict') ? 2 : 0),
    text: (d) => {
      if (d.state === 'conflict') return [`The change ${d.change} does not go onto "${d.line}" by itself; nothing was offered:`, ...d.conflicts.map((c) => `  ${c.path || '(the whole change)'}: ${c.kind}${c.why ? ` (${c.why})` : ''}`), `Make it by hand on that line: orchard checkout --at ${d.line}, change the files, orchard read --line ${d.line}`].join('\n');
      return [`Offered ${d.change} on "${d.line}" (${count(d.entries, 'file')}${d.merged.length ? `; merged by lines: ${d.merged.join(', ')}` : ''}).`, answerText(d.answer)].join('\n');
    },
  },
  {
    name: 'about',
    group: 'lines',
    summary: 'Print the version of the Orchard program, the version of Node and the stored formats it writes, so a problem report says which program ran.',
    who: WHO.anyone,
    store: 'none',
    key: false,
    args: [],
    options: [],
    run() {
      const v = programVersion();
      // The source may read only a few members of "process" (the layering rules), so the
      // version of Node is read from the user agent Node gives (its major version).
      const node = typeof navigator !== 'undefined' && navigator && typeof navigator.userAgent === 'string' ? navigator.userAgent : null;
      return { program: v.name, version: v.version, node, platform: process.platform, formats: { ...FORMATS } };
    },
    text: (d) => [`${d.program || 'scion-orchard'} ${d.version || '(version unknown)'}`, `Runs on ${d.node || 'Node.js (version not known)'}, ${d.platform}.`, 'Stored formats it writes:', ...Object.entries(d.formats).map(([k, n]) => `  ${k} ${n}`)].join('\n'),
  },
];

// The versions of a file across renames are given by "file versions" with
// its own function; versionsFollowing is exported for it (work/follow.mjs).
export const FOLLOWING = versionsFollowing;

export const ROWS = [...HISTORY_ROWS, ...WORK_ROWS, ...LINE_ROWS];
