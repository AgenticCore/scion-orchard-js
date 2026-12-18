// Writes the admin log. Called by the door, inside the step of the act it writes down:
// when this row cannot be written, the act is not done. What a row holds: truth/admin-rows.mjs.

import { ADMIN_LOG, encodeAdmin } from '../truth/admin-rows.mjs';
import { writerOf } from '../truth/record-writer.mjs';

// act: what was done. by: the keys that signed. about: the facts (ids, numbers, words).
// alerts: the alerts the act raised, as the door hands them to its caller: [{ kind, to? }].
// An alert that names nobody goes to the owner and the auditor.
export function logAct(store, act, time, by, about = {}, alerts = []) {
  const kinds = alerts.map((a) => a.kind);
  const to = [...new Set(alerts.flatMap((a) => a.to || ['owner', 'auditor']))].sort();
  return writerOf(store).append(ADMIN_LOG, act, encodeAdmin({ act, time, by, about, alerts: kinds, to })).seq;
}
