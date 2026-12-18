// RUNS OF A PLAYBOOK. This
// file reads and judges; the door writes the records (door/runs.mjs). The artifacts are in
// truth/artifacts.mjs.
//
// A RUN IS A RECORD: one builder and their AI actors working through ONE EXACT
// PUBLISHED VERSION of a Playbook. Orchard records and checks each step. It does not do the
// work and it never moves a run on by itself: every step below is a signed request, given
// by a builder or by the session of their AI actor. Nothing here depends on a timer; with
// no record added, the state of a run is the same whenever it is read.
//
// WHERE IT LIVES. The log "runs" of the Playbook store: facts and links
// only (ids, words, numbers). A typed text (a reason, the changes asked for, a note) is a
// content named by its id. The state is worked out from the log and never stored, so a run
// is taken up again in any later session, and always with the version it was opened on:
// the record of its opening names the version, and a published version never changes.
//
// THE RECORDS (each the signed request itself, truth/ledger.mjs):
//   run-open     { name, version, item, why }   the builder whose Playbook it is opens a run
//                from an item on their To-do board (truth/items.mjs). The id of this record
//                is the id of the run.
//   run-stop     { run, why }            stopped for now; nothing of it is lost
//   run-resume   { run, version }        taken up again; `version` is the version of the run
//   run-close    { run, how, why }       how: 'reached' (every phase is done) | 'dropped'
//   piece-open   { run, piece, item }    a piece of work ("phase/piece") is opened. The id of
//                this record is the id of the piece in this run, and it stays that id however
//                often the piece is sent back. item: for a piece of ANOTHER builder, the item
//                on that builder's board that it became; else none.
//   piece-check  { run, piece, met, options, artifacts, note }   the "done when" line is
//                checked by the one who did the piece (the AI actor in its session, or the
//                builder). met false: the loop goes on. met true: the result is handed to
//                the allotted builder: this record is THE ASK OF THE APPROVAL "judgment".
//                options: the words of what was brought ("a", "b", "c"); artifacts: links
//                [store id, artifact id] (truth/artifacts.mjs).
//   approval-decide { log: 'runs', approval, answer, why }   (door/approvals.mjs)
//                on a piece-check: THE JUDGMENT of the allotted builder. "yes": the piece is
//                done. "no": changes are asked for. why: a content in the form of
//                judgmentText below: the options, the pick, the reason, the changes asked for.
//                on a playbook-propose, or on a published version: see "The next version".
//   piece-return { run, piece, changes } the builder sends a piece back after a judgment that
//                asked for changes: THE SAME PIECE, open again, one more try.
//   run-note     { run, kind, text, sources }   what a run showed: kind 'worked' |
//                'changed' | 'obstacle'; sources: [[class, store id, content id], …]: what the note was
//                made from. Its label is the tightest class of its sources, worked out,
//                never chosen; with no source it is the class of the Playbook store.
//   playbook-propose { name, change, folder, why }   a next version is proposed
//
// THE STATES OF A PIECE:  not-open -> open -> handed -> done
//                                       ^        \-> changes -> (piece-return) -> open
// A piece is DONE when its "done when" line was met (a piece-check with met true) AND its
// allotted builder judged it with "yes". A PHASE is done when every piece of it is done. A
// piece of a phase is opened only when every phase it waits for is done and every piece it
// depends on is done.
//
// THE NEXT VERSION. The trusted sources of a Playbook are its
// owner and its reviewers.
//   - Their own version lands at once (the act playbook-publish, door/playbooks.mjs) and is
//     ON THE LIST FOR A REVIEW AFTERWARDS: every published version that only its publisher
//     looked at is an open approval of the kind "playbook-version" (its ask is the
//     publish record itself), decided by another trusted person.
//   - A version by a builder who is neither is the record playbook-propose: an approval of
//     the same kind, decided by the owner or a reviewer. It lands when one of them, after
//     the yes, publishes that change.
//   - A version proposed with the key of an AI actor needs the signature of the builder
//     behind the actor first (a "yes" of that builder on the same approval), and then, when
//     that builder is neither owner nor reviewer, the yes of one of them.
//   whyNotPublishChange says whether a change may be published as far as this rule goes.
//
// WHAT THE FILES SPACE AND THE SESSION READ:
//   runOf(store, id, now), runsOf(store, now), runsFor(store, person, now)
//   piecesAtWork(store, actorKey, now)   the open pieces this AI actor works at
//   runLimitsFor(store, actorKey, now)   { readOnly, needs, pieces }: the limits of the
//                                        Playbook for the calls of this actor (door/sessions.mjs)
//   scoreOf(store, name)                 the score of a Playbook, from the runs alone

