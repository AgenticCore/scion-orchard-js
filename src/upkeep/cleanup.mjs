// The clean-up as the upkeep runs it: the plan, and the act with the part of
// it that only the upkeep may do.
//
// The act itself (what is unused, the rounds, the signed request of an admin, the removal of
// plain contents, the log rows) is door/cleanup.mjs: only the door writes records and takes
// bytes out of the file store. The vault is reached by the admin's acts on hidden content,
// the leak detector and the upkeep only (the layering rules). So the upkeep tells the door
// which sealed copies of the vault belong to nothing, the door judges them by the same
// rounds, and inside the one step of the act it has the upkeep take exactly those away and
// writes down what was taken.

import fs from 'node:fs';
import { cleanUp, cleanupPlan } from '../door/cleanup.mjs';
import { forwardOf } from '../door/forward.mjs';
import { grayOf } from '../truth/gray.mjs';
import { vaultFileOf, vaultFiles } from '../truth/vault.mjs';

// The sealed copies in the vault that belong to no hidden content: whole files only (a
// half-written one belongs to a hide that is under way, or is taken away at the next open).
// A copy of purged content is not among them: that is a leak, and the purge finishes it.
export function sealedOrphans(store) {
  return vaultFiles(store)
    .filter((f) => f.content && f.tmp === null && !grayOf(store, f.content))
    .map((f) => f.content);
}

function sizeOnDisk(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

// What a clean-up would take now (door/cleanup.mjs, cleanupPlan), with the sealed copies of
// the vault and their sizes. Adds: sealed.bytes, and toSign: the ids to put into the signed
// request (contents that go, and sealed copies that go). Next to it, round: the round to put
// into the signed request (a request for any other round is refused STALE).
export function planCleanUp(store) {
  const plan = cleanupPlan(store, { sealedOrphans: sealedOrphans(store) });
  const bytes = [...plan.sealed.goes, ...plan.sealed.waits].reduce((n, id) => n + sizeOnDisk(vaultFileOf(store, id)), 0);
  return { ...plan, sealed: { ...plan.sealed, bytes }, toSign: [...new Set([...plan.goes.map((g) => g.content), ...plan.sealed.goes])].sort() };
}

// Runs a signed clean-up: makeRequest(adminSigner, 'clean-up', store.id, { why, contents: ids
// of planCleanUp(store).toSign, as 33 bytes each, round: planCleanUp(store).round }).
// Returns the answer of the door, with sealedRemoved: the sealed copies that were taken away.
// They are taken inside the one step of the act (the door calls takeSealed there), so that a
// hide of the same content cannot write its row between the look and the removal; and the
// row of the act names exactly what was taken. (Before, they were taken after the act, and
// the row named them also when the removal failed.)
export function runCleanUp(store, request, now) {
  // A clone cleans nothing up by itself: the request goes to the server (door/forward.mjs).
  const forward = forwardOf(store);
  if (forward) return forward('act', request, now);
  const takeSealed = (ids) => {
    const taken = [];
    for (const id of ids) {
      // Judged once more right before: a copy whose content is hidden stays.
      if (grayOf(store, id)) continue;
      const file = vaultFileOf(store, id);
      try {
        fs.rmSync(file);
        taken.push(id);
      } catch (err) {
        if (err.code === 'ENOENT') taken.push(id); // gone already: nothing of it is left
      }
    }
    return taken;
  };
  const out = cleanUp(store, request, now, { sealedOrphans: sealedOrphans(store), takeSealed });
  return { ...out, sealedRemoved: out.sealed };
}
