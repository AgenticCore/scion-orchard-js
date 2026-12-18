// ARTIFACTS. This file reads; the door writes the record
// (door/runs.mjs, the act artifact-link).
//
// An artifact is what a piece of work produced: a report, a design, a cut, a piece of code.
// It is A FILE IN A STORE, saved through the one door like every change (with a reason, the
// check for secrets, and the label of what it was made from), kept once, with every version.
// It lies in the store that fits its label (code in the code store, a design in the asset
// store, a text made from notes in the team's notes store): the door of that store refuses a
// change whose label is tighter than the store (door/checks.mjs), so an artifact made from
// notes is refused by a looser store.
//
// What makes a file an artifact is ONE RECORD in the log "runs" OF THE STORE THE FILE IS IN:
//
//   artifact-link { playbooks, run, piece, phase, item, try, change, path }
//     playbooks  the id of the Playbook store that holds the run (33 bytes)
//     run        the id of the run (33 bytes)
//     piece      the piece of work, "phase/piece"
//     phase      its phase
//     item       the item the work belongs to: the item of the piece, else the item the run
//                was opened from (33 bytes)
//     try        the try of the piece that made it (1, 2, …)
//     change     the change that holds the file (33 bytes)
//     path       the path of the file in that change
//
// Nothing of the file is copied: the record names the change and the path. The record lies
// in the store of the file, so the Files space finds every artifact of a store in
// that store, and reads each through the read check of that store. The run names its
// artifacts the other way round ([store id, artifact id] in the record piece-check).
//
// WHAT THE FILES SPACE READS (every function takes the store THE ARTIFACTS ARE IN):
//   artifactsOf(store)            every artifact of the store, oldest first
//   artifactOf(store, id)         one, by the id of its record
//   artifactsOfRun(store, run)    those of one run        artifactsOfItem(store, item)
//   artifactsFor(store, person)   those this person, or an AI actor of this person, made
//   artifactsAt(store, path)      those at one path
//   artifactPoint(a)              the point for the one read check: the file itself
// An artifact: { id, store, path, change, content, label, made, by, key, actor, at,
//                playbooks, run, piece, phase, item, try }
//   label   the class of what it was made from (the label of its change), or the class of
//           the store when the change carries no label;  made: how many sources the label names
//   by      the person word of who linked it (as registered in THIS store);  key: their key
//   actor   the key id of the AI actor, when an AI actor linked it; else null

import { readLabel } from './labels.mjs';
import { ledgerMemory, safeId } from './ledger.mjs';
import { registerOf } from './registry.mjs';

export const ARTIFACTS_FORMAT = 1;
export const ARTIFACTS_LOG = 'runs';
export const ARTIFACT_LINK = 'artifact-link';

const fresh = () => ({ links: new Map() });

function apply(s, e) {
  if (e.kind !== ARTIFACT_LINK) return;
  const p = e.payload;
  const playbooks = safeId(p.playbooks, 'record');
  const run = safeId(p.run, 'record');
  const change = safeId(p.change, 'change');
  if (!playbooks || !run || !change || typeof p.path !== 'string' || !p.path || typeof p.piece !== 'string' || typeof p.phase !== 'string') return;
  s.links.set(e.id, { id: e.id, playbooks, run, piece: p.piece, phase: p.phase, item: safeId(p.item, 'record'), try: Number.isSafeInteger(p.try) ? p.try : 1, change, path: p.path, key: e.who, at: e.time });
}

const stateOf = ledgerMemory(ARTIFACTS_LOG, fresh, apply);

// The content at a path of a change, or null.
export function contentAt(store, change, path) {
  const root = store.change(change) ? store.rootOf(change) : null;
  const e = root ? store.trees.get(root, path) : null;
  return e && typeof e.hash === 'string' && e.hash.startsWith('f_') ? e.hash : null;
}

// The label of a change: { cls, made }; with no label, the class of the store and 0.
export function labelOfChange(store, change) {
  const c = store.change(change);
  if (c && c.extra && c.extra.c !== undefined) {
    try {
      const label = readLabel(c.extra.c);
      return { cls: label.cls, made: label.sources.length };
    } catch {
      return { cls: store.genesis.cls, made: 0 };
    }
  }
  return { cls: store.genesis.cls, made: 0 };
}

function shown(store, a) {
  const register = registerOf(store);
  const key = register.get(a.key);
  const label = labelOfChange(store, a.change);
  return {
    id: a.id,
    store: store.id,
    path: a.path,
    change: a.change,
    content: contentAt(store, a.change, a.path),
    label: label.cls,
    made: label.made,
    by: register.personOf(a.key),
    key: a.key,
    actor: key && key.kind === 'actor' ? a.key : null,
    at: a.at,
    playbooks: a.playbooks,
    run: a.run,
    piece: a.piece,
    phase: a.phase,
    item: a.item,
    try: a.try,
  };
}

export function artifactsOf(store) {
  return [...stateOf(store).links.values()].map((a) => shown(store, a));
}

export function artifactOf(store, id) {
  const a = typeof id === 'string' ? stateOf(store).links.get(id) : null;
  return a ? shown(store, a) : null;
}

export const artifactsOfRun = (store, run) => artifactsOf(store).filter((a) => a.run === run);
export const artifactsOfItem = (store, item) => artifactsOf(store).filter((a) => a.item === item);
export const artifactsFor = (store, person) => artifactsOf(store).filter((a) => a.by === person);
export const artifactsAt = (store, path) => artifactsOf(store).filter((a) => a.path === path);

// Is this file of this change linked to this try of this piece already?
export function linkedAlready(store, { run, piece, change, path }) {
  for (const a of stateOf(store).links.values()) if (a.run === run && a.piece === piece && a.change === change && a.path === path) return a.id;
  return null;
}

// The point the one read check is asked for before an artifact is shown: the file itself.
export const artifactPoint = (a) => ({ kind: 'file', id: a.path });
