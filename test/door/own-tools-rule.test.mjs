// THE RULE actors.own_tools: the list of the own tools of an AI agent that may run.
//
// What is tested (the commands "rules set", "rules show", "session event pre-tool/post-tool"
// and "tool log"):
//   - the rule is in the rule book: its default is the empty list, and the owner sets it;
//   - the rule book is signed by the owner only: an admin who tries is refused, and a bad
//     name in the list is refused with a clear message;
//   - with a list, an own tool on it runs and one that is not on it is refused with
//     own-not-allowed (pre-tool), and written down as denied (post-tool, the tool log);
//   - with the list empty again, every own tool runs.
//
// Run: node --test test/door/own-tools-rule.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from '../../src/front/cli.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-own-tools-'));
const store = path.join(tmp, 'store');
const people = {};
let server = null; // the AI tool server of the actor: it starts the session
after(async () => {
  if (server) {
    const closed = new Promise((done) => server.once('close', done));
    server.stdin.end();
    await Promise.race([closed, new Promise((done) => setTimeout(done, 15000))]);
    server.kill();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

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
  return out.error;
}
const setOwnTools = (who, list) => {
  const file = path.join(tmp, 'own-tools.json');
  fs.writeFileSync(file, JSON.stringify({ 'actors.own_tools': list }));
  return go(who, ['rules', 'set', '--file', file]);
};
const event = (words) => ok('annai', ['session', 'event', ...words]);
const ownRows = async (seq) => (await ok('ann', ['tool', 'log', '--limit', '1000'])).rows.filter((r) => r.seq > seq && r.own === true);
const lastSeq = async () => (await ok('ann', ['tool', 'log', '--limit', '1000'])).rows.reduce((m, r) => Math.max(m, r.seq), 0);

before(async () => {
  for (const who of ['owner', 'adm', 'ann', 'annai']) {
    const r = await ok(null, ['key', 'make', who, ...(who === 'adm' ? ['--with-vault'] : []), '--keys', path.join(tmp, 'keys', who)], { store: null });
    people[who] = r;
  }
  const P = people;
  const person = `p-${P.ann.key.slice(2, 12)}`;
  await ok('owner', ['init', '--name', 'own-tools', '--class', 'code']);
  await ok('owner', ['key', 'add', '--public', P.adm.public, '--role', 'admin', '--vault', P.adm.vault, '--name', 'adm']);
  await ok('owner', ['key', 'add', '--public', P.ann.public, '--name', 'ann', '--kind', 'person', '--right', 'code']);
  await ok('owner', ['team', 'add', 'engineering', '--reason', 'the developers']);
  await ok('owner', ['builder', 'add', P.ann.key, '--function', 'developer', '--team', 'engineering', '--name', 'Ann', '--reason', 'the builder']);
  await ok('owner', ['key', 'add', '--public', P.annai.public, '--name', 'annai', '--kind', 'actor', '--person', person]);
  await ok('owner', ['actor', 'define', 'researcher', '--reason', 'one definition for the test']);
  await ok('ann', ['actor', 'add', P.annai.key, '--as', 'researcher', '--reason', 'the researcher of ann']);
  await ok('ann', ['grant', 'give', P.annai.key, '--minutes', '60']);
  const hello = await startServer();
  assert.ok(hello.result, `the tool server started: ${JSON.stringify(hello).slice(0, 300)}`);
});

test('the rule is in the rule book, empty by default; only the owner sets it, and a bad name is refused', async () => {
  const shown = JSON.stringify(await ok('owner', ['rules', 'show']));
  assert.match(shown, /actors\.own_tools/, 'the rule book lists the rule');
  // An admin does not sign the rule book: refused, and nothing changes.
  const byAdmin = await setOwnTools('adm', ['shell']);
  assert.equal(byAdmin.ok, false, 'an admin set the rule book');
  assert.equal(byAdmin.error.code, 'NEVER_AUTOMATIC', `${byAdmin.error.code}: ${byAdmin.error.message}`);
  assert.match(byAdmin.error.message, /owner's signature/);
  await refused('owner', ['rules', 'set', 'actors.own_tools=Bad Name!'], 'USAGE', /own_tools/);
  // Still empty: every own tool runs.
  assert.equal((await event(['pre-tool', '--own', 'edit', '--mark', 'reads'])).ok, true, 'with the default (empty) every own tool runs');
});

test('with a list, a tool on it runs and one that is not on it is refused with own-not-allowed and written down', async () => {
  const set = await setOwnTools('owner', ['shell', 'read.file']);
  assert.ok(set.ok, `the owner sets the rule: ${set.error && set.error.message}`);
  assert.match(JSON.stringify(await ok('owner', ['rules', 'show'])), /shell/);
  const seq = await lastSeq();
  assert.equal((await event(['pre-tool', '--own', 'shell', '--mark', 'reads'])).ok, true, 'a name on the list runs');
  assert.equal((await event(['pre-tool', '--own', 'read.file', '--mark', 'reads'])).ok, true, 'a name with a dot on the list runs');
  const e = await refused('annai', ['session', 'event', 'pre-tool', '--own', 'edit', '--mark', 'changes'], 'NOT_ALLOWED', /own-not-allowed/);
  assert.match(e.message, /actors\.own_tools/);
  assert.match(e.message, /"edit" is not on it/);
  const post = await event(['post-tool', '--own', 'edit', '--mark', 'changes']);
  assert.equal(post.ok, false, 'post-tool writes it down as denied');
  assert.equal(post.why, 'own-not-allowed');
  const rows = await ownRows(seq);
  assert.deepEqual(rows.filter((r) => r.name === 'edit').map((r) => [r.ok, r.why]), [[false, 'own-not-allowed'], [false, 'own-not-allowed']], 'the refused check and the post-tool are rows of the tool log');
  // The list empty again: every own tool runs.
  assert.ok((await setOwnTools('owner', [])).ok);
  assert.equal((await event(['pre-tool', '--own', 'edit', '--mark', 'changes'])).ok, true);
});
