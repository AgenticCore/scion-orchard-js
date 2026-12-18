// The Files space, the door's side: what one store holds for one
// builder, worked out when it is asked for, and the file a builder puts in by hand.
//
// THE FILES SPACE IS A VIEW. It keeps nothing: no record, no log, no map of the
// derived store, no cache. Every answer is worked out again from what the stores hold
// already: the line and its changes (who signed the newest version of a file), the records
// "artifact-link" (truth/artifacts.mjs), the rights of teams (truth/rights.mjs), the named
// shares (truth/shares.mjs), the label of the change that holds the file (truth/labels.mjs).
// Deleting everything it keeps deletes nothing, and the same question gives the same list.
// The asks that hand the view out are in the graph layer (graph/files-space.mjs), which
// sends each entry through the one read check of the store it is in.
//
//   candidatesOf(store, person, now, { line, all }) -> { entries, scanned, cut }
//       What this store holds that falls under one of the kinds of the view for this person
//       (the person word AS REGISTERED IN THIS STORE). UNFILTERED: nothing of it is shown,
//       counted or hinted at before the caller sent it through the read check. An entry:
//       { kind, path, change, content, label, made, by, key, actor, at, team, share,
//         artifact, run, piece, phase, item, try, point }
//       kind   'mine'      a file whose newest version on the line this person's key signed
//                          (what they put in themselves)
//              'artifact'  what a piece of work produced, linked by this person or by one of
//                          their AI actors (it carries its piece, item and phase)
//              'shared'    a file a named share that has not ended opens to this person
//              'team'      a file a right of one of this person's teams covers; in a notes
//                          store of the list of stores, the notes of their team
//              'open'      (only with all) any other file of the line
//       The kinds are tried in this order; a file is listed once.
//   putFile(store, signer, { bytes, as, line, reason, sources, now }) -> the door's answer
//       One file, put in by hand THROUGH THE ONE DOOR: its bytes pass the intake (the check
//       for secrets and for hidden text), the change is offered with propose (the write
//       check, the rule book, the votes), and it carries the label of what it was made from
//       (the tightest class of its sources; with no source, the class of the store).

