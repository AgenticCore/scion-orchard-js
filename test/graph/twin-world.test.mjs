// THE TWIN-WORLD TEST of "brain search" and "search": what a builder may not read changes
// nothing in what that builder gets back.
//
// Two worlds are made from nothing, through the commands, with the same keys and the same
// rules of reading. World A holds only the files the reader may read. World B holds the
// same files and thousands more under secret/, which the reader may not read: they are
// stuffed with the asked words, they carry the asked names exactly, and they call and link
// the readable pieces (in both stores). The reader asks the same questions in both worlds.
// The answers must be the same, byte for byte, apart from the ids of records that are made
// new in each world (store ids, node ids): every rank, order, count, "found", "stopped",
// "leftOut" and every line of text.
//
// The test also counts how often the asked piece stands first (P@1) in world B, on asks
// whose right answer is known.
//
// Run: node --test test/graph/twin-world.test.mjs   (the program itself is started with
// --disallow-code-generation-from-strings, as bin/orchard.mjs demands)

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const bin = path.join(root, 'bin', 'orchard.mjs');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-twin-'));
const keys = path.join(base, 'keys');

const DENIED_CODE = 1500; // files under secret/ of the code store, world B only
const DENIED_NOTES = 1500; // files under secret/ of the notes store, world B only

