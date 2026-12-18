// Verify: one call that runs every check of a store and gives one report.
//
//   1. the records and the contents: truth/verify.mjs (chains, ids, parents, refs against
//      their moves, the key register, the rule book, every signed vote, review, hide, purge,
//      release; deep: every content read back and every folder listing worked out again);
//   2. the logs against the auditor's anchors: door/audit.mjs, with the copy of the anchors
//      that is kept outside the store when it is given (a finding raises the alert
//      "log-tamper" in the admin log, for the auditor and the owner);
//   3. the leak detector: truth/leaks.mjs (hidden content in the clear anywhere in the folder).
//
// It never repairs anything. The only thing it may write is the alert of step 2, and only
// into a store that is open for writing.

import { checkTheLogs } from '../door/audit.mjs';
import { NO_SPARE_WARNING, hasSpare } from '../truth/handover.mjs';
import { findLeaks } from '../truth/leaks.mjs';
import { explainedBy, lostParts } from '../truth/repair.mjs';
import { verifyStore } from '../truth/verify.mjs';

// opts: { deep: read every content again (default true), anchorCopy: the file of the
//   auditor's outside copy, leaks: run the leak detector (default true), now: the time }
// Returns { ok, says: [plain sentences], problems: [{ part, what }], notes: [{ part, what }],
//   warnings: [{ part, what }] (no spare owner key; never a failure),
//   parts: { open, records: { ok, counts }, logs: { ok, alerts }, leaks: { ok, looked } | null } }.
export function checkStore(store, { deep = true, anchorCopy = null, leaks = true, now = Date.now() } = {}) {
  const problems = [];
  const notes = [];
  const parts = {};
  // 0. How the store was opened: a store that did not verify after a writer died is open read-only.
  parts.open = { readOnly: store.readOnly, damaged: Boolean(store.damaged) };
  for (const p of store.damaged || []) problems.push({ part: 'open', what: `when it was opened after a writer died: ${p}` });

  // 2 first, so that its findings are not said twice: verify checks the store's own anchors too.
  let logs;
  try {
    logs = checkTheLogs(store, now, anchorCopy);
  } catch (err) {
    logs = { ok: false, problems: [`the logs could not be checked against the anchors: ${err.message}`], alerts: [] };
  }
  parts.logs = { ok: logs.ok, alerts: logs.alerts };
  for (const p of logs.problems) problems.push({ part: 'logs', what: p });

  let records;
  try {
    records = verifyStore(store, { deep });
  } catch (err) {
    records = { ok: false, problems: [`verify stopped: ${err.message}`], counts: {} };
  }
  const said = new Set(logs.problems);
  // A problem that a part signed as lost explains is a known
  // loss: it is named every time, under "lost", and is not counted as a new problem.
  const known = [];
  const own = [];
  for (const p of records.problems.filter((x) => !said.has(x))) {
    let by = null;
    try {
      by = explainedBy(store, p);
    } catch {
      by = null;
    }
    if (by) known.push({ part: by, what: p });
    else own.push(p);
  }
  parts.records = { ok: own.length === 0, counts: records.counts, deep };
  for (const p of own) problems.push({ part: 'records', what: p });
  let lost = [];
  try {
    lost = lostParts(store);
  } catch {
    lost = []; // the log of the repair does not read: a problem of the records, reported above
  }
  parts.lost = { parts: lost.map((l) => ({ part: l.key, kind: l.kind, time: l.time, by: l.by, record: l.id })), found: known };

  parts.leaks = null;
  if (leaks) {
    let l;
    try {
      l = findLeaks(store);
    } catch (err) {
      l = { ok: false, leaks: [{ where: 'the leak detector', what: `it stopped: ${err.message}` }], notes: [], looked: {} };
    }
    parts.leaks = { ok: l.ok, looked: l.looked };
    for (const x of l.leaks) problems.push({ part: 'leaks', what: `${x.where}: ${x.what}` });
    for (const x of l.notes) notes.push({ part: 'leaks', what: `${x.where}: ${x.what}` });
  }

  const ok = problems.length === 0;
  const c = records.counts || {};
  const says = [];
  if (ok) {
    says.push(`The store is whole: ${c.changes ?? 0} changes, ${c.moves ?? 0} line moves and ${c.refs ?? 0} lines check${deep ? `, and all ${c.contents ?? 0} contents the changes name read back with the right hash` : ' (the contents were not read again: ask for a deep check to read them)'}.`);
    says.push(anchorCopy ? 'Every log still ends as the auditor\'s anchors say, in the store and in the outside copy.' : 'Every log still ends as the anchors in the store say (give the outside copy of the anchors to check against it too).');
    if (leaks) says.push('No hidden text was found anywhere in the store folder.');
  } else {
    says.push(`PROBLEMS FOUND: ${problems.length}. Nothing was repaired.`);
    const by = (part) => problems.filter((p) => p.part === part).length;
    if (by('open')) says.push('The store did not verify after a writer died, so it is open read-only.');
    if (by('logs')) says.push('A log does not end as the auditor signed it: it was changed or cut short around the door. The auditor and the owner are told (alert "log-tamper").');
    if (by('records')) says.push('The records or the contents do not check. Restore the damaged store from a backup that verifies.');
    if (by('leaks')) says.push('Hidden content was found in the clear. Tell an admin of the store.');
  }
  if (lost.length) says.push(`KNOWN LOST: ${lost.length === 1 ? 'one part was' : `${lost.length} parts were`} signed as lost, with no proven copy: ${lost.slice(0, 10).map((l) => l.key).join(', ')}${lost.length > 10 ? ', …' : ''}. A read of ${lost.length === 1 ? 'it' : 'them'} is refused (DAMAGED); nothing covers the hole${known.length ? `; ${known.length} findings of this check are explained by ${lost.length === 1 ? 'it' : 'them'}` : ''}.`);
  if (notes.length) says.push(`${notes.length} notes (left-overs that are no leak; the clean-up takes sealed copies that belong to nothing).`);
  // The spare owner key: while there is none, a warning. It does
  // not make the check fail.
  const warnings = [];
  try {
    if (!hasSpare(store)) warnings.push({ part: 'keys', what: NO_SPARE_WARNING });
  } catch {
    // a register that does not read is a problem of the records, reported above
  }
  for (const w of warnings) says.push(`Warning: ${w.what}.`);
  return { ok, says, problems, notes, warnings, parts };
}
