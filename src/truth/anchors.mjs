// Anchors: what ties the logs of a store down against someone who can write its files.
//
// A log is chained: a row changed or taken out in the middle is found. But a person who can
// write the files of the store can cut rows off the end, or change a row and work the chain
// out again. What they cannot do is sign as the auditor. So the auditor (who never holds
// an admin key) signs, now and then, the ends of the logs as they stand: for every
// log its name, how many rows it has, and the chain value of the last one. That signed
// statement is an anchor. It is kept in the store (the log "anchors"), and a copy of it is
// kept outside the store, in a place where admin keys do not work: a file the auditor
// holds. Later, every log is checked against every anchor: the row the
// anchor names must still be there, with the same chain value. A log that was changed
// before that row, or cut short, does not pass; and an anchor that is in the copy and
// missing in the store says that the anchors themselves were cut.
//
// What an anchor cannot do, said plainly: rows that were written after the newest anchor
// are covered only by the chain. The more often the auditor signs, the smaller that window.
//
// An anchor is a signed request of the door ("anchor"): encode([body, signer key id, signature]),
// with the payload { at: time, heads: [[log, rows, chain]] }.
// The outside copy is a text file: one anchor a line, in hex. It is only ever added to.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { verifySignature } from './keys.mjs';
import { checkedRegister } from './registry.mjs';

export const ANCHOR_LOG = 'anchors';

// The ends of every log of the store, as an anchor names them: [[log, rows, chain]], by name.
export function headsOf(store) {
  return store.records
    .logs()
    .sort()
    .map((log) => {
      const head = store.records.head(log);
      return [log, head.seq, Buffer.from(head.chain)];
    });
}

export function encodeAnchor(request) {
  return encode([Buffer.from(request.body), idToBytes(request.sigs[0][0], 'key'), Buffer.from(request.sigs[0][1])]);
}

// Reads an anchor. Returns { body, key, sig, storeId, at, heads: [[log, rows, chain]] }, or
// refuses bytes that are not one.
export function readAnchor(bytes) {
  let v;
  let r;
  try {
    v = decode(bytes);
    r = decode(v[0]);
  } catch {
    fail('DAMAGED', 'an anchor is not readable');
  }
  if (!Array.isArray(v) || v.length !== 3 || !Array.isArray(r) || r.length !== 4 || r[1] !== 'anchor' || !r[3] || !Array.isArray(r[3].heads)) fail('DAMAGED', 'an anchor is not readable');
  for (const h of r[3].heads) if (!Array.isArray(h) || h.length !== 3 || typeof h[0] !== 'string' || !Number.isSafeInteger(h[1]) || !(h[2] instanceof Uint8Array)) fail('DAMAGED', 'an anchor is not readable');
  return { body: v[0], key: idFromBytes(v[1], 'key'), sig: v[2], storeId: idFromBytes(r[2], 'record'), at: r[3].at, heads: r[3].heads };
}

// The anchors the store itself holds, oldest first (their bytes).
export function anchorsOf(store) {
  const out = [];
  for (let after = 0; ; ) {
    const rows = store.records.range(ANCHOR_LOG, after, 500);
    if (!rows.length) break;
    for (const row of rows) {
      out.push(Buffer.from(row.body));
      after = row.seq;
    }
  }
  return out;
}

