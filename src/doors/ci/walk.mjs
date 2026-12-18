// The CI door, outbound: walking the history of one line through the session.
//
// The session of the outbound check (boundary/outbound.mjs) hands out a change only when it
// was reached from a line: the head of the line first, then the parents of every change it
// handed out. So whatever the CI door wants to name (an older version a CI job already has,
// a content it asks for by its hash) it must first reach by walking back from the head.
// This file does that walk, step by step, and remembers only what the door needs:
//
//   - which changes were reached (so that the session will hand out their files);
//   - for every content an entry of a walked change names, and that is not hidden: one path
//     it stood at (a fetch by hash names it so).
//
// (Which files of a version are hidden is not found here: the session marks them in the list
// of the files of a version. Classifying them by walking
// the history would make an export of the head walk back to the change that added its oldest
// file, so a long history would be refused as too big for an answer that needs none of it.)
//
// The walk goes breadth first over all parents, with a list and a set: no recursion, and a
// history of any depth is walked in fixed steps. It stops as soon as it has what was asked.

import { fail } from '../../base/errors.mjs';

// The longest history the CI door walks in one session. (A guard against a history that is
// larger than one answer should ever read.)
export const MAX_WALK = 2000000;

export class Walk {
  // line: the name of the line. The session refuses (and writes down) a line that is held
  // back; a line that does not exist is refused here.
  // limit: a smaller number of changes to walk at most (never a larger one than MAX_WALK).
  constructor(session, line, limit = MAX_WALK) {
    if (typeof line !== 'string' || line === '') fail('USAGE', 'name the line to read, for example "main"');
    this.session = session;
    this.line = line;
    this.limit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_WALK) : MAX_WALK;
    this.head = session.head(line);
    if (!this.head) fail('UNKNOWN', `there is no line named "${line.slice(0, 100)}" with a change on it; ask for a line of this store`);
    this.queue = [this.head];
    this.at = 0;
    this.walked = 0;
    this.reached = new Set([this.head]); // reached, so the session hands out its record and files
    this.pathOf = new Map(); // content id -> one path it stood at
    this.seenChanges = new Map(); // change id -> its record, for the few the door asks for
  }

  // One change more. Returns true, or false when the whole history was walked.
  step() {
    if (this.at >= this.queue.length) return false;
    if (this.walked >= this.limit) fail('TOO_BIG', `the history of the line "${this.line}" has more than ${this.limit} changes; the CI door does not walk that far in one answer. Ask about a newer version`);
    const id = this.queue[this.at];
    this.at += 1;
    this.walked += 1;
    const c = this.session.change(id);
    for (const e of c.entries) {
      if (e.hash && !e.hidden && !this.pathOf.has(e.hash)) this.pathOf.set(e.hash, e.path);
    }
    for (const p of c.parents) {
      if (this.reached.has(p)) continue;
      this.reached.add(p);
      this.queue.push(p);
    }
    // The list keeps only what is still to walk.
    if (this.at > 4096 && this.at * 2 > this.queue.length) {
      this.queue = this.queue.slice(this.at);
      this.at = 0;
    }
    return true;
  }

  // The record of a change the walk reached, as the session hands it out (asked once).
  record(id) {
    if (!this.seenChanges.has(id)) this.seenChanges.set(id, this.session.change(id));
    return this.seenChanges.get(id);
  }

  // From here on, the history is that of a change the walk reached (an older version than the
  // head): what is newer is not part of it, also not the paths it saw. (Otherwise
  // a fetch "at" an older version would send contents of newer changes.) The changes
  // walked so far still count against the limit.
  startAt(id) {
    if (id === this.head && this.walked === 0) return;
    this.head = id;
    this.queue = [id];
    this.at = 0;
    this.reached = new Set([id]);
    this.pathOf = new Map();
  }

  // Walks until the change is reached. Returns true, or false when it is not in the history.
  find(id) {
    while (!this.reached.has(id)) if (!this.step()) return false;
    return true;
  }

  // Walks until a path is known for every content of the list, or the history ends.
  findPaths(hashes) {
    const need = new Set();
    for (const h of hashes) if (!this.pathOf.has(h)) need.add(h);
    while (need.size) {
      if (!this.step()) break;
      for (const h of [...need]) if (this.pathOf.has(h)) need.delete(h);
    }
  }
}