import { fail } from '../base/errors.mjs';
import { artifactsFor, labelOfChange } from '../truth/artifacts.mjs';
import { memberOf } from '../truth/company.mjs';
import { grayOf } from '../truth/gray.mjs';
import { labelOf } from '../truth/labels.mjs';
import { builderOf } from '../truth/people.mjs';
import { encodePacket } from '../truth/proposals.mjs';
import { readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { cleanPath, covers, rightsOf } from '../truth/rights.mjs';
import { opensPoint, sharesFor } from '../truth/shares.mjs';
// (Through via.mjs, so that a file put in on a clone goes to the server. Imported
// straight from door.mjs it was written into the clone's own copy and answered "landed".)
import { propose } from './via.mjs';
import { stageBytes, stageReason } from './intake.mjs';
import { makeRequest } from './request.mjs';

export const FILES_KINDS = Object.freeze(['mine', 'artifact', 'shared', 'team', 'open']);
export const MAX_SCAN = 20000; // files of one line that are looked at for one answer
export const MAX_WALK = 5000; // changes of one line that are walked to find who signed a file
export const PUT_TAG = 'put-by-hand';

const filePoint = (path) => ({ kind: 'file', id: path });

export function candidatesOf(store, person, now, opts = {}) {
  const register = registerOf(store);
  const out = [];
  const b = builderOf(store, person);
  const teams = b && !b.off ? [...b.teams] : [];
  const row = memberOf(store);
  const notesOfTeam = row && row.kind === 'notes' && typeof row.team === 'string' && teams.includes(row.team) ? row.team : null;
  const teamRights = rightsOf(store).filter((r) => r.whom === 'team' && teams.includes(r.name));
  const shares = sharesFor(store, person, now).filter((v) => v.state !== 'ended');
  const base = { team: null, share: null, artifact: null, run: null, piece: null, phase: null, item: null, try: null };

  // Artifacts: by their records, wherever their change lies (also on a side line).
  const mineAt = new Set();
  for (const a of artifactsFor(store, person)) {
    if (!a.content || grayOf(store, a.content)) continue;
    mineAt.add(`${a.path}\n${a.content}`);
    out.push({ ...base, kind: 'artifact', path: a.path, change: a.change, content: a.content, label: a.label, made: a.made, by: a.by, key: a.key, actor: Boolean(a.actor), at: a.at, artifact: a.id, run: a.run, piece: a.piece, phase: a.phase, item: a.item, try: a.try, point: filePoint(a.path) });
  }

  // The files of the line.
  const ref = readRef(store, opts.line || 'main');
  const head = ref && ref.target ? ref.target : null;
  let scanned = 0;
  let cut = false;
  if (head) {
    const live = new Map(); // path -> content id
    for (const f of store.trees.list(store.rootOf(head), '')) {
      if (f.mode === 'dir' || typeof f.hash !== 'string' || !f.hash.startsWith('f_')) continue;
      if (live.size >= MAX_SCAN) {
        cut = true;
        break;
      }
      live.set(f.path, f.hash);
    }
    scanned = live.size;
    // Who signed the newest version of each file: one walk back along the line.
    const last = new Map();
    let steps = 0;
    for (let cur = head; cur && last.size < live.size && steps < MAX_WALK; steps += 1) {
      const c = store.change(cur);
      if (!c) break;
      for (const e of c.entries) if (e.hash && live.get(e.path) === e.hash && !last.has(e.path)) last.set(e.path, { change: c.id, key: c.author, at: c.time });
      cur = c.parents[0] || null;
    }
    for (const [path, content] of live) {
      if (grayOf(store, content) || mineAt.has(`${path}\n${content}`)) continue;
      const l = last.get(path) || null;
      const key = l ? register.get(l.key) : null;
      const point = filePoint(path);
      let kind = null;
      let team = null;
      let share = null;
      if (key && key.person === person) kind = 'mine';
      else {
        const sh = shares.find((v) => v.points.some((p) => opensPoint(p, point)));
        const tr = sh ? null : teamRights.find((r) => covers(r.folder, path));
        if (sh) {
          kind = 'shared';
          share = sh.id;
        } else if (tr || notesOfTeam) {
          kind = 'team';
          team = tr ? tr.name : notesOfTeam;
        } else if (opts.all) kind = 'open';
      }
      if (!kind) continue;
      const label = l ? labelOfChange(store, l.change) : { cls: store.genesis.cls, made: 0 };
      out.push({ ...base, kind, path, change: l ? l.change : head, content, label: label.cls, made: label.made, by: key ? key.person : null, key: l ? l.key : null, actor: Boolean(key && key.kind === 'actor'), at: l ? l.at : 0, team, share, point });
    }
  }
  const rank = (e) => FILES_KINDS.indexOf(e.kind);
  out.sort((x, y) => rank(x) - rank(y) || (x.path < y.path ? -1 : x.path > y.path ? 1 : (x.try || 0) - (y.try || 0)));
  return { entries: out, scanned, cut };
}

// ── A file put in by hand ────────────────────────────────────────────────────

export function putFile(store, signer, { bytes, as, line = 'main', reason, sources = [], now }) {
  const who = signer.keyId;
  const key = registerOf(store).get(who);
  if (!key || key.revoked) fail('NOT_ALLOWED', 'your key is not registered in this store; its owner adds it first (orchard key add)');
  const path = cleanPath(as);
  if (!path) fail('BAD_PATH', 'the place of the file in the store is a path such as docs/plan.md (no "..", no backslash)');
  if (!(bytes instanceof Uint8Array)) fail('USAGE', 'a file is put in as its bytes');
  const why = stageReason(store, typeof reason === 'string' && reason.trim() ? reason.trim() : `Put ${path} in by hand`, { now, who });
  if (why.held) fail('NO_REASON', `the reason was held (${why.held}); give another reason`);
  // The intake: the check for secrets (a secret-looking value is stored masked, or the file
  // is held) and for text that was hidden in this store.
  const out = stageBytes(store, bytes, { path, now, who });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : out.held === 'too-large' ? 'TOO_BIG' : 'SECRET', `the file was not taken (${out.held}); nothing was put in`);
  store.flush();
  const head = readRef(store, line);
  const extra = { t: [PUT_TAG] };
  const label = labelOf(sources);
  if (label) extra.c = label;
  const packet = encodePacket({ storeId: store.id, ref: line, base: head ? head.target : null, author: who, reason: why.id, entries: [{ path, mode: 'file', hash: out.id }], extra, flags: {} });
  const said = propose(store, makeRequest(signer, 'propose', store.id, { packet: packet.bytes }), now);
  return { ...said, path, line, content: out.id, size: out.size, masked: out.masked || [], label: label ? label[0] : store.genesis.cls, made: label ? label[1].length : 0 };
}