import { fail } from '../base/errors.mjs';
import { companyOf, homeOf } from './company.mjs';
import { grayOf } from './gray.mjs';
import { isTighter, SOURCE_CLASSES } from './labels.mjs';
import { isWord, ledgerMemory, safeId } from './ledger.mjs';
import { fillingsOf } from './places.mjs';
import { PHASES_DIR, PLAYBOOK_FILE, definitionOf, isPlaybookFolder, isPlaybookName, isPlaybookStore, playbookOf, playbooksOf, versionByChange } from './playbooks.mjs';
import { readTop } from './register.mjs';
import { registerOf } from './registry.mjs';
import { listOf } from './stores.mjs';

export const RUNS_FORMAT = 1;
export const RUNS_LOG = 'runs';
export const JUDGMENT = 'judgment';
export const PLAYBOOK_VERSION = 'playbook-version';
export const CLOSE_HOWS = Object.freeze(['reached', 'dropped']);
export const NOTE_KINDS = Object.freeze(['worked', 'changed', 'obstacle']);
export const MAX_OPTIONS = 20;
export const MAX_ARTIFACTS = 50;
export const MAX_NOTE_SOURCES = 200;
export const PIECE_ID = /^[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;
// The key of PLAYBOOK.md and of a phase file that names the kinds of action which need an
// approval first: a list of words. A word stands for a tool ("publish"), for a tool of one
// entry ("edit-suite.export") or for an entry of the register ("edit-suite").
export const NEEDS_KEY = 'needs-approval';

export const isPieceId = (v) => typeof v === 'string' && PIECE_ID.test(v);

// ── The judgment as a text ───────────────────────────────────────────────────
// The reason of a judgment is a content like every reason (scanned for secrets, can be
// hidden). So that the options, the pick and the changes asked for are kept WITH it, the
// content has one form: a line of JSON { judgment: 1, options, pick, reason, changes }.
// A plain text is read as a judgment that holds only the reason.

export function judgmentText({ options = [], pick = null, reason, changes = null }) {
  return JSON.stringify({ judgment: 1, options, pick, reason, changes });
}

export function readJudgment(text) {
  const plain = { options: [], pick: null, reason: typeof text === 'string' ? text.trim() : '', changes: null, plain: true };
  if (typeof text !== 'string' || !text.trim().startsWith('{')) return plain;
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return plain;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v) || v.judgment !== 1) return plain;
  return {
    options: Array.isArray(v.options) ? v.options.filter((o) => typeof o === 'string').slice(0, MAX_OPTIONS) : [],
    pick: typeof v.pick === 'string' && v.pick ? v.pick : null,
    reason: typeof v.reason === 'string' ? v.reason.trim() : '',
    changes: typeof v.changes === 'string' && v.changes.trim() ? v.changes.trim() : null,
    plain: false,
  };
}

// ── The sources of a note ────────────────────────────────────────────────────

// [[class, store id, content id], …] -> [{ cls, store, content }], or null when one of them
// is not a source or one store is given two classes.
export function noteSources(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > MAX_NOTE_SOURCES) return null;
  const out = new Map();
  const classOf = new Map();
  for (const raw of list) {
    if (!Array.isArray(raw) || raw.length !== 3 || !SOURCE_CLASSES.includes(raw[0])) return null;
    const store = safeId(raw[1], 'record');
    const content = safeId(raw[2], 'content');
    if (!store || !content) return null;
    if (classOf.has(store) && classOf.get(store) !== raw[0]) return null;
    classOf.set(store, raw[0]);
    out.set(`${store}:${content}`, { cls: raw[0], store, content });
  }
  return [...out.values()];
}

// The label of a note: the tightest class of its sources; with none, the class of the store.
export function labelOfNote(store, sources) {
  let cls = SOURCE_CLASSES.includes(store.genesis.cls) ? store.genesis.cls : SOURCE_CLASSES[0];
  if (!sources.length) return cls;
  cls = sources[0].cls;
  for (const s of sources) if (isTighter(s.cls, cls)) cls = s.cls;
  return cls;
}

// ── The fold of the log ──────────────────────────────────────────────────────

