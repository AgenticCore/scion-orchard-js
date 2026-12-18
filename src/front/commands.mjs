// THE ONE COMMAND TABLE. Every command of the program is one row here, and nothing else
// says what the commands are: the command line (cli.mjs) parses and checks its input
// against this table, and the help and docs\COMMANDS.md (help.mjs) are worked out from it.
// A test compares docs\COMMANDS.md with what help.mjs makes, so the docs cannot drift.
//
// A row:
//   name     one or two words ("verify", "key add")
//   group    one of GROUPS
//   summary  one line, simple English
//   who      who may run it (the door still decides each case; this says it to the reader)
//   store    'none' (needs no store), 'new' (makes one), 'read' (opens it read-only),
//            'write' (opens it for writing), 'own' (needs --store, and opens it itself)
//   streams  true: the command speaks over standard input and output itself (the AI tool
//            server); the command line then writes nothing to standard output
//   key      true: the command signs with your key (or needs to know who you are)
//   folder   true: the command works on the working folder
//   args     [{ name, about, need, many }]          the words after the command, in order
//   options  [{ name, kind, about, need, choices }] kind: text, number, time, flag, list,
//            choice, path (a file or folder on this computer)
//   run(input, env)  does the work and returns data; it never prints by itself.
//            input: the arguments and options by name. env (made by cli.mjs): { store,
//            storeDir, folder, keysDir, keyName, signer, signerOf(name), vaultKeyOf(name),
//            plainFile(file) (refuses a file of plain bytes inside a store or a working
//            folder, as for a private key), now, clock(), out(line), cwd, signal,
//            systemRoot, input, output }
//            (input and output: the standard streams, handed in by bin\orchard.mjs, for a
//            row with streams: true)
//   text(data)  optional: the result as lines for a person (else a plain form is used)
//   exit(data)  optional: the exit value of a result that is not a refusal (default 0)
//
// To add a command: write its row (here or in a file of its own), add it to the list given
// to defineTable at the end of this file, and run "node scripts/docs.mjs" to write
// docs\COMMANDS.md again. A new group is added to GROUPS.

import { createPrivateKey } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CODES, OrchardError, fail } from '../base/errors.mjs';
import { idOf, idToBytes, isId } from '../base/hash.mjs';
import { openOutbound } from '../boundary/outbound.mjs';
import { fileFromServer } from '../server/clone.mjs';
import { answer } from '../server/table.mjs';
import { anchorRequest, checkTheLogs } from '../door/audit.mjs';
import { CI_STATES, ciResults } from '../door/ci.mjs';
import { cleanupHistory } from '../door/cleanup.mjs';
import { hidePlan, readHidden, sweepPlan } from '../door/gray.mjs';
import { viewOf } from '../door/local-view.mjs';
import { anchor, approvePublishing, askPurge, auditRead, dropSecret, hide, keyEvent, propose, purge, recordCiEvent, redo, release, releaseForPublishing, review, revise, setRules, sweep, tick, undo, vote, withdraw, withdrawPublishing } from '../door/via.mjs';
import { listSecrets, readSealedSecret, scanOptions, stageReason, vouch } from '../door/intake.mjs';
import { makeKeyEvent, makeRequest, makeRules } from '../door/request.mjs';
import { ARCHIVE_FORMATS } from '../doors/ci/archive.mjs';
import { changedFiles, exportArchive, exportReleased, fetchByHash } from '../doors/ci/serve.mjs';
import { compareWithGit } from '../doors/git/compare.mjs';
import { importGit } from '../doors/git/import.mjs';
import { insideReader } from '../doors/git/inside.mjs';
import { bundle } from '../doors/git/serve.mjs';
import { gitTagsOf } from '../doors/git/tags.mjs';
import { GitView, changeOfCommit } from '../doors/git/view.mjs';
import { adminRows, adminSummary, decodeAdmin } from '../truth/admin-rows.mjs';
import { appendAnchorCopy, readAnchorCopy } from '../truth/anchors.mjs';
import { lateNow } from '../truth/cycles.mjs';
import { show } from '../truth/gate.mjs';
import { grayQueue, PRIORITIES } from '../truth/gray.mjs';
import { generateKey, keyFileOf, saveKeyFile, signerOf } from '../truth/keys.mjs';
import { outboundRows } from '../truth/outbound-rows.mjs';
import { stillHolding } from '../truth/parts.mjs';
import { showKeyName, showPerson } from '../truth/persons.mjs';
import { decodeEvent, encodePacket, openProposals, proposalOf, tally } from '../truth/proposals.mjs';
import { publicReleases, publicStateOf, publicVersionState } from '../truth/publish.mjs';
import { listRefs, readRef } from '../truth/refs.mjs';
import { shelfOwner } from '../truth/lines.mjs';
import { registerOf } from '../truth/registry.mjs';
import { CODE_RIGHT, landingMode, openReviews, overdueOf } from '../truth/reviews.mjs';
import { CLASS_RULE, RULES, defaults, isGuarded, rulesOf } from '../truth/rulebook.mjs';
import { generateVaultKey, vaultPublicOf } from '../truth/seal.mjs';
import { inspectSecrets, isText } from '../truth/secrets.mjs';
import { CLASSES, initStore } from '../truth/store.mjs';
import { backupStore, checkBackup, restoreBackup } from '../upkeep/backup.mjs';
import { planCleanUp, runCleanUp } from '../upkeep/cleanup.mjs';
import { coldPlan } from '../upkeep/cold.mjs';
import { healthReport } from '../upkeep/health.mjs';
import { checkStore } from '../upkeep/verify.mjs';
import { checkout } from '../work/checkout.mjs';
import { folderLook } from '../work/folders.mjs';
import { RENAME_LIMIT, RENAME_SCORE, filesBetween, versionsFollowing } from '../work/follow.mjs';
import { resolveAny } from '../truth/named.mjs';
import { inScope, isSame, loadState, stateFileOf } from '../work/folder-state.mjs';
import { changedBetween, colours, fileAt, history, historyCounts, versionsOf } from '../work/history.mjs';
import { linkText, readFolder, walk } from '../work/read.mjs';
import { alertsFor, markSeen, seenFileOf } from './alerts.mjs';
import { EXTRA_GROUPS, EXTRA_ROWS } from './commands/index.mjs';
import { NO_SPARE_WARNING, startHandover, startHandoverText } from './commands/handover.mjs';
import { FOLLOWS, changeShown, followsFolder, readableFor, removedLineOf, removedLineSays, startsFileLines, startsOf } from './commands/kit.mjs';
import { columns, count, firstLine, when } from './format.mjs';
import { startGitGateway } from './git-gateway.mjs';
import { lockKeyFile } from './key-acl.mjs';
import { ORCHARD_CONNECTOR } from './session.mjs';
import { startToolServer } from './tool-server.mjs';
import { toolList } from './tools.mjs';

// The groups, in the order the help and the docs show them.
export const GROUPS = Object.freeze([
  { name: 'start', title: 'Start' },
  { name: 'keys', title: 'Keys' },
  { name: 'rules', title: 'The rule book' },
  { name: 'work', title: 'The working folder' },
  { name: 'history', title: 'History' },
  { name: 'review', title: 'Changes, votes and reviews' },
  { name: 'hidden', title: 'Hidden content and secrets (admins)' },
  { name: 'release', title: 'Releases' },
  { name: 'audit', title: 'The auditor and the logs' },
  { name: 'alerts', title: 'Alerts' },
  { name: 'git', title: 'The Git door' },
  { name: 'ci', title: 'The CI door' },
  { name: 'upkeep', title: 'Upkeep' },
  { name: 'tools', title: 'The AI tool server' },
  // The groups, each named by the file of its area (commands/index.mjs).
  ...EXTRA_GROUPS,
]);

// The options every command takes, and the environment variables that stand in for them.
export const GLOBAL_OPTIONS = Object.freeze([
  { name: 'store', kind: 'path', env: 'ORCHARD_STORE', about: 'the folder of the store' },
  { name: 'with', kind: 'list', about: 'the folder of a further store of the same company, opened beside the store of --store (which is the home store: it holds the list of stores); give it once for each store' },
  { name: 'folder', kind: 'path', env: 'ORCHARD_FOLDER', about: 'the working folder (default: the current folder)' },
  { name: 'keys', kind: 'path', env: 'ORCHARD_KEYS', about: 'the folder of your key files (default: .orchard-keys in your home folder)' },
  { name: 'key', kind: 'text', env: 'ORCHARD_KEY', about: 'the name of your key file in the key folder (default: the only one there)' },
  { name: 'json', kind: 'flag', about: 'print the result as JSON, for a program' },
  { name: 'help', kind: 'flag', about: 'show the help of the command' },
  { name: 'debug', kind: 'flag', env: 'ORCHARD_DEBUG', about: 'show where in the program a fault happened' },
]);

// Environment variables that are not options.
export const MORE_ENV = Object.freeze([
  { name: 'ORCHARD_KEY_PASSPHRASE', about: 'the passphrase of your key files, when they have one (never given on the command line, where others could see it)' },
]);

// Who may run a command, in the words the help uses.
const WHO = {
  anyone: 'anyone',
  holder: 'you, on your own computer',
  key: 'any registered key',
  person: 'a person, with their own key',
  owner: 'the owner',
  keys: 'the owner, or two different admins together (--also); the roles admin and auditor need two different admins',
  admin: 'an admin',
  admins: 'two different admins',
  auditor: 'the auditor (or the owner, while the owner holds no admin key)',
  alerts: 'the owner, the auditor or an admin',
  door: 'a key that holds the right door-git',
  ci: 'a key that holds the right door-ci',
  machine: 'a CI machine: a key of the kind machine that holds the right door-ci',
};

// ── Small helpers ────────────────────────────────────────────────────────────

const opt = (name, kind, about, more = {}) => ({ name, kind, about, need: false, ...more });
const arg = (name, about, more = {}) => ({ name, about, need: true, many: false, ...more });

// Options that mean the same in every command that has them (one name, one kind).
// (follows: when not given, the line the working folder follows, else main: kit.mjs followsFolder.)
// A version is named the same way in every command (truth/named.mjs resolveAny, the one lookup).
const VERSION_WORDS = 'a line name, a named version or a change id';
const AT = opt('at', 'text', `${VERSION_WORDS} (${FOLLOWS})`, { follows: true });
const LINE = opt('line', 'text', `the line (${FOLLOWS})`, { follows: true });
const ALSO = opt('also', 'list', 'a further key file of your key folder that signs as well (for an act that needs two admins); give it once for each key');
const PRIORITY = opt('priority', 'choice', 'what to purge first: secret, personal, legal or other (default: other)', { choices: [...PRIORITIES] });
const OUT = opt('out', 'path', 'write the bytes into this new file instead of showing them');
// The --out of hidden read and secret read: needed, and never inside a store or working folder.
const PLAIN_OUT = { ...OUT, about: 'the new file the plain bytes are written into: hidden content or a secret value is never shown on the screen; name a file with --out, outside every store folder and working folder', need: true };
const COPY = opt('copy', 'path', 'the file of the copy of the anchors that the auditor keeps outside the store');
const AFTER = opt('after', 'number', 'start after this row number (default: 0)');
const LIMIT = opt('limit', 'number', 'show at most this many rows');
// "--all" of "history" and "git map": also the changes that came in through merged lines.
const ALL_CHANGES = opt('all', 'flag', 'show every change of the history, also those that came in through merged lines (as "git log" shows them), newest first by their time; without it only the main path is shown');
// The line under a list of the main path, when merged lines brought in changes it leaves out.
const mergedNote = (left) => (left > 0 ? [`${count(left, 'more change')} came in through merged lines. Show them with --all.`] : []);
// How much of a list of changes was shown ("history", "git map"), from historyCounts:
// { shown, total, more }. total: the changes of the main path (without --all) or of the whole
// history (with --all); more: true when the limit cut the list. Without --all, the shown
// ones, the rest of the main path and the changes of merged lines (mergedNote) add up to
// the whole history.
const shownOf = (shown, counts, all) => {
  const total = all ? counts.all : counts.main;
  return { shown, total, more: shown < total };
};
// The line under a list that the limit cut: "Shown: 20 of 41 changes of the main path. Show
// more with --limit 41." most: the highest limit the command takes, or null for none.
const cutNote = (d, most = null) => {
  if (!d.more) return [];
  const of = `${d.counts && d.counts.complete === false ? 'at least ' : ''}${d.total}`;
  const head = `Shown: ${d.shown} of ${of} ${d.total === 1 ? 'change' : 'changes'}${d.all ? '' : ' of the main path'}.`;
  if (most && d.shown >= most) return [`${head} One answer shows at most ${most}.`];
  return [`${head} Show more with --limit ${most ? Math.min(d.total, most) : d.total}${most ? ` (at most ${most})` : ''}.`];
};

const priorityOf = (word) => (word === undefined ? 3 : PRIORITIES.indexOf(word));

// The anchors of an outside copy that a check was asked to use. The reader takes a missing
// file as "no anchors yet" (right for "audit anchor", which makes it); for a check, a copy
// that is named but not there is a mistyped path, and a quiet "all is well" would be false.
function copyToCheck(file) {
  if (!file) return [];
  if (!fs.existsSync(file)) fail('UNKNOWN', `There is no copy of the anchors at ${file}; give the file that "orchard audit anchor --copy" wrote`);
  return readAnchorCopy(file);
}

function needId(text, domain, what) {
  if (!isId(text, domain)) fail('BAD_ID', `"${String(text).slice(0, 80)}" is not ${what}; copy it again from the command that printed it`);
  return text;
}

function hexKey(text, what) {
  if (typeof text !== 'string' || !/^[0-9a-f]{64}$/i.test(text)) fail('USAGE', `${what} is 64 hex letters, as "orchard key make" prints it`);
  return Buffer.from(text, 'hex');
}

// The person a key id stands for, in words: "ann (y_…)".
// The person behind a key, as a command prints them: the person word; for a forgotten
// person the key id and "name removed" (the one function that shows a person).
function personOf(store, register, keyId) {
  if (!keyId) return '-';
  const k = register.get(keyId);
  return k ? showPerson(store, `${k.person}`) : keyId;
}

// The asker of what only an admin sees (the hidden queue, the list of masked secrets): a live
// key of a person who is an admin. The same check as the one of "hidden read" (door/gray.mjs,
// readHidden): a read of the admins, with the key of the one who asks, and no request kind of
// its own.
function needAdmin(store, keyId, what) {
  const k = registerOf(store).live(keyId);
  if (k.kind !== 'person' || !k.roles.includes('admin')) fail('NOT_ALLOWED', `the key "${k.name}" is not the key of an admin; only an admin sees ${what}`);
  return k;
}

// The head of a line, or null.
const headOf = (store, line) => {
  const r = readRef(store, line);
  return r ? r.target : null;
};

// A typed reason staged as content (every change names its reason as a content).
function reasonOf(store, text, env, who) {
  const r = stageReason(store, text, { now: env.now, who });
  if (r.held) fail('NO_REASON', `the reason was not taken (${r.held}); give another reason`);
  return r.id;
}

// The content id a word names: a content id, or a path on a line (--at).
function contentOf(store, word, at = 'main') {
  if (isId(word, 'content')) return word;
  const f = fileAt(store, at, word);
  if (!f) fail('UNKNOWN', `"${String(word).slice(0, 100)}" is neither a content id nor a file on "${at}"`);
  return f.hash;
}

// Where a file the user names is written: a new file, never one that is there.
function writeNew(file, bytes) {
  // The folder first, on its own: a folder that cannot be made is not "the file exists".
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch (err) {
    fail('BAD_PATH', `the folder of ${file} cannot be made (${err.code || err.message}); give a file in a folder`);
  }
  try {
    fs.writeFileSync(file, bytes, { flag: 'wx' });
  } catch (err) {
    if (err.code === 'EEXIST') fail('EXISTS', `the file ${file} exists already; it is never overwritten. Give another name`);
    fail('BAD_PATH', `the file ${file} cannot be written (${err.code || err.message})`);
  }
  return file;
}

