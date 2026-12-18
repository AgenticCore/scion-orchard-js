// The leak detector: looks for hidden content everywhere in a store.
//
// Hidden and purged content must be nowhere in the clear: not in the file store, not in a
// record, not in anything that was worked out, not in any file of the store folder. The
// detector does not trust any of the code that is meant to keep it out. It looks itself:
//   1. the gate: every hidden content answers with the placeholder, its bytes are not in
//      the file store, a purged one has no sealed copy left, a hidden one has its sealed copy;
//   2. every object of the file store, read back as plain bytes;
//   3. every row of every log and every map, in the records and in the worked-out data;
//   4. every file under the store folder, byte by byte as it lies on disk.
// It knows hidden text by its marks (marks.mjs); it never has the text itself. So it knows
// what the marks know, and no more: see "what is not recognised" there (a packed copy, a
// copy in other words).
// It changes nothing. Returns { ok, leaks: [{ where, what }], notes: [{ where, what }]
// (left-overs that are no leak: a sealed copy nobody needs), looked: { … } }.
//
// The working places ("every new table, index, cache and log is scanned for
// hidden content and secret values"), STAGE2_PLACES below. They are looked at for hidden
// text as every row and every file is (steps 3 and 4), and also for SECRET VALUES:
//   5. every text inside every row of the logs of the ledger (LEDGER_LOGS) and of the access
//      log; the files remote.json, folders.json and server.json of the store folder;
//   6. a cache (a store that keeps a signed hidden list, hidden-list.bin): no content on that
//      list is still in its file store;
//   7. a seed folder (opts.folders, the folders of the seeds this machine knows): no content
//      that is hidden or purged in this store is in the seed, no file of it holds hidden text,
//      and its seed.json holds no secret value.
// findLeaks(store, { folders: [seed folders] }).

import fs from 'node:fs';
import path from 'node:path';
import { decode } from '../base/enc.mjs';
import { idFromBytes } from '../base/hash.mjs';
import { show } from './gate.mjs';
import { PLACEHOLDER, grayQueue } from './gray.mjs';
import { decodeSigned } from './hidden-list.mjs';
import { LEDGER_LOGS } from './ledger.mjs';
import { hasMarks, hiddenTextScanner, markGroupOf, markRowsOf } from './marks.mjs';
import { rulesOf } from './rulebook.mjs';
import { scanSecrets } from './secrets.mjs';
import { openStore } from './store.mjs';
import { vaultFileOf, vaultFiles } from './vault.mjs';

// The working places the detector names: the logs, the files of a store folder, the file
// of a cache, the file of a seed.
export const STAGE2_PLACES = Object.freeze({
  // (The tool log, the log "tools", is scanned like the access log.)
  logs: Object.freeze([...Object.keys(LEDGER_LOGS), 'access', 'tools']),
  files: Object.freeze(['remote.json', 'folders.json', 'server.json']),
  cache: 'hidden-list.bin',
  seed: 'seed.json',
});

// Every text inside an encoded value (and inside bytes that are an encoded value themselves).
function textsOf(value, depth, out) {
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') return out;
  if (typeof value === 'string') {
    if (value.length >= 8) out.push(value);
    return out;
  }
  if (value instanceof Uint8Array) {
    if (depth < 4 && value.length >= 8) {
      try {
        textsOf(decode(value), depth + 1, out);
      } catch {
        // plain bytes (an id, a signature): no text
      }
    }
    return out;
  }
  if (Array.isArray(value)) for (const v of value) textsOf(v, depth, out);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { textsOf(v, depth, out); textsOf(k, depth, out); }
  return out;
}

function holdsSecret(scan, texts) {
  return texts.some((t) => scanSecrets(Buffer.from(t, 'utf8'), { ...scan, force: true }).length > 0);
}

