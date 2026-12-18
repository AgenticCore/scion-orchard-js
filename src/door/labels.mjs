// The release of a labelled change. What a label is: truth/labels.mjs.
//
// A change that was made from tighter material than a store holds is refused by that
// store's door. A person who holds the right "release-<class>" in the store can release
// exactly that change for it: on purpose, with a typed reason. The release is a signed
// request, kept whole in the log "releases", and it raises an alert for the owner and the
// auditor. After it, the same change (the same packet, byte for byte) passes the label
// check; it still goes through every other rule of the door (votes, a second person).
//
//   - Only a person releases, with their own key: never an AI actor, never a machine.
//   - The release is for one change. Changed afterwards, the change is another one and
//     needs its own release.
//   - A release does not make content public, and it is not an approval of the change.

import { fail } from '../base/errors.mjs';
import { isTighter, readLabel, releaseOf, releaseRight, RELEASE_LOG } from '../truth/labels.mjs';
import { decodePacket, encodeEvent } from '../truth/proposals.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { logAct } from './admin-log.mjs';
import { plainWords, writable } from './door.mjs';
import { openRequest } from './request.mjs';

// request: makeRequest(signer, 'release', store.id, { packet: the bytes of the change's packet, why }).
// Returns { packet: its id, released: true, cls, sources, alerts }.
export function release(store, request, now) {
  writable(store);
  const { payload, who, signers } = openRequest(store, request, 'release', now);
  if (signers.length !== 1 || who.kind !== 'person') fail('NOT_ALLOWED', 'a release is signed by one person, with their own key; an AI actor or a machine never releases');
  if (!(payload.packet instanceof Uint8Array)) fail('USAGE', 'a release names the change it releases: the bytes of its packet');
  const packet = decodePacket(payload.packet);
  if (packet.storeId !== store.id) fail('NOT_ALLOWED', 'the change was made for another store');
  if (packet.extra.c === undefined) fail('USAGE', 'this change carries no label; there is nothing to release');
  const label = readLabel(packet.extra.c);
  const mine = store.genesis.cls;
  if (!isTighter(label.cls, mine)) fail('USAGE', `the label of this change is "${label.cls}", which a store of class "${mine}" may hold; there is nothing to release`);
  const right = releaseRight(label.cls);
  if (!who.rights.includes(right)) fail('NOT_ALLOWED', `releasing ${label.cls} material into this store needs the right "${right}"; ${who.person} does not hold it. The owner, or two admins, can give it`);
  const min = rulesOf(store)['release.min_chars'];
  const why = typeof payload.why === 'string' ? payload.why.trim() : '';
  if ([...why].length < min) fail('NEEDS_REASON', `a release needs a typed reason of at least ${min} characters: say why this may be kept in a ${mine} store`);
  if (why.length > 1000) fail('TOO_BIG', 'the typed reason of a release is at most 1000 characters');
  plainWords(why, 'the typed reason of the release', store);
  const have = releaseOf(store, packet.id);
  if (have) return { packet: packet.id, released: true, already: true, cls: have.cls, alerts: [] };
  const alerts = [{ kind: 'release', to: ['owner', 'auditor'], by: who.person, packet: packet.id, cls: label.cls, into: mine, why }];
  writerOf(store).transaction(() => {
    writerOf(store).append(RELEASE_LOG, packet.id, encodeEvent({ kind: 'release', time: now, who: who.id, data: { why, cls: label.cls, sources: label.sources.length, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    logAct(store, 'release', now, [who.id], { packet: packet.id, cls: label.cls, into: mine, sources: label.sources.length }, alerts);
  });
  return { packet: packet.id, released: true, cls: label.cls, sources: label.sources.length, alerts };
}
