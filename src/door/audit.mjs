// The auditor's side of the door.
//
// The auditor reads every log and changes nothing. The key of the auditor never holds the
// admin role (the key register refuses it), and the door takes only two kinds of request
// from it (request.mjs):
//   - a read of one log. The read itself is written into the admin log.
//   - an anchor: the signed ends of all logs (truth/anchors.mjs). The door checks that
//     they are what the store holds, keeps the anchor, and hands it back for the copy the
//     auditor keeps outside the store.
// While the owner holds no admin key, the owner may do both as well.
//
// checkTheLogs is what finds a log that was changed or cut short around the door: it
// compares every log with every anchor, the store's own and those of the outside copy.
// What it finds is written into the admin log as an alert for the auditor and the owner.

import { fail } from '../base/errors.mjs';
import { ANCHOR_LOG, checkAnchors, encodeAnchor, headsOf, readAnchorCopy } from '../truth/anchors.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { logAct } from './admin-log.mjs';
import { writable } from './door.mjs';
import { makeRequest, openRequest } from './request.mjs';

// Who may read every log and sign an anchor: the auditor; and the owner, while the owner
// holds no admin key.
function asAuditor(store, request, kind) {
  writable(store);
  const opened = openRequest(store, request, kind);
  const who = opened.who;
  if (opened.signers.length !== 1 || who.kind !== 'person') fail('NOT_ALLOWED', 'this is signed by one person, with their own key');
  const adminToo = opened.register.list().some((k) => !k.revoked && k.person === who.person && k.roles.includes('admin'));
  const allowed = who.roles.includes('auditor') || (who.roles.includes('owner') && !adminToo);
  if (!allowed) fail('NOT_ALLOWED', 'this is for the auditor (or for the owner, while the owner holds no admin key). A key that is an admin never reads the logs as the auditor, and never signs an anchor');
  return opened;
}

// The request for an anchor of the store as it is now.
export function anchorRequest(store, signer, now) {
  return makeRequest(signer, 'anchor', store.id, { at: now, heads: headsOf(store) });
}

// Keeps an anchor. request: anchorRequest(store, auditorSigner, now).
// Returns { anchor: the bytes for the outside copy, number, logs, alerts }.
export function anchor(store, request, now) {
  const { payload, who } = asAuditor(store, request, 'anchor');
  if (!Array.isArray(payload.heads) || payload.heads.length > 200) fail('USAGE', 'an anchor names the ends of the logs');
  // The time of an anchor says who the signer was then; it is this time, not one of the signer's choosing.
  if (!Number.isSafeInteger(payload.at) || Math.abs(now - payload.at) > 600000) fail('STALE', 'the anchor was signed too long ago (or its time is not this time); sign a new one');
  // It must say what the store holds: a signature under anything else would prove nothing.
  for (const h of payload.heads) {
    if (!Array.isArray(h) || h.length !== 3 || typeof h[0] !== 'string' || !/^[a-z][a-z0-9_.-]{0,40}$/.test(h[0]) || !Number.isSafeInteger(h[1]) || h[1] < 0 || !(h[2] instanceof Uint8Array)) fail('USAGE', 'an anchor names the ends of the logs: for each its name, its number of rows and its chain value');
    const [log, rows, chain] = h;
    const row = rows === 0 ? null : store.records.at(log, rows);
    if (rows !== 0 && (!row || Buffer.compare(row.chain, chain) !== 0)) fail('STALE', `the log "${log}" is not as this anchor says (row ${rows}); look at the store again and sign what is there`);
  }
  const bytes = encodeAnchor(request);
  return writerOf(store).transaction(() => {
    const number = writerOf(store).append(ANCHOR_LOG, who.id, bytes).seq;
    logAct(store, 'anchor', now, [who.id], { number, logs: payload.heads.length }, []);
    return { anchor: bytes, number, logs: payload.heads.length, alerts: [] };
  });
}

// Reads rows of one log, as the auditor. request: makeRequest(signer, 'audit-read', store.id, { log, after, limit }).
// Returns { log, rows: [{ seq, key, body }], head }. The read is written into the admin log.
export function auditRead(store, request, now) {
  const { payload, who } = asAuditor(store, request, 'audit-read');
  if (typeof payload.log !== 'string' || !/^[a-z][a-z0-9_.-]{0,40}$/.test(payload.log)) fail('USAGE', 'a read names its log');
  const after = payload.after ?? 0;
  const limit = payload.limit ?? 500;
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) fail('USAGE', 'a read says after which row it starts, and how many rows it wants (1 to 5000)');
  const rows = store.records.range(payload.log, after, limit).map((row) => ({ seq: row.seq, key: row.key, body: Buffer.from(row.body) }));
  logAct(store, 'audit-read', now, [who.id], { log: payload.log, after, rows: rows.length }, []);
  return { log: payload.log, rows, head: store.records.head(payload.log).seq };
}

// Compares every log with every anchor. copy: the file of the outside copy (or none).
// Returns { ok, problems, alerts }. A finding is written into the admin log, and goes to
// the auditor and the owner.
export function checkTheLogs(store, now, copy = null) {
  const problems = checkAnchors(store, copy ? readAnchorCopy(copy) : []);
  if (!problems.length) return { ok: true, problems, alerts: [] };
  const alerts = [{ kind: 'log-tamper', to: ['auditor', 'owner'], problems }];
  if (!store.readOnly && !store.damaged) logAct(store, 'log-tamper', now, [], { problems: problems.length }, alerts);
  return { ok: false, problems, alerts };
}