const fresh = () => ({ runs: new Map(), byItem: new Map(), checks: new Map(), pieceRecords: new Map(), proposals: new Map(), decisions: new Map() });

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'run-open') {
    const item = safeId(p.item, 'record');
    if (!isPlaybookName(p.name) || !Number.isSafeInteger(p.version) || p.version < 1 || !item) return;
    s.runs.set(e.id, { id: e.id, name: p.name, version: p.version, item, by: e.who, at: e.time, moved: e.time, state: 'open', stops: [], closed: null, pieces: new Map(), notes: [], why: safeId(p.why, 'content') });
    s.byItem.set(item, [...(s.byItem.get(item) || []), e.id]);
    return;
  }
  if (e.kind === 'playbook-propose') {
    const change = safeId(p.change, 'change');
    if (!isPlaybookName(p.name) || !change || !isPlaybookFolder(p.folder)) return;
    s.proposals.set(e.id, { id: e.id, name: p.name, change, folder: p.folder, key: e.who, at: e.time, why: safeId(p.why, 'content') });
    return;
  }
  if (e.kind === 'approval-decide') {
    const id = safeId(p.approval, 'record');
    if (!id) return;
    const d = { approval: id, answer: p.answer === 'yes' ? 'yes' : 'no', key: e.who, at: e.time, why: safeId(p.why, 'content'), record: e.id };
    const at = s.checks.get(id);
    if (!at) {
      // A decision about a proposed version, or the review of a published one.
      s.decisions.set(id, [...(s.decisions.get(id) || []), d]);
      return;
    }
    const run = s.runs.get(at.run);
    const piece = run.pieces.get(at.piece);
    const check = piece.checks.at(-1);
    if (run.state !== 'open' || piece.state !== 'handed' || !check || check.id !== id || check.judged) return;
    check.judged = d;
    piece.state = d.answer === 'yes' ? 'done' : 'changes';
    if (d.answer === 'yes') piece.done = { at: e.time, try: piece.tries, record: e.id };
    run.moved = e.time;
    return;
  }
  const run = s.runs.get(safeId(p.run, 'record'));
  if (!run) return;
  // A note is taken for a run in any state (4.13: "after a run, what it showed is kept with
  // it as notes"), so also after the run was closed. Nothing else is taken for a closed run.
  if (e.kind === 'run-note') {
    if (!NOTE_KINDS.includes(p.kind)) return;
    run.notes.push({ id: e.id, kind: p.kind, text: safeId(p.text, 'content'), sources: noteSources(p.sources) || [], key: e.who, at: e.time });
    return;
  }
  if (run.state === 'closed') return;
  if (e.kind === 'run-stop') {
    if (run.state !== 'open') return;
    run.state = 'stopped';
    run.stops.push({ at: e.time, by: e.who, why: safeId(p.why, 'content'), record: e.id, resumed: null });
    run.moved = e.time;
  } else if (e.kind === 'run-resume') {
    if (run.state !== 'stopped' || p.version !== run.version) return;
    run.state = 'open';
    const last = run.stops.at(-1);
    if (last) last.resumed = { at: e.time, by: e.who, record: e.id };
    run.moved = e.time;
  } else if (e.kind === 'run-close') {
    if (!CLOSE_HOWS.includes(p.how)) return;
    run.state = 'closed';
    run.closed = { how: p.how, at: e.time, by: e.who, why: safeId(p.why, 'content'), record: e.id };
    run.moved = e.time;
  } else if (e.kind === 'piece-open') {
    if (run.state !== 'open' || !isPieceId(p.piece) || run.pieces.has(p.piece)) return;
    run.pieces.set(p.piece, { id: p.piece, record: e.id, item: safeId(p.item, 'record'), by: e.who, at: e.time, moved: e.time, tries: 1, state: 'open', checks: [], returns: [], done: null });
    s.pieceRecords.set(e.id, { run: run.id, piece: p.piece });
    run.moved = e.time;
  } else if (e.kind === 'piece-check') {
    const piece = run.pieces.get(p.piece);
    if (run.state !== 'open' || !piece || piece.state !== 'open') return;
    const artifacts = [];
    for (const raw of Array.isArray(p.artifacts) ? p.artifacts.slice(0, MAX_ARTIFACTS) : []) {
      const store = Array.isArray(raw) ? safeId(raw[0], 'record') : null;
      const link = Array.isArray(raw) ? safeId(raw[1], 'record') : null;
      if (store && link) artifacts.push({ store, link });
    }
    const options = Array.isArray(p.options) ? p.options.filter((o) => isWord(o)).slice(0, MAX_OPTIONS) : [];
    piece.checks.push({ id: e.id, by: e.who, at: e.time, try: piece.tries, met: p.met === true, options, artifacts, note: safeId(p.note, 'content'), judged: null });
    s.checks.set(e.id, { run: run.id, piece: piece.id });
    if (p.met === true) piece.state = 'handed';
    piece.moved = e.time;
    run.moved = e.time;
  } else if (e.kind === 'piece-return') {
    const piece = run.pieces.get(p.piece);
    if (run.state !== 'open' || !piece || piece.state !== 'changes') return;
    piece.state = 'open';
    piece.tries += 1;
    piece.returns.push({ at: e.time, by: e.who, changes: safeId(p.changes, 'content'), record: e.id, try: piece.tries });
    piece.moved = e.time;
    run.moved = e.time;
  }
}

const stateOf = ledgerMemory(RUNS_LOG, fresh, apply);

// ── A run as it is handed out ────────────────────────────────────────────────

const copy = (x) => (x ? { ...x } : null);

