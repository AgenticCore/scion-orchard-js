// Alerts: what the owner, the auditor and the admins are told, and what each of them has seen.
//
// An alert is not stored by itself: every act of the short list of alerting acts is one row of the
// admin log (truth/admin-rows.mjs), and that row names the alerts the act raised and who is
// told ("owner", "auditor", "admins"). So the alerts of a person are the rows of the admin
// log that tell one of the roles that person holds.
//
// "Seen" is kept per key, in a small file in the folder of the key files
// (<key folder>/<key name>.seen), never in the store: marking an alert as seen changes
// nothing of the truth of a store, needs no signature, and is nobody's business but the
// reader's. The file holds, for each store by its id, the numbers of the rows that were
// marked. Losing the file only means the alerts are shown again.

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { adminRows } from '../truth/admin-rows.mjs';
import { registerOf } from '../truth/registry.mjs';

const SEEN_FORMAT = 1;
const MAX_SEEN = 1000000; // more numbers than this in one file are not taken

// The roles whose alerts a key gets: the roles the person of the key holds through any of
// their live keys of their own ("admin" is told as "admins"). An AI actor and a machine get none.
export function rolesOf(store, keyId) {
  const register = registerOf(store);
  const key = register.get(keyId);
  if (!key || key.revoked || key.kind !== 'person') return [];
  const roles = new Set();
  if (register.personOf(register.owner) === key.person) roles.add('owner');
  for (const k of register.list()) {
    if (k.revoked || k.kind !== 'person' || k.person !== key.person) continue;
    if (k.roles.includes('auditor')) roles.add('auditor');
    if (k.roles.includes('admin')) roles.add('admins');
  }
  return [...roles].sort();
}

// The file that keeps what one key has seen.
export function seenFileOf(keysDir, keyName) {
  return path.join(keysDir, `${keyName}.seen`);
}

function readSeenFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { format: SEEN_FORMAT, stores: {} };
    fail('USAGE', `the file ${file}, which keeps the alerts you have seen, cannot be read (${err.code}); move it away and try again (the alerts are then shown again)`);
  }
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    fail('USAGE', `the file ${file}, which keeps the alerts you have seen, is not readable; move it away and try again (the alerts are then shown again)`);
  }
  if (!v || typeof v !== 'object' || v.format !== SEEN_FORMAT || !v.stores || typeof v.stores !== 'object') fail('USAGE', `the file ${file} is not a file of seen alerts of this program; move it away and try again`);
  return v;
}

// The numbers of the admin-log rows this key has marked as seen in this store.
export function seenRows(file, storeId) {
  const list = readSeenFile(file).stores[storeId];
  return new Set(Array.isArray(list) ? list.filter((n) => Number.isSafeInteger(n) && n > 0) : []);
}

// Every alert of the admin log that tells one of these roles, oldest first.
// Each: { seq, act, time, by, about, alerts, to }.
export function alertRows(store, roles) {
  const out = [];
  if (!roles.length) return out;
  for (let after = 0; ; ) {
    const rows = adminRows(store, { after, limit: 1000 });
    if (!rows.length) break;
    for (const r of rows) {
      after = r.seq;
      if (r.alerts.length && r.to.some((t) => roles.includes(t))) out.push(r);
    }
  }
  return out;
}

// The alerts meant for this key that it has not marked as seen.
//   seenFile: seenFileOf(...). opts.all: also those marked as seen.
// Returns { roles, alerts: [{ seq, act, time, by, about, alerts, to, seen }], seen, total }.
export function alertsFor(store, keyId, seenFile, opts = {}) {
  const roles = rolesOf(store, keyId);
  const seen = seenRows(seenFile, store.id);
  const all = alertRows(store, roles);
  const alerts = all.filter((r) => opts.all || !seen.has(r.seq)).map((r) => ({ ...r, seen: seen.has(r.seq) }));
  return { roles, alerts, total: all.length, seen: all.filter((r) => seen.has(r.seq)).length };
}

// Marks rows as seen for this key. rows: the numbers of rows; every one must be an alert
// meant for the key. Returns { marked: [numbers newly marked], already: [numbers] }.
export function markSeen(store, keyId, seenFile, rows) {
  const roles = rolesOf(store, keyId);
  if (!roles.length) fail('NOT_ALLOWED', 'alerts go to the owner, the auditor and the admins; your key holds none of these roles, so there is nothing to mark');
  const mine = new Set(alertRows(store, roles).map((r) => r.seq));
  for (const n of rows) {
    if (!Number.isSafeInteger(n) || n < 1) fail('USAGE', `"${n}" is not the number of an alert; the numbers are shown by "orchard alerts"`);
    if (!mine.has(n)) fail('UNKNOWN', `there is no alert number ${n} for you in this store; the numbers are shown by "orchard alerts"`);
  }
  const all = readSeenFile(seenFile);
  const have = new Set(Array.isArray(all.stores[store.id]) ? all.stores[store.id] : []);
  const marked = [];
  const already = [];
  for (const n of rows) {
    if (have.has(n)) already.push(n);
    else {
      have.add(n);
      marked.push(n);
    }
  }
  if (have.size > MAX_SEEN) fail('TOO_BIG', `more than ${MAX_SEEN} alerts are marked as seen in ${seenFile}; move the file away (the alerts are then shown again)`);
  if (marked.length) {
    all.stores[store.id] = [...have].sort((a, b) => a - b);
    // Written in full under another name, then put in its place: a cut-short write leaves
    // the old file whole.
    fs.mkdirSync(path.dirname(seenFile), { recursive: true, mode: 0o700 });
    const tmp = `${seenFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(all)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, seenFile);
  }
  return { marked, already };
}