// The answer of an outside door, written into a new file through the outbound check.
// answer(session) asks the door for its answer; the bytes the session sends go into a file
// of their own name first, and become the file only when everything passed the outbound
// check: a refusal leaves no half-written file behind, and a file that is there is never
// overwritten. Returns { file, ...what answer returned }.
const existsWords = (file) => `the file ${file} exists already; it is never overwritten. Give another name`;
function sendToNewFile(env, door, fileWord, answer) {
  const file = path.resolve(env.cwd, fileWord);
  // (Asked first, so that the refusal comes before any work. The last step asks again.)
  if (fs.existsSync(file)) fail('EXISTS', existsWords(file));
  const tmp = `${file}.${process.pid}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx');
  } catch (err) {
    fail('BAD_PATH', `the file ${file} cannot be written (${err.code || err.message}); give a file in a folder that is there`);
  }
  let closed = false;
  try {
    const session = openOutbound(env.store, makeRequest(env.signer, 'send', env.store.id, { door, at: env.now }), {
      now: env.now,
      transport: (bytes) => {
        for (let off = 0; off < bytes.length; ) off += fs.writeSync(fd, bytes, off, bytes.length - off);
      },
    });
    const out = answer(session);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    closed = true;
    placeNewFile(tmp, file);
    return { file, ...out };
  } finally {
    // The file of its own name goes, whatever happened: after a refusal, after a last step
    // that failed, and after the file was put in its place.
    if (!closed) fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
  }
}

// The last step of sendToNewFile: the written file gets its name, and a file that is there
// by that name (also one that appeared since the first look) is never replaced. A hard link
// fails when the name is taken, on every platform; where the file system has no hard links,
// a copy that fails when the name is taken. (tmp stays; the caller removes it.)
// link: fs.linkSync (another one only in a test, to stand for a file system without links).
export function placeNewFile(tmp, file, link = fs.linkSync) {
  const refuse = (err) => {
    if (err.code === 'EEXIST') fail('EXISTS', existsWords(file));
    fail('BAD_PATH', `the file ${file} cannot be written (${err.code || err.message})`);
  };
  try {
    link(tmp, file);
    return;
  } catch (err) {
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EMLINK'].includes(err.code)) refuse(err);
  }
  try {
    fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    refuse(err);
  }
}

// The answer of an outside door that is shown, not written into a file: the bytes the
// session sends are collected, and what is shown is made from exactly those bytes.
function sendToScreen(env, door, answer) {
  const parts = [];
  const session = openOutbound(env.store, makeRequest(env.signer, 'send', env.store.id, { door, at: env.now }), {
    now: env.now,
    transport: (bytes) => {
      parts.push(Buffer.from(bytes));
    },
  });
  const out = answer(session);
  return { out, bytes: Buffer.concat(parts) };
}

// THE OUTSIDE DOOR OF THE SERVER. On a clone, and through a link (orchard server
// link: the way of a CI machine, whose key is handed no clone), the signed "send" request
// goes to the outside door of the server (the call 'door', server/table.mjs), and what
// comes back is written as it came: byte for byte what the outbound log of the server says
// left. Nothing of it is kept in the clone. A refusal of the outbound check comes back as
// its code and the door's own words.
const throughServer = (env) => Boolean(env.remote && env.store && env.store.replica);
function doorOfServer(env, door, what) {
  const send = makeRequest(env.needSigner(), 'send', env.store.id, { door, at: env.now });
  const asked = Object.fromEntries(Object.entries(what).filter(([, v]) => v !== undefined));
  const got = answer(env.store, 'door', { door, send: { body: send.body, sigs: send.sigs }, what: asked }, env.now);
  const bytes = Buffer.from(got.bytes || []);
  if (got.refused) {
    const says = bytes.toString('utf8').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 600);
    fail(Object.hasOwn(CODES, got.refused) ? got.refused : 'NOT_ALLOWED', `the ${door === 'ci' ? 'CI' : 'Git'} door of the server ${env.remote.url} refused this: ${says || got.refused}`);
  }
  return bytes;
}
// The answer of the server's door, written into a new file (never over one that is there).
function serverToNewFile(env, door, fileWord, what) {
  const file = path.resolve(env.cwd, fileWord);
  if (fs.existsSync(file)) fail('EXISTS', existsWords(file));
  const bytes = doorOfServer(env, door, what);
  return { file: writeNew(file, bytes), bytes: bytes.length, server: env.remote.url };
}
const fromServer = (d, what) => `Wrote ${d.file} (${d.bytes} bytes): ${what}, as the outside door of the server ${d.server} sent it through its outbound check. The bytes are the ones its outbound log names.`;

// What a door's answer to an offered change means, in words.
// One person alone in a store (a.alone: their person word) meets a guarded line on the first
// day: these lines say what happens and the one thing to do. The rule itself stays: a change
// reaches a guarded line after another person said yes, or, in a store that lets trusted
// persons land at once, for a trusted person with a review by a second person afterwards.
const aloneHeld = (a) => [
  'You are the only person in this store, so nobody can vote on it. Do one of these:',
  '  work on a side line, where your changes land at once (such as: orchard read --line work --reason "…");',
  `  or, if this store is yours alone, let your own changes land on the guarded lines: orchard rules set trusted=${a.alone} (each such change is listed for a review by a second person later; it does not lift the rule of a store where two persons hold the code right).`,
  `To take this proposal back: orchard proposal withdraw ${a.proposal}`,
];

function answerLines(a) {
  const lines = [];
  if (!a) return lines;
  let says = a.says;
  if (a.state === 'landed') {
    lines.push(a.already ? `Everything of this change is on the line already: nothing new landed.` : `Landed as change ${a.change}.`);
    if (a.replay) lines.push('(The same change was sent before; it landed then.)');
    if (a.startsAt) lines.push(`The line${a.ref ? ` "${a.ref}"` : ''} starts with this change, on top of ${a.startsAt} and the whole history behind it.`);
    if (a.merged && a.merged.length) lines.push(`Put together with newer work of the line: ${a.merged.join(', ')}.`);
    if (a.review && a.alone) {
      lines.push('It is on the list for a review by a second person. You are the only person in this store, so it stays on that list until a second person is registered, who then reviews it; nothing waits for it meanwhile.');
      says = null; // the long words of the weaker mode name steps one person cannot take
    } else if (a.review) lines.push(`Another person must review it by ${when(a.review.due)} (${a.review.why}).`);
  } else if (a.state === 'held') {
    if (a.again) lines.push(`This is the same change as proposal ${a.proposal}, offered before; it still waits as it did then.`);
    const where = a.ref ? ` on the${a.guarded ? ' guarded' : ''} line "${a.ref}"` : '';
    const needs = Number.isSafeInteger(a.needed) ? `It needs ${count(a.needed, 'yes vote')} of other persons${a.right ? ` who hold the right "${a.right}"` : ''}` : 'It waits for the votes of other persons';
    lines.push(`Held for votes as proposal ${a.proposal}${where}. ${needs}${a.deadline ? `, by ${when(a.deadline)}` : ''}.`);
    if (a.lostRight) lines.push(`Why it waits: ${a.lostRight}.`);
    // The weaker mode says "changes of trusted persons land at once": true, and not for this
    // change, so it is not shown next to a held one. What is said instead is why it waits.
    says = null;
    if (a.again && a.trustedNow) lines.push(`It was offered before you were a trusted person. To offer it under the rules of now, take it back (orchard proposal withdraw ${a.proposal}) and read or propose it again with another --reason.`);
    else if (a.alone && (a.notTrusted || a.again)) lines.push(...aloneHeld(a));
    else if (a.notTrusted) lines.push(`It waits because you are not on the list of trusted persons of this store (the rule "trusted"), whose changes land at once and are reviewed afterwards.`);
  } else if (a.state === 'conflict') {
    lines.push(`It could not be put together with newer work of the line: proposal ${a.proposal} is in conflict (${count((a.conflicts || []).length, 'file')}).`);
    lines.push(`See the files: orchard conflict show ${a.proposal}`);
  } else if (a.state === 'undone') {
    lines.push(`This change landed before and was undone: ${a.why}.`);
  } else if (a.state === 'rejected' || a.state === 'withdrawn') {
    lines.push(`This exact change was ${a.state === 'rejected' ? 'rejected' : 'taken back'} before (proposal ${a.proposal}${a.why ? `: ${a.why}` : ''}). The door gives its old answer to the same change.`);
    lines.push('To offer it again, offer it with another reason text (--reason).');
  } else lines.push(`Proposal ${a.proposal}: ${a.state}.`);
  if (says) lines.push(says);
  for (const al of a.alerts || []) lines.push(`Alert "${al.kind}" goes to ${(al.to || ['owner', 'auditor']).join(' and ')}.`);
  return lines;
}

// The files of a line that are not in another: the entries of a change that turns the
// files at `from` into the files at `to`.
function entriesBetween(store, from, to) {
  return changedBetween(store, from, to).map((d) => (d.after ? { path: d.path, mode: d.after.mode, hash: d.after.hash } : { path: d.path }));
}

// The newest change of `target` that is also in the history of `source` (both by first
// parents): what a change from source to target is built on. null when they share none.
function sharedBase(store, targetHead, sourceHead) {
  const onSource = new Set();
  for (let cur = sourceHead; cur; cur = store.change(cur).parents[0] || null) onSource.add(cur);
  for (let cur = targetHead; cur; cur = store.change(cur).parents[0] || null) if (onSource.has(cur)) return cur;
  return null;
}

// The proposals that are in conflict now, oldest first: one walk of the log of the
// proposals. after: start after this row of the log (0: all of it). A proposal in conflict
// has no row in the map of the open ones (that map is for those that wait for votes), so
// it is found by its "conflict" event, and kept when that is still its state.
function conflictProposals(store, after = 0) {
  const keys = [];
  const seen = new Set();
  for (let at = after; ; ) {
    const rows = store.records.range('proposals', at, 500);
    if (!rows.length) break;
    for (const row of rows) {
      at = row.seq;
      if (seen.has(row.key) || decodeEvent(row.body).kind !== 'conflict') continue;
      seen.add(row.key);
      keys.push(row.key);
    }
  }
  return keys.map((k) => proposalOf(store, k)).filter((p) => p && p.packet && p.state === 'conflict');
}

// How the votes of a held proposal stand now, counted as the door counts them.
function tallyOf(store, register, rules, p) {
  const strict = landingMode(store, register).mode === 'second-person' && isGuarded(rules, p.packet.ref);
  return strict ? tally(register, p, rules['code.approvals'], CODE_RIGHT) : tally(register, p, rules['votes.required']);
}

// asker: the key row of who looks (null: no key was given). The note of a vote on
// a change of an AI actor is for the builder behind the actor, never for the actor. So on
// such a change the notes are shown only to the live key of a person; to the key of an AI
// actor or a machine, and with no key, they are held back (notesHeld).
function proposalView(store, register, rules, p, full = false, asker = null) {
  const reason = show(store, p.packet.reason);
  const author = register.get(p.packet.author);
  const notesHeld = Boolean(author && author.kind === 'actor') && !(asker && asker.kind === 'person' && !asker.revoked);
  // Of the files of a proposal, a reader of this computer is shown and counted only those
  // they may read (door/local-view.mjs).
  const view = viewOf(store);
  const entries = view.keep(p.packet.entries);
  const out = {
    proposal: p.id,
    state: p.state,
    line: p.packet.ref,
    by: personOf(store, register, p.packet.author),
    reason: reason.bytes ? reason.bytes.toString('utf8') : null,
    files: entries.length,
    version: p.version,
    round: p.round,
    deadline: p.deadline,
  };
  if (p.state === 'held') out.tally = tallyOf(store, register, rules, p);
  if (p.state === 'conflict') {
    out.conflicts = view.keep(p.conflicts);
    // A stored conflict stays one until its proposer closes it: the one step is said here.
    out.next = `see it (orchard conflict show ${p.id}), solve it (orchard conflict write ${p.id} says how), then close it: orchard proposal withdraw ${p.id}`;
  }
  if (full) {
    out.builtOn = p.packet.base;
    out.entries = entries;
    out.votes = p.votes.map((v) => ({ by: personOf(store, register, v.voter), key: v.voter, verdict: v.verdict, version: v.version, round: v.round, note: notesHeld ? '' : v.note, time: v.time }));
    if (notesHeld) out.notesHeld = 'the notes of the votes on a change of an AI actor are for the builder behind it: give your own key (--key NAME) to see them';
    if (p.change) out.change = p.change;
    if (p.why) out.why = p.why;
  }
  return out;
}

// A proposal that starts a line names no file: what lands is every file of the change it
// starts at (kit.mjs startsOf). Its view says that, and counts those files. The files are
// counted with the one read check without a row of the access log each; the names that are
// shown are read through the view of this command, as every name it shows.
function withStart(env, p, out) {
  const s = startsOf(env, p.packet, readableFor(env));
  if (!s) return out;
  viewOf(env.store).keep(s.firstFiles.map((name) => ({ path: name })));
  return { ...out, files: s.files, starts: s };
}

// The rows of an append-only log, read page by page.
function allRows(read, limit) {
  const out = [];
  for (let after = 0; out.length < limit; ) {
    const rows = read(after, Math.min(1000, limit - out.length));
    if (!rows.length) break;
    out.push(...rows);
    after = rows[rows.length - 1].seq;
  }
  return out;
}

// A value of the rule book as the person typed it: JSON when it reads as JSON; for a
// setting that holds a list, also words with commas between ("ann,bob"); else the text.
function ruleValue(name, text) {
  const rule = RULES[name];
  if (!rule) fail('USAGE', `the rule book has no setting "${String(name).slice(0, 60)}"; see "orchard rules show"`);
  try {
    return JSON.parse(text);
  } catch {
    if (Array.isArray(rule[0])) return text.trim() === '' ? [] : text.split(',').map((w) => w.trim());
    return text;
  }
}

// ── Status of a working folder ───────────────────────────────────────────────

const WHOLE = 4 * 1024 * 1024;

// What a file on disk is in the store, as the intake would store it (a secret-looking
// value masked), without storing anything. null when it cannot be read.
function idOnDisk(full, stat, scan) {
  try {
    if (stat.isSymbolicLink()) return idOf('content', linkText(full));
    if (Number(stat.size) >= WHOLE) return null; // too large to read for a status: said as "maybe changed"
    const bytes = fs.readFileSync(full);
    const look = inspectSecrets(bytes, scan);
    return look.findings.length ? idOf('content', look.mask().bytes) : idOf('content', bytes);
  } catch {
    return null;
  }
}

function folderStatus(store, folder) {
  const state = loadState(stateFileOf(folder), store.id);
  const line = state.line || 'main';
  const head = headOf(store, line);
  const out = { folder, line, known: state.known, base: state.base, head, behind: state.known ? head !== state.base : null, checkoutCutShort: state.pending ? state.pending.change : null, changed: [], maybe: [], added: [], gone: [], unchanged: 0 };
  const found = walk(folder, true);
  const scan = scanOptions(store, rulesOf(store));
  const onDisk = new Set();
  for (const item of found.items) {
    onDisk.add(item.rel);
    if (!inScope(state.scope, item.rel)) continue;
    const e = state.files.get(item.rel);
    if (!e) {
      out.added.push(item.rel);
      continue;
    }
    if (isSame(e, item.stat)) {
      out.unchanged += 1;
      continue;
    }
    const id = idOnDisk(item.full, item.stat, scan);
    if (id === e.hash) out.unchanged += 1;
    else if (id === null) out.maybe.push(item.rel);
    else out.changed.push(item.rel);
  }
  for (const [rel, e] of state.files) if (e.landed && !onDisk.has(rel) && inScope(state.scope, rel) && !(state.absent || []).includes(rel)) out.gone.push(rel);
  out.gone.sort();
  out.ignored = found.ignored.length;
  out.skipped = found.skipped;
  return out;
}

function statusText(s) {
  const lines = [`The folder ${s.folder}${s.name ? ` (the working folder "${s.name}")` : ''}`];
  if (!s.known) lines.push('It does not know which version it was built on yet (it was never checked out or read). Every file counts as new.');
  else if (s.readOnly) lines.push(`is a read-only view of ${s.line ? `the line "${s.line}"` : 'a past point'}, at change ${s.base || '(none)'}. Nothing is read from it into the store.`);
  else lines.push(`follows the line "${s.line}" and was built on change ${s.base || '(none)'}.`);
  if (s.checkoutCutShort) lines.push(`A checkout to ${s.checkoutCutShort} was cut short. Run "orchard checkout" again before anything else.`);
  if (s.removed) lines.push(`${removedLineSays(s.removed).replace(/^t/, 'T')}.`);
  else if (s.known && s.behind) lines.push(`The line has moved on (to ${s.head || '(nothing)'}). Run "orchard checkout" to bring the folder up to it.`);
  const list = (title, items) => {
    if (!items.length) return;
    lines.push(`${title} (${items.length}):`);
    for (const p of items.slice(0, 200)) lines.push(`  ${p}`);
    if (items.length > 200) lines.push(`  … and ${items.length - 200} more`);
  };
  list('Changed', s.changed);
  list('Maybe changed (too large to look at quickly)', s.maybe);
  list('New', s.added);
  list('Gone from the folder', s.gone);
  lines.push(`${count(s.unchanged, 'file')} unchanged.`);
  if (s.changed.length || s.added.length || s.gone.length) lines.push('To keep these changes in the store, run: orchard read');
  return lines.join('\n');
}

// ── The commands ─────────────────────────────────────────────────────────────

const START = [
  {
    name: 'init',
    group: 'start',
    summary: 'Make a new, empty store. Your key becomes the key of its owner.',
    who: WHO.holder,
    store: 'new',
    key: true,
    args: [],
    options: [opt('name', 'text', 'the name of the store (letters, digits, spaces, dots, dashes)', { need: true }), opt('class', 'choice', 'what the store holds: code (may leave through the outside doors), internal or notes (never leave). It is never changed later', { need: true, choices: [...CLASSES] })],
    run(input, env) {
      const store = initStore(env.storeDir, { name: input.name, cls: input.class, owner: env.signer.publicKey, time: env.now });
      try {
        // A new store has no spare owner key yet: a warning, not a refusal.
        const register = registerOf(store);
        // One registered person: what that means on the first day is said once, here.
        const alone = register.personsWith(() => true).size < 2 ? register.personOf(env.signer.keyId) : null;
        const guarded = rulesOf(store)['lines.guarded'];
        return { store: env.storeDir, id: store.id, name: input.name, class: input.class, owner: env.signer.keyId, warnings: [NO_SPARE_WARNING], alone, guarded };
      } finally {
        store.close();
      }
    },
    text: (d) =>
      [
        `Made the store "${d.name}" (class ${d.class}) in ${d.store}.`,
        `Its id: ${d.id}`,
        `Its owner is your key ${d.owner}.`,
        ...(d.alone && d.guarded && d.guarded.includes('main') ? [`You are the only person here: a change to the guarded line "main" waits for the yes of another person.`, `Work on a side line (orchard read --line work --reason "…"), or, if this store is yours alone: orchard rules set trusted=${d.alone}`] : []),
        ...(d.warnings || []).map((w) => `Warning: ${w}`),
      ].join('\n'),
  },
];

const KEYS = [
  {
    name: 'key make',
    group: 'keys',
    summary: 'Make a new key file in your key folder. It never leaves your computer.',
    who: WHO.holder,
    store: 'none',
    key: false,
    args: [arg('name', 'the name of the key file (letters, digits, dots, dashes, underscores)')],
    options: [opt('with-vault', 'flag', 'also make a vault key (needed by an admin, to read hidden content and secrets sealed for the admins)')],
    run(input, env) {
      input = { ...input, vault: input['with-vault'] };
      if (input.name.endsWith('.vault')) fail('USAGE', 'a key name may not end in ".vault"; that ending is for the vault key that "--vault" makes');
      const { privateKey, signer } = generateKey();
      const passphrase = env.passphrase || undefined;
      const lock = (file) => {
        if (env.platform === 'win32') lockKeyFile(file, { systemRoot: env.systemRoot });
        return file;
      };
      // Both names are looked at first, so that nothing is made when one of them is taken.
      if (fs.existsSync(keyFileOf(env.keysDir, input.name))) fail('EXISTS', `the key file ${keyFileOf(env.keysDir, input.name)} exists already; a key is never overwritten. Choose another name`);
      if (input.vault && fs.existsSync(keyFileOf(env.keysDir, `${input.name}.vault`))) fail('EXISTS', `the key file ${keyFileOf(env.keysDir, `${input.name}.vault`)} exists already; a key is never overwritten. Choose another name`);
      const file = lock(saveKeyFile(env.keysDir, input.name, privateKey, { passphrase }));
      const out = { file, key: signer.keyId, public: Buffer.from(signer.publicKey).toString('hex'), vault: null, vaultFile: null };
      if (input.vault) {
        const v = generateVaultKey();
        out.vaultFile = lock(saveKeyFile(env.keysDir, `${input.name}.vault`, v.privateKey, { passphrase }));
        out.vault = Buffer.from(v.publicKey).toString('hex');
      }
      return out;
    },
    text: (d) =>
      [
        `Made the key file ${d.file}.`,
        `Its key id: ${d.key}`,
        `Its public key: ${d.public}`,
        ...(d.vault ? [`Its vault key (public half): ${d.vault}`, `The private half of the vault key is in ${d.vaultFile}.`] : []),
        'Keep the key file to yourself. To be registered in a store, give the owner or an admin the public key (and the vault key):',
        `  orchard key add --public ${d.public}${d.vault ? ` --vault ${d.vault}` : ''} --name "<your name>" --person <your handle>`,
      ].join('\n'),
  },
  {
    name: 'key files',
    group: 'keys',
    summary: 'List the key files in your key folder, with their key ids.',
    who: WHO.holder,
    store: 'none',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      let names = [];
      try {
        names = fs.readdirSync(env.keysDir).filter((n) => n.endsWith('.pem')).sort();
      } catch (err) {
        if (err.code !== 'ENOENT') fail('USAGE', `the key folder ${env.keysDir} cannot be read (${err.code || err.message}); give the folder of your key files: --keys FOLDER`);
      }
      const files = names.map((n) => {
        const name = n.slice(0, -4);
        const vault = name.endsWith('.vault');
        let id = null;
        let pub = null;
        try {
          const k = createPrivateKey({ key: fs.readFileSync(path.join(env.keysDir, n)), format: 'pem', passphrase: env.passphrase || undefined });
          if (vault) id = Buffer.from(vaultPublicOf(k)).toString('hex');
          else {
            const s = signerOf(k);
            id = s.keyId;
            pub = Buffer.from(s.publicKey).toString('hex'); // what "key add --public" takes, so it can be handed on later
          }
        } catch {
          id = null; // locked with a passphrase, or not a key file
        }
        return { name, kind: vault ? 'vault' : 'signing', key: id, public: vault ? id : pub };
      });
      return { folder: env.keysDir, files };
    },
    text: (d) => (d.files.length ? [`Key files in ${d.folder}:`, ...columns(d.files, [{ head: 'NAME', of: (f) => f.name }, { head: 'KIND', of: (f) => f.kind }, { head: 'KEY', of: (f) => f.key || '(locked: set ORCHARD_KEY_PASSPHRASE)' }])].join('\n') : `There is no key file in ${d.folder}. Make one: orchard key make <name>`),
  },
  {
    name: 'key add',
    group: 'keys',
    summary: 'Register a key in the store: a person, an AI actor or a machine.',
    who: WHO.keys,
    store: 'write',
    key: true,
    args: [],
    options: [
      opt('public', 'text', 'the public key, 64 hex letters, as "orchard key make" printed it', { need: true }),
      opt('name', 'text', 'a label for the key (default: key). A real name belongs into the person card (orchard builder add --name), not here: this label stays in a signed record'),
      opt('person', 'text', 'the person word (default for a new person: p- and the first 10 hex letters of this key id; for a further key of a person, an AI actor or a machine: the person word of the person it belongs to; for the machine key of a cache, a seed or the server: a new word of its own, such as cache-ci1, which only the owner registers). A real name belongs into the person card (orchard builder add --name), not here'),
      opt('kind', 'choice', 'person (default), actor (an AI actor) or machine', { choices: ['person', 'actor', 'machine'] }),
      opt('role', 'list', 'a role: admin or auditor (give it once for each)'),
      opt('right', 'list', 'a right, such as code or door-git (give it once for each)'),
      opt('vault', 'text', 'the public half of the vault key of an admin, 64 hex letters'),
      ALSO,
    ],
    run(input, env) {
      const key = hexKey(input.public, 'the public key');
      const kind = input.kind || 'person';
      if (!input.person && kind !== 'person') fail('USAGE', 'an AI actor or a machine names the person who answers for it: --person WORD');
      // the person word of a new person is worked out from the key id, never a name.
      const person = input.person || `p-${idOf('key', key).slice(2, 12)}`;
      const body = { key, name: input.name || 'key', kind, person, roles: input.role || [], rights: input.right || [], vault: input.vault ? hexKey(input.vault, 'the vault key') : null };
      const signers = [env.signer, ...(input.also || []).map((n) => env.signerOf(n))];
      return keyEvent(env.store, makeKeyEvent(env.store, signers, 'add', body, env.now), env.now);
    },
    text: (d) => [`Registered the key ${d.key}.`, ...answerLines({ state: 'none', alerts: d.alerts }).slice(1)].join('\n'),
  },
  {
    name: 'key change',
    group: 'keys',
    summary: 'Give or take roles and rights of a registered key.',
    // The words follow the rules of the key register (truth/registry.mjs judge): a right is
    // given by the owner alone or by two admins; a role by two admins.
    who: 'to give or take a right: the owner alone, or two different admins together (--also); one admin alone may take a right away from a key that holds no admin or auditor role. To give or take the role admin or auditor: two different admins together (--also); the owner alone only while the store has fewer than two admins, and the owner with one admin in an emergency (both raise an alert). Anyone may take a role or a right off their own key alone',
    store: 'write',
    key: true,
    args: [arg('key', 'the key id (y_…), as "orchard key list" shows it')],
    options: [opt('give-role', 'list', 'a role to give: admin or auditor'), opt('take-role', 'list', 'a role to take away'), opt('give-right', 'list', 'a right to give (the owner alone may, or two different admins together)'), opt('take-right', 'list', 'a right to take away'), ALSO],
    run(input, env) {
      const id = needId(input.key, 'key', 'a key id');
      const k = registerOf(env.store).get(id);
      if (!k) fail('UNKNOWN', `there is no key ${id} in the register; see "orchard key list"`);
      const change = (have, give = [], take = []) => [...new Set([...have.filter((x) => !take.includes(x)), ...give])].sort();
      const roles = change(k.roles.filter((r) => r !== 'owner'), input['give-role'], input['take-role']);
      const rights = change([...k.rights], input['give-right'], input['take-right']);
      if (!input['give-role'] && !input['take-role'] && !input['give-right'] && !input['take-right']) fail('USAGE', 'say what to change: --give-role, --take-role, --give-right or --take-right');
      const signers = [env.signer, ...(input.also || []).map((n) => env.signerOf(n))];
      // A key event names the key by its id in text; the register turns it into bytes itself.
      const out = keyEvent(env.store, makeKeyEvent(env.store, signers, 'set', { id, roles, rights }, env.now), env.now);
      return { ...out, roles, rights };
    },
    text: (d) => [`The key ${d.key} now has the roles: ${d.roles.join(', ') || '(none)'}; the rights: ${d.rights.join(', ') || '(none)'}.`, ...answerLines({ state: 'none', alerts: d.alerts }).slice(1)].join('\n'),
  },
  {
    name: 'key revoke',
    group: 'keys',
    summary: 'Revoke a key: it can sign nothing from now on. This is never undone.',
    who: WHO.keys,
    store: 'write',
    key: true,
    args: [arg('key', 'the key id (y_…)')],
    options: [opt('why', 'text', 'why the key is revoked (3 to 200 characters)', { need: true }), ALSO],
    run(input, env) {
      const id = needId(input.key, 'key', 'a key id');
      // The owner key and the spare owner key have their own ways.
      const register = registerOf(env.store);
      if (id === register.owner) fail('NOT_ALLOWED', 'the owner key is revoked only with the spare owner key: orchard key revoke-owner --reason "…", run with the spare key');
      const spare = register.spare();
      if (spare && spare.id === id) fail('NOT_ALLOWED', 'the spare owner key is replaced by the owner (orchard key spare), or revoked by two admins as they start a hand-over (orchard key handover)');
      const signers = [env.signer, ...(input.also || []).map((n) => env.signerOf(n))];
      return keyEvent(env.store, makeKeyEvent(env.store, signers, 'revoke', { id, why: input.why }, env.now), env.now);
    },
    text: (d) => [`Revoked the key ${d.key}.`, ...answerLines({ state: 'none', alerts: d.alerts }).slice(1)].join('\n'),
  },
  {
    // A hand-over never takes effect at once: this starts
    // one that waits (commands/handover.mjs). Its old meaning, "at once", is gone.
    name: 'key handover',
    group: 'keys',
    summary: 'Start a hand-over of the store to a new owner key. It waits 7 days (14 when two admins start it), can be stopped meanwhile, and takes effect only when the new key accepts it.',
    who: 'the owner key, the spare owner key, both, or two admins',
    store: 'write',
    key: true,
    args: [],
    options: [opt('public', 'text', 'the public key of the new owner, 64 hex letters (the key must be registered already)', { need: true }), opt('reason', 'text', 'why the store is handed over', { need: true }), ALSO],
    run: (input, env) => startHandover(input, env),
    text: (d) => startHandoverText(d),
  },
  {
    name: 'key list',
    group: 'keys',
    summary: 'List the keys registered in the store, with their roles and rights.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      const register = registerOf(env.store);
      // A person is shown through the one function that shows a person: for a
      // forgotten person the key id and "name removed", for the label of the key too.
      const keys = register.list().map((k) => ({ key: k.id, name: showKeyName(env.store, k), kind: k.kind, person: showPerson(env.store, k.person), roles: [...k.roles], rights: [...k.rights], vault: Boolean(k.vault), revoked: k.revoked }));
      return { owner: register.owner, mode: landingMode(env.store, register), keys };
    },
    text: (d) =>
      [
        ...columns(d.keys, [{ head: 'KEY', of: (k) => k.key }, { head: 'PERSON', of: (k) => k.person }, { head: 'KIND', of: (k) => k.kind }, { head: 'ROLES', of: (k) => k.roles.join(',') || '-' }, { head: 'RIGHTS', of: (k) => k.rights.join(',') || '-' }, { head: 'STATE', of: (k) => (k.revoked ? 'revoked' : 'live') }, { head: 'NAME', of: (k) => k.name }]),
        '',
        d.mode.says,
      ].join('\n'),
  },
];

const RULE_CMDS = [
  {
    name: 'rules show',
    group: 'rules',
    summary: 'Show the rule book in force: every setting, its value and what it means.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      const rules = rulesOf(env.store);
      const base = defaults();
      const settings = Object.keys(RULES).map((name) => ({ name, value: rules[name], changed: JSON.stringify(rules[name]) !== JSON.stringify(base[name]), means: RULES[name][2] }));
      return { class: rules[CLASS_RULE], settings };
    },
    text: (d) => [`store.class = ${d.class} (set when the store was made; never changed)`, ...d.settings.map((s) => `${s.name} = ${JSON.stringify(s.value)}${s.changed ? '   (set by the owner)' : ''}\n    ${s.means}`)].join('\n'),
  },
  {
    name: 'rules set',
    group: 'rules',
    summary: 'Change settings of the rule book. Only the owner signs it.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('setting', 'NAME=VALUE, such as votes.required=2 or trusted=ann,bob (give one or more)', { need: false, many: true })],
    options: [opt('file', 'path', 'a JSON file with the settings to change, as one object')],
    run(input, env) {
      const changes = {};
      if (input.file) {
        let v;
        try {
          v = JSON.parse(fs.readFileSync(input.file, 'utf8'));
        } catch (err) {
          fail('USAGE', `the file ${input.file} does not hold one JSON object (${err.code || err.message})`);
        }
        if (!v || typeof v !== 'object' || Array.isArray(v)) fail('USAGE', `the file ${input.file} does not hold one JSON object of settings`);
        Object.assign(changes, v);
      }
      for (const pair of input.setting || []) {
        const at = pair.indexOf('=');
        if (at < 1) fail('USAGE', `"${pair.slice(0, 60)}" is not NAME=VALUE`);
        const name = pair.slice(0, at);
        changes[name] = ruleValue(name, pair.slice(at + 1));
      }
      if (!Object.keys(changes).length) fail('USAGE', 'say which settings to change: NAME=VALUE, or --file FILE');
      const out = setRules(env.store, makeRules(env.store, [env.signer], changes, env.now), env.now);
      const result = { changed: Object.keys(changes).sort(), alerts: out.alerts };
      if (Object.hasOwn(changes, 'trusted')) result.trusted = [...out.rules.trusted];
      return result;
    },
    // What the setting "trusted" does, and what it does not lift, said where it is set.
    text: (d) =>
      [
        `Changed: ${d.changed.join(', ')}.`,
        ...(d.trusted && d.trusted.length
          ? [
              `The changes of ${d.trusted.join(', ')} now land at once on a guarded line, where the store allows it (a code store while fewer than two persons hold the code right; every other store). Each is listed for a review by another person afterwards.`,
              'It does not lift: the yes of a second person with the code right, once two persons hold it; a change that deletes a large share of the files of a guarded line. A change that waits already stays as it is: take it back (orchard proposal withdraw) and offer it again with another --reason.',
            ]
          : []),
        ...answerLines({ state: 'none', alerts: d.alerts }).slice(1),
      ].join('\n'),
  },
];

function readText(r) {
  const c = r.counts;
  const lines = [`Read ${r.folder} into the line "${r.ref}".`, `${count(c.seen, 'file')} seen: ${c.added} new, ${c.changed} changed, ${c.deleted} deleted${c.opened ? `; ${c.opened} opened to look at them` : ''}.`];
  // What happens to a line that is not there yet, said before the answer of the door.
  if (r.newLine && r.state === 'nothing-to-do') {
    lines.push(`There is no line "${r.ref}" yet, and nothing changed in the folder, so nothing was offered and no line was made.`);
    if (r.startsFrom) lines.push(`To start "${r.ref}" with the work of the line "${r.startsFrom}": orchard propose --from ${r.startsFrom} --to ${r.ref} --reason "…"`);
  } else if (r.newLine) lines.push(`There is no line "${r.ref}" yet: this change starts it${r.startsFrom ? `, on top of the line "${r.startsFrom}" and its whole history` : ''}.`);
  else if (r.state === 'nothing-to-do') lines.push('Nothing changed, so nothing was offered.');
  if (r.lineGuessed && r.guarded && r.changes.some((a) => a.state === 'held')) lines.push(`This goes to the guarded line "${r.ref}", because no --line was given and the folder follows no line yet. To work on a side line instead, use --line NAME (such as --line work).`);
  for (const a of r.changes) lines.push(...answerLines(a));
  if (r.leftOutSides && r.leftOutSides.length) {
    const byProposal = [...new Set(r.leftOutSides.map((s) => s.proposal))];
    lines.push(`Left out of the change, and left in your folder: ${r.leftOutSides.map((s) => s.path).join(', ')}. ${r.leftOutSides.length === 1 ? 'It is a side file' : 'They are side files'} that "orchard conflict write" put beside a file in conflict, and the conflict is still open.`);
    for (const id of byProposal) lines.push(`  Take them away: orchard conflict write ${id} --remove`);
    lines.push('  To read one in on purpose, name it: orchard read --only PATH');
  }
  for (const id of r.conflictsOpen || []) lines.push(`Proposal ${id} on "${r.ref}" is still in conflict. If this change solves it, close it: orchard proposal withdraw ${id}`, `  (Closing it records that "${r.ref}" holds your solution of the files in conflict that your changes since then touched; a later proposal from the same side line then does not meet that conflict again.)`);
  for (const h of r.held) lines.push(`Not taken: ${h.path} (${h.why}${h.detail ? `: ${h.detail}` : ''}). ${h.next}`);
  for (const s of r.skipped) lines.push(`Skipped: ${s.path} (${s.why}${s.detail ? `: ${s.detail}` : ''}). ${s.next || ''}`.trimEnd());
  for (const m of r.masked) lines.push(`A secret-looking value (${m.rule}) in ${m.path}, line ${m.line}, is stored masked. The real value stays in your file and, sealed, for the admins.`);
  for (const p of r.nowIgnored) lines.push(`Now ignored, and kept in the store as it is: ${p.path}. ${p.next}`);
  for (const p of r.notKept) lines.push(`Not kept: ${p.path} (an empty folder).`);
  if (r.waiting) lines.push(`Waiting: ${r.waiting.why}.`);
  if (r.behind) lines.push('The line holds work that this folder does not have yet. To bring it in, run: orchard checkout');
  if (r.folderName && r.changes.length) lines.push(`The change names the working folder it came from: "${r.folderName}".`);
  return lines.join('\n');
}

function checkoutText(r) {
  const lines = [`Wrote the version ${r.change} (${r.at}) into ${r.folder}${r.folderName ? ` (the working folder "${r.folderName}")` : ''}.`, `${r.written} written, ${r.removed} removed, ${r.unchanged} unchanged.`];
  if (r.readOnly) lines.push('This folder is a read-only view: nothing is read from it into the store.');
  for (const k of r.kept) lines.push(`Kept: ${k.path} (${k.why}).`);
  for (const f of r.asFiles) lines.push(`Written as a plain file (this system cannot make the link): ${f}`);
  for (const n of r.notWritten) lines.push(`Not written: ${n.path} (${n.why}).`);
  for (const h of r.hidden) lines.push(`Not written, because an admin hid it: ${h}`);
  for (const f of r.forced) lines.push(`Overwritten on request (--force): ${f}`);
  return lines.join('\n');
}

// ── A conflict, for a person ─────────────────────────────────────────────────
// A stored conflict names, file by file, three contents by their ids (door/rebase.mjs): the
// line's side, the proposal's side and the common start, and for a text the places where
// the two sides changed the same lines. "conflict show" prints them as a person can read
// them; "conflict write" writes the three sides next to the file under these endings.
const SIDE_NAMES = Object.freeze({ line: '.line', proposal: '.proposal', base: '.base' });

// The side files "conflict write" writes for one proposal, in the working folder root:
// plan [{ path, side, id, target, bytes, state }] (only the files the reader may read, and
// only into folders that are really inside the working folder), notWritten [{ path, why }],
// files [the paths in conflict].
function sidePlan(store, p, root) {
  const plan = [];
  const notWritten = [];
  const files = [];
  const gone = { line: 'the line deleted this file', proposal: 'the proposal deletes this file', base: 'there was no common start: both sides added the file' };
  for (const c of viewOf(store).keep(p.conflicts || [])) {
    if (!c.path) continue; // "busy": a whole change, no file
    const target = path.join(root, ...c.path.split('/'));
    // Written only into a folder of the project that is really inside the working
    // folder (never through a link of the user's to another place).
    let dir;
    try {
      dir = fs.realpathSync.native(path.dirname(target));
    } catch {
      notWritten.push({ path: c.path, why: 'its folder is not in the working folder' });
      continue;
    }
    if (dir !== root && !dir.startsWith(root + path.sep)) {
      notWritten.push({ path: c.path, why: 'its folder leads out of the working folder' });
      continue;
    }
    for (const [side, id] of [['line', c.ours], ['proposal', c.theirs], ['base', c.base]]) {
      const name = `${c.path}${SIDE_NAMES[side]}`;
      if (!id) {
        notWritten.push({ path: name, side, why: gone[side] });
        continue;
      }
      const shown = show(store, id);
      if (!shown.bytes) {
        notWritten.push({ path: name, side, why: 'its content is not in this store' });
        continue;
      }
      plan.push({ path: name, side, id, target: `${target}${SIDE_NAMES[side]}`, bytes: shown.bytes, state: shown.state });
    }
    files.push(c.path);
  }
  return { plan, notWritten, files };
}

// The side files of the conflicts that are still open on a line, as they lie in a working
// folder: [{ path, proposal }]. (Only the newest rows of the log of the proposals are looked
// at, as for the other notes of a read.)
function openSideFiles(store, root, line) {
  const out = [];
  let seenTo = 0;
  try {
    seenTo = store.records.head('proposals').seq;
  } catch {
    return out;
  }
  for (const p of conflictProposals(store, Math.max(0, seenTo - 5000))) {
    if (p.packet.ref !== line) continue;
    for (const c of p.conflicts || []) {
      if (!c.path) continue;
      for (const end of Object.values(SIDE_NAMES)) {
        const name = `${c.path}${end}`;
        try {
          if (fs.lstatSync(path.join(root, ...name.split('/'))).isFile()) out.push({ path: name, proposal: p.id });
        } catch {
          // not in the folder
        }
      }
    }
  }
  return out;
}
const MAX_FILES_SHOWN = 20;
const MAX_PLACES_SHOWN = 10;
const MAX_LINES_SHOWN = 12;

// What a kind of conflict means, in words (c: the conflict of one file).
function conflictWords(c) {
  switch (c.kind) {
    case 'lines':
      return 'both sides changed the same lines';
    case 'add-add':
      return 'both sides added this file, with different contents';
    case 'delete-modify':
      return c.ours ? 'the proposal deletes this file, and the line changed it' : 'the line deleted this file, and the proposal changed it';
    case 'binary':
      return 'both sides changed this file, and it is not text, so it cannot be put together by lines';
    case 'too-large':
      return 'both sides changed this file, and it is too large to be put together by lines';
    case 'structural':
      return 'the files of both sides cannot stand together';
    case 'no-merge':
      return 'the two sides cannot be put together';
    case 'busy':
      return 'other people kept landing on the line while this change was put onto it';
    default:
      return c.kind;
  }
}

// The lines of a text as a person reads them (the line endings taken off; characters that
// are not text shown as "?"; a very long line cut).
function textLines(bytes) {
  const parts = bytes.toString('utf8').split('\n');
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts.map((l) => {
    const plain = l.replace(/\r$/, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '?');
    return plain.length > 200 ? `${plain.slice(0, 200)}…` : plain;
  });
}

// One side of one place: { start, count, lines: [{ n, text }], more } (more: lines not shown).
function sideOf(range, lines) {
  if (!range) return null;
  const out = { start: range.start, count: range.count, lines: [], more: 0 };
  if (!lines) return out;
  for (let i = 0; i < range.count; i++) {
    if (i >= MAX_LINES_SHOWN) {
      out.more = range.count - MAX_LINES_SHOWN;
      break;
    }
    const n = range.start + i;
    out.lines.push({ n, text: n - 1 < lines.length ? lines[n - 1] : '' });
  }
  return out;
}

// The whole detail of a stored conflict (data; conflictText makes the lines of it).
function conflictDetail(store, p) {
  const register = registerOf(store);
  const reason = show(store, p.packet.reason);
  const textOf = (id) => {
    if (!id) return null;
    const s = show(store, id);
    return s.bytes && s.state === 'ok' && isText(s.bytes) ? textLines(s.bytes) : null;
  };
  const all = viewOf(store).keep(p.conflicts);
  const files = all.slice(0, MAX_FILES_SHOWN).map((c) => {
    const sides = { line: textOf(c.ours), proposal: textOf(c.theirs), base: textOf(c.base) };
    const places = (c.lines || []).slice(0, MAX_PLACES_SHOWN).map((at) => ({ line: sideOf(at.ours, sides.line), proposal: sideOf(at.theirs, sides.proposal), base: sideOf(at.base, sides.base) }));
    return { path: c.path, kind: c.kind, about: conflictWords(c), why: c.why, base: c.base, line: c.ours, proposal: c.theirs, yours: c.theirs, places, morePlaces: Math.max(0, (c.lines || []).length - MAX_PLACES_SHOWN) };
  });
  return {
    proposal: p.id,
    line: p.packet.ref,
    head: p.head,
    by: personOf(store, register, p.packet.author),
    reason: reason.bytes ? firstLine(reason.bytes.toString('utf8')) : null,
    builtOn: p.packet.base,
    conflicts: files,
    moreFiles: Math.max(0, all.length - MAX_FILES_SHOWN),
  };
}

// What the closing of a conflict recorded (door/door.mjs solvedOnLine), in words.
function solvedLines(d) {
  const few = (list) => `${list.slice(0, 10).join(', ')}${list.length > 10 ? `, and ${list.length - 10} more` : ''}`;
  if (d.together && d.together.files.length) {
    const left = (d.conflictFiles || []).filter((p) => !d.together.files.includes(p));
    return [
      `Recorded as solved: the line "${d.together.line}" (at change ${d.together.head}) holds your solution of ${few(d.together.files)}. A later proposal that brings the same version of ${d.together.files.length === 1 ? 'this file' : 'these files'} as this proposal did (the next one from the same side line) keeps the line's version and is no conflict.`,
      ...(left.length ? [`Not recorded as solved: ${few(left)} (no change of yours on "${d.line}" changed ${left.length === 1 ? 'it' : 'them'} since the conflict); a later proposal that brings ${left.length === 1 ? 'it' : 'them'} meets that conflict again.`] : []),
    ];
  }
  if (!(d.conflictFiles || []).length) return [];
  return [`Nothing was recorded as solved: no change of yours on "${d.line}" changed ${few(d.conflictFiles)} since the conflict. A later proposal that brings the same version again meets the same conflict. If you keep the version of the line, make the file on your side line the same as on "${d.line}"; then it is no conflict.`];
}