// Steps 5 to 7 (see above).
function stage2(store, opts, leaks, looked) {
  const rules = rulesOf(store);
  const scan = { storeId: store.id, accepted: new Set(rules['secrets.accepted']) };
  // 5. The logs of the ledger and the access log; the setting files of the store folder.
  for (const log of STAGE2_PLACES.logs) {
    for (let after = 0; ; ) {
      const rows = store.records.range(log, after, 500);
      if (!rows.length) break;
      for (const row of rows) {
        after = row.seq;
        looked.stage2 += 1;
        let texts = [];
        try {
          texts = textsOf(decode(row.body), 0, [String(row.key)]);
        } catch {
          texts = [String(row.key)];
        }
        if (holdsSecret(scan, texts)) leaks.push({ where: `the records, log "${log}", row ${row.seq}`, what: 'the row holds a secret value' });
      }
    }
  }
  for (const name of STAGE2_PLACES.files) {
    const file = path.join(store.dir, name);
    if (!fs.existsSync(file)) continue;
    looked.stage2 += 1;
    if (scanSecrets(fs.readFileSync(file), { ...scan, force: true }).length) leaks.push({ where: `the file ${name}`, what: 'the file holds a secret value' });
  }
  // 6. A cache: what its hidden list names is not in it any more.
  const kept = path.join(store.dir, STAGE2_PLACES.cache);
  if (fs.existsSync(kept)) {
    looked.stage2 += 1;
    let ids = [];
    try {
      const v = decode(decodeSigned(fs.readFileSync(kept)).body);
      ids = Array.isArray(v) && Array.isArray(v[5]) ? v[5] : [];
    } catch {
      leaks.push({ where: `the file ${STAGE2_PLACES.cache}`, what: 'the hidden list of this cache is not readable, so it cannot be known what it must not hold' });
    }
    for (const raw of ids) {
      let id = null;
      try {
        id = idFromBytes(raw, 'content');
        if (store.content.state(id) === 'present') leaks.push({ where: `the file store of this cache, content ${id}`, what: 'a content on the signed hidden list is still in the cache' });
      } catch {
        // not an id of a content
      }
    }
  }
  // 7. The seed folders.
  const gray = grayQueue(store);
  for (const folder of opts.folders || []) {
    const where = `the seed ${folder}`;
    if (!fs.existsSync(path.join(folder, STAGE2_PLACES.seed))) {
      leaks.push({ where, what: 'the folder is no seed (it has no seed.json): it could not be looked at' });
      continue;
    }
    looked.stage2 += 1;
    if (scanSecrets(fs.readFileSync(path.join(folder, STAGE2_PLACES.seed)), { ...scan, force: true }).length) leaks.push({ where: `${where}, file ${STAGE2_PLACES.seed}`, what: 'the file holds a secret value' });
    let seed = null;
    try {
      seed = openStore(folder, { readOnly: true, immutable: true });
      if (seed.id !== store.id) {
        leaks.push({ where, what: 'the seed is of another store; look at it with that store' });
        continue;
      }
      for (const e of gray) if (seed.content.state(e.content) === 'present') leaks.push({ where: `${where}, content ${e.content}`, what: `the seed holds a ${e.state} content: take the seed out of the register (orchard seed remove) and delete the folder` });
    } catch {
      leaks.push({ where, what: 'the records of the seed do not open; it could not be looked at' });
    } finally {
      if (seed) seed.close();
    }
    if (hasMarks(store)) {
      for (const file of filesUnder(folder)) {
        looked.files += 1;
        if (holds(store, (on) => on(fs.readFileSync(file)))) leaks.push({ where: `${where}, file ${path.relative(folder, file).split(path.sep).join('/')}`, what: 'the file holds hidden text in the clear' });
      }
    }
  }
}

function holds(store, eachPart) {
  const s = hiddenTextScanner(store);
  eachPart((part) => s.push(part));
  return s.hits().length > 0;
}

// A row of a log or a map: as it lies there, and every text inside it by itself. (A row is
// encoded: a line of text inside it has no line ends around it, and would not be seen as
// a line.)
function rowHolds(store, key, bytes) {
  if (holds(store, (on) => on(Buffer.concat([Buffer.from(String(key), 'utf8'), Buffer.from('\n'), bytes])))) return true;
  const look = (value, depth) => {
    if (typeof value === 'string') return value.length >= 20 && holds(store, (on) => on(Buffer.from(value, 'utf8')));
    if (value instanceof Uint8Array) {
      if (value.length < 20) return false;
      if (depth < 4) {
        try {
          if (look(decode(value), depth + 1)) return true;
        } catch {
          // plain bytes, not an encoded value
        }
      }
      return holds(store, (on) => on(value));
    }
    if (Array.isArray(value)) return value.some((v) => look(v, depth));
    if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => look(k, depth) || look(v, depth));
    return false;
  };
  try {
    return look(decode(bytes), 0);
  } catch {
    return false;
  }
}

function rowsOf(backend, leaks, where, store, looked) {
  for (const log of backend.logs ? backend.logs() : []) {
    for (let after = 0; ; ) {
      const rows = backend.range(log, after, 500);
      if (!rows.length) break;
      for (const row of rows) {
        looked.rows += 1;
        if (rowHolds(store, row.key, row.body)) leaks.push({ where: `${where}, log "${log}", row ${row.seq}`, what: 'the row holds hidden text' });
        after = row.seq;
      }
    }
  }
  for (const map of backend.maps ? backend.maps() : []) {
    for (const row of backend.keys(map)) {
      looked.rows += 1;
      if (rowHolds(store, row.key, row.value)) leaks.push({ where: `${where}, map "${map}", key ${String(row.key).slice(0, 80)}`, what: 'the entry holds hidden text' });
    }
  }
}

