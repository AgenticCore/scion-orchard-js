// The functions of the door, as the commands call them.
//
// On a store of this machine each of them is the function of the door itself. On a clone
// (a copy of a server's store) the same call hands the signed request on to the
// server and returns the server's answer: a clone changes no record by itself.
// The commands, the AI tool server and the read of a folder import the door through this
// file, so that every one of them works on a clone without knowing it.
//
// (The functions themselves are unchanged; code that holds a store of this machine, such as
// the Git door, may go on calling them directly.)

import { anchor as anchorReal, auditRead as auditReadReal } from './audit.mjs';
import { recordCiEvent as recordCiEventReal } from './ci.mjs';
import * as door from './door.mjs';
import { forwardOf } from './forward.mjs';
import * as gray from './gray.mjs';
import { release as releaseReal } from './labels.mjs';
import * as publish from './publish.mjs';

const via = (op, fn) => (store, arg, now, ...more) => {
  const forward = forwardOf(store);
  return forward ? forward(op, arg, now) : fn(store, arg, now, ...more);
};

export const propose = via('act', door.propose);
export const revise = via('act', door.revise);
export const vote = via('act', door.vote);
export const withdraw = via('act', door.withdraw);
export const review = via('act', door.review);
export const undo = via('act', door.undo);
export const redo = via('act', door.redo);
export const keyEvent = via('key-event', door.keyEvent);
export const setRules = via('rules', door.setRules);
export const hide = via('act', gray.hide);
export const sweep = via('act', gray.sweep);
export const askPurge = via('act', gray.askPurge);
export const purge = via('act', gray.purge);
export const dropSecret = via('act', gray.dropSecret);
export const release = via('act', releaseReal);
export const anchor = via('act', anchorReal);
export const auditRead = via('act', auditReadReal);
export const recordCiEvent = via('act', recordCiEventReal);
export const releaseForPublishing = via('act', publish.releaseForPublishing);
export const approvePublishing = via('act', publish.approvePublishing);
export const withdrawPublishing = via('act', publish.withdrawPublishing);

// The deadlines of held changes are moved on by the server, never by a clone.
export const tick = (store, now) => (forwardOf(store) ? [] : door.tick(store, now));