function conflictText(d) {
  const out = [`Proposal ${d.proposal} could not be put together with the line "${d.line}" (at change ${d.head || '(none)'}): ${count(d.conflicts.length + d.moreFiles, 'file')} in conflict.`];
  out.push(`The proposal: by ${d.by}${d.reason ? `, "${d.reason}"` : ''}, built on change ${d.builtOn || '(none)'}.`);
  const block = (title, s) => {
    if (!s) return;
    const where = s.count === 0 ? `has no lines here (before its line ${s.start})` : s.count === 1 ? `line ${s.start}` : `lines ${s.start} to ${s.start + s.count - 1}`;
    out.push(`    ${title}, ${where}:`);
    for (const l of s.lines) out.push(`      ${String(l.n).padStart(5)} | ${l.text}`);
    if (s.more) out.push(`      … and ${count(s.more, 'more line')}`);
  };
  for (const c of d.conflicts) {
    out.push('', `${c.path || '(the whole change)'}: ${c.about}${c.why ? ` (${c.why})` : ''}.`);
    c.places.forEach((at, i) => {
      out.push(`  Place ${i + 1}:`);
      block(`the line "${d.line}"`, at.line);
      block('the proposal', at.proposal);
      block('the common start', at.base);
    });
    if (c.morePlaces) out.push(`  … and ${count(c.morePlaces, 'more place')} (see them with: orchard conflict write ${d.proposal})`);
    if (!c.places.length && c.path) out.push(`  The line's side: ${c.line || '(deleted)'}; the proposal's side: ${c.proposal || '(deleted)'}; the common start: ${c.base || '(none)'}.`);
  }
  if (d.moreFiles) out.push('', `… and ${count(d.moreFiles, 'more file')} (all of them: orchard proposal show ${d.proposal} --json)`);
  out.push('', `To solve it: orchard conflict write ${d.proposal}  (it writes the three sides next to your file and says the next steps)`);
  return out.join('\n');
}

