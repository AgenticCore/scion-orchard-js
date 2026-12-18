// THE JOIN KEY OF THE TOOL LOG: each row names the session, the run and the piece of work of
// the call, so that a row is joined to its run without a guess.
//
// What is tested (the commands "session event" and "tool log", and the codec of a row):
//   - An AI actor at work on ONE piece: a call that names no piece is written with that piece.
//   - An AI actor at work on SEVERAL pieces (two in one run, one of them in a second run too):
//     a call that names its piece (and its run where the piece is in two runs) is written with
//     exactly that session, run and piece; a call that names none is written with the session
//     only (never a guessed piece); a piece in two runs without --run, a piece the actor is
//     not at work on, and a run without a piece are refused, and write no row.
//   - A denied call carries the join key too.
//   - Old rows (format 1, twelve fields) still read, with no session, run or piece; a row
//     with no join key is written byte for byte as before; a newer format is refused with
//     BAD_FORMAT, a broken row with DAMAGED.
//
// Run: node --test test/door/tool-log-join.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { encode } from '../../src/base/enc.mjs';
import { idToBytes } from '../../src/base/hash.mjs';
import { run } from '../../src/front/cli.mjs';
import { decodeToolRow, encodeToolRow } from '../../src/truth/tool-log.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-join-'));
const store = path.join(tmp, 'store');
const desk = path.join(tmp, 'desk');
const people = {};
let server = null; // the AI tool server of the actor: it starts the session (and ends it)
after(async () => {
  if (server) {
    const closed = new Promise((done) => server.once('close', done));
    server.stdin.end();
    await Promise.race([closed, new Promise((done) => setTimeout(done, 15000))]);
    server.kill();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Starts "orchard tools serve" as the AI actor, on its standard input and output, and waits
// for the answer to "initialize": the session of the actor's live grant is then open.
function startServer() {
  const bin = fileURLToPath(new URL('../../bin/orchard.mjs', import.meta.url));
  const argv = ['--disallow-code-generation-from-strings', bin, 'tools', 'serve', '--inside', '--store', store, '--actor', 'annai', '--keys', path.join(tmp, 'keys', 'annai')];
  server = spawn(process.execPath, argv, { cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ORCHARD_STORE: '', ORCHARD_KEYS: '', ORCHARD_KEY: '', ORCHARD_FOLDER: '' } });
  let errors = '';
  server.stderr.on('data', (d) => {
    errors += d;
  });
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`the tool server did not answer: ${errors.slice(0, 500)}`)), 60000);
    server.stdout.on('data', (d) => {
      buffer += d;
      if (buffer.includes('\n')) {
        clearTimeout(timer);
        resolve(JSON.parse(buffer.slice(0, buffer.indexOf('\n'))));
      }
    });
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } })}\n`);
  });
}

async function go(who, words, more = {}) {
  const argv = [...words, '--json'];
  if (who) argv.push('--keys', path.join(tmp, 'keys', who), '--key', who);
  if (more.store !== null) argv.push('--store', store);
  if (more.folder) argv.push('--folder', more.folder);
  const r = await run(argv, { vars: {}, cwd: tmp, clock: () => Date.now() });
  const parsed = JSON.parse(r.out || r.err);
  return { ok: parsed.ok !== false && r.exit === 0, result: parsed.result ?? null, error: parsed.error || null };
}
async function ok(who, words, more) {
  const out = await go(who, words, more);
  assert.ok(out.ok, `orchard ${words.join(' ')}: ${out.error && `${out.error.code}: ${out.error.message}`}`);
  return out.result;
}
async function refused(who, words, code, message) {
  const out = await go(who, words);
  assert.ok(!out.ok, `orchard ${words.join(' ')} was expected to be refused with ${code}`);
  assert.equal(out.error.code, code, `orchard ${words.join(' ')}: ${out.error.code}: ${out.error.message}`);
  if (message) assert.match(out.error.message, message);
}
const event = (words) => ok('annai', ['session', 'event', ...words]);
const rowsAfter = async (seq) => (await ok('ann', ['tool', 'log', '--limit', '1000'])).rows.filter((r) => r.seq > seq);
const lastSeq = async () => (await ok('ann', ['tool', 'log', '--limit', '1000'])).rows.reduce((m, r) => Math.max(m, r.seq), 0);
const join = (r) => [r.session, r.run, r.piece];

// The Playbook: one read-only phase with TWO pieces for the AI actor, so that it can be at
// work on two pieces of one run at once.
const PB = 'two-looks';
const FILES = {
  'PLAYBOOK.md': `---\nname: ${PB}\ntitle: Two looks\ndescription: One reading phase with two pieces for the actor.\ngoal: Both looks are done\nbuilder: editor\nphases:\n  - research\n---\n\n# Two looks\n\nThe phase: [[research]]. The team is in team.md: [[editor]] and [[researcher]].\n`,
  'team.md': `---\nplaybook: ${PB}\n---\n\n# Team\n\n## editor\n- kind: builder\n- persona: editor\n- does: owns the work and judges every result\n\n## researcher\n- kind: actor\n- persona: researcher\n- of: [[editor]]\n- does: looks things up\n`,
  'phases/research.md': `---\nphase: research\naccountable: editor\nread-only: true\noutput: two short notes\ndone-when: the editor accepted both notes\n---\n\n# Research\n\nThe phase of [[${PB}]].\n\n## look-up\n- actor: [[researcher]]\n- builder: [[editor]]\n- does: looks up the facts\n- done when: the facts are named\n\n## check-up\n- actor: [[researcher]]\n- builder: [[editor]]\n- does: checks the facts\n- done when: the facts are checked\n`,
};