function pieceView(register, raw, def, fills) {
  const builder = fills.get(def.builder);
  const actor = def.actor ? fills.get(def.actor) : null;
  const base = {
    id: def.id,
    phase: def.phase,
    name: def.name,
    actorPlace: def.actor,
    builderPlace: def.builder,
    after: [...def.after],
    doneWhen: def.doneWhen,
    does: def.does,
    // Who they are NOW (the places of the version of the run, as they are filled now).
    builder: builder && builder.filled ? builder.person : null,
    actor: actor && actor.filled ? actor.actor : null,
    actorName: actor && actor.filled ? actor.actorName : null,
  };
  if (!raw) return { ...base, state: 'not-open', record: null, item: null, tries: 0, firstTry: false, opened: null, openedBy: null, moved: null, done: null, checks: [], returns: [] };
  return {
    ...base,
    state: raw.state,
    record: raw.record,
    item: raw.item,
    tries: raw.tries,
    firstTry: Boolean(raw.done && raw.done.try === 1),
    opened: raw.at,
    openedBy: register.personOf(raw.by),
    moved: raw.moved,
    done: copy(raw.done),
    checks: raw.checks.map((c) => ({ id: c.id, by: register.personOf(c.by), key: c.by, at: c.at, try: c.try, met: c.met, options: [...c.options], artifacts: c.artifacts.map(copy), note: c.note, judged: c.judged ? { answer: c.judged.answer, by: register.personOf(c.judged.key), key: c.judged.key, at: c.judged.at, why: c.judged.why, record: c.judged.record } : null })),
    returns: raw.returns.map((r) => ({ at: r.at, by: register.personOf(r.by), changes: r.changes, record: r.record, try: r.try })),
  };
}

function viewOf(store, run, now) {
  const register = registerOf(store);
  const d = definitionOf(store, run.name, run.version);
  const def = d ? d.def : null;
  const fills = new Map(fillingsOf(store, run.name, now, run.version).map((r) => [r.place, r]));
  const phases = (def ? def.phases : []).map((ph) => {
    const pieces = ph.pieces.map((x) => pieceView(register, run.pieces.get(x.id), x, fills));
    const acc = ph.accountable ? fills.get(ph.accountable) : null;
    return { name: ph.name, index: ph.index, after: [...ph.after], accountable: ph.accountable, accountablePerson: acc && acc.filled ? acc.person : null, readOnly: ph.readOnly, output: ph.output, doneWhen: ph.doneWhen, done: pieces.every((x) => x.state === 'done'), pieces };
  });
  const all = phases.flatMap((ph) => ph.pieces);
  const finished = all.filter((x) => x.done).sort((a, b) => a.done.at - b.done.at);
  const holder = def && def.builder ? fills.get(def.builder) : null;
  const view = {
    id: run.id,
    playbook: run.name,
    version: run.version,
    change: d ? d.version.change : null,
    folder: d ? d.version.folder : null,
    item: run.item,
    opener: register.personOf(run.by),
    openerKey: run.by,
    builderPlace: def ? def.builder : null,
    builder: holder && holder.filled ? holder.person : null,
    state: run.state,
    at: run.at,
    moved: run.moved,
    why: run.why,
    stops: run.stops.map((x) => ({ at: x.at, by: register.personOf(x.by), why: x.why, record: x.record, resumed: x.resumed ? { at: x.resumed.at, by: register.personOf(x.resumed.by), record: x.resumed.record } : null })),
    closed: run.closed ? { how: run.closed.how, at: run.closed.at, by: register.personOf(run.closed.by), why: run.closed.why, record: run.closed.record } : null,
    phases,
    done: phases.length > 0 && phases.every((ph) => ph.done),
    lastDone: finished.length ? finished.at(-1).id : null,
    notes: run.notes.length,
  };
  view.next = run.state === 'open' ? all.filter((x) => x.state === 'not-open' && !whyNotOpenPiece(view, x.id)).map((x) => x.id) : [];
  return view;
}

export function runOf(store, id, now) {
  const run = typeof id === 'string' ? stateOf(store).runs.get(id) : null;
  return run ? viewOf(store, run, now) : null;
}

// Every run of the store, oldest first.
export function runsOf(store, now) {
  return [...stateOf(store).runs.values()].map((run) => viewOf(store, run, now));
}

// The runs that are not closed (open or stopped), oldest first.
export function liveRunsOf(store, now) {
  return [...stateOf(store).runs.values()].filter((run) => run.state !== 'closed').map((run) => viewOf(store, run, now));
}

// The runs this person takes part in: the one who opened it, the builder whose Playbook it
// is, and the allotted builder of a piece that was opened.
export function takesPart(view, person) {
  if (typeof person !== 'string' || !person) return false;
  if (view.opener === person || view.builder === person) return true;
  return view.phases.some((ph) => ph.pieces.some((x) => x.state !== 'not-open' && x.builder === person));
}

export function runsFor(store, person, now) {
  return runsOf(store, now).filter((v) => takesPart(v, person));
}