const WORK = [
  {
    name: 'read',
    group: 'work',
    summary: 'Read the working folder into the store: every changed file becomes part of one change.',
    who: WHO.key,
    store: 'write',
    key: true,
    folder: true,
    // --only names files of the working folder, understood from where you stand (kit.mjs).
    folderPaths: ['only'],
    args: [],
    options: [
      opt('line', 'text', `the line the change goes to (${FOLLOWS}); a line that is not there yet starts with this change, on top of the version the folder holds`),
      opt('reason', 'text', 'why the change is made (default: a plain one that counts the files)'),
      opt('no-gitignore', 'flag', 'do not follow .gitignore files (.orchardignore still counts)'),
      opt('all', 'flag', 'open every file, trust nothing the folder remembers'),
      opt('replace', 'flag', 'the folder is the new truth of the line: what the line holds and the folder does not is deleted'),
      opt('only', 'list', 'only the changed files under this path (a file or a folder, with "/") go into the change; the other changed files stay changed in the folder (give it once for each)'),
    ],
    run(input, env) {
      const state = loadState(stateFileOf(env.folder), env.store.id);
      const ref = input.line || state.line || 'main';
      if (input.only && input.replace) fail('USAGE', '--only and --replace do not go together: --replace takes the whole folder as the new truth of the line');
      let seenTo = null;
      try {
        seenTo = env.store.records.head('proposals').seq;
      } catch {
        seenTo = null; // a store whose records are not here: the read itself says the rest
      }
      // The side files of a conflict that is still open on this line ("conflict write" put
      // them beside the file in conflict) are left out, unless --only names one of them.
      const named = new Set((input.only || []).map((o) => String(o).replaceAll('\\', '/').replace(/\/+$/, '')));
      const sides = openSideFiles(env.store, env.folder, ref).filter((s) => !named.has(s.path));
      const out = readFolder(env.store, env.folder, { signer: env.signer, ref, reason: input.reason, now: env.now, gitignore: !input['no-gitignore'], statCache: !input.all, replace: Boolean(input.replace), only: input.only, leaveOut: sides.map((s) => s.path) });
      if (out.leftOutSides) out.leftOutSides = sides.filter((s) => out.leftOutSides.includes(s.path));
      // The line was not named and the folder follows none: said, with the way to a side line.
      out.lineGuessed = !input.line && !state.line;
      out.guarded = isGuarded(rulesOf(env.store), ref);
      // A change that landed may be the solution of a stored conflict of this person on this
      // line: the one step that closes it is said (only the newest rows of the log are looked at).
      if (out.state === 'landed' && seenTo !== null) {
        const person = registerOf(env.store).personOf(env.signer.keyId);
        out.conflictsOpen = conflictProposals(env.store, Math.max(0, seenTo - 2000)).filter((p) => p.packet.ref === ref && registerOf(env.store).personOf(p.packet.author) === person).map((p) => p.id);
      }
      return out;
    },
    // A change in conflict is kept, and nothing landed: exit 2, "try again after a look".
    exit: (d) => (d.state === 'conflict' ? 2 : 0),
    text: (d) => {
      if (!d.only) return readText(d);
      const more = [`Only ${d.only.join(', ')} went into the change.`];
      if (d.left.length) more.push(`${d.left.length} other changed file${d.left.length === 1 ? '' : 's'} stay${d.left.length === 1 ? 's' : ''} changed in the folder, not landed: ${d.left.slice(0, 10).join(', ')}${d.left.length > 10 ? ', …' : ''}`);
      if (d.notChanged.length) more.push(`Nothing changed under: ${d.notChanged.join(', ')}`);
      return `${readText(d)}\n${more.join('\n')}`;
    },
  },
  {
    name: 'checkout',
    group: 'work',
    summary: 'Write a version of the project into the working folder, byte for byte.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    folder: true,
    // --only and --mine name files of the working folder, understood from where you stand.
    folderPaths: ['only', 'mine'],
    args: [],
    options: [
      opt('at', 'text', 'a line name or a change id (default: the line the folder follows, or main)'),
      opt('prefix', 'text', 'only this folder of the project'),
      opt('only', 'list', 'only this file (give it once for each)'),
      opt('force', 'flag', 'overwrite and remove files you changed (they are lost)'),
      opt('mine', 'list', 'a file you changed and want to keep as it is, as your change to this version (give it once for each)'),
      opt('read-only', 'flag', 'make this folder a view to read only, of a line, a named version or a past point (--at); any number of folders may hold one, and nothing is read from it into the store'),
    ],
    run(input, env) {
      // The folder follows a line that was removed: said as it is, with the two ways on.
      const gone = input.at === undefined ? removedLineOf(env) : null;
      if (gone) fail('UNKNOWN', removedLineSays(gone));
      return checkout(env.store, env.folder, { at: input.at, prefix: input.prefix, only: input.only, force: Boolean(input.force), mine: input.mine, readOnly: input['read-only'] ? true : undefined });
    },
    text: checkoutText,
  },
  {
    name: 'status',
    group: 'work',
    summary: 'Show what changed in the working folder since it was last read or checked out.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    folder: true,
    args: [],
    options: [],
    run(input, env) {
      // The same look that "folder remove" lists the unsaved files from (work/folders.mjs).
      const look = folderLook(env.store, env.folder);
      // A folder that follows a line that was removed: said as it is, not as "moved on".
      const gone = removedLineOf(env);
      return gone ? { ...look, removed: gone } : look;
    },
    text: statusText,
  },
  {
    name: 'conflict show',
    group: 'work',
    summary: 'Show the files of a change that could not be put together with newer work: for each file what kind of conflict it is, and where both sides changed the same lines, those lines of the line, of the proposal and of the common start, with their line numbers (at most 20 files, 10 places and 12 lines a side; --json names the three sides by their content ids).',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('proposal', 'the proposal id (p_…) of the change in conflict')],
    options: [],
    run(input, env) {
      const p = proposalOf(env.store, needId(input.proposal, 'proposal', 'a proposal id'));
      if (!p) fail('UNKNOWN', `there is no proposal ${input.proposal}`);
      if (p.state !== 'conflict') fail('STALE', `the proposal ${p.id} is ${p.state}, not in conflict`);
      return conflictDetail(env.store, p);
    },
    text: conflictText,
  },
  {
    name: 'conflict write',
    group: 'work',
    summary: `Write the three sides of a conflict next to your file, so you can make the version you want: FILE${SIDE_NAMES.line} (the version of the line), FILE${SIDE_NAMES.proposal} (the version of the proposal) and FILE${SIDE_NAMES.base} (the version both started from). Your own file is not changed.`,
    who: WHO.anyone,
    store: 'read',
    key: false,
    folder: true,
    args: [arg('proposal', 'the proposal id (p_…) of the change in conflict')],
    options: [opt('remove', 'flag', `take the ${SIDE_NAMES.line}, ${SIDE_NAMES.proposal} and ${SIDE_NAMES.base} files of this proposal away again, when the conflict is solved; a file you changed since it was written stays, and is named`)],
    run(input, env) {
      const p = proposalOf(env.store, needId(input.proposal, 'proposal', 'a proposal id'));
      if (!p) fail('UNKNOWN', `there is no proposal ${input.proposal}`);
      // (The side files of a conflict that was closed since can still be taken away.)
      if (p.state !== 'conflict' && !(input.remove && p.conflicts)) fail('STALE', `the proposal ${p.id} is ${p.state}, not in conflict`);
      const root = fs.realpathSync.native(path.resolve(env.folder));
      const { plan, notWritten, files } = sidePlan(env.store, p, root);
      // What lies under a name the command writes now: nothing; the very bytes this command
      // writes for this proposal (an earlier run wrote it, and it was not changed since); or
      // anything else, which is the person's own and is never overwritten.
      const there = (item) => {
        let st;
        try {
          st = fs.lstatSync(item.target);
        } catch {
          return 'free';
        }
        if (!st.isFile()) return 'other';
        try {
          return fs.readFileSync(item.target).equals(item.bytes) ? 'ours' : 'other';
        } catch {
          return 'other';
        }
      };
      if (input.remove) {
        const removed = [];
        const kept = [];
        for (const item of plan) {
          const now = there(item);
          if (now === 'ours') {
            fs.rmSync(item.target);
            removed.push(item.path);
          } else if (now === 'other') kept.push(item.path);
        }
        return { proposal: p.id, line: p.packet.ref, folder: root, removedSides: removed, keptSides: kept };
      }
      // All or nothing: every name is looked at before anything is written.
      const blocked = plan.filter((item) => there(item) === 'other').map((item) => item.path);
      if (blocked.length) fail('EXISTS', `nothing was written: ${blocked.length === 1 ? 'a file is' : `${blocked.length} files are`} there already under the name${blocked.length === 1 ? '' : 's'} this command writes, and ${blocked.length === 1 ? 'it is' : 'they are'} not the ${blocked.length === 1 ? 'file' : 'files'} it wrote for this proposal (or ${blocked.length === 1 ? 'it was' : 'they were'} changed since): ${blocked.slice(0, 10).join(', ')}${blocked.length > 10 ? `, and ${blocked.length - 10} more` : ''}. A file of yours is never overwritten: move or rename ${blocked.length === 1 ? 'it' : 'them'}, then run the command again`);
      const written = [];
      for (const item of plan) {
        const again = there(item) === 'ours';
        if (!again) writeNew(item.target, item.bytes);
        written.push({ path: item.path, side: item.side, content: item.id, state: item.state, again });
      }
      return { proposal: p.id, line: p.packet.ref, head: p.head, folder: root, files, written, notWritten };
    },
    text: (d) => {
      if (d.removedSides) return [`Took away ${count(d.removedSides.length, 'side file')} of proposal ${d.proposal}${d.removedSides.length ? `: ${d.removedSides.join(', ')}` : ''}.`, ...(d.keptSides.length ? [`Left in place, because they were changed since they were written: ${d.keptSides.join(', ')}. Remove them yourself if you do not need them.`] : [])].join('\n');
      const what = { line: `the version of the line "${d.line}" (change ${d.head || '(none)'})`, proposal: `the version of the proposal ${d.proposal}`, base: 'the version both started from' };
      const width = Math.max(0, ...d.written.map((w) => w.path.length));
      const one = d.files.length === 1 ? d.files[0] : 'FILE';
      return [
        ...d.written.map((w) => `${w.again ? 'Wrote again' : 'Wrote'} ${w.path.padEnd(width)}  ${what[w.side]}${w.again ? ' (it was there, as an earlier run wrote it)' : ''}${w.state !== 'ok' ? ' (its content is hidden: the placeholder is written)' : ''}`),
        ...d.notWritten.map((n) => `Not written: ${n.path} (${n.why}).`),
        `Your own file${d.files.length === 1 ? ` ${d.files[0]} is` : 's are'} not changed.`,
        'What to do next:',
        `  1. Make the version you want in ${one}, looking at the three files.`,
        `  2. Take the ${SIDE_NAMES.line}, ${SIDE_NAMES.proposal} and ${SIDE_NAMES.base} files away: orchard conflict write ${d.proposal} --remove (while the conflict is open, a read leaves them out and says so).`,
        `  3. Bring the folder to the line and keep your file: orchard checkout --at ${d.line} --mine ${one}`,
        `  4. Read it in: orchard read --line ${d.line} --reason "…"`,
        `  5. Close the conflict, so that it no longer waits: orchard proposal withdraw ${d.proposal}`,
      ].join('\n');
    },
  },
];

// A shelf (the private side line "shelf/PERSON/…") is read by its own builder only: the
// history commands refuse the shelf line of another builder (as "change show", "blame" and
// "line restore" do in commands/daily.mjs).
function ownShelfOnly(env, line) {
  const owner = shelfOwner(String(line || ''));
  if (owner === null) return;
  let mine = null;
  try {
    const k = registerOf(env.store).get((env.signer || env.needSigner()).keyId);
    mine = k ? k.person : null;
  } catch {
    mine = null;
  }
  if (owner !== mine) fail('NOT_ALLOWED', 'a shelf is read by its own builder only');
}

// The text of "diff": one line per file; a renamed file as "renamed  old -> new".
function diffText(d) {
  if (!d.files.length) return 'The two versions hold the same files.';
  const lines = d.files.map((f) => (f.what === 'renamed' ? `renamed  ${f.from} -> ${f.path}${f.before.hash !== f.after.hash ? `  (${f.score}% the same)` : ''}` : `${f.what.padEnd(8)} ${f.path}`));
  const word = (s) => (/^[\w./@:-]+$/.test(s) ? s : `"${s}"`);
  const renamed = d.files.find((f) => f.what === 'renamed' && f.before.hash !== f.after.hash);
  if (renamed) lines.push('', `To see the changed lines of a renamed file: orchard file diff ${word(renamed.path)} --from ${word(d.from)} --to ${word(d.to)}`);
  if (d.renames === 'exact only') lines.push('', `Renames with a changed content were not looked for: more than ${RENAME_LIMIT} × ${RENAME_LIMIT} pairs of deleted and added files (Git's rename limit). Only a file moved with the very same content is shown as renamed.`);
  return lines.join('\n');
}

const HISTORY = [
  {
    name: 'history',
    group: 'history',
    summary: 'Show the changes of a line, newest first, with who made them and why. It shows the main path of the line (as "git log --first-parent"): a merge is one change, and the changes it brought in from the merged line are not listed; a line under the list says how many were left out. With --all it shows every change of the history (as "git log"). When --limit cuts the list (20 when not given), a line under it says how many of how many are shown.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [AT, LIMIT, ALL_CHANGES],
    run(input, env) {
      ownShelfOnly(env, input.at);
      const at = input.at || 'main';
      const changes = history(env.store, at, { limit: input.limit || 20, all: Boolean(input.all) }).map((c) => (c.person ? { ...c, person: showPerson(env.store, c.person), name: showKeyName(env.store, { person: c.person, name: c.name }) } : c));
      // How many changes of the history the main path leaves out, and whether the limit cut
      // the list (only ids are counted).
      const counts = historyCounts(env.store, at);
      return { at, all: Boolean(input.all), changes, ...shownOf(changes.length, counts, Boolean(input.all)), counts, merged: input.all || !counts.complete ? 0 : counts.all - counts.main };
    },
    text: (d) => (d.changes.length ? [...d.changes.map((c) => `${c.change}\n  ${when(c.time)}  ${c.person || '?'}  ${count(c.files, 'file')}${c.kind ? `  (${c.kind})` : ''}${c.approvals ? `  ${count(c.approvals, 'approval')}` : ''}${c.folder ? `  [folder ${c.folder}]` : ''}${c.imported ? `  [Git author: ${c.imported.author}; ${c.imported.note}; signed by ${c.person}]` : ''}\n  ${firstLine(c.reason) || '(no reason)'}`), ...cutNote(d), ...mergedNote(d.merged)].join('\n') : `The line "${d.at}" has no changes.`),
  },
  {
    name: 'file show',
    group: 'history',
    summary: 'Show one file as it was at a version.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('path', 'the path of the file in the project (with "/")')],
    options: [AT, OUT],
    run(input, env) {
      const at = input.at || 'main';
      ownShelfOnly(env, at);
      // Through a link the server is asked, with your key: it judges the path with
      // the one read check, and a file that is not for your key is answered as a file that
      // is not there. (at: a line name.)
      const far = env.store.link ? fileFromServer(env.follow.link, input.path, at) : null;
      const f = far ? { state: far.state, mode: far.mode, hash: far.content, bytes: far.bytes } : fileAt(env.store, at, input.path);
      if (!f) fail('UNKNOWN', `there is no file "${String(input.path).slice(0, 200)}" at ${at}`);
      if (!f.bytes) fail(far ? 'HIDDEN_CONTENT' : 'NOT_LOCAL', far ? `the content of "${input.path}" was hidden by an admin; its bytes are not handed out` : `the content of "${input.path}" is not in this store`);
      if (input.out) return { path: input.path, at, state: f.state, mode: f.mode, content: f.hash, out: writeNew(input.out, f.bytes), bytes: f.bytes.length };
      if (!isText(f.bytes)) fail('USAGE', `"${input.path}" is not text; write it into a file instead: --out FILE`);
      return { path: input.path, at, state: f.state, mode: f.mode, content: f.hash, text: f.bytes.toString('utf8') };
    },
    text: (d) => (d.out ? `Wrote ${d.bytes} bytes of "${d.path}" into ${d.out}.${d.state !== 'ok' ? ' (Its content is hidden: the placeholder was written.)' : ''}` : d.text),
  },
  {
    name: 'file list',
    group: 'history',
    summary: 'List every file a line knows, with its colour: yellow live, red deleted, gray hidden.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [AT],
    run(input, env) {
      ownShelfOnly(env, input.at);
      return { at: input.at || 'main', files: colours(env.store, input.at || 'main').map((f) => (f.person ? { ...f, person: showPerson(env.store, f.person) } : f)) };
    },
    text: (d) => columns(d.files, [{ head: 'COLOUR', of: (f) => f.colour }, { head: 'PATH', of: (f) => f.path }, { head: 'BY', of: (f) => f.person || '?' }, { head: 'WHEN', of: (f) => when(f.time) }]).join('\n') || `The line "${d.at}" holds no files.`,
  },
  {
    name: 'file versions',
    group: 'history',
    summary: 'Show every version one file had on a line, with its colour.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('path', 'the path of the file in the project (with "/")')],
    options: [AT],
    run(input, env) {
      const at = input.at || 'main';
      ownShelfOnly(env, at);
      // A line, a named version or a change id (the one lookup). The file is followed across
      // renames (work/follow.mjs).
      const head = resolveAny(env.store, at);
      return { path: input.path, at, versions: versionsFollowing(env.store, head, input.path) };
    },
    text: (d) => (d.versions.length ? [`Versions of "${d.path}", newest first (yellow live, green older, red deleted, gray hidden):`, ...d.versions.map((v) => `  ${v.colour.padEnd(6)} ${v.change}  ${when(v.time)}  ${v.person || '?'}  ${firstLine(v.why, 50)}${v.path !== d.path ? `  (as "${v.path}")` : ''}${v.renamedFrom ? `  (renamed from "${v.renamedFrom.path}")` : ''}`)].join('\n') : `The line "${d.at}" never held "${d.path}".`),
  },
  {
    name: 'diff',
    group: 'history',
    summary: 'Show which files differ between two versions. A renamed file is one line, "renamed old -> new", as Git shows it.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('from', `the older version: ${VERSION_WORDS}`), arg('to', `the newer version: ${VERSION_WORDS}`)],
    options: [opt('no-renames', 'flag', `do not pair renamed files: a rename is shown as "deleted" and "added" (as git diff --no-renames); without it a deleted and an added file are one renamed file when their content is the same or at least ${RENAME_SCORE}% the same`)],
    run(input, env) {
      // The renames are paired among the files the reader may read only (work/follow.mjs).
      const d = filesBetween(env.store, input.from, input.to, { renames: !input['no-renames'] });
      return { from: input.from, to: input.to, files: d.files, renames: d.renames };
    },
    text: diffText,
  },
];

// The packet of a change from one line to another (see "propose").
function packetFrom(store, env, fromLine, toLine, reasonText, extra = {}, base = undefined) {
  const fromHead = headOf(store, fromLine);
  if (!fromHead) fail('UNKNOWN', `there is no line named "${fromLine}"`);
  const toHead = headOf(store, toLine);
  let on = base;
  // A line that is not there yet STARTS AT THE HEAD OF THE LINE THE WORK COMES FROM, as a new
  // branch does in Git: the change is built on that head and names no file, so the new line
  // holds the whole history of the other line, and later work from a line made off it can
  // be put together with it. (Before, such a change started the line from nothing: a first
  // change with no history, and the next proposal was refused as sharing no change.)
  if (on === undefined && !toHead) {
    const reason = reasonOf(store, reasonText, env, env.signer.keyId);
    return encodePacket({ storeId: store.id, ref: toLine, base: fromHead, author: env.signer.keyId, reason, entries: [], extra, flags: {} });
  }
  if (on === undefined) {
    on = sharedBase(store, toHead, fromHead);
    if (!on) fail('USAGE', `the lines "${fromLine}" and "${toLine}" share no change, so the door could not put them together. Offer the work on "${toLine}" itself: check out "${toLine}" (orchard checkout --at ${toLine}), put your files in, and read them in with --line ${toLine} (on a guarded line it waits for votes)`);
  }
  const entries = entriesBetween(store, on, fromHead);
  if (!entries.length) fail('NO_CHANGE', `"${fromLine}" holds nothing that "${toLine}" does not have already`);
  // Proof of possession (door/intake.mjs): the files of the line are in the store already.
  // This key vouches for each: it stands at that path at the head of the line it comes
  // from, and the key may read that path.
  vouch(store, env.signer.keyId, entries.filter((e) => e.hash).map((e) => [e.hash, fromHead, e.path]), env.now);
  const reason = reasonOf(store, reasonText, env, env.signer.keyId);
  return encodePacket({ storeId: store.id, ref: toLine, base: on, author: env.signer.keyId, reason, entries, extra, flags: {} });
}