function run(env, cwd, args, ok = true) {
  try {
    return execFileSync(process.execPath, ['--disallow-code-generation-from-strings', bin, ...args], {
      cwd,
      env: { ...process.env, ORCHARD_KEYS: keys, ...env },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    if (ok) throw new Error(`orchard ${args.join(' ')} failed:\n${err.stdout || ''}${err.stderr || ''}`);
    return err.stdout || '';
  }
}

// ── the readable files: the same in both worlds ──────────────────────────────

const FUNCS = [
  'login', 'checkPassword', 'audit', 'parseConfigFile', 'renderInvoiceTable', 'sendWelcomeMail',
  'resizeImage', 'mergeUserRecords', 'countActiveSessions', 'exportMonthlyReport', 'validateIban',
  'scheduleBackup', 'hashFileContent', 'loadTranslations', 'pickNextTicket', 'closeStaleBranches',
  'measureLatency', 'drawSalesChart', 'rotateLogFiles', 'buildSitemap',
];

function writeReadable(cw, nw) {
  fs.mkdirSync(path.join(cw, 'pub'), { recursive: true });
  fs.mkdirSync(path.join(nw, 'pub'), { recursive: true });
  // auth.js: login calls checkPassword calls audit.
  fs.writeFileSync(path.join(cw, 'pub', 'auth.js'), [
    'export function login(user) { return checkPassword(user); }',
    'export function checkPassword(user) { return audit(user); }',
    'export function audit(user) { return Boolean(user); }',
    '',
  ].join('\n'));
  // Files of four functions each (the last one holds what is left); each function calls
  // the one before it.
  const rest = FUNCS.slice(3);
  for (let f = 0; f * 4 < rest.length; f += 1) {
    const lines = [];
    for (let i = f * 4; i < f * 4 + 4 && i < rest.length; i += 1) {
      const call = i > f * 4 ? `${rest[i - 1]}(x)` : 'x';
      lines.push(`// ${rest[i]} works on the ${['config', 'invoice', 'mail', 'image', 'site'][f]} side.`);
      lines.push(`export function ${rest[i]}(x) { return ${call}; }`);
    }
    fs.writeFileSync(path.join(cw, 'pub', `part${f}.js`), `${lines.join('\n')}\n`);
  }
  fs.writeFileSync(path.join(nw, 'pub', 'plan.md'), '# Release plan\n\nThe login release moves to spring. See `login` and `checkPassword`.\n\n## Invoice table\n\nThe `renderInvoiceTable` work waits for the audit.\n');
  fs.writeFileSync(path.join(nw, 'pub', 'backup.md'), '# Backup rules\n\nEvery night `scheduleBackup` runs; `rotateLogFiles` keeps seven days.\n');
}

// ── the denied files: world B only, made to tempt every part of the ranking ──

function writeDenied(cw, nw) {
  fs.mkdirSync(path.join(cw, 'secret'), { recursive: true });
  fs.mkdirSync(path.join(nw, 'secret'), { recursive: true });
  for (let i = 0; i < DENIED_CODE; i += 1) {
    const a = FUNCS[i % FUNCS.length];
    const b = FUNCS[(i * 7 + 3) % FUNCS.length];
    fs.writeFileSync(path.join(cw, 'secret', `s${i}.js`), [
      // the exact names (Tier 1), names holding the words (Tier 2), the words in the text,
      // and calls into the readable pieces (links, Tier 3 and the degrees of the spread).
      `// login check password audit release plan spring invoice table config backup ${a} ${b}`,
      `export function ${a}(x) { return ${b}(x); }`,
      `export function ${a}Secret${i}(x) { return login(x) && checkPassword(x) && ${b}(x); }`,
      `export function loginCheck${i}(x) { return audit(x); }`,
      '',
    ].join('\n'));
  }
  for (let i = 0; i < DENIED_NOTES; i += 1) {
    const a = FUNCS[i % FUNCS.length];
    fs.writeFileSync(path.join(nw, 'secret', `n${i}.md`), [
      `# Release plan ${i}`,
      '',
      `The login release, check password, audit, spring, invoice table, backup. See \`${a}\`, \`login\` and \`checkPassword\`.`,
      '',
      `## ${a}`,
      '',
      'See [the plan](../pub/plan.md).',
      '',
    ].join('\n'));
  }
}

// ── one world ────────────────────────────────────────────────────────────────

let readerPublic = '';

function makeWorld(name, withDenied) {
  const dir = path.join(base, name);
  const cw = path.join(dir, 'cw');
  const nw = path.join(dir, 'nw');
  const code = path.join(dir, 'code');
  const notes = path.join(dir, 'notes');
  fs.mkdirSync(cw, { recursive: true });
  fs.mkdirSync(nw, { recursive: true });
  writeReadable(cw, nw);
  if (withDenied) writeDenied(cw, nw);
  const stores = [[code, cw, 'code', 'code'], [notes, nw, 'notes', 'notes']];
  for (const [store, folder, sname, cls] of stores) {
    const env = { ORCHARD_STORE: store, ORCHARD_FOLDER: folder };
    run(env, folder, ['init', '--name', sname, '--class', cls, '--key', 'owner']);
    run(env, folder, ['read', '--line', 'work', '--reason', 'the twin world test reads its files', '--key', 'owner']);
    run(env, folder, ['graph', 'build', '--line', 'work', '--key', 'owner']);
    run(env, folder, ['key', 'add', '--public', readerPublic, '--name', 'reader', '--person', 'reader', '--key', 'owner']);
    run(env, folder, ['access', 'set', 'write', '--person', 'owner', '--reason', 'the owner writes everything', '--key', 'owner']);
    run(env, folder, ['access', 'set', 'read', '--person', 'reader', '--path', 'pub', '--reason', 'the reader reads pub only', '--key', 'owner']);
  }
  run({ ORCHARD_STORE: code, ORCHARD_FOLDER: cw }, cw, ['store', 'add', notes, '--store-kind', 'notes', '--name', 'notes', '--team', 'core', '--reason', 'the twin world notes store', '--with', notes, '--key', 'owner']);
  return {
    ask(args) {
      const out = JSON.parse(run({ ORCHARD_STORE: code, ORCHARD_FOLDER: cw }, cw, [...args, '--line', 'work', '--with', notes, '--key', 'reader', '--json'], false));
      // An answer, or "nothing found" (ok false, with a result). A refusal or a fault is
      // never an answer: two worlds that fail the same way prove nothing.
      if (!out.result) throw new Error(`orchard ${args.join(' ')} gave no answer: ${JSON.stringify(out.error || out)}`);
      return out;
    },
  };
}

// The ids of records made new in each world (stores, nodes, changes) differ by birth, not
// by what was read: they are replaced by a mark before the worlds are compared.
const ID = /\b[a-z]_[0-9a-f]{64}\b/g;
const same = (answer) => JSON.stringify(answer).replace(ID, '<id>');

// ── the asks ─────────────────────────────────────────────────────────────────

// [words, the place that must stand first]
const KNOWN = [
  ...FUNCS.map((f) => [f, null]), // exact names: the readable function of that name
  ['check password', 'pub/auth.js::checkPassword'],
  ['parse config file', 'pub/part0.js::parseConfigFile'],
  ['render invoice table', 'pub/part0.js::renderInvoiceTable'],
  ['invoice table', 'pub/plan.md::Release plan/Invoice table'], // a heading of exactly these words wins
  ['monthly report', 'pub/part1.js::exportMonthlyReport'],
  ['stale branches', 'pub/part3.js::closeStaleBranches'],
  ['sales chart', 'pub/part3.js::drawSalesChart'],
  ['release plan', 'pub/plan.md::Release plan'],
  ['backup rules', 'pub/backup.md::Backup rules'],
];
const placeOfFunc = (f) => (FUNCS.indexOf(f) < 3 ? `pub/auth.js::${f}` : `pub/part${Math.floor((FUNCS.indexOf(f) - 3) / 4)}.js::${f}`);
const OTHER = [
  ['login'], ['spring'], ['audit spring'], ['secret'], ['loginCheck'], ['login check password audit'],
  ['release plan spring'], ['nothing-like-this'], ['#topic:login'], ['login', '--under', 'pub'], ['login', '--not-under', 'pub'],
  ['--tag', 'kind:function', '--under', 'pub'], ['audit', '--tag', 'kind:function'],
];

let A;
let B;

before(() => {
  fs.mkdirSync(keys, { recursive: true });
  run({}, base, ['key', 'make', 'owner']);
  const made = run({}, base, ['key', 'make', 'reader']);
  readerPublic = /Its public key: ([0-9a-f]{64})/.exec(made)[1];
  A = makeWorld('a', false);
  B = makeWorld('b', true);
});

after(() => fs.rmSync(base, { recursive: true, force: true }));

test('the denied files are really there and really denied in world B', () => {
  // The owner sees them; the reader does not.
  const owner = JSON.parse(run({ ORCHARD_STORE: path.join(base, 'b', 'code'), ORCHARD_FOLDER: path.join(base, 'b', 'cw') }, path.join(base, 'b', 'cw'), ['brain', 'search', 'loginCheck', '--line', 'work', '--key', 'owner', '--json']));
  assert.ok(owner.result.rows.some((r) => r.path.startsWith('secret/')), 'the owner finds the secret files');
  const reader = B.ask(['brain', 'search', 'loginCheck']);
  assert.ok(!JSON.stringify(reader).includes('secret/'), 'the reader never sees a secret path');
});

for (const cmd of [['brain', 'search'], ['search']]) {
  test(`${cmd.join(' ')}: world A and world B give the same answer to every ask`, () => {
    const asks = [...KNOWN.map(([q]) => [q]), ...OTHER];
    const diffs = [];
    for (const q of asks) {
      const a = same(A.ask([...cmd, ...q]));
      const b = same(B.ask([...cmd, ...q]));
      if (a !== b) diffs.push(`${q.join(' ')}\n  A: ${a.slice(0, 600)}\n  B: ${b.slice(0, 600)}`);
    }
    assert.equal(diffs.length, 0, `${diffs.length} of ${asks.length} asks differ:\n${diffs.join('\n')}`);
  });
}

test('brain search in world B: the known answer stands first (P@1 >= 95%)', () => {
  const misses = [];
  for (const [q, want] of KNOWN) {
    const place = want || placeOfFunc(q);
    const top = B.ask(['brain', 'search', q]).result.rows[0];
    if (!top || top.place !== place) misses.push(`${q}: wanted ${place}, got ${top ? top.place : 'nothing'}`);
  }
  const p1 = (KNOWN.length - misses.length) / KNOWN.length;
  assert.ok(p1 >= 0.95, `P@1 ${(p1 * 100).toFixed(0)}% of ${KNOWN.length}:\n${misses.join('\n')}`);
});