// The runs that were opened from this item, oldest first (ids).
export function runsOfItem(store, item) {
  return [...(stateOf(store).byItem.get(item) || [])];
}

// The run and the piece a piece-open record or a piece-check record stands for, or null.
export function pieceByRecord(store, record) {
  const s = stateOf(store);
  const at = typeof record === 'string' ? s.pieceRecords.get(record) || s.checks.get(record) : null;
  return at ? { ...at } : null;
}

export function pieceIn(view, pieceId) {
  for (const ph of view.phases) for (const x of ph.pieces) if (x.id === pieceId) return x;
  return null;
}

export const phaseIn = (view, name) => view.phases.find((ph) => ph.name === name) || null;

// Why this piece cannot be opened in this run now, or null. { code, says }: STALE for a
// step that no longer fits (two people touched the run), WAITS for the order of the work.
export function whyNotOpenPiece(view, pieceId) {
  const piece = pieceIn(view, pieceId);
  if (!piece) return { code: 'UNKNOWN', says: `version ${view.version} of the Playbook "${view.playbook}" has no piece of work "${String(pieceId).slice(0, 80)}" (orchard run show ${view.id})` };
  if (view.state === 'closed') return { code: 'STALE', says: 'this run is closed; nothing is opened in it any more' };
  if (view.state === 'stopped') return { code: 'WAITS', says: `this run is stopped; take it up again first (orchard run resume ${view.id})` };
  if (piece.state !== 'not-open') return { code: 'STALE', says: `the piece "${piece.id}" was opened in this run already (it is ${piece.state}, try ${piece.tries}); look at the run again` };
  const phase = phaseIn(view, piece.phase);
  for (const name of phase.after) {
    const before = phaseIn(view, name);
    if (before && !before.done) return { code: 'WAITS', says: `the phase "${piece.phase}" comes after the phase "${name}", which is not done: ${before.pieces.filter((x) => x.state !== 'done').map((x) => `${x.id} (${x.state})`).join(', ')}. The phases are kept in their order` };
  }
  for (const dep of piece.after) {
    const other = pieceIn(view, dep);
    if (other && other.state !== 'done') return { code: 'WAITS', says: `the piece "${piece.id}" depends on "${dep}", which is ${other.state}; that piece is done first` };
  }
  return null;
}

// ── The limits of the Playbook for the calls of an AI actor ──────────────────

const needsCache = new WeakMap(); // store -> Map "change|folder" -> { top, phases: Map }

function keysAt(store, root, path) {
  const e = root ? store.trees.get(root, path) : null;
  if (!e || typeof e.hash !== 'string' || !e.hash.startsWith('f_') || grayOf(store, e.hash)) return null;
  const size = store.content.sizeOf(e.hash);
  if (size === null || size > 256 * 1024) return null;
  const bytes = store.content.get(e.hash);
  if (!bytes || Buffer.from(bytes).includes(0)) return null;
  return readTop(Buffer.from(bytes).toString('utf8'));
}

const wordsOf = (v) => {
  if (v === undefined || v === null) return [];
  const list = Array.isArray(v) ? v : String(v).replace(/^\[|\]$/g, '').split(',');
  return [...new Set(list.map((x) => String(x).trim().toLowerCase()).filter((x) => isWord(x)))];
};

// The kinds of action that need an approval first in one phase of one published version:
// what PLAYBOOK.md names for every phase, and what the file of the phase adds.
export function needsOf(store, version, def, phaseName) {
  if (!version || !def) return [];
  let mine = needsCache.get(store);
  if (!mine) {
    mine = new Map();
    needsCache.set(store, mine);
  }
  const key = `${version.change}|${version.folder}`;
  if (!mine.has(key)) {
    const root = store.rootOf(version.change);
    const top = keysAt(store, root, `${version.folder}/${PLAYBOOK_FILE}`);
    const phases = new Map();
    for (const ph of def.phases) {
      const k = keysAt(store, root, `${version.folder}/${PHASES_DIR}/${ph.name}.md`);
      phases.set(ph.name, k ? wordsOf(k.get(NEEDS_KEY)) : []);
    }
    mine.set(key, { top: top ? wordsOf(top.get(NEEDS_KEY)) : [], phases });
  }
  const got = mine.get(key);
  return [...new Set([...got.top, ...(got.phases.get(phaseName) || [])])];
}