let session = null;
let run1 = null;
let run2 = null;

before(async () => {
  for (const who of ['owner', 'ann', 'annai']) {
    const r = await ok(null, ['key', 'make', who, '--keys', path.join(tmp, 'keys', who)], { store: null });
    people[who] = { key: r.key, public: r.public };
  }
  const P = people;
  await ok('owner', ['init', '--name', 'playbooks', '--class', 'internal']);
  await ok('owner', ['key', 'add', '--public', P.ann.public, '--name', 'ann', '--kind', 'person', '--right', 'code']);
  P.ann.person = `p-${P.ann.key.slice(2, 12)}`; // the person word of a new person's key
  await ok('owner', ['store', 'add', store, '--store-kind', 'playbooks', '--name', 'playbooks', '--reason', 'the Playbook store of the test']);
  await ok('owner', ['team', 'add', 'engineering', '--reason', 'the developers']);
  await ok('owner', ['builder', 'add', P.ann.key, '--function', 'developer', '--team', 'engineering', '--name', 'Ann', '--reason', 'the builder']);
  await ok('owner', ['key', 'add', '--public', P.annai.public, '--name', 'annai', '--kind', 'actor', '--person', P.ann.person]);
  await ok('owner', ['actor', 'define', 'researcher', '--reason', 'one definition for the test']);
  await ok('ann', ['actor', 'add', P.annai.key, '--as', 'researcher', '--reason', 'the researcher of ann']);
  for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(desk, PB, file)), { recursive: true });
    fs.writeFileSync(path.join(desk, PB, file), text);
  }
  await ok('owner', ['rules', 'set', `trusted=${P.ann.person}`]);
  await ok('ann', ['read', '--line', 'main', '--reason', 'the Playbook'], { folder: desk });
  await ok('ann', ['playbook', 'publish', PB, '--reason', 'the first version']);
  await ok('ann', ['teamplace', 'fill', PB, 'editor', P.ann.person, '--reason', 'ann is the builder']);
  await ok('ann', ['teamplace', 'fill', PB, 'researcher', P.annai.key, '--reason', 'annai is the researcher']);
  const item1 = (await ok('ann', ['item', 'add', 'Look things up\nThe facts are wanted.'])).id;
  const item2 = (await ok('ann', ['item', 'add', 'Look again\nMore facts are wanted.'])).id;
  run1 = (await ok('ann', ['run', 'open', PB, item1, '--reason', 'the first run'])).run;
  run2 = (await ok('ann', ['run', 'open', PB, item2, '--reason', 'the second run'])).run;
  await ok('ann', ['grant', 'give', P.annai.key, '--minutes', '60']);
  const hello = await startServer();
  assert.ok(hello.result, `the tool server started: ${JSON.stringify(hello).slice(0, 300)}`);
  session = (await event(['start'])).session;
  assert.match(String(session), /^r_[0-9a-f]{64}$/, 'the session is open');
});

test('at work on ONE piece: a call that names no piece is written with that piece, its run and the session', async () => {
  await ok('ann', ['piece', 'open', run1, 'research/look-up']);
  const seq = await lastSeq();
  await event(['pre-tool', '--own', 'shell', '--mark', 'reads']);
  await event(['post-tool', '--own', 'shell', '--mark', 'reads']);
  const rows = await rowsAfter(seq);
  assert.equal(rows.length, 1, 'pre-tool that is allowed writes no row; post-tool writes one');
  assert.deepEqual(join(rows[0]), [session, run1, 'research/look-up']);
});