// Adds one anchor to the outside copy (a file the auditor holds).
export function appendAnchorCopy(file, anchor) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${Buffer.from(anchor).toString('hex')}\n`);
}

// The anchors of an outside copy, oldest first (their bytes). No such file: none.
export function readAnchorCopy(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      if (!/^[0-9a-f]+$/.test(line)) fail('DAMAGED', `the copy of the anchors in ${file} holds a line that is not an anchor`);
      return Buffer.from(line, 'hex');
    });
}

// Checks the logs of a store against anchors.
//   outside:  the anchors of the outside copy (bytes); the store's own are always checked
// Returns the problems found ([] = every anchored row is still there, unchanged).
export function checkAnchors(store, outside = []) {
  const problems = [];
  // Who a key was at the time of an anchor: the register as it stood after every key event
  // up to then. (The signer must have been the auditor, or the owner without an admin key,
  // at that time; what the key became later does not count.)
  // "Then" is said by the anchor itself: it names how many key events there were. It is
  // never worked out from the times of key events. (One admin could sign a key event with
  // a false time, and every later anchor would then read as "not signed by the auditor of
  // its time".)
  const registers = new Map();
  const signerThen = (keyId, heads) => {
    const named = heads.find((h) => h[0] === 'keys');
    const upTo = named ? named[1] : 0;
    if (upTo > store.records.head('keys').seq) return null; // the log of keys was cut short: said below
    if (!registers.has(upTo)) registers.set(upTo, checkedRegister(store, upTo));
    const then = registers.get(upTo);
    const key = then.get(keyId);
    if (!key || key.revoked || key.kind !== 'person') return null;
    const adminToo = then.list().some((k) => !k.revoked && k.person === key.person && k.roles.includes('admin'));
    return key.roles.includes('auditor') || (key.roles.includes('owner') && !adminToo) ? key : null;
  };
  const chains = new Map(); // log -> the result of working its chain out again
  const own = anchorsOf(store);
  const ownHex = new Set(own.map((a) => a.toString('hex')));
  const all = [...own.map((bytes) => ({ bytes, where: 'the store' }))];
  for (const bytes of outside) {
    if (!ownHex.has(Buffer.from(bytes).toString('hex'))) {
      all.push({ bytes: Buffer.from(bytes), where: 'the outside copy' });
      problems.push('an anchor of the outside copy is missing in the store: the log of anchors was changed or cut short');
    }
  }
  for (const { bytes, where } of all) {
    let a;
    try {
      a = readAnchor(bytes);
    } catch (err) {
      problems.push(`an anchor in ${where} is not readable: ${err.message}`);
      continue;
    }
    if (a.storeId !== store.id) {
      problems.push(`an anchor in ${where} was made for another store`);
      continue;
    }
    const keysThen = a.heads.find((h) => h[0] === 'keys');
    if (keysThen && keysThen[1] > store.records.head('keys').seq) {
      problems.push(`the log "keys" had ${keysThen[1]} rows when it was anchored (at ${a.at}) and has fewer now: it was cut short`);
      continue;
    }
    let key = null;
    try {
      key = Number.isSafeInteger(a.at) ? signerThen(a.key, a.heads) : null;
    } catch {
      key = null; // the key register itself does not check; verify says so
    }
    if (!key || !verifySignature(key.publicKey, a.body, a.sig)) {
      problems.push(`an anchor in ${where} is not signed by the auditor of its time (or by the owner, while the owner held no admin key)`);
      continue;
    }
    for (const [log, rows, chain] of a.heads) {
      if (rows === 0) continue;
      const row = store.records.at(log, rows);
      if (!row) problems.push(`the log "${log}" had ${rows} rows when it was anchored (at ${a.at}) and has fewer now: it was cut short`);
      else if (Buffer.compare(row.chain, chain) !== 0) problems.push(`the log "${log}" is not what was anchored (at ${a.at}): a row at or before number ${rows} was changed`);
      else {
        // The stored chain value alone proves nothing: a row whose body was changed and whose
        // chain value was left as it was would pass. So the chain is worked out again from
        // the rows themselves (once for each log).
        if (!chains.has(log)) chains.set(log, store.records.verifyLog(log));
        const v = chains.get(log);
        if (!v.ok && v.badSeq <= rows) problems.push(`the log "${log}" is not what was anchored (at ${a.at}): row number ${v.badSeq} was changed (it does not fit its chain)`);
      }
    }
  }
  return problems;
}

// Shell-free external witness push (mirrors ORCHARD_ANCHOR_HOOK_CMD in orchard-rs).
// Receives `cmdParts` as [executable, ...args] and pipes AnchorSnapshot JSON on stdin.
export function pushAnchorHook(cmdParts, snapshot, timeoutMs = 15000) {
  if (!Array.isArray(cmdParts) || cmdParts.length === 0 || !cmdParts[0]) {
    fail('USAGE', 'anchor hook command must be a non-empty array of [exe, ...args]');
  }
  const [exe, ...args] = cmdParts;
  const payload = JSON.stringify(snapshot);
  return execFileSync(exe, args, { input: payload, encoding: 'utf8', shell: false, timeout: timeoutMs });
}