// The pieces of work this AI actor is at work on now, in the runs of ONE Playbook store:
// pieces that are open (not yet handed in) in a run that is open, whose AI actor place is
// filled by this key now.
function atWorkIn(store, actorKey, now) {
  const out = [];
  for (const run of stateOf(store).runs.values()) {
    if (run.state !== 'open' || !run.pieces.size) continue;
    let open = false;
    for (const x of run.pieces.values()) if (x.state === 'open') open = true;
    if (!open) continue;
    const d = definitionOf(store, run.name, run.version);
    if (!d || !d.def) continue;
    const fills = new Map(fillingsOf(store, run.name, now, run.version).map((r) => [r.place, r]));
    for (const ph of d.def.phases) {
      for (const x of ph.pieces) {
        const raw = run.pieces.get(x.id);
        if (!raw || raw.state !== 'open' || !x.actor) continue;
        const f = fills.get(x.actor);
        if (!f || !f.filled || f.actor !== actorKey) continue;
        const last = raw.checks.at(-1);
        out.push({
          store: store.id,
          run: run.id,
          playbook: run.name,
          version: run.version,
          change: d.version.change,
          folder: d.version.folder,
          item: raw.item || run.item,
          phase: ph.name,
          piece: x.id,
          record: raw.record,
          try: raw.tries,
          doneWhen: x.doneWhen,
          does: x.does,
          builder: f.person,
          readOnly: ph.readOnly,
          needs: needsOf(store, d.version, d.def, ph.name),
          // The changes the builder asked for, when the piece was sent back (a content id).
          changes: raw.returns.length ? raw.returns.at(-1).changes || (last && last.judged ? last.judged.why : null) : null,
        });
      }
    }
  }
  return out;
}

const playbookStoresOf = (store) => [...new Set([store, ...companyOf(store)])].filter((s) => isPlaybookStore(s));

export function piecesAtWork(store, actorKey, now) {
  if (typeof actorKey !== 'string') return [];
  return playbookStoresOf(store).flatMap((s) => atWorkIn(s, actorKey, now));
}

// The Playbook stores that the list of stores of this company names (truth/stores.mjs) and
// that are NOT open beside this store, as their names on the list. While one is missing,
// the runs in it cannot be looked up from here: nobody can say which piece an AI actor is
// at work on, or whether its phase is read-only. (An archived Playbook store is read-only:
// no piece of it is worked at, so it is not waited for.)
export function playbookStoresMissing(store) {
  const open = new Set([store, ...companyOf(store)].map((s) => s.id));
  return listOf(homeOf(store))
    .filter((e) => e.kind === 'playbooks' && !e.archived && !open.has(e.id))
    .map((e) => e.name);
}

// What the Playbooks say about the calls of this AI actor now (door/sessions.mjs asks before
// every call). readOnly: one of its open pieces stands in a read-only phase: no tool marked
// "changes". needs: the kinds of action that need the builder's approval first.
// unknown: the names of the Playbook stores of the company that are not open beside this
// store. With one in it, the limits are NOT KNOWN: the gate then refuses every tool marked
// "changes" and says so; it never takes "no run was found" for "no read-only phase".
export function runLimitsFor(store, actorKey, now) {
  const pieces = piecesAtWork(store, actorKey, now);
  const read = pieces.find((x) => x.readOnly) || null;
  return { readOnly: Boolean(read), phase: read ? read.phase : null, piece: read ? read.piece : null, playbook: read ? read.playbook : null, needs: [...new Set(pieces.flatMap((x) => x.needs))], pieces, unknown: playbookStoresMissing(store) };
}

// The piece of work an AI actor was at work on at the time t, as the id of its piece-open
// record, or null: for the count of offers ("the piece in a
// run, or else the item, or else the grant"; truth/offers.mjs, workAt). A piece counts from
// its opening until it was done.
export function pieceWorkAt(store, actorKey, t, now) {
  for (const s of playbookStoresOf(store)) {
    for (const run of stateOf(s).runs.values()) {
      if (!run.pieces.size) continue;
      const d = definitionOf(s, run.name, run.version);
      if (!d || !d.def) continue;
      const fills = new Map(fillingsOf(s, run.name, now, run.version).map((r) => [r.place, r]));
      for (const ph of d.def.phases) {
        for (const x of ph.pieces) {
          const raw = run.pieces.get(x.id);
          const f = x.actor ? fills.get(x.actor) : null;
          if (!raw || !f || f.actor !== actorKey) continue;
          if (raw.at <= t && (!raw.done || raw.done.at >= t)) return raw.record;
        }
      }
    }
  }
  return null;
}

// Does a call of this tool of this entry fall under a kind of action that needs an approval?
export function needsApproval(limits, entryName, tool) {
  if (!limits || !limits.needs.length) return false;
  const words = [tool, entryName, entryName && tool ? `${entryName}.${tool}` : null].filter(Boolean);
  return words.some((w) => limits.needs.includes(String(w).toLowerCase()));
}