test('at work on SEVERAL pieces: each row names exactly the session, run and piece of its call; nothing is guessed', async () => {
  await ok('ann', ['piece', 'open', run1, 'research/check-up']);
  await ok('ann', ['piece', 'open', run2, 'research/look-up']);
  const work = (await event(['task'])).work.map((w) => [w.run, w.piece]).sort();
  assert.deepEqual(work, [[run1, 'research/check-up'], [run1, 'research/look-up'], [run2, 'research/look-up']].sort(), 'three pieces at work');
  const seq = await lastSeq();
  // A piece that stands in one run only: the run is found from it.
  await event(['post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'research/check-up']);
  // The same piece in two runs: the run is named, each row gets its own.
  await event(['post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'research/look-up', '--run', run1]);
  await event(['post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'research/look-up', '--run', run2]);
  // No piece named, several at work: the session only, never a guessed piece.
  await event(['post-tool', '--own', 'shell', '--mark', 'reads']);
  // A denied call (a tool that changes something, in the read-only phase) carries it too.
  const denied = await event(['post-tool', '--own', 'edit', '--mark', 'changes', '--piece', 'research/check-up']);
  assert.equal(denied.ok, false);
  assert.equal(denied.why, 'read-only-phase');
  assert.deepEqual([denied.session, denied.run, denied.piece], [session, run1, 'research/check-up'], 'the answer names the join key');
  const rows = await rowsAfter(seq);
  assert.deepEqual(rows.map((r) => [...join(r), r.name, r.ok]), [
    [session, run1, 'research/check-up', 'shell', true],
    [session, run1, 'research/look-up', 'shell', true],
    [session, run2, 'research/look-up', 'shell', true],
    [session, null, null, 'shell', true],
    [session, run1, 'research/check-up', 'edit', false],
  ]);
});

test('a piece that cannot be pinned down is refused, and writes no row', async () => {
  const seq = await lastSeq();
  await refused('annai', ['session', 'event', 'post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'research/look-up'], 'USAGE', /more than one run; name the run/);
  await refused('annai', ['session', 'event', 'pre-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'act/make-change'], 'NOT_ALLOWED', /not at work on the piece "act\/make-change"/);
  await refused('annai', ['session', 'event', 'post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'research/look-up', '--run', `r_${'b'.repeat(64)}`], 'NOT_ALLOWED', /not at work on the piece "research\/look-up" of the run/);
  await refused('annai', ['session', 'event', 'post-tool', '--own', 'shell', '--mark', 'reads', '--run', run1], 'USAGE', /named together with the piece/);
  await refused('annai', ['session', 'event', 'post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'not a piece'], 'USAGE', /PHASE\/PIECE/);
  await refused('annai', ['session', 'event', 'post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'research/look-up', '--run', 'not-a-run'], 'BAD_ID', /named by its id/);
  await refused('annai', ['session', 'event', 'post-tool', '--own', 'shell', '--mark', 'reads', '--piece', 'research/look-up', '--piece', 'research/check-up'], 'USAGE', /at most one piece/);
  assert.deepEqual(await rowsAfter(seq), [], 'no refused call wrote a row');
});

test('old rows read as before; a row without the join key is written byte for byte as before', () => {
  const key = `y_${'1'.repeat(64)}`;
  const entry = `r_${'2'.repeat(64)}`;
  const fields = { time: 1700000000000, key, person: 'p-1111111111', actor: key, entry, named: '', version: '1.0.0', tool: 'look', mark: 'reads', ok: true, why: '' };
  // A row of format 1 as the program wrote it before the join key.
  const old = encode([1, fields.time, idToBytes(key, 'key'), fields.person, idToBytes(key, 'key'), idToBytes(entry, 'record'), '', '1.0.0', 'look', 'reads', true, '']);
  assert.deepEqual(Buffer.from(encodeToolRow(fields)), Buffer.from(old), 'no join key: the same bytes as before');
  const read = decodeToolRow(old);
  assert.deepEqual([read.session, read.run, read.piece], [null, null, '']);
  assert.equal(read.entry, entry);
  assert.equal(read.version, '1.0.0');
  // Format 2 round trip, and a session alone.
  const s = `r_${'3'.repeat(64)}`;
  const r = `r_${'4'.repeat(64)}`;
  const two = decodeToolRow(encodeToolRow({ ...fields, session: s, run: r, piece: 'research/look-up' }));
  assert.deepEqual([two.session, two.run, two.piece, two.entry, two.tool], [s, r, 'research/look-up', entry, 'look']);
  const alone = decodeToolRow(encodeToolRow({ ...fields, session: s }));
  assert.deepEqual([alone.session, alone.run, alone.piece], [s, null, '']);
  // A piece without its run, and a piece of the wrong form, are never written.
  assert.throws(() => encodeToolRow({ ...fields, session: s, piece: 'research/look-up' }), /together with its run/);
  assert.throws(() => encodeToolRow({ ...fields, session: s, run: r, piece: 'no piece' }), /PHASE\/PIECE/);
  // A newer format is refused clearly; a broken row is called damaged.
  assert.throws(() => decodeToolRow(encode([3, ...Array(14).fill(null)])), (err) => err.code === 'BAD_FORMAT');
  assert.throws(() => decodeToolRow(encode([2, fields.time, idToBytes(key, 'key')])), (err) => err.code === 'DAMAGED');
  assert.throws(() => decodeToolRow(encode([1, ...Array(14).fill(null)])), (err) => err.code === 'DAMAGED');
});