function filesUnder(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) filesUnder(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

export function findLeaks(store, opts = {}) {
  const leaks = [];
  const looked = { hidden: 0, objects: 0, rows: 0, files: 0, bytes: 0, stage2: 0 };
  const gray = grayQueue(store);
  looked.hidden = gray.length;
  // 1. The gate, and the state of each hidden content.
  for (const e of gray) {
    const shown = show(store, e.content);
    if (shown.state === 'ok' || !shown.bytes || shown.bytes.toString('utf8') !== PLACEHOLDER) leaks.push({ where: `the gate, content ${e.content}`, what: 'a read of hidden content does not give the placeholder' });
    if (store.content.state(e.content) === 'present') leaks.push({ where: `the file store, content ${e.content}`, what: `the bytes of ${e.state} content are in the file store` });
    const sealed = fs.existsSync(vaultFileOf(store, e.content));
    if (e.state === 'hidden' && !sealed) leaks.push({ where: `the vault, content ${e.content}`, what: 'a hidden content has no sealed copy (it was not purged by two admins)' });
    // The marks are what keeps the text out. (With
    // the marks taken away by hand, the detector would otherwise find nothing and say nothing.)
    if (e.marks !== null && e.marks > 0 && markRowsOf(store, markGroupOf(store, e.content)) < e.marks) leaks.push({ where: `the marks of content ${e.content}`, what: `the store kept ${e.marks} marks of this ${e.state} content and has fewer now: its text would not be known again` });
  }
  // The vault: nothing of a purged content, under any name; and what else lies there.
  const state = new Map(gray.map((e) => [e.content, e.state]));
  // The sealed values of the secrets that were masked in a purged content are gone too.
  for (const e of gray) {
    if (e.state !== 'purged') continue;
    for (const row of store.records.find('secrets', e.content)) {
      if (store.records.get('seals', String(row.seq))) leaks.push({ where: `the records, map "seals", key ${row.seq}`, what: 'the sealed value of a secret of a purged content is still kept' });
    }
  }
  const notes = [];
  for (const f of vaultFiles(store)) {
    if (f.content !== null && state.get(f.content) === 'purged') leaks.push({ where: `the vault, file ${f.name}`, what: 'a purged content still has a sealed copy' });
    else if (f.content === null) notes.push({ where: `the vault, file ${f.name}`, what: 'a file that is no sealed copy lies in the vault' });
    else if (f.tmp !== null) notes.push({ where: `the vault, file ${f.name}`, what: 'a half-written sealed copy (its writer was killed, or is still writing); it goes at the next open' });
    else if (!state.has(f.content)) notes.push({ where: `the vault, file ${f.name}`, what: 'a sealed copy of a content that is not hidden (a hide that was cut short); hide the content again, or the clean-up takes the copy away' });
  }
  // 5 to 7: the working places, for secret values (and a cache, a seed for what is hidden).
  stage2(store, opts, leaks, looked);
  if (!hasMarks(store)) return { ok: leaks.length === 0, leaks, notes, looked };
  // 2. Every object of the file store, as plain bytes; and every large content as a whole
  //    (its pieces, one by one, can each hold too little of a hidden text to be known).
  for (const o of store.files.list()) {
    looked.objects += 1;
    if (o.id.startsWith('m_')) {
      const id = `f_${o.id.slice(2)}`;
      if (!state.has(id) && store.content.state(id) === 'present' && holds(store, (on) => store.content.read(id, on))) leaks.push({ where: `the file store, content ${id}`, what: 'the content holds hidden text' });
      continue;
    }
    const bytes = store.files.get(o.id);
    if (bytes && holds(store, (on) => on(bytes))) leaks.push({ where: `the file store, object ${o.id}`, what: 'the object holds hidden text' });
  }
  // 3. Every row of the records and of the worked-out data.
  rowsOf(store.records, leaks, 'the records', store, looked);
  rowsOf(store.derived, leaks, 'the worked-out data', store, looked);
  // 4. Every file of the store folder, as it lies on disk.
  for (const file of filesUnder(store.dir)) {
    looked.files += 1;
    const fd = fs.openSync(file, 'r');
    try {
      const s = hiddenTextScanner(store);
      const block = Buffer.allocUnsafe(1024 * 1024);
      for (let pos = 0; ; ) {
        const n = fs.readSync(fd, block, 0, block.length, pos);
        if (n === 0) break;
        s.push(Buffer.from(block.subarray(0, n)));
        pos += n;
        looked.bytes += n;
      }
      if (s.hits().length) leaks.push({ where: `the file ${path.relative(store.dir, file).split(path.sep).join('/')}`, what: 'the file holds hidden text in the clear' });
    } finally {
      fs.closeSync(fd);
    }
  }
  return { ok: leaks.length === 0, leaks, notes, looked };
}