const REVIEW = [
  {
    name: 'propose',
    group: 'review',
    summary: 'Offer the work of one line (your side line) as a change to another line (main).',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [
      opt('from', 'text', 'the line that holds the work', { need: true }),
      opt('to', 'text', 'the line the change goes to (default: main)'),
      opt('reason', 'text', 'why the change is made', { need: true }),
      opt('break-glass', 'text', 'land at once in an emergency, with this typed reason (code store; reviewed afterwards)'),
    ],
    run(input, env) {
      const to = input.to || 'main';
      const extra = input['break-glass'] !== undefined ? { k: 'break-glass' } : {};
      const base = input['break-glass'] !== undefined ? headOf(env.store, to) : undefined; // break-glass lands only on the head it was made for
      const packet = packetFrom(env.store, env, input.from, to, input.reason, extra, base);
      const payload = { packet: packet.bytes };
      if (input['break-glass'] !== undefined) payload.why = input['break-glass'];
      return propose(env.store, makeRequest(env.signer, 'propose', env.store.id, payload), env.now);
    },
    exit: (d) => (d.state === 'conflict' ? 2 : 0),
    text: (d) => answerLines(d).join('\n'),
  },
  {
    name: 'proposal change',
    group: 'review',
    summary: 'Change a proposal that waits for votes, to what a line holds now. Its votes start again.',
    who: 'the person who offered it',
    store: 'write',
    key: true,
    args: [arg('proposal', 'the proposal id (p_…)')],
    options: [opt('from', 'text', 'the line that holds the new version of the work', { need: true }), opt('reason', 'text', 'a new reason (default: the reason it has)')],
    run(input, env) {
      const store = env.store;
      const p = proposalOf(store, needId(input.proposal, 'proposal', 'a proposal id'));
      if (!p) fail('UNKNOWN', `there is no proposal ${input.proposal}`);
      const fromHead = headOf(store, input.from);
      if (!fromHead) fail('UNKNOWN', `there is no line named "${input.from}"`);
      const entries = entriesBetween(store, p.packet.base, fromHead);
      if (!entries.length) fail('NO_CHANGE', `"${input.from}" holds nothing that the proposal was built on does not have already`);
      // Proof of possession, as in "propose": the files stand at the head of that line.
      vouch(store, env.signer.keyId, entries.filter((e) => e.hash).map((e) => [e.hash, fromHead, e.path]), env.now);
      const reason = input.reason ? reasonOf(store, input.reason, env, env.signer.keyId) : p.packet.reason;
      const packet = encodePacket({ storeId: store.id, ref: p.packet.ref, base: p.packet.base, author: env.signer.keyId, reason, entries, extra: Object.fromEntries(Object.entries(p.packet.extra).filter(([k]) => k !== 'k')), flags: p.packet.flags });
      return revise(store, makeRequest(env.signer, 'revise', store.id, { proposal: idToBytes(p.id, 'proposal'), packet: packet.bytes, at: env.now }), env.now);
    },
    text: (d) => `Proposal ${d.proposal} is at version ${d.version} now${d.votesRemoved ? `; ${count(d.votesRemoved, 'vote')} of the version before no longer count` : ''}.`,
  },
  {
    name: 'vote',
    group: 'review',
    summary: 'Vote yes or no on a proposal that waits for votes.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('proposal', 'the proposal id (p_…)'), arg('verdict', 'yes or no')],
    options: [opt('note', 'text', 'a short note (at most 200 characters)')],
    run(input, env) {
      if (input.verdict !== 'yes' && input.verdict !== 'no') fail('USAGE', 'a vote is "yes" or "no"');
      const p = proposalOf(env.store, needId(input.proposal, 'proposal', 'a proposal id'));
      if (!p) fail('UNKNOWN', `there is no proposal ${input.proposal}`);
      const request = makeRequest(env.signer, 'vote', env.store.id, { proposal: idToBytes(p.id, 'proposal'), packet: idToBytes(p.packetId, 'proposal'), version: p.version, round: p.round, verdict: input.verdict, note: input.note || '' });
      // What the vote was on, when the proposal starts a line (kit.mjs startsOf).
      const starts = startsOf(env, p.packet, readableFor(env));
      const out = vote(env.store, request, env.now);
      return starts ? { ...out, starts } : out;
    },
    text: (d) => [`Proposal ${d.proposal} is ${d.state} now.`, ...(d.starts ? [`The proposal ${d.starts.says}.`, ...startsFileLines(d.starts)] : []), ...(d.tally ? [`Yes: ${d.tally.yes.join(', ') || '(none)'}; no: ${d.tally.no.join(', ') || '(none)'}; needed: ${d.tally.needed}.`] : []), ...(d.change ? [`It landed as change ${d.change}.`] : []), ...(d.why ? [`Why: ${d.why}`] : [])].join('\n'),
  },
  {
    name: 'proposal withdraw',
    group: 'review',
    summary: 'Take back a proposal that waits for votes; or close a proposal in conflict, once you have solved the conflict (made the file on the line and read it in).',
    who: 'the person who offered it, or an admin',
    store: 'write',
    key: true,
    args: [arg('proposal', 'the proposal id (p_…)')],
    options: [],
    run(input, env) {
      const out = withdraw(env.store, makeRequest(env.signer, 'withdraw', env.store.id, { proposal: idToBytes(needId(input.proposal, 'proposal', 'a proposal id'), 'proposal'), at: env.now }), env.now);
      // The files of a closed conflict are named only as far as the reader may read them.
      const keep = (list) => viewOf(env.store).keep(list || [], (p) => p);
      if (out.conflictFiles) out.conflictFiles = keep(out.conflictFiles);
      if (out.together) out.together = { ...out.together, files: keep(out.together.files) };
      return out;
    },
    text: (d) => [d.was === 'conflict' ? `The conflict of proposal ${d.proposal} is closed: it no longer waits. What you read into the line stays as it landed.` : `Proposal ${d.proposal} was taken back.`, ...(d.was === 'conflict' ? solvedLines(d) : []), 'The very same change cannot be offered again: the door gives its old answer. Offer it again with another reason text.', ...answerLines({ state: 'none', alerts: d.alerts }).slice(1)].join('\n'),
  },
  {
    name: 'proposal list',
    group: 'review',
    summary: 'List what waits: proposals that wait for votes or are in conflict, and owed reviews.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      const register = registerOf(env.store);
      const rules = rulesOf(env.store);
      // Those that wait for votes, then those in conflict: a stored conflict waits for its
      // proposer until it is closed (proposal withdraw), as "proposal show" says.
      const waiting = [...openProposals(env.store).filter(Boolean), ...conflictProposals(env.store)];
      const proposals = waiting.map((p) => withStart(env, p, proposalView(env.store, register, rules, p)));
      const reviews = openReviews(env.store).map((r) => ({ ...r, overdue: overdueOf(env.store, register, r.person, env.now).some((o) => o.change === r.change) }));
      return { proposals, reviews };
    },
    text: (d) =>
      [
        d.proposals.length ? 'Proposals that wait:' : 'No proposal waits.',
        ...d.proposals.map((p) => `  ${p.proposal}  ${p.state}  on "${p.line}" by ${p.by}  ${p.starts ? p.starts.says : count(p.files, 'file')}${p.tally ? `  yes ${p.tally.yes.length} of ${p.tally.needed}` : ''}${p.deadline ? `  until ${when(p.deadline)}` : ''}\n    ${firstLine(p.reason)}${p.next ? `\n    Next: ${p.next}` : ''}`),
        d.reviews.length ? 'Changes that wait for a review by another person:' : 'No review is owed.',
        ...d.reviews.map((r) => `  ${r.change}  ${r.why}  by ${r.person}  due ${when(r.due)}${r.overdue ? '  OVERDUE' : ''}`),
      ].join('\n'),
  },
  {
    name: 'proposal show',
    group: 'review',
    summary: 'Show one proposal: its files, its votes, and how the count stands.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('proposal', 'the proposal id (p_…)')],
    options: [],
    run(input, env) {
      const p = proposalOf(env.store, needId(input.proposal, 'proposal', 'a proposal id'));
      if (!p) fail('UNKNOWN', `there is no proposal ${input.proposal}`);
      const register = registerOf(env.store);
      // Who looks, when a key is at hand (the command needs none): only for the notes of the
      // votes on a change of an AI actor (proposalView). With no key they are held back.
      let asker = null;
      const author = register.get(p.packet.author);
      if (author && author.kind === 'actor') {
        try {
          asker = register.get(env.needSigner().keyId) || null;
        } catch (err) {
          if (!(err instanceof OrchardError) || err.code === 'FAULT') throw err;
        }
      }
      return withStart(env, p, proposalView(env.store, register, rulesOf(env.store), p, true, asker));
    },
  },
  {
    name: 'proposal tick',
    group: 'review',
    summary: 'Let time pass: a round of voting that ran out opens a second round, or the proposal is rejected.',
    who: WHO.anyone,
    store: 'write',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      return { changed: tick(env.store, env.now) };
    },
    text: (d) => (d.changed.length ? d.changed.map((c) => `Proposal ${c.proposal}: ${c.state}${c.state === 'held' ? ` (round ${c.round})` : ''}.`).join('\n') : 'Nothing ran out.'),
  },
  {
    name: 'review',
    group: 'review',
    summary: 'Review a change that landed without votes: ok or not-ok.',
    who: 'another person (for break-glass: one who holds the code right)',
    store: 'write',
    key: true,
    args: [arg('change', 'the change id (c_…)'), arg('verdict', 'ok or not-ok')],
    options: [opt('note', 'text', 'a note; needed for not-ok: say what is wrong')],
    run(input, env) {
      return review(env.store, makeRequest(env.signer, 'review', env.store.id, { change: idToBytes(needId(input.change, 'change', 'a change id'), 'change'), verdict: input.verdict, note: input.note || '', at: env.now }), env.now);
    },
    text: (d) => [d.state === 'done' ? `The review of ${d.change} is done.` : `Your review of ${d.change} is written down; the review is still owed.`, ...answerLines({ state: 'none', alerts: d.alerts }).slice(1)].join('\n'),
  },
  {
    name: 'undo',
    group: 'review',
    summary: 'Move a line back one step. Nothing is erased. The files of your working folder stay as they are; "orchard checkout" brings the folder to the line.',
    who: 'a person (the owner on a guarded line)',
    store: 'write',
    key: true,
    // Outside a working folder it asks for --line; it never takes main by itself (kit.mjs).
    changesLine: true,
    args: [],
    options: [LINE],
    run(input, env) {
      const ref = input.line || 'main';
      const head = headOf(env.store, ref);
      return undo(env.store, makeRequest(env.signer, 'undo', env.store.id, { ref, expect: head ? idToBytes(head, 'change') : null }), env.now);
    },
    // An undo moves the line, never the files of a working folder: the one next step is said.
    text: (d) => [`The line "${d.ref}" went back from ${d.from} to ${d.to}.`, `Your working folder still holds the files of before. To bring it to the line: orchard checkout --at ${d.ref}`, ...answerLines({ state: 'none', alerts: d.alerts }).slice(1)].join('\n'),
  },
  {
    name: 'redo',
    group: 'review',
    summary: 'Bring back what the newest undo of a line took away. The files of your working folder stay as they are; "orchard checkout" brings the folder to the line.',
    who: WHO.owner,
    store: 'write',
    key: true,
    // Outside a working folder it asks for --line; it never takes main by itself (kit.mjs).
    changesLine: true,
    args: [],
    options: [LINE],
    run(input, env) {
      const ref = input.line || 'main';
      const head = headOf(env.store, ref);
      return redo(env.store, makeRequest(env.signer, 'redo', env.store.id, { ref, expect: head ? idToBytes(head, 'change') : null }), env.now);
    },
    text: (d) => [`The line "${d.ref}" went forward from ${d.from} to ${d.to}.`, `Your working folder still holds the files of before. To bring it to the line: orchard checkout --at ${d.ref}`, ...answerLines({ state: 'none', alerts: d.alerts }).slice(1)].join('\n'),
  },
];

const alertsText = (d) => answerLines({ state: 'none', alerts: d.alerts }).slice(1);

const HIDDEN = [
  {
    name: 'hide',
    group: 'hidden',
    summary: 'Hide one content: its bytes leave the store, a sealed copy stays for the admins.',
    who: WHO.admin,
    store: 'write',
    key: true,
    // A path is understood from where you stand in the working folder (kit.mjs).
    folderPaths: ['content', 'keep'],
    args: [arg('content', 'the content id (f_…), or the path of a file on the line --at')],
    options: [AT, opt('why', 'text', 'why it is hidden (8 to 500 characters; never repeat what is hidden)', { need: true }), PRIORITY, opt('keep', 'list', 'a content (id or path) that shares text with it and stays readable (give it once for each)')],
    run(input, env) {
      const at = input.at || 'main';
      const id = contentOf(env.store, input.content, at);
      const keep = (input.keep || []).map((k) => idToBytes(contentOf(env.store, k, at), 'content'));
      const payload = { content: idToBytes(id, 'content'), why: input.why, priority: priorityOf(input.priority), at: env.now };
      if (keep.length) payload.keep = keep;
      return hide(env.store, makeRequest(env.signer, 'hide', env.store.id, payload), env.now);
    },
    text: (d) => [d.already ? `The content ${d.content} was ${d.state} already.` : `Hid the content ${d.content} (${d.size} bytes), sealed for ${count(d.sealedFor, 'admin')}.`, ...(d.alsoHolds && d.alsoHolds.length ? [`Other contents hold half or more of its text: ${d.alsoHolds.join(', ')}. They are still readable; hide them too, or name them with --keep.`] : []), ...alertsText(d)].join('\n'),
  },
  {
    name: 'hide plan',
    group: 'hidden',
    summary: 'Show what a hide would do, without doing it: where the content stands, what shares its text.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    folderPaths: ['content', 'keep'],
    args: [arg('content', 'the content id (f_…), or the path of a file on the line --at')],
    options: [AT, opt('keep', 'list', 'a content (id or path) that shares text with it and stays readable (give it once for each)')],
    run(input, env) {
      const at = input.at || 'main';
      const plan = hidePlan(env.store, contentOf(env.store, input.content, at), (input.keep || []).map((k) => contentOf(env.store, k, at)));
      // Where the content stands: only the places the reader of this computer may read.
      return { ...plan, paths: viewOf(env.store).keep(plan.paths, (p) => p) };
    },
  },
  {
    name: 'sweep',
    group: 'hidden',
    summary: 'Move to gray the files of a line that were deleted more than some days ago.',
    who: WHO.admin,
    store: 'write',
    key: true,
    args: [],
    options: [LINE, opt('days', 'number', 'how many days a file must have been deleted', { need: true }), opt('why', 'text', 'why (8 to 500 characters)', { need: true }), PRIORITY],
    run(input, env) {
      return sweep(env.store, makeRequest(env.signer, 'sweep', env.store.id, { ref: input.line || 'main', days: input.days, why: input.why, priority: priorityOf(input.priority), at: env.now }), env.now);
    },
    text: (d) => [`Moved to gray: ${count(d.hidden.length, 'file')}.`, ...d.hidden.map((f) => `  ${f.path}`), ...d.stay.map((s) => `Stays red: ${s.path} (${s.why}).`), ...alertsText(d)].join('\n'),
  },
  {
    name: 'sweep plan',
    group: 'hidden',
    summary: 'Show what a sweep would do, without doing it.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [LINE, opt('days', 'number', 'how many days a file must have been deleted', { need: true })],
    run(input, env) {
      const plan = sweepPlan(env.store, input.line || 'main', input.days, env.now);
      const view = viewOf(env.store);
      return { hide: view.keep(plan.hide), stay: view.keep(plan.stay) };
    },
    text: (d) => [`A sweep would move to gray: ${count(d.hide.length, 'file')}.`, ...d.hide.map((f) => `  ${f.path}`), ...d.stay.map((s) => `Would stay red: ${s.path} (${s.why}).`)].join('\n'),
  },
  {
    name: 'purge ask',
    group: 'hidden',
    summary: 'Ask for the purge of a hidden content (step one of two; another admin agrees).',
    who: WHO.admin,
    store: 'write',
    key: true,
    args: [arg('content', 'the content id (f_…) of hidden content')],
    options: [opt('why', 'text', 'why it must go for good (8 to 500 characters)', { need: true })],
    run(input, env) {
      return askPurge(env.store, makeRequest(env.signer, 'purge-ask', env.store.id, { content: idToBytes(needId(input.content, 'content', 'a content id'), 'content'), why: input.why, at: env.now }), env.now);
    },
    text: (d) => [`Asked for the purge of ${d.content}. The ask has the number ${d.ask}.`, `Another admin agrees with: orchard purge ${d.content} --ask ${d.ask}`, ...alertsText(d)].join('\n'),
  },
  {
    name: 'purge',
    group: 'hidden',
    summary: 'Agree to an ask for a purge (step two): the sealed copy is gone for good.',
    who: 'a second admin (not the one who asked)',
    store: 'write',
    key: true,
    args: [arg('content', 'the content id (f_…)')],
    options: [opt('ask', 'number', 'the number of the ask you agree to, as "purge ask" printed it', { need: true })],
    run(input, env) {
      return purge(env.store, makeRequest(env.signer, 'purge', env.store.id, { content: idToBytes(needId(input.content, 'content', 'a content id'), 'content'), ask: input.ask, at: env.now }), env.now);
    },
    text: (d) => [d.already ? `The content ${d.content} was purged already.` : `Purged the content ${d.content}. Only its id stays.`, ...alertsText(d)].join('\n'),
  },
  {
    name: 'hidden list',
    group: 'hidden',
    summary: 'Show the hidden queue: every hidden or purged content, oldest first. Only for an admin, with the admin\'s own key.',
    who: WHO.admin,
    store: 'read',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      needAdmin(env.store, env.signer.keyId, 'the hidden queue');
      const register = registerOf(env.store);
      return { hidden: grayQueue(env.store).map((e) => ({ content: e.content, state: e.state, priority: PRIORITIES[e.priority] || e.priority, size: e.size, by: personOf(env.store, register, e.by), time: e.time, why: e.why, purgeAsked: e.asked ? { by: personOf(env.store, register, e.asked.by), ask: e.asked.seq } : null, copies: stillHolding(env.store, e.content).length })) };
    },
    // copies: the caches and seeds that have not yet reported a hidden list made after this
    // hide or purge: until that number is 0, a copy may still hold the bytes.
    text: (d) => (d.hidden.length ? d.hidden.map((e) => `${e.content}  ${e.state}  ${e.priority}  by ${e.by}  ${when(e.time)}${e.purgeAsked ? `  purge asked (number ${e.purgeAsked.ask}) by ${e.purgeAsked.by}` : ''}  copies that still hold it: ${e.copies}\n  ${firstLine(e.why)}`).join('\n') : 'Nothing is hidden in this store.'),
  },
  {
    name: 'hidden read',
    group: 'hidden',
    summary: 'Open the sealed copy of one hidden content with your vault key, into a new file. It is never shown on the screen.',
    who: WHO.admin,
    store: 'read',
    key: true,
    args: [arg('content', 'the content id (f_…) of hidden content, as "hidden list" shows it')],
    options: [PLAIN_OUT, opt('vault', 'text', 'the name of your vault key file (default: your key name followed by ".vault")')],
    run(input, env) {
      const id = needId(input.content, 'content', 'a content id');
      const out = env.plainFile(input.out);
      const bytes = readHidden(env.store, id, env.signer.keyId, env.vaultKeyOf(input.vault || `${env.keyName}.vault`));
      return { content: id, out: writeNew(out, bytes), bytes: bytes.length };
    },
    text: (d) => `Wrote the hidden content ${d.content} (${d.bytes} bytes) into ${d.out}. Keep the file to yourself, and delete it when you are done.`,
  },
  {
    name: 'secret list',
    group: 'hidden',
    summary: 'List the masked secrets: where, which rule, when. Never a value. Only for an admin, with the admin\'s own key.',
    who: WHO.admin,
    store: 'read',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      needAdmin(env.store, env.signer.keyId, 'the list of masked secrets');
      const register = registerOf(env.store);
      return { secrets: listSecrets(env.store).map((s) => ({ ...s, who: personOf(env.store, register, s.who) })) };
    },
    text: (d) => (d.secrets.length ? d.secrets.map((s) => `${String(s.seq).padStart(5)}  ${s.dropped ? 'dropped' : `sealed for ${count(s.sealedFor.length, 'admin')}`}  ${s.rule}  ${s.path}:${s.line}  ${when(s.time)}`).join('\n') : 'No secret was masked in this store.'),
  },
  {
    name: 'secret read',
    group: 'hidden',
    summary: 'Open the sealed value of one masked secret with your vault key, into a new file. It is never shown on the screen.',
    who: WHO.admin,
    store: 'read',
    key: true,
    args: [arg('number', 'the number of the secret, as "secret list" shows it')],
    options: [opt('vault', 'text', 'the name of your vault key file (default: your key name followed by ".vault")'), PLAIN_OUT],
    run(input, env) {
      const seq = Number(input.number);
      if (!Number.isSafeInteger(seq) || seq < 1) fail('USAGE', `"${input.number}" is not the number of a secret; see "orchard secret list"`);
      const out = env.plainFile(input.out);
      const value = readSealedSecret(env.store, seq, env.signer.keyId, env.vaultKeyOf(input.vault || `${env.keyName}.vault`));
      return { number: seq, out: writeNew(out, value), bytes: value.length };
    },
    text: (d) => `Wrote the value of secret ${d.number} (${d.bytes} bytes) into ${d.out}. Keep the file to yourself, and delete it when you are done.`,
  },
  {
    name: 'secret drop',
    group: 'hidden',
    summary: 'Drop the sealed value of one masked secret. Two admins sign the one request.',
    who: WHO.admins,
    store: 'write',
    key: true,
    args: [arg('number', 'the number of the secret, as "secret list" shows it')],
    options: [opt('why', 'text', 'why (8 to 500 characters)', { need: true }), ALSO],
    run(input, env) {
      const seq = Number(input.number);
      if (!Number.isSafeInteger(seq) || seq < 1) fail('USAGE', `"${input.number}" is not the number of a secret; see "orchard secret list"`);
      const signers = [env.signer, ...(input.also || []).map((n) => env.signerOf(n))];
      return dropSecret(env.store, makeRequest(signers, 'secret-drop', env.store.id, { seq, why: input.why, at: env.now }), env.now);
    },
    text: (d) => [d.already ? `The sealed value of secret ${d.seq} was dropped already.` : `Dropped the sealed value of secret ${d.seq}. The record that there was one stays.`, ...alertsText(d)].join('\n'),
  },
];

