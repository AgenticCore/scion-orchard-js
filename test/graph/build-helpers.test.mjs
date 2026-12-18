// THE OPTION --helpers OF "graph build" AND "graph rebuild": files read on the other cores.
//
// What is tested:
//   - a graph built with helpers is the same, row for row and byte for byte, as the graph
//     built with none (--helpers 0), and as the graph built with the number worked out from
//     this computer (no option);
//   - the answer counts the same files read;
//   - a number that is not a whole number from 0 to 32 is refused with a clear message.
//
// Run: node --test test/graph/build-helpers.test.mjs

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const bin = path.join(root, 'bin', 'orchard.mjs');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-helpers-'));
const keys = path.join(base, 'keys');
const storeDir = path.join(base, 'store');
const work = path.join(base, 'w');
after(() => fs.rmSync(base, { recursive: true, force: true }));

const env = { ...process.env, ORCHARD_KEYS: keys, ORCHARD_STORE: storeDir, ORCHARD_FOLDER: work, ORCHARD_KEY: 'owner' };
const node = ['--disallow-code-generation-from-strings', bin];
const orchard = (...args) => execFileSync(process.execPath, [...node, ...args], { cwd: work, env, encoding: 'utf8' });
const tried = (...args) => spawnSync(process.execPath, [...node, ...args], { cwd: work, env, encoding: 'utf8' });

// Every row of the graph, in order, as one hash.
function graphHash() {
  const db = new DatabaseSync(path.join(storeDir, 'derived.sqlite'), { readOnly: true });
  const h = crypto.createHash('sha256');
  let rows = 0;
  for (const r of db.prepare('SELECT map, key, value FROM map_rows ORDER BY map, key').iterate()) {
    h.update(r.map).update('\0').update(Buffer.from(r.key)).update('\0').update(Buffer.from(r.value)).update('\n');
    rows += 1;
  }
  db.close();
  return { rows, hash: h.digest('hex') };
}

const rebuild = (...more) => JSON.parse(orchard('graph', 'rebuild', '--line', 'work', '--json', ...more)).result;

before(() => {
  // More files than a build reads without helpers (read-pool.mjs HELPER_MIN_FILES), in a
  // few folders, importing each other: pieces, links and words to compare.
  for (let d = 0; d < 6; d += 1) {
    for (let f = 0; f < 30; f += 1) {
      const dir = path.join(work, `pkg${d}`);
      fs.mkdirSync(dir, { recursive: true });
      const next = `./m${(f + 1) % 30}.js`;
      fs.writeFileSync(path.join(dir, `m${f}.js`), `import { run${(f + 1) % 30} } from '${next}';\nexport function run${f}(totalPrice) {\n  return run${(f + 1) % 30}(totalPrice + ${f});\n}\nexport class Box${d}x${f} {\n  open() { return run${f}(1); }\n}\n`);
    }
    fs.writeFileSync(path.join(work, `pkg${d}`, 'notes.py'), `def helper_${d}(a, b):\n    return a + b\n`);
  }
  fs.writeFileSync(path.join(work, 'pkg0', 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
  fs.mkdirSync(keys, { recursive: true });
  orchard('key', 'make', 'owner');
  orchard('init', '--name', 'helpers', '--class', 'code');
  orchard('read', '--line', 'work', '--reason', 'the helpers test reads its files');
});

test('a graph built with helpers is the same row for row as one built without', () => {
  const none = rebuild('--helpers', '0');
  const without = graphHash();
  assert.ok(without.rows > 500, `the graph has rows to compare (${without.rows})`);
  const three = rebuild('--helpers', '3');
  assert.deepEqual(graphHash(), without, 'with 3 helpers the graph is the same');
  assert.equal(three.read, none.read, 'the same files read');
  const worked = rebuild();
  assert.deepEqual(graphHash(), without, 'with the number worked out from this computer the graph is the same');
  assert.equal(worked.read, none.read, 'the same files read');
});

test('a number of helpers that is not a whole number from 0 to 32 is refused', () => {
  for (const bad of ['33', '-1', '1.5']) {
    const r = tried('graph', 'build', '--line', 'work', '--helpers', bad);
    assert.notEqual(r.status, 0, `--helpers ${bad} was refused`);
    assert.match(r.stdout + r.stderr, /helpers/, `--helpers ${bad}: the message names the option`);
  }
  const words = tried('graph', 'build', '--line', 'work', '--helpers', 'many');
  assert.notEqual(words.status, 0, '--helpers many was refused');
});
