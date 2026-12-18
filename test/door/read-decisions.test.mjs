// THE ONE READ CHECK decides a list exactly as it decides each point on its own.
//
// reader.filter(points) decides a whole list in one steady stretch of the records
// (storage/records-sqlite.mjs steady: the rows the rules read are read once for the list).
// reader.may(point) decides one point with no stretch: the way every point was decided
// before the stretch existed. On a store made through the commands, with every kind of rule
// that opens or closes a read (a right of a person, a right of a team, a restricted mark, a
// restricted mark with a share by name, a share that ends, a hold, a folder with no right),
// both must give the same answer for every point, now and after the short share has ended.
//
// And the stretch itself: a write inside a stretch is seen by the next read of the stretch.
//
// Run: node --test test/door/read-decisions.test.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const bin = path.join(root, 'bin', 'orchard.mjs');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-decide-'));
const keys = path.join(base, 'keys');
const storeDir = path.join(base, 'store');
const work = path.join(base, 'w');
const DAY = 24 * 60 * 60 * 1000;

function orchard(args) {
  return execFileSync(process.execPath, ['--disallow-code-generation-from-strings', bin, ...args], {
    cwd: work,
    env: { ...process.env, ORCHARD_KEYS: keys, ORCHARD_STORE: storeDir, ORCHARD_FOLDER: work },
    encoding: 'utf8',
  });
}

const FILES = ['pub/a.js', 'pub/locked.js', 'pub/locked-shared.js', 'team/t.js', 'shared/s.js', 'shared/old.js', 'secret/x.js'];
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

before(() => {
  for (const f of FILES) {
    fs.mkdirSync(path.join(work, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), `export function f_${f.replace(/[/.-]/g, '_')}() { return 1; }\n`);
  }
  fs.mkdirSync(keys, { recursive: true });
  orchard(['key', 'make', 'owner']);
  const pub = /Its public key: ([0-9a-f]{64})/.exec(orchard(['key', 'make', 'reader']))[1];
  const o = (...args) => orchard([...args, '--key', 'owner']);
  o('init', '--name', 'decide', '--class', 'code');
  o('read', '--line', 'work', '--reason', 'the decision test reads its files');
  o('graph', 'build', '--line', 'work');
  const id = /Registered the key (y_[0-9a-f]{64})/.exec(o('key', 'add', '--public', pub, '--name', 'reader', '--person', 'reader'))[1];
  o('team', 'add', 'core', '--reason', 'the team of the decision test');
  o('builder', 'add', id, '--team', 'core', '--reason', 'the reader of the decision test');
  o('access', 'set', 'write', '--person', 'owner', '--reason', 'the owner writes everything');
  o('access', 'set', 'read', '--person', 'reader', '--path', 'pub', '--reason', 'the reader reads pub');
  o('access', 'set', 'read', '--team', 'core', '--path', 'team', '--reason', 'the team reads team');
  o('restricted', 'add', 'file', 'pub/locked.js', '--reason', 'restricted, shared with nobody');
  o('restricted', 'add', 'file', 'pub/locked-shared.js', '--reason', 'restricted, shared by name');
  o('share', 'give', 'reader', 'shared/s.js', 'pub/locked-shared.js', '--until', day(Date.now() + 365 * DAY), '--reason', 'a long share');
  o('share', 'give', 'reader', 'shared/old.js', '--until', day(Date.now() + 2 * DAY), '--reason', 'a short share');
  o('hold', 'set', 'store', '--case', 'case-one', '--reason', 'a hold of the decision test');
});

after(() => fs.rmSync(base, { recursive: true, force: true }));

test('filter (one steady stretch) and may (each point alone) decide every point the same', async () => {
  await import('../../src/front/cli.mjs'); // every read rule, loaded as the program loads them
  const { openStore } = await import('../../src/truth/store.mjs');
  const { openReader } = await import('../../src/door/reading.mjs');
  const { registerOf } = await import('../../src/truth/registry.mjs');
  const { graphOf, pointOf } = await import('../../src/graph/graph.mjs');
  const store = openStore(storeDir, { readOnly: true });
  try {
    const who = registerOf(store).list().find((k) => k.person === 'reader');
    const view = graphOf(store, 'work');
    const points = [];
    for (const f of FILES) {
      points.push({ kind: 'file', id: f }, { kind: 'folder', id: f.split('/')[0] }, { kind: 'content', id: 'c', folder: f });
      for (const n of view.inFile(f)) points.push(pointOf(n));
    }
    points.push({ kind: 'store', id: 's' }, { kind: 'line', id: 'work' }, { kind: 'log', id: 'access' }, { kind: 'hold', id: 'list' }, { kind: 'restricted', id: 'r' });
    // What the rules must say of the files: now, and once the short share has ended.
    const want = {
      now: { 'pub/a.js': true, 'pub/locked.js': false, 'pub/locked-shared.js': true, 'team/t.js': true, 'shared/s.js': true, 'shared/old.js': true, 'secret/x.js': false },
      later: { 'pub/a.js': true, 'pub/locked.js': false, 'pub/locked-shared.js': true, 'team/t.js': true, 'shared/s.js': true, 'shared/old.js': false, 'secret/x.js': false },
    };
    for (const [when, now] of [['now', Date.now()], ['later', Date.now() + 10 * DAY]]) {
      const reader = openReader(store, who, now);
      const alone = points.map((p) => reader.may(p));
      const kept = new Set(reader.filter(points));
      const together = points.map((p) => kept.has(p));
      const differ = points.filter((p, i) => alone[i] !== together[i]).map((p) => JSON.stringify(p));
      assert.deepEqual(differ, [], `${when}: filter and may differ`);
      for (const f of FILES) assert.equal(kept.has(points.find((p) => p.kind === 'file' && p.id === f)), want[when][f], `${when}: ${f}`);
      // Every node of a file is decided as its file is.
      for (const f of FILES) {
        for (const p of points.filter((x) => x.kind === 'node' && x.folder === f)) assert.equal(kept.has(p), want[when][f], `${when}: a node of ${f}`);
      }
    }
  } finally {
    store.close();
  }
});

test('a steady stretch sees a write made inside it', async () => {
  const { SqliteRecords } = await import('../../src/storage/records-sqlite.mjs');
  const records = new SqliteRecords(':memory:');
  try {
    records.append('t.log', 'k', Buffer.from('one'));
    records.set('t.map', 'k', Buffer.from('a'));
    records.steady(() => {
      const first = records.head('t.log');
      assert.equal(records.head('t.log').seq, first.seq, 'kept within the stretch');
      records.append('t.log', 'k', Buffer.from('two'));
      assert.equal(records.head('t.log').seq, first.seq + 1, 'the write is seen at once');
      assert.equal(records.get('t.map', 'k').value.toString(), 'a');
      records.set('t.map', 'k', Buffer.from('b'));
      assert.equal(records.get('t.map', 'k').value.toString(), 'b', 'the write is seen at once');
      // What the stretch hands out is a copy: changing it changes nothing kept.
      records.get('t.map', 'k').value[0] = 0x7a;
      assert.equal(records.get('t.map', 'k').value.toString(), 'b');
    });
    assert.equal(records.head('t.log').seq, 2);
  } finally {
    records.close();
  }
});