// Said by the public release path wherever something can be sent.
const SENT_FOR_GOOD = 'What was sent cannot be taken back: "publish withdraw" only stops further sending, and a withdrawn version is not released again.';

// Whether a release is sent now, and if not, every reason why. A version (a content at a
// path) is sent only when its VERSION state is public (publicVersionState, judged over all
// its releases), the release itself is public, and the path is on (as publicNow decides).
// Returns { sentNow, why: [{ what, says, until? }] }.
function sendingOf(store, r, on, now) {
  const why = [];
  const own = publicStateOf(store, r, now);
  const version = publicVersionState(store, r.content, r.path, now);
  if (own === 'withdrawn') why.push({ what: 'withdrawn', says: 'this release was withdrawn; this exact version is not sent again' });
  else if (version && version.state === 'withdrawn') why.push({ what: 'version-withdrawn', says: `another release of this exact version (${version.release.release}) was withdrawn; the version is not sent again` });
  if (own === 'released') why.push({ what: 'waits-approval', says: 'it waits for the approval of another person who holds the right "publish"' });
  if (own === 'waits-third' || (own !== 'withdrawn' && version && version.state === 'waits-third')) why.push({ what: 'waits-third', says: 'it waits for the third approver (the right "publish-third")' });
  if (own === 'not-yet' || (version && version.state === 'not-yet' && own !== 'withdrawn')) {
    const until = Math.max(r.approved ? r.approved.notBefore : 0, version && version.state === 'not-yet' ? version.notBefore : 0);
    why.push({ what: 'not-before', says: `it waits for its "not before" time, ${when(until)}`, until });
  }
  if (!on) why.push({ what: 'switched-off', says: 'the public release path is switched off ("publish.on" in the rule book)' });
  const sentNow = on && own === 'public' && version !== null && version.state === 'public';
  return { sentNow, why: sentNow ? [] : why };
}

const RELEASE = [
  {
    name: 'release',
    group: 'release',
    summary: 'Release a labelled change into this store: made from tighter material, kept here on purpose.',
    who: 'a person who holds the right release-notes or release-internal',
    store: 'write',
    key: true,
    args: [arg('proposal', 'the proposal id (p_…) of the labelled change', { need: false })],
    options: [opt('packet', 'path', 'a file that holds the bytes of the change (instead of a proposal id)'), opt('why', 'text', 'why this may be kept in this store (a typed reason)', { need: true })],
    run(input, env) {
      let bytes;
      if (input.packet) {
        try {
          bytes = fs.readFileSync(input.packet);
        } catch (err) {
          fail('USAGE', `the file ${input.packet} cannot be read (${err.code})`);
        }
      } else if (input.proposal) {
        const p = proposalOf(env.store, needId(input.proposal, 'proposal', 'a proposal id'));
        if (!p) fail('UNKNOWN', `there is no proposal ${input.proposal}`);
        bytes = encodePacket(p.packet).bytes;
      } else fail('USAGE', 'say which change to release: its proposal id, or --packet FILE');
      return release(env.store, makeRequest(env.signer, 'release', env.store.id, { packet: bytes, why: input.why, at: env.now }), env.now);
    },
    text: (d) => [d.already ? `The change ${d.packet} was released already.` : `Released the change ${d.packet} (made from ${d.cls} material) for this store. It still goes through every other rule of the door.`, ...alertsText(d)].join('\n'),
  },
  {
    name: 'publish release',
    group: 'release',
    summary: `Step 1 of the public release path: release one exact version of one file for publishing. ${SENT_FOR_GOOD}`,
    who: 'a person who holds the right release-notes or release-internal',
    store: 'write',
    key: true,
    args: [arg('path', 'the path of the file on the line')],
    // What is released here may leave the company for good, so the line is named or it is
    // main; it does not follow the line of the working folder.
    options: [opt('line', 'text', 'the line (default: main; it does not follow the line of the working folder, because what is released may leave the company)'), opt('item', 'text', 'what kind of item it is, in one word (such as promo, press, logo)', { need: true }), opt('batch', 'text', 'the campaign it belongs to, in one word'), opt('why', 'text', 'why it may be made public (a typed reason)', { need: true })],
    run(input, env) {
      const ref = input.line || 'main';
      const f = fileAt(env.store, ref, input.path);
      if (!f) fail('UNKNOWN', `there is no file "${String(input.path).slice(0, 200)}" on "${ref}"`);
      const payload = { ref, path: input.path, content: idToBytes(f.hash, 'content'), kind: input.item, why: input.why, at: env.now };
      if (input.batch !== undefined) payload.batch = input.batch;
      return releaseForPublishing(env.store, makeRequest(env.signer, 'publish-release', env.store.id, payload), env.now);
    },
    text: (d) => [d.already ? `This was released already: ${d.release}.` : `Released for publishing: ${d.release}.`, ...(d.state && !d.already ? [`Another person who holds the right "publish" approves it with: orchard publish approve ${d.release}${d.needsThird ? '  (then a third person, with the right "publish-third")' : ''}`] : []), SENT_FOR_GOOD, ...alertsText(d)].join('\n'),
  },
  {
    name: 'publish approve',
    group: 'release',
    summary: `Step 2 (or 3) of the public release path: approve releases for publishing. ${SENT_FOR_GOOD}`,
    who: 'another person, who holds the right publish (or publish-third)',
    store: 'write',
    key: true,
    args: [arg('release', 'the release id (r_…); give one or more', { many: true })],
    options: [opt('batch', 'text', 'the campaign every release named belongs to'), opt('not-before', 'time', 'nothing of these releases is sent before this time (a date such as 2027-01-31T09:00:00Z)')],
    run(input, env) {
      const payload = { releases: input.release.map((r) => idToBytes(needId(r, 'record', 'a release id'), 'record')), at: env.now };
      if (input.batch !== undefined) payload.batch = input.batch;
      if (input['not-before'] !== undefined) payload.not_before = input['not-before'];
      return approvePublishing(env.store, makeRequest(env.signer, 'publish-approve', env.store.id, payload), env.now);
    },
    text: (d) => [...d.approved.map((a) => `${a.release}: ${a.step === 'third' ? 'third approval' : 'approved'}; now ${a.state}.`), SENT_FOR_GOOD, ...alertsText(d)].join('\n'),
  },
  {
    name: 'publish withdraw',
    group: 'release',
    summary: 'Withdraw a release for publishing: nothing more of it is sent.',
    who: 'a person who released or approved it, the owner or an admin',
    store: 'write',
    key: true,
    args: [arg('release', 'the release id (r_…)')],
    options: [opt('why', 'text', 'why (a typed reason)', { need: true })],
    run(input, env) {
      return withdrawPublishing(env.store, makeRequest(env.signer, 'publish-withdraw', env.store.id, { release: idToBytes(needId(input.release, 'record', 'a release id'), 'record'), why: input.why, at: env.now }), env.now);
    },
    text: (d) => [d.already ? `${d.release} was withdrawn already.` : `Withdrew ${d.release}. What was sent before cannot be called back.`, ...alertsText(d)].join('\n'),
  },
  {
    name: 'publish list',
    group: 'release',
    summary: 'List the releases for publishing: the state of each, and whether its version is sent now, and if not, why.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      const register = registerOf(env.store);
      const on = rulesOf(env.store)['publish.on'];
      return { on, releases: publicReleases(env.store).map((r) => ({ release: r.release, state: publicStateOf(env.store, r, env.now), ...sendingOf(env.store, r, on, env.now), line: r.ref, path: r.path, content: r.content, kind: r.kind, batch: r.batch, cls: r.cls, by: personOf(env.store, register, r.by), time: r.time, approvedBy: r.approved ? personOf(env.store, register, r.approved.by) : null, notBefore: r.approved ? r.approved.notBefore : null })) };
    },
    text: (d) => [`The public release path is ${d.on ? 'ON' : 'off (nothing is sent; "publish.on" in the rule book)'}.`, ...(d.releases.length ? d.releases.map((r) => `${r.release}  ${r.state}  ${r.kind}  ${r.path} on "${r.line}"  by ${r.by}${r.approvedBy ? `, approved by ${r.approvedBy}` : ''}\n  ${r.sentNow ? 'Sent now.' : `Not sent now: ${r.why.map((x) => x.says).join('; ')}.`}`) : ['No release for publishing.'])].join('\n'),
  },
];

const AUDIT = [
  {
    name: 'audit anchor',
    group: 'audit',
    summary: 'Sign the ends of all logs (an anchor), keep it in the store and in your outside copy.',
    who: WHO.auditor,
    store: 'write',
    key: true,
    args: [],
    options: [{ ...COPY, need: true }],
    run(input, env) {
      const out = anchor(env.store, anchorRequest(env.store, env.signer, env.now), env.now);
      appendAnchorCopy(input.copy, out.anchor);
      return { number: out.number, logs: out.logs, copy: input.copy };
    },
    text: (d) => `Anchor number ${d.number} (${count(d.logs, 'log')}) is kept in the store and added to ${d.copy}.\nKeep that file where admin keys do not work.`,
  },
  {
    name: 'audit read',
    group: 'audit',
    summary: 'Read the rows of one log as the auditor. The read itself is written down.',
    who: WHO.auditor,
    store: 'write',
    key: true,
    args: [arg('log', 'the name of the log, such as admin, keys, changes, outbound')],
    options: [AFTER, LIMIT],
    run(input, env) {
      const r = auditRead(env.store, makeRequest(env.signer, 'audit-read', env.store.id, { log: input.log, after: input.after || 0, limit: input.limit || 500 }), env.now);
      return { log: r.log, head: r.head, rows: r.rows.map((row) => ({ seq: row.seq, key: row.key, bytes: row.body.length, body: row.body, ...(r.log === 'admin' ? { row: decodeAdmin(row.body) } : {}) })) };
    },
    text: (d) => [`The log "${d.log}" has ${count(d.head, 'row')}. Shown: ${d.rows.length}.`, ...d.rows.map((r) => `${String(r.seq).padStart(6)}  ${r.row ? `${when(r.row.time)}  ${r.row.act}` : `${r.key}  ${r.bytes} bytes`}`)].join('\n'),
  },
  {
    name: 'audit check',
    group: 'audit',
    summary: 'Check every log against every anchor (the store\'s, and those of your outside copy).',
    who: WHO.anyone,
    store: 'write',
    key: false,
    args: [],
    options: [COPY],
    run(input, env) {
      if (input.copy) copyToCheck(input.copy); // a named copy must be there (see copyToCheck)
      const r = checkTheLogs(env.store, env.now, input.copy || null);
      return { ok: r.ok, problems: r.problems };
    },
    exit: (d) => (d.ok ? 0 : 3),
    text: (d) => (d.ok ? 'Every log is as its anchors say.' : ['THE LOGS DO NOT MATCH THEIR ANCHORS. The owner and the auditor are told.', ...d.problems.map((p) => `  ${p}`)].join('\n')),
  },
  {
    name: 'admin log',
    group: 'audit',
    summary: 'Show the admin log: every act of the short list, with who did it and who is told.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [AFTER, LIMIT],
    run(input, env) {
      const register = registerOf(env.store);
      return { rows: adminRows(env.store, { after: input.after || 0, limit: input.limit || 1000 }).map((r) => ({ ...r, by: r.by.map((k) => personOf(env.store, register, k)) })) };
    },
    text: (d) => (d.rows.length ? d.rows.map((r) => `${String(r.seq).padStart(6)}  ${when(r.time)}  ${r.act}  by ${r.by.join(', ') || 'the program'}${r.alerts.length ? `  alerts: ${r.alerts.join(', ')} to ${r.to.join(', ')}` : ''}`).join('\n') : 'The admin log is empty.'),
  },
  {
    name: 'admin summary',
    group: 'audit',
    summary: 'A short summary of the admin log for the owner: how often each act happened, and by whom.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [AFTER],
    run(input, env) {
      const register = registerOf(env.store);
      const s = adminSummary(env.store, input.after || 0);
      const persons = {};
      for (const [k, n] of Object.entries(s.keys)) persons[personOf(env.store, register, k)] = (persons[personOf(env.store, register, k)] || 0) + n;
      // What is late: regular reviews and uses of the emergency path.
      return { rows: s.rows, alerts: s.alerts, acts: s.acts, persons, late: lateNow(env.store, env.now) };
    },
    text: (d) => [
      `${count(d.rows, 'row')}, ${count(d.alerts, 'alert')}.`,
      'Acts:',
      ...Object.entries(d.acts).map(([a, n]) => `  ${a}: ${n}`),
      'By:',
      ...Object.entries(d.persons).map(([p, n]) => `  ${p}: ${n}`),
      ...(d.late && (d.late.reviews.length || d.late.emergencies.length)
        ? ['Late:', ...d.late.reviews.map((r) => `  review of ${r.kind} (${r.place}), reviewer ${r.reviewer}, open since ${new Date(r.asked).toISOString().slice(0, 10)}: ${r.id}`), ...d.late.emergencies.map((u) => `  emergency use by ${u.by} on the key ${u.key}, undecided since ${new Date(u.asked).toISOString().slice(0, 10)}: ${u.id}`)]
        : []),
    ].join('\n'),
  },
  {
    name: 'outbound log',
    group: 'audit',
    summary: 'Show the outbound log: everything sent through an outside door, and every refusal.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [AFTER, LIMIT],
    run(input, env) {
      const register = registerOf(env.store);
      return { rows: outboundRows(env.store, { after: input.after || 0, limit: input.limit || 1000 }).map((r) => ({ ...r, person: r.key ? personOf(env.store, register, r.key) : null })) };
    },
    text: (d) => (d.rows.length ? d.rows.map((r) => `${String(r.seq).padStart(6)}  ${when(r.time)}  ${r.what}  door ${r.door}  ${r.person || '(no key)'}${r.what === 'refuse' ? `  guard ${r.guard} (${r.code})` : `  ${r.about.bytes ?? 0} bytes`}`).join('\n') : 'Nothing was sent or refused.'),
  },
];

const ALERTS = [
  {
    name: 'alerts',
    group: 'alerts',
    summary: 'Show the alerts meant for you (owner, auditor, admins) that you have not marked as seen.',
    who: WHO.alerts,
    store: 'read',
    key: true,
    args: [],
    options: [opt('all', 'flag', 'also the alerts you marked as seen')],
    run(input, env) {
      const register = registerOf(env.store);
      const r = alertsFor(env.store, env.signer.keyId, seenFileOf(env.keysDir, env.keyName), { all: Boolean(input.all) });
      return { ...r, alerts: r.alerts.map((a) => ({ ...a, by: a.by.map((k) => personOf(env.store, register, k)) })) };
    },
    text: (d) => {
      if (!d.roles.length) return 'Alerts go to the owner, the auditor and the admins. Your key holds none of these roles.';
      if (!d.alerts.length) return `No new alert for you (${d.roles.join(', ')}). ${d.seen} of ${count(d.total, 'alert')} marked as seen.`;
      return [...d.alerts.map((a) => `${String(a.seq).padStart(6)}  ${when(a.time)}  ${a.alerts.join(', ')}  (${a.act} by ${a.by.join(', ') || 'the program'})${a.seen ? '  seen' : ''}`), `Mark them as seen: orchard alerts seen <number> …  (or --all)`].join('\n');
    },
  },
  {
    name: 'alerts seen',
    group: 'alerts',
    summary: 'Mark alerts as seen. This is kept in your key folder, never in the store.',
    who: WHO.alerts,
    store: 'read',
    key: true,
    args: [arg('number', 'the number of an alert, as "orchard alerts" shows it; give one or more', { need: false, many: true })],
    options: [opt('all', 'flag', 'every alert meant for you')],
    run(input, env) {
      const file = seenFileOf(env.keysDir, env.keyName);
      let rows = (input.number || []).map((n) => (/^\d+$/.test(n) ? Number(n) : n));
      if (input.all) rows = [...rows, ...alertsFor(env.store, env.signer.keyId, file).alerts.map((a) => a.seq)];
      if (!rows.length) fail('USAGE', 'say which alerts: their numbers, or --all');
      return markSeen(env.store, env.signer.keyId, file, [...new Set(rows)]);
    },
    text: (d) => `Marked as seen: ${d.marked.length ? d.marked.join(', ') : '(none new)'}.${d.already.length ? ` Seen before: ${d.already.join(', ')}.` : ''}`,
  },
];

// Waits until the signal stops the command, or the time is up.
function waitForStop(signal, ms) {
  return new Promise((done) => {
    if (signal && signal.aborted) {
      done('stopped');
      return;
    }
    let timer = null;
    const finish = (why) => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      done(why);
    };
    const onAbort = () => finish('stopped');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (ms) timer = setTimeout(() => finish('time'), ms);
  });
}

const GAPS_SHOWN = 50; // how many gaps of an import the text names (--json gives all)
const GIT_MAP_MOST = 1000; // the most changes "git map" names in one answer

// The Git commit a change stands for, worked out (never stored): its id, its tree, the
// commits of its parents. Only ids: nothing of a file, a reason or a person.
function commitFacts(view, change) {
  const c = view.commitOf(change);
  return { change, commit: c.sha, tree: c.tree.sha, parents: view.changeOf(change).parents.map((p) => view.commitOf(p).sha), format: c.format, imported: c.imported };
}