// ── The score of a Playbook ──────────────────────────────────
// Worked out from the records of the runs and from nothing else (no time, no register, no
// place): the same whenever it is worked out again.
//   runs, open, stopped, closed      how many runs, and where they stand
//   reached, dropped                 closed runs that reached the goal, or were dropped
//   pieces.opened / done / firstTry  pieces of work; firstTry: done with no send-back
//   pieces.sentBack                  how often a piece was sent back
//   results.judged / changed         judgments on the result of an AI actor; changed: the
//                                    builder asked for changes
// The three measures of the plan as parts of a thousand (whole numbers; null with nothing
// to measure): reachedOf1000 (of the closed runs), firstTryOf1000 (of the pieces done),
// changedOf1000 (of the judged results of AI actors).

const of1000 = (part, all) => (all > 0 ? Math.floor((part * 1000) / all) : null);

export function scoreOf(store, name) {
  const total = { playbook: name, runs: 0, open: 0, stopped: 0, closed: 0, reached: 0, dropped: 0, pieces: { opened: 0, done: 0, firstTry: 0, sentBack: 0 }, results: { judged: 0, changed: 0 }, versions: [] };
  const byVersion = new Map();
  const actorPieces = new Map(); // version -> Set of the piece ids an AI actor does
  for (const run of stateOf(store).runs.values()) {
    if (run.name !== name) continue;
    if (!byVersion.has(run.version)) byVersion.set(run.version, { version: run.version, runs: 0, closed: 0, reached: 0, dropped: 0, done: 0, firstTry: 0 });
    if (!actorPieces.has(run.version)) {
      const d = definitionOf(store, name, run.version);
      actorPieces.set(run.version, new Set(d && d.def ? d.def.phases.flatMap((ph) => ph.pieces.filter((x) => x.actor).map((x) => x.id)) : []));
    }
    const v = byVersion.get(run.version);
    total.runs += 1;
    v.runs += 1;
    total[run.state] += 1;
    if (run.closed) {
      total[run.closed.how] += 1;
      v.closed += 1;
      v[run.closed.how] += 1;
    }
    for (const x of run.pieces.values()) {
      total.pieces.opened += 1;
      total.pieces.sentBack += x.returns.length;
      if (x.done) {
        total.pieces.done += 1;
        v.done += 1;
        if (x.done.try === 1) {
          total.pieces.firstTry += 1;
          v.firstTry += 1;
        }
      }
      if (!actorPieces.get(run.version).has(x.id)) continue;
      for (const c of x.checks) {
        if (!c.judged) continue;
        total.results.judged += 1;
        if (c.judged.answer === 'no') total.results.changed += 1;
      }
    }
  }
  total.versions = [...byVersion.values()].sort((a, b) => a.version - b.version);
  total.reachedOf1000 = of1000(total.reached, total.closed);
  total.firstTryOf1000 = of1000(total.pieces.firstTry, total.pieces.done);
  total.changedOf1000 = of1000(total.results.changed, total.results.judged);
  return total;
}

// ── What a run showed ────────────────────────────────────────────────────────

// The notes of a run, oldest first: { id, run, kind, text (content id), sources, label, by,
// key, at }.
export function notesOf(store, runId) {
  const run = typeof runId === 'string' ? stateOf(store).runs.get(runId) : null;
  if (!run) return [];
  const register = registerOf(store);
  return run.notes.map((n) => ({ id: n.id, run: run.id, kind: n.kind, text: n.text, sources: n.sources.map(copy), label: labelOfNote(store, n.sources), by: register.personOf(n.key), key: n.key, at: n.at }));
}

// ── The next version (see the header) ────────────────────────────────────────

const trustedOf = (pb) => [...new Set([pb.owner, ...pb.reviewers.map((r) => r.person)].filter(Boolean))];

function proposalView(store, raw, now) {
  const register = registerOf(store);
  const key = register.get(raw.key);
  const actor = Boolean(key && key.kind === 'actor');
  const person = register.personOf(raw.key);
  const pb = playbookOf(store, raw.name, now);
  const trusted = pb ? trustedOf(pb) : [];
  let signed = null;
  let approved = null;
  let refused = null;
  for (const d of stateOf(store).decisions.get(raw.id) || []) {
    const by = register.personOf(d.key);
    const row = { by, key: d.key, at: d.at, why: d.why, record: d.record };
    if (refused || approved) break;
    if (d.answer !== 'yes') refused = row;
    else if (actor && by === person && !signed) signed = row;
    else approved = row;
  }
  // The builder behind the actor who is the owner or a reviewer: their signature is the
  // approval of "one of them" as well.
  if (actor && signed && !approved && !refused && trusted.includes(person)) approved = signed;
  const version = versionByChange(store, raw.name, raw.change);
  const state = refused ? 'refused' : version ? 'published' : actor && !signed ? 'needs-signature' : approved ? 'approved' : 'needs-approval';
  const deciders = state === 'needs-signature' ? (person ? [person] : []) : state === 'needs-approval' ? trusted.filter((t) => actor || t !== person).sort() : [];
  const last = refused || approved || signed;
  return {
    id: raw.id,
    kind: PLAYBOOK_VERSION,
    log: RUNS_LOG,
    subject: { id: raw.change, version: raw.folder },
    title: state === 'needs-signature' ? 'sign the next version of a Playbook that your AI actor proposed' : 'approve a proposed next version of a Playbook',
    about: person,
    asked: raw.at,
    by: person,
    byKey: raw.key,
    // The one who asked is the builder's own actor: the builder decides what "they asked".
    selfDecide: actor,
    deciders,
    right: null,
    state: refused ? 'no' : state === 'approved' || (state === 'published' && approved) ? 'yes' : state === 'published' ? 'stopped' : 'open',
    decided: last && (refused || approved) ? { by: last.by, key: last.key, at: last.at, answer: refused ? 'no' : 'yes', why: last.why, record: last.record } : null,
    due: null,
    what: 'proposal',
    playbook: raw.name,
    change: raw.change,
    folder: raw.folder,
    actor: actor ? raw.key : null,
    why: raw.why,
    signed,
    approved,
    refused,
    published: version ? version.n : null,
    stage: state,
  };
}

export function proposalOf(store, id, now) {
  const raw = typeof id === 'string' ? stateOf(store).proposals.get(id) : null;
  return raw ? proposalView(store, raw, now) : null;
}

export function proposalsOf(store, now, name = null) {
  return [...stateOf(store).proposals.values()].filter((raw) => !name || raw.name === name).map((raw) => proposalView(store, raw, now));
}

// The review afterwards of one published version: the approval whose ask is the publish
// record. A version that a second person had a part in (it was proposed by someone else and
// approved or signed) needs none: it is handed out as 'stopped'.
function reviewView(store, pb, v, now) {
  void now;
  const register = registerOf(store);
  const s = stateOf(store);
  const d = (s.decisions.get(v.record) || [])[0] || null;
  let second = false;
  for (const raw of s.proposals.values()) {
    if (raw.name !== pb.name || raw.change !== v.change || raw.folder !== v.folder) continue;
    if (register.personOf(raw.key) !== v.by || (s.decisions.get(raw.id) || []).some((x) => x.answer === 'yes' && register.personOf(x.key) !== v.by)) second = true;
  }
  const deciders = trustedOf(pb).filter((t) => t !== v.by).sort();
  return {
    id: v.record,
    kind: PLAYBOOK_VERSION,
    log: RUNS_LOG,
    subject: { id: v.change, version: v.folder },
    title: 'review a version of a Playbook that was published by its owner or a reviewer alone',
    about: v.by,
    asked: v.at,
    by: v.by,
    byKey: v.key,
    deciders: d || second ? [] : deciders,
    right: null,
    state: d ? d.answer : second ? 'stopped' : 'open',
    decided: d ? { by: register.personOf(d.key), key: d.key, at: d.at, answer: d.answer, why: d.why, record: d.record } : null,
    due: null,
    what: 'review',
    playbook: pb.name,
    n: v.n,
    change: v.change,
    folder: v.folder,
  };
}

// The list for a review afterwards: every published version, with the state of its review.
export function versionReviews(store, now, name = null) {
  const out = [];
  const list = name ? [playbookOf(store, name, now)].filter(Boolean) : playbooksOf(store, now);
  for (const pb of list) for (const v of pb.versions) out.push(reviewView(store, pb, v, now));
  return out;
}

export function versionReviewOf(store, record, now) {
  for (const pb of playbooksOf(store, now)) {
    const v = pb.versions.find((x) => x.record === record);
    if (v) return reviewView(store, pb, v, now);
  }
  return null;
}

// May this change be published as a version of this Playbook, as far as the rule of the
// next version goes (a version that came through an AI actor never lands without the
// signature of the builder behind it)? Returns null, or the words of the refusal.
export function whyNotPublishChange(store, name, change, folder, now) {
  const c = store.change(change);
  const register = registerOf(store);
  const author = c ? register.get(c.author) : null;
  const mine = proposalsOf(store, now, name).filter((p) => p.change === change && p.folder === folder);
  const refused = mine.find((p) => p.refused);
  if (refused && !mine.some((p) => p.approved)) return `this change was proposed as a next version (${refused.id}) and refused by ${refused.refused.by}; a refused version is not published`;
  const through = mine.filter((p) => p.actor);
  const actorMade = Boolean(author && author.kind === 'actor');
  if (!through.length && !actorMade) return null;
  if (through.some((p) => p.signed)) return null;
  const who = through.length ? through[0].by : author.person;
  return `this change came through an AI actor; it is published only after the builder behind the actor (${who || 'unknown'}) signed it: ${through.length ? `orchard approval decide ${through[0].id} yes --reason "…"` : 'the actor proposes it first (orchard playbook propose), and its builder signs'}`;
}

// (For the door: a refusal with the code and the words of whyNotOpenPiece.)
export function refuseWith(no) {
  if (no) fail(no.code, no.says);
}