const GIT = [
  {
    name: 'git import',
    group: 'git',
    summary: 'Bring one branch of a Git repository into the store, each commit as one change signed by your key, its tags as named versions; one import record is written. The tags are part of the history that comes in: they are marked as Git tags, with who made them as written, "imported, not proved", and a machine key with the right door-git brings them in too. A new name is still given only with "orchard named add".',
    who: WHO.door,
    store: 'write',
    key: true,
    args: [arg('repository', 'the Git repository on this computer (its folder)')],
    options: [
      opt('name', 'text', 'a short name: the changes land on the line git/<name>', { need: true }),
      opt('branch', 'text', 'the branch to bring in (default: the one HEAD names)'),
      opt('signer-key', 'list', 'a public key file (SSH or OpenPGP) to check the old Git signatures with; give it once for each file. Without one, old signatures are "not checked"'),
    ],
    run(input, env) {
      const dir = path.resolve(env.cwd, input.repository);
      const signerKeys = (input['signer-key'] || []).map((file) => {
        const full = path.resolve(env.cwd, file);
        try {
          return { name: file, bytes: fs.readFileSync(full) };
        } catch (err) {
          return fail('USAGE', `the key file ${full} cannot be read (${err.code || err.message})`);
        }
      });
      return importGit(env.store, dir, { signer: env.signer, name: input.name, branch: input.branch, now: env.now, source: input.repository, signerKeys });
    },
    text: (d) =>
      [
        `Brought ${count(d.commits, 'new commit')} of the branch ${d.branch || '(HEAD)'} onto the line "${d.line}"${d.upToDate ? ' (it was up to date)' : ''}, signed by your key.`,
        ...(d.gaps || []).slice(0, GAPS_SHOWN).map((g) => `Gap: ${g.path} in commit ${g.commit} (${g.why}).`),
        ...((d.gaps || []).length > GAPS_SHOWN ? [`… and ${d.gaps.length - GAPS_SHOWN} more gaps. Run the command with --json for all of them.`] : []),
        ...(d.notIdentical || []).slice(0, GAPS_SHOWN).map((n) => `Not identical on export: commit ${n.commit} (${n.why}).`),
        ...(d.sameIds === false ? ['Some commits could not come in exactly; their ids will differ when they go out again.'] : []),
        ...(d.signatures ? [`Old Git signatures: ${d.signatures.checked} checked, ${d.signatures.failed} failed, ${d.signatures.notChecked} not checked, ${d.signatures.unsigned} commits unsigned${d.signatures.keys ? '' : ' (no key was given: --signer-key FILE)'}. A fact only: no trust, no right, no vote.`] : []),
        ...(d.authors ? [`${count(d.authors, 'old Git author')} kept as written, shown "imported, not proved".`] : []),
        ...(d.tags ? [`Tags: ${d.tags.in.length} of ${d.tags.found} came in as named versions, marked as Git tags "imported, not proved"${d.tags.already.length ? `; ${d.tags.already.length} were there already` : ''}.`, ...d.tags.left.map((t) => `  Not brought in: tag ${t.name} (${t.why}).`), ...(d.tags.plain || []).map((t) => `  Brought in, and it will go out as a plain tag, not as the same tag object: tag ${t.name} (${t.why}).`)] : []),
        ...(d.record ? [`The import record is ${d.record} (orchard import show ${d.record}).`] : []),
      ].join('\n'),
  },
  {
    name: 'git bundle',
    group: 'git',
    summary: 'Write the lines of a code store into a Git bundle file, through the outbound check. The named versions of the lines in it go in as Git tags. Its HEAD is the newest change of the line "main" if that line is in the bundle, else of the line given with --line, else of the first line by name, so a plain "git clone FILE" checks those files out. (Git picks the branch name by that change: when several lines end at the same change, the clone may be on another of them, as with a bundle Git makes itself.)',
    who: WHO.door,
    store: 'write',
    key: true,
    args: [arg('file', 'the new bundle file')],
    options: [opt('line', 'text', 'the one line to put in, with the named versions of its history (default: every line)'), opt('format', 'choice', 'the object format of the bundle (default: sha1)', { choices: ['sha1', 'sha256'] })],
    run(input, env) {
      // A refusal of the outbound check leaves no half bundle behind (sendToNewFile).
      // The named versions go in as Git tags (lightweight, on the same commit; an imported
      // annotated tag as its own tag object, doors/git/tags.mjs); serve.mjs asks the session
      // for each, like for every line.
      if (throughServer(env)) return serverToNewFile(env, 'git', input.file, { kind: 'bundle', lines: input.line ? [input.line] : undefined, format: input.format });
      const tags = gitTagsOf(env.store);
      return sendToNewFile(env, 'git', input.file, (session) => bundle(session, { lines: input.line ? [input.line] : undefined, format: input.format, tags }));
    },
    text: (d) => (d.server ? [fromServer(d, 'a Git bundle'), `Clone it with: git clone "${d.file}" <folder>`] : [`Wrote the Git bundle ${d.file} (${d.bytes} bytes):`, ...(d.head ? [`  ${d.head.sha} HEAD (the newest change of "${d.head.line}": a plain clone checks it out)`] : []), ...d.refs.map((r) => `  ${r.sha} ${r.name}`), ...d.leftOut.map((l) => `Left out: ${l.line !== undefined ? l.line : `the tag ${l.tag}`} (${l.why}).`), `Clone it with: git clone "${d.file}" <folder>`]).join('\n'),
  },
  {
    name: 'git compare',
    group: 'git',
    summary: 'Compare a line with a branch of a Git repository and name what differs.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('repository', 'the Git repository on this computer (its folder)')],
    options: [opt('line', 'text', `the line of the store (${FOLLOWS})`, { follows: true }), opt('branch', 'text', 'the branch (default: the one HEAD names)')],
    run(input, env) {
      // A comparison is of the whole line: it is for a reader who may read every file of it.
      const view = viewOf(env.store);
      const head = view.guarded ? headOf(env.store, input.line || 'main') : null;
      if (head) for (const f of env.store.trees.list(env.store.rootOf(head))) view.file(f.path);
      return compareWithGit(env.store, input.line || 'main', path.resolve(env.cwd, input.repository), { branch: input.branch });
    },
    exit: (d) => (d.same ? 0 : 1),
    text: (d) =>
      d.same
        ? `The line "${d.line}" and the branch ${d.branch || '(HEAD)'} are the same: commit ${d.commit.ours}.`
        : [
            `The line "${d.line}" (${d.commit.ours}) and the branch ${d.branch || '(HEAD)'} (${d.commit.git}) differ.`,
            `Files: ${d.files.same} the same, ${d.files.counts.differ} differ, ${d.files.counts.onlyOurs} only in the store, ${d.files.counts.onlyGit} only in Git.`,
            ...d.files.differ.map((f) => `  differs: ${f.path}`),
            ...d.files.onlyOurs.map((p) => `  only in the store: ${p}`),
            ...d.files.onlyGit.map((p) => `  only in Git: ${p}`),
            ...(d.history.firstDifferent ? [`The histories part at commit number ${d.history.firstDifferent.number} (store ${d.history.firstDifferent.ours || '-'}, Git ${d.history.firstDifferent.git || '-'}).`] : []),
          ].join('\n'),
  },
  {
    name: 'git commit',
    group: 'git',
    summary: 'For a change id, the Git commit it stands for (commit, tree, parents); for a Git commit id, the change it stands for. Worked out, never stored.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('id', 'a change id (c_…), or a Git commit id (40 or 64 hex letters) of a change on a line of the store')],
    options: [],
    run(input, env) {
      const view = new GitView(insideReader(env.store));
      const word = String(input.id);
      if (isId(word, 'change')) return { asked: 'change', ...commitFacts(view, word) };
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(word)) fail('BAD_ID', `"${word.slice(0, 80)}" is neither a change id (c_ and 64 hex letters) nor a Git commit id (40 or 64 small hex letters)`);
      // A commit id is found among the commits of every line, worked out here; a line that
      // is private to another person is not looked at (its work is not there for you), and
      // neither is a change that only such a line holds.
      for (const r of listRefs(env.store)) if (r.target && changeShown(env, r.target)) view.commitOf(r.target);
      return { asked: 'commit', ...commitFacts(view, changeOfCommit(view, word)) };
    },
    text: (d) => [`Change ${d.change} is the Git commit ${d.commit} (${d.format}${d.imported ? ', brought in from Git' : ''}).`, `Tree: ${d.tree}`, `Parents: ${d.parents.length ? d.parents.join(', ') : '(none: the first commit)'}`].join('\n'),
  },
  {
    name: 'git map',
    group: 'git',
    summary: 'List the changes of a line, newest first, each with the Git commit it stands for. Worked out, never stored. It lists the main path of the line (as "git rev-list --first-parent"): the commits a merge brought in from the merged line are not listed; a line under the list says how many were left out. With --all it lists every commit of the history, in the order of "git rev-list". When --limit cuts the list, a line under it says how many of how many are shown.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [{ ...LINE, about: 'the line', need: true }, { ...LIMIT, about: `show at most this many changes (default 50, at most ${GIT_MAP_MOST})` }, ALL_CHANGES],
    run(input, env) {
      const most = input.limit === undefined ? 50 : input.limit;
      if (most < 1 || most > GIT_MAP_MOST) fail('USAGE', `--limit is from 1 to ${GIT_MAP_MOST}`);
      if (!headOf(env.store, input.line)) fail('UNKNOWN', `there is no line named "${String(input.line).slice(0, 100)}"`);
      const view = new GitView(insideReader(env.store));
      const rows = history(env.store, input.line, { limit: most + 1, all: Boolean(input.all) });
      const items = rows.slice(0, most).map((r) => ({ change: r.change, commit: view.commitOf(r.change).sha }));
      const counts = historyCounts(env.store, input.line);
      // shown, total, more: as "history" gives them (more: the limit cut the list).
      return { line: input.line, all: Boolean(input.all), ...shownOf(items.length, counts, Boolean(input.all)), more: rows.length > most, items, counts, merged: input.all || !counts.complete ? 0 : counts.all - counts.main };
    },
    text: (d) => [...d.items.map((i) => `${i.commit}  ${i.change}`), ...(d.more ? cutNote(d, GIT_MAP_MOST) : [`${count(d.shown, 'change')} on "${d.line}".`]), ...mergedNote(d.merged)].join('\n'),
  },
  {
    name: 'git serve',
    group: 'git',
    summary: 'Answer "git clone", "git fetch" and "git push" on this computer (127.0.0.1), at an address with a secret of the run, until stopped (Ctrl+C, or the end of standard input).',
    who: WHO.door,
    store: 'write',
    key: true,
    args: [],
    options: [opt('port', 'number', 'the port (default: one the system picks)'), opt('seconds', 'number', 'stop by itself after this many seconds (default: run until Ctrl+C, or until standard input ends)')],
    async run(input, env) {
      if (input.seconds !== undefined && input.seconds < 1) fail('USAGE', 'the gateway runs for at least one second');
      // Only a key that holds the right door-git starts the gateway (the outbound check would
      // refuse every one of its answers anyway; said here, before anything listens).
      const starter = registerOf(env.store).live(env.needSigner().keyId);
      if (!starter.rights.includes('door-git')) fail('NOT_ALLOWED', `the key "${starter.name}" does not hold the right "door-git"; only a key with that right runs the Git gateway. An admin gives it, like any other right`);
      const gw = await startGitGateway(env.store, { signer: env.signer, port: input.port, clock: env.clock });
      const started = env.clock();
      // A second way to stop, on every platform: the end of standard input (Ctrl+D, Ctrl+Z
      // then Enter on Windows, or the program that started this one closing the pipe).
      const stop = new AbortController();
      const onAbort = () => stop.abort('stopped');
      if (env.signal) {
        if (env.signal.aborted) stop.abort('stopped');
        else env.signal.addEventListener('abort', onAbort, { once: true });
      }
      const stdin = env.input;
      const onEnd = () => stop.abort('input');
      const drop = () => {};
      if (stdin && typeof stdin.on === 'function') {
        stdin.on('end', onEnd);
        stdin.on('close', onEnd);
        stdin.on('data', drop); // (read, and thrown away: so that the end is seen)
        if (typeof stdin.resume === 'function') stdin.resume();
        if (stdin.readableEnded || stdin.destroyed) stop.abort('input');
      }
      env.out(`The Git gateway listens at ${gw.url}  (clone with: git clone ${gw.url} <folder>). Keep this address to yourself: it holds the secret of this run. Stop it with Ctrl+C, or end its input.`);
      try {
        const why = await waitForStop(stop.signal, input.seconds ? input.seconds * 1000 : 0);
        return { url: gw.url, port: gw.port, stopped: why === 'stopped' && stop.signal.reason === 'input' ? 'input' : why, ran: env.clock() - started };
      } finally {
        if (env.signal) env.signal.removeEventListener('abort', onAbort);
        if (stdin && typeof stdin.on === 'function') {
          stdin.removeListener('end', onEnd);
          stdin.removeListener('close', onEnd);
          stdin.removeListener('data', drop);
          if (typeof stdin.pause === 'function') stdin.pause();
        }
        await gw.close();
      }
    },
    text: (d) => `The Git gateway at ${d.url} stopped (${d.stopped === 'time' ? 'its time was up' : d.stopped === 'input' ? 'its input ended' : 'it was asked to stop'}).`,
  },
];

// Options of the CI door.
const CI_LINE = opt('line', 'text', 'the line (default: main)');
const CI_CHANGE = opt('change', 'text', 'a change id of the line\'s history (default: the head of the line)');
const ARCHIVE = opt('archive', 'choice', `the kind of archive: ${ARCHIVE_FORMATS.join(', ')}`, { choices: [...ARCHIVE_FORMATS] });
const ciVersion = (input) => ({ line: input.line, change: input.change });

const CI = [
  {
    name: 'ci changes',
    group: 'ci',
    summary: 'Show which files changed between two versions of a line, as the CI door answers a CI job.',
    who: WHO.ci,
    store: 'write',
    key: true,
    args: [],
    options: [CI_LINE, CI_CHANGE, opt('since', 'text', 'the older version: a change id of the same line (default: the change before)')],
    run(input, env) {
      const opts = ciVersion(input);
      if (input.since !== undefined) opts.since = input.since;
      if (throughServer(env)) {
        const bytes = doorOfServer(env, 'ci', { kind: 'changes', ...opts });
        return { ...JSON.parse(bytes.toString('utf8')), bytes: bytes.length };
      }
      const sent = sendToScreen(env, 'ci', (session) => changedFiles(session, opts));
      // What is shown is the answer that left through the outbound check, byte for byte.
      return { ...JSON.parse(sent.bytes.toString('utf8')), bytes: sent.bytes.length };
    },
    text: (d) =>
      [
        `Line "${d.line}", change ${d.change}, against ${d.since || '(nothing: every file is new)'}:`,
        ...d.added.map((f) => `  added    ${f.path}`),
        ...d.changed.map((f) => `  changed  ${f.path}`),
        ...d.deleted.map((f) => `  deleted  ${f.path}`),
        ...(d.hidden ? [`${count(d.hidden, 'file')} left out: hidden by an admin.`] : []),
        ...(d.added.length + d.changed.length + d.deleted.length === 0 ? ['No file changed.'] : []),
      ].join('\n'),
  },
  {
    name: 'ci export',
    group: 'ci',
    summary: 'Write one version of a line into a new archive file (tar, tar.gz or zip), through the outbound check.',
    who: WHO.ci,
    store: 'write',
    key: true,
    args: [arg('file', 'the new archive file')],
    options: [CI_LINE, CI_CHANGE, opt('since', 'text', 'only what was added or changed since this change of the line (what was deleted is named in the manifest)'), opt('have', 'list', 'a content id (f_…) the job holds already: it is named in the manifest and not sent (give it once for each)'), ARCHIVE],
    run(input, env) {
      const opts = { ...ciVersion(input), format: input.archive };
      if (input.since !== undefined) opts.since = input.since;
      if (input.have !== undefined) opts.have = input.have;
      if (throughServer(env)) return serverToNewFile(env, 'ci', input.file, { kind: 'export', ...opts });
      return sendToNewFile(env, 'ci', input.file, (session) => exportArchive(session, opts));
    },
    text: (d) =>
      d.server ? [fromServer(d, 'one version of a line'), 'Its manifest .orchard/export.json lists every file with its id: an id is the hash of the bytes.'].join('\n') : [
        `Wrote ${d.file} (${d.format}, ${d.bytes} bytes): line "${d.line}", change ${d.change}${d.since ? `, what changed since ${d.since}` : ''}.`,
        `${count(d.files, 'file')} listed in the manifest .orchard/export.json, ${d.sent} sent${d.deleted ? `, ${d.deleted} deleted` : ''}${d.hidden ? `, ${d.hidden} left out because they are hidden` : ''}.`,
        ...Object.entries(d.leftOut)
          .filter(([, n]) => n)
          .map(([why, n]) => `Not sent (${why}): ${n}.`),
        'Check every file against its id in the manifest: an id is the hash of the bytes.',
      ].join('\n'),
  },
  {
    name: 'ci fetch',
    group: 'ci',
    summary: 'Write file contents, named by their ids, into a new archive file, through the outbound check.',
    who: WHO.ci,
    store: 'write',
    key: true,
    args: [arg('file', 'the new archive file'), arg('id', 'a content id (f_…) of a file of the version or of its history; give one or more', { many: true })],
    options: [CI_LINE, CI_CHANGE, ARCHIVE],
    run(input, env) {
      if (throughServer(env)) return serverToNewFile(env, 'ci', input.file, { kind: 'fetch', ...ciVersion(input), ids: input.id, format: input.archive });
      return sendToNewFile(env, 'ci', input.file, (session) => fetchByHash(session, { ...ciVersion(input), ids: input.id, format: input.archive }));
    },
    text: (d) => d.server ? fromServer(d, 'the contents asked for, each under its id') : `Wrote ${d.file} (${d.bytes} bytes): ${count(d.ids, 'content')}, each under its id.`,
  },
  {
    name: 'ci released',
    group: 'ci',
    summary: 'Write what was released for publishing (a notes or internal store) into a new archive file.',
    who: WHO.ci,
    store: 'write',
    key: true,
    args: [arg('file', 'the new archive file')],
    options: [ARCHIVE],
    run(input, env) {
      if (throughServer(env)) return serverToNewFile(env, 'ci', input.file, { kind: 'released', format: input.archive });
      return sendToNewFile(env, 'ci', input.file, (session) => exportReleased(session, { format: input.archive }));
    },
    text: (d) => d.server ? fromServer(d, 'what was released for publishing') : `Wrote ${d.file} (${d.bytes} bytes): ${count(d.items, 'release')} listed in .orchard/released.json, ${d.sent} sent.`,
  },
  {
    name: 'ci record',
    group: 'ci',
    summary: 'Record the result of a CI run on a version, signed by the CI machine. It changes nothing else.',
    who: WHO.machine,
    store: 'write',
    key: true,
    args: [arg('change', 'the change id (c_…) the run was on'), arg('name', 'what ran, such as unit-tests or build'), arg('state', CI_STATES.join(', '))],
    options: [opt('summary', 'text', 'a short summary (at most 1000 characters)'), opt('artifact', 'list', 'the content id (f_…) of something the run made (give it once for each)')],
    run(input, env) {
      const change = needId(input.change, 'change', 'a change id');
      const payload = { change: idToBytes(change, 'change'), name: input.name, state: input.state, at: env.now, summary: input.summary || '', artifacts: (input.artifact || []).map((a) => idToBytes(needId(a, 'content', 'a content id'), 'content')) };
      return recordCiEvent(env.store, makeRequest(env.signer, 'ci-event', env.store.id, payload), env.now);
    },
    text: (d) => (d.already ? `This result was recorded before: ${d.result}.` : `Recorded the result ${d.result}: ${d.name} ${d.state} on ${d.change}.`),
  },
  {
    name: 'ci results',
    group: 'ci',
    summary: 'List the CI results recorded on a version.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('change', 'the change id (c_…)')],
    options: [opt('latest', 'flag', 'only the newest result of each name')],
    run(input, env) {
      const register = registerOf(env.store);
      const change = needId(input.change, 'change', 'a change id');
      return { change, results: ciResults(env.store, change, { latest: Boolean(input.latest) }).map((r) => ({ ...r, machine: register.get(r.by) ? register.get(r.by).name : r.by })) };
    },
    text: (d) => (d.results.length ? d.results.map((r) => `${r.state.padEnd(9)} ${r.name}  ${when(r.at)}  by ${r.machine}${r.summary ? `\n  ${firstLine(r.summary)}` : ''}${r.artifacts.length ? `\n  artifacts: ${r.artifacts.join(', ')}` : ''}`).join('\n') : `No CI result is recorded on ${d.change}.`),
  },
];

const ANCHOR_COPY = { ...COPY, about: 'the auditor\'s copy of the anchors outside the store: the logs are checked against it too' };

const UPKEEP = [
  {
    name: 'verify',
    group: 'upkeep',
    summary: 'Check the whole store in one report: records, contents, the logs against the anchors, and hidden text left anywhere.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [opt('quick', 'flag', 'do not read every stored content again (faster; the records are still checked)'), ANCHOR_COPY],
    run(input, env) {
      if (input.copy) copyToCheck(input.copy); // a named copy must be there (see copyToCheck)
      const r = checkStore(env.store, { deep: !input.quick, anchorCopy: input.copy || null, leaks: true, now: env.now });
      return { ok: r.ok, says: r.says, problems: r.problems, notes: r.notes, warnings: r.warnings || [], parts: r.parts };
    },
    exit: (d) => (d.ok ? 0 : 3),
    text: (d) => [...d.says, ...d.problems.map((p) => `  ${p.part}: ${p.what}`), ...d.notes.map((n) => `  note (${n.part}): ${n.what}`)].join('\n'),
  },
  {
    name: 'health',
    group: 'upkeep',
    summary: 'Show the health of a store: sizes, lines, what waits, hidden content, keys, anchors, alerts, and what needs a person.',
    who: WHO.anyone,
    store: 'write',
    key: false,
    args: [],
    options: [ANCHOR_COPY, opt('alerts-after', 'number', 'count only the alerts after this row of the admin log')],
    run(input, env) {
      if (input.copy) copyToCheck(input.copy);
      return healthReport(env.store, { now: env.now, anchorCopy: input.copy || null, checkLogs: true, alertsSince: input['alerts-after'] || 0 });
    },
    text: (d) => [...d.says, ...d.needs.map((n) => `  needs a person (${n.what}): ${n.why}`)].join('\n'),
  },
  {
    name: 'backup',
    group: 'upkeep',
    summary: 'Make a backup of the store into a new or empty folder. It is checked before it counts.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('folder', 'the new (or empty) folder of the backup, outside the store folder')],
    options: [],
    run(input, env) {
      const r = backupStore(env.store, path.resolve(env.cwd, input.folder), { now: env.now });
      return { dir: r.dir, store: r.store, time: r.time, files: r.files, bytes: r.bytes, tries: r.tries, says: r.says };
    },
    text: (d) => d.says,
  },
  {
    name: 'backup check',
    group: 'upkeep',
    summary: 'Check a backup folder where it lies, and change nothing in it.',
    who: WHO.anyone,
    store: 'none',
    key: false,
    args: [arg('folder', 'the folder of the backup')],
    options: [],
    run(input, env) {
      const r = checkBackup(path.resolve(env.cwd, input.folder));
      return { ok: r.ok, store: r.store, time: r.time, files: r.files, says: r.says };
    },
    text: (d) => d.says,
  },
  {
    name: 'restore',
    group: 'upkeep',
    summary: 'Put a backup into a new or empty folder, as a store that verifies. It never writes over anything.',
    who: WHO.anyone,
    store: 'none',
    key: false,
    args: [arg('backup', 'the folder of the backup'), arg('folder', 'the new (or empty) folder of the restored store')],
    options: [],
    run(input, env) {
      const r = restoreBackup(path.resolve(env.cwd, input.backup), path.resolve(env.cwd, input.folder));
      return { dir: r.dir, store: r.store, time: r.time, files: r.files, says: r.says };
    },
    text: (d) => d.says,
  },
  {
    name: 'cleanup plan',
    group: 'upkeep',
    summary: 'Show what a clean-up would take away now, and what it would only mark for the next round.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      const p = planCleanUp(env.store);
      return { round: p.round, first: p.first, goes: p.goes, waits: p.waits, sealed: p.sealed, bytes: p.bytes, waitingBytes: p.waitingBytes, pieces: p.pieces, contents: p.contents, says: p.says };
    },
    text: (d) => d.says,
  },
  {
    name: 'cleanup',
    group: 'upkeep',
    summary: 'Take away contents nothing uses (a signed act of an admin). The first round only marks; what was unused for a whole round goes at the next.',
    who: WHO.admin,
    store: 'write',
    key: true,
    args: [],
    options: [opt('why', 'text', 'why the clean-up is done (8 to 500 characters)', { need: true })],
    run(input, env) {
      const plan = planCleanUp(env.store);
      const request = makeRequest(env.signer, 'clean-up', env.store.id, { why: input.why, contents: plan.toSign.map((id) => idToBytes(id, 'content')), round: plan.round });
      const r = runCleanUp(env.store, request, env.now);
      return { round: r.round, first: r.first, removed: r.removed, bytes: r.bytes, sealed: r.sealed, sealedRemoved: r.sealedRemoved, kept: r.kept, next: r.next, stopped: r.stopped, says: r.says, alerts: r.alerts };
    },
    text: (d) => [d.says, ...alertsText(d)].join('\n'),
  },
  {
    name: 'cleanup history',
    group: 'upkeep',
    summary: 'List the clean-up rounds that were done: when, by whom, why, and what each took away.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [AFTER, LIMIT],
    run(input, env) {
      const register = registerOf(env.store);
      return { rounds: cleanupHistory(env.store, { after: input.after || 0, limit: input.limit || 1000 }).map((r) => ({ ...r, by: personOf(env.store, register, r.who) })) };
    },
    text: (d) => (d.rounds.length ? d.rounds.map((r) => `${String(r.seq).padStart(5)}  round ${r.round}  ${when(r.time)}  by ${r.by}  took away ${count(r.removed.length, 'content')} (${r.bytes} bytes) and ${count(r.sealed.length, 'sealed copy', 'sealed copies')}\n  ${firstLine(r.why)}`).join('\n') : 'No clean-up was done in this store.'),
  },
  {
    name: 'cold plan',
    group: 'upkeep',
    summary: 'List the old versions that could go to a cold place. The move itself is not built yet: nothing is moved.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [opt('changes', 'number', 'old means: left the files of its line at least this many changes ago (default: 20)'), opt('days', 'number', 'and at least this many days ago'), LIMIT],
    run(input, env) {
      return coldPlan(env.store, { afterChanges: input.changes === undefined ? 20 : input.changes, afterDays: input.days === undefined ? null : input.days, now: env.now, limit: input.limit || 1000 });
    },
    text: (d) => [d.says, 'The move to a cold place is NOT BUILT YET. What it needs:', ...d.missing.map((m) => `  ${m}`)].join('\n'),
  },
];

// Stops the tool server when the command is asked to stop (Ctrl+C).
function stopWith(signal, server) {
  if (!signal) return () => {};
  const onAbort = () => server.close();
  if (signal.aborted) server.close();
  else signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

// ── tools list ─────────────────────────────────────────────────
//
// What the tool server offers, from its one table (front/tools.mjs, toolList) and from
// nothing else: name, title, description, mark ("reads" or "changes", as the Connector
// "orchard" of the register must hold it) and the JSON schema of its input. It opens no
// store and needs no key. With --persona it reads the store (that row then needs --store
// and your key; storeWhen below, carried out by cli.mjs): the rule the session holds for a
// persona (truth/personas.mjs, usableFor) is the Connector as a whole: a persona whose
// Plugins were set lets the Connector "orchard" through only when one of its Plugins is
// that Connector or holds it; and the tool runs only when the Connector lists it with its
// mark (door/sessions.mjs, judge). The pick of the Director, the grant of a session, the
// builder's yes for a tool that changes something and a read-only phase of a run are
// judged for each AI actor at each call; they are not part of this list.

const toolMark = (t) => (t.annotations && t.annotations.readOnlyHint ? 'reads' : 'changes');
const toolLine = (t) => `  - ${t.name}: ${t.mark}`;

// One input of a tool, in plain words: "name (needed): type, limits: description".
function inputWords(name, schema, needed) {
  const s = schema || {};
  const kind = s.type === 'array' ? `a list of ${s.items && s.items.type ? `${s.items.type}s` : 'values'}` : s.type || 'a value';
  const limits = [];
  if (Array.isArray(s.enum)) limits.push(`one of ${s.enum.join(', ')}`);
  if (Number.isSafeInteger(s.minimum) || Number.isSafeInteger(s.maximum)) limits.push(`from ${s.minimum ?? '-'} to ${s.maximum ?? '-'}`);
  if (Number.isSafeInteger(s.maxLength)) limits.push(`at most ${s.maxLength} characters`);
  if (Number.isSafeInteger(s.maxItems)) limits.push(`at most ${s.maxItems} items`);
  return `      ${name}${needed ? ' (needed)' : ''}: ${kind}${limits.length ? `, ${limits.join(', ')}` : ''}${s.description ? `: ${s.description}` : ''}`;
}

function toolsListText(d) {
  const lines = [];
  if (d.persona) {
    const p = d.persona;
    lines.push(`For the persona "${p.fn}": ${p.says}`);
    if (d.held.length) lines.push(`Not let through (${d.held.length}):`, ...d.held.map((h) => `  ${h.name} (${h.mark}): ${h.why}`));
    lines.push('');
  }
  lines.push(`The tool server offers ${d.tools.length} ${d.tools.length === 1 ? 'tool' : 'tools'}${d.mark ? ` marked "${d.mark}"` : ''}${d.persona ? ` to the AI actors of a builder of the function "${d.persona.fn}"` : ''}:`);
  lines.push(...columns(d.tools, [{ head: 'TOOL', of: (t) => t.name }, { head: 'MARK', of: (t) => t.mark }, { head: 'TITLE', of: (t) => t.title }]).map((row) => `  ${row}`));
  for (const t of d.tools) {
    const props = (t.inputSchema && t.inputSchema.properties) || {};
    const needed = new Set((t.inputSchema && t.inputSchema.required) || []);
    const names = Object.keys(props);
    lines.push('', `${t.name} (${t.mark}): ${t.title}`, `    ${t.description}`, names.length ? '    Inputs:' : '    Inputs: none');
    for (const name of names) lines.push(inputWords(name, props[name], needed.has(name)));
  }
  lines.push('', `A tool runs only inside the session of an AI actor, and only when the Connector "${d.connector.name}", version ${d.connector.version}, in the register lists it with its mark. In its definition (CONNECTOR.md, in the block of keys at the top) these lines list ${d.tools.length === 1 ? 'this tool' : 'these tools'}:`, 'tools:', ...d.definition);
  return lines.join('\n');
}

// The rule of a persona for the tools of the Connector "orchard" (see the header above).
function personaTools(env, fn, tools) {
  const p = env.ask('persona.show', { fn });
  let c = null;
  try {
    c = env.ask('register.show', { kind: ORCHARD_CONNECTOR.kind, name: ORCHARD_CONNECTOR.name, version: ORCHARD_CONNECTOR.version });
  } catch (err) {
    if (!(err instanceof OrchardError) || err.code !== 'UNKNOWN') throw err;
  }
  const named = `the Connector "${ORCHARD_CONNECTOR.name}" ${ORCHARD_CONNECTOR.version}`;
  const none = (says, why) => ({ persona: { fn: p.fn, limits: p.limits, holds: false, says }, connector: c ? { id: c.id, state: c.state } : null, through: [], held: tools.map((t) => ({ name: t.name, mark: t.mark, why })) });
  if (!c) return none(`the register does not hold ${named}, so no tool runs for anybody. Write its definition (a file CONNECTOR.md with the tool lines that "orchard tools list" prints), then enter it: orchard register add FOLDER`, `the register does not hold ${named}`);
  if (c.state !== 'in' || !c.usable || !c.usable.ok) {
    const why = c.state !== 'in' ? `${named} is "${c.state}" in the register, not "in"` : c.usable.says;
    return none(`${why}, so no tool runs for anybody (orchard register show ${c.id})`, why);
  }
  let holds = !p.limits;
  for (const plugin of p.limits ? p.plugins : []) {
    if (holds) break;
    if (plugin.id === c.id) holds = true;
    else if (plugin.state === 'in') holds = env.ask('register.show', { entry: plugin.id }).memberList.some((m) => m.id === c.id);
  }
  if (!holds) return none(`the Plugins of the function "${p.fn}" do not hold ${named}, so its AI actors use none of its tools (orchard persona show ${p.fn})`, `not among the Plugins of the function "${p.fn}"`);
  const listed = new Map((c.toolList || []).map((t) => [t.name, t.mark]));
  const through = [];
  const held = [];
  for (const t of tools) {
    const m = listed.get(t.name);
    if (m === t.mark) through.push(t);
    else held.push({ name: t.name, mark: t.mark, why: m ? `${named} holds it as "${m}", and it ${t.mark === 'changes' ? 'changes something' : 'only reads'}: it does not run` : `${named} does not list it` });
  }
  const says = p.limits ? `its Plugins hold ${named}; each tool runs that the Connector lists with its mark.` : `its Plugins were never set, so the persona limits nothing; each tool runs that ${named} lists with its mark.`;
  return { persona: { fn: p.fn, limits: p.limits, holds: true, says }, connector: { id: c.id, state: c.state }, through, held };
}

const TOOLS = [
  {
    name: 'tools list',
    group: 'tools',
    summary: 'See every tool the AI tool server offers: its name, title, description, its mark (reads or changes) and its inputs, from the one table of the tool server. It opens no store and needs no key. It also prints the lines a Connector definition needs to list these tools.',
    who: `${WHO.anyone}; with --persona, ${WHO.person}`,
    store: 'none',
    key: false,
    // With --persona the row reads the persona and the register: it needs the store and your
    // key then (cli.mjs opens them for a row with storeWhen when that option is given).
    storeWhen: { option: 'persona', store: 'write', key: true },
    args: [],
    options: [
      opt('mark', 'choice', 'only the tools with this mark: reads (it only reads) or changes (it writes)', { choices: ['reads', 'changes'] }),
      opt('persona', 'text', 'only the tools the rule of this persona (a function word, such as developer) lets through, as the register holds the Connector "orchard" now; needs --store and your key'),
    ],
    run(input, env) {
      const mark = input.mark || null;
      const all = toolList(true).map((t) => ({ name: t.name, title: t.title, description: t.description, mark: toolMark(t), inputSchema: t.inputSchema }));
      let tools = mark ? all.filter((t) => t.mark === mark) : all;
      let persona = null;
      let held = [];
      let entry = null;
      if (input.persona !== undefined && input.persona !== null) {
        if (!env.store) fail('USAGE', '"--persona" reads the persona and the register of a store, and no store was opened: give --store FOLDER (or set ORCHARD_STORE) and your key. Without --persona, "orchard tools list" needs neither');
        const r = personaTools(env, input.persona, tools);
        tools = r.through;
        persona = r.persona;
        held = r.held;
        entry = r.connector;
      }
      return { tools, mark, persona, held, connector: { name: ORCHARD_CONNECTOR.name, version: ORCHARD_CONNECTOR.version, ...(entry ? { id: entry.id, state: entry.state } : {}) }, definition: tools.map(toolLine) };
    },
    text: toolsListText,
  },
  {
    name: 'tools serve',
    group: 'tools',
    summary: 'Serve the store to an AI coding tool whose model runs inside the company, as tools, over standard input and output (until the input ends). It is an inside part: it needs --inside, for a store of every class; an AI app of another company is reached only through the outside AI door, which is off and not built yet. The tools read the store, ask the knowledge graph (search, explain, trace, context, affected, impact, the links of a note, the notes that are out of date) and offer a change. A tool runs only inside the session of an AI actor, and only when the Connector "orchard", version 1.0.0, in the register lists it with its mark: "reads" for a tool that only reads, "changes" for a tool that writes (orchard_offer, orchard_take_back, orchard_keep). The server names its tools when it is asked tools/list.',
    who: 'anyone (to read), who says --inside; with --actor, the key of an AI actor of the store',
    store: 'own',
    key: false,
    streams: true,
    // --with FOLDER (the Playbook store of the company): the server opens it itself, beside
    // its store, so that the session knows the phase of a run (front/cli.mjs, env.withDirs).
    ownWith: true,
    args: [],
    options: [
      opt('actor', 'text', 'the key file (in your key folder) of the AI actor the server acts as; without it, the server lists its tools and runs none of them (a tool runs only inside the session of an AI actor)'),
      opt('read-only', 'flag', 'only read, also with an actor key: the store is opened read-only'),
      opt('inside', 'flag', 'say plainly that the model of the AI tool runs inside the company; needed for a store of every class (code, internal, notes). Without it the server is refused: it does not pass the outbound check, so it never serves an AI app of another company'),
    ],
    async run(input, env) {
      if (!env.input || !env.output) fail('USAGE', 'the tool server speaks over standard input and output; it is started by an AI tool, from the command line');
      const signer = input.actor ? env.signerOf(input.actor) : null;
      const server = startToolServer({ dir: env.storeDir, input: env.input, output: env.output, clock: env.clock, signer, readOnly: Boolean(input['read-only']), inside: Boolean(input.inside), withDirs: [...(env.withDirs || [])] });
      const forget = stopWith(env.signal, server);
      try {
        await server.done;
      } finally {
        forget();
      }
      return { stopped: true };
    },
    text: () => 'The tool server stopped: its input ended.',
  },
];

// ── The table ────────────────────────────────────────────────────────────────

const KINDS = ['text', 'number', 'time', 'flag', 'list', 'choice', 'path'];
const STORES = ['none', 'new', 'read', 'write', 'own'];

// Checks the rows and freezes them. Every name is one or two small words; every option name
// has one kind in the whole table (and one list of choices); no row clashes with another.
export function defineTable(rows) {
  const problems = tableProblems(rows);
  if (problems.length) fail('FAULT', `the command table is not right: ${problems.join('; ')}`);
  const deep = (v) => {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) {
      for (const x of Object.values(v)) if (typeof x !== 'function') deep(x);
      Object.freeze(v);
    }
    return v;
  };
  return deep([...rows]);
}

// What is wrong with a table (an empty list when nothing is).
export function tableProblems(rows) {
  const problems = [];
  const names = new Set();
  const kinds = new Map(GLOBAL_OPTIONS.map((o) => [o.name, `${o.kind}|`]));
  const groups = new Set(GROUPS.map((g) => g.name));
  for (const c of rows) {
    const where = `"${c && c.name}"`;
    if (!c || typeof c.name !== 'string' || !/^[a-z][a-z-]*( [a-z][a-z-]*)?$/.test(c.name)) {
      problems.push(`${where} is not a name of one or two small words`);
      continue;
    }
    if (names.has(c.name)) problems.push(`${where} is in the table twice`);
    names.add(c.name);
    if (!groups.has(c.group)) problems.push(`${where} names the unknown group "${c.group}"`);
    if (typeof c.summary !== 'string' || !c.summary || c.summary.includes('\n')) problems.push(`${where} needs a summary of one line`);
    if (typeof c.who !== 'string' || !c.who) problems.push(`${where} must say who may run it`);
    if (!STORES.includes(c.store)) problems.push(`${where} must say what it needs of a store (${STORES.join(', ')})`);
    if (typeof c.run !== 'function') problems.push(`${where} has no run function`);
    const own = new Set();
    for (const a of c.args || []) {
      if (!/^[a-z][a-z-]*$/.test(a.name)) problems.push(`${where}: the argument "${a.name}" is not a small word`);
      if (own.has(a.name)) problems.push(`${where}: "${a.name}" is named twice`);
      own.add(a.name);
    }
    const args = c.args || [];
    args.forEach((a, i) => {
      if (a.many && i !== args.length - 1) problems.push(`${where}: only the last argument can be given many times`);
      if (a.need && i > 0 && !args[i - 1].need) problems.push(`${where}: a needed argument cannot follow one that may be left out`);
    });
    for (const o of c.options || []) {
      if (!/^[a-z][a-z-]*$/.test(o.name)) problems.push(`${where}: the option "${o.name}" is not a small word`);
      if (own.has(o.name)) problems.push(`${where}: "${o.name}" is named twice`);
      own.add(o.name);
      if (!KINDS.includes(o.kind)) problems.push(`${where}: the option "${o.name}" has the unknown kind "${o.kind}"`);
      if (o.kind === 'choice' && (!Array.isArray(o.choices) || !o.choices.length)) problems.push(`${where}: the option "${o.name}" lists no choices`);
      if (GLOBAL_OPTIONS.some((g) => g.name === o.name)) problems.push(`${where}: the option "${o.name}" is one of the options of every command`);
      const sig = `${o.kind}|${(o.choices || []).join(',')}`;
      if (kinds.has(o.name) && kinds.get(o.name) !== sig) problems.push(`the option "${o.name}" has two kinds in the table`);
      kinds.set(o.name, sig);
    }
  }
  return problems;
}

// THE LOCAL READS: the commands that read files, names of files or changed lines of a line
// straight from the store folder of this computer. This list is the one place that says
// which they are. Each of its rows gets local: true, and the command line (cli.mjs) opens
// the readable view for it (door/local-view.mjs): while the store has no right and no
// restricted mark, the command works for anyone as before; from the first one on, it needs
// a registered key, and every path passes the one read check.
export const LOCAL_READS = Object.freeze(['checkout', 'status', 'conflict show', 'conflict write', 'history', 'file show', 'file list', 'file versions', 'diff', 'file diff', 'blame', 'change show', 'proposal list', 'proposal show', 'hide plan', 'sweep plan', 'git compare', 'bisect', 'folder add', 'local search']);
const LOCAL_WHO = 'once the store has a right or a restricted mark: a registered key, for the files it may read';
const asLocalRead = (row) => (LOCAL_READS.includes(row.name) ? { ...row, local: true, who: `${row.who}; ${LOCAL_WHO}` } : row);

// Every row with an option of a line marked follows: the line of its folder when none is given.
export const COMMANDS = defineTable([...START, ...KEYS, ...RULE_CMDS, ...WORK, ...HISTORY, ...REVIEW, ...HIDDEN, ...RELEASE, ...AUDIT, ...ALERTS, ...GIT, ...CI, ...UPKEEP, ...TOOLS, ...EXTRA_ROWS].map(asLocalRead).map(followsFolder));

// The row of a command by its words: [row, how many words it took] or [null, 0].
export function findCommand(words, table = COMMANDS) {
  if (words.length >= 2) {
    const two = table.find((c) => c.name === `${words[0]} ${words[1]}`);
    if (two) return [two, 2];
  }
  if (words.length >= 1) {
    const one = table.find((c) => c.name === words[0]);
    if (one) return [one, 1];
  }
  return [null, 0];
}
