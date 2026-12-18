// THE CONTEXT BUILDER AND ITS GATE.
//
//   contextText(ranked, opts)   THE ONE FUNCTION that turns ranked nodes into the text of a
//                               context, inside a token budget.
//   contextFor(model, opts)     the gate: the context for one model. Every context that
//                               leaves for a model is made by this function.
//   bodyReader(store, view)     -> (node) => the text of the body of a node, or null
//   TOKEN_BYTES                 a token is counted as 4 bytes
//
// ── contextText(ranked, { budget, bodyOf, head, line }) ──────────────────────
//
//   ranked   [{ node, rank, hops, via }] of graph/ask.mjs (rankAround): ONLY nodes that
//            passed the one read check. This function checks nothing and adds nothing.
//   budget   tokens. The text is never longer than budget x TOKEN_BYTES bytes.
//   bodyOf   (node) => text | null
//
//   -> { text, bytes, tokens, budget, pieces: [{ id, place, rank, body }], leftOut:
//        { signatures, bodies } }
//
// THE ASKED BODIES FIRST, THEN THE LIST, THEN MORE BODIES WHILE THE BUDGET LASTS.
//   1. The bodies of the ASKED pieces are kept first, together at most ASKED_SHARE (35)
//      percent of the room, so that the code of what was asked is in the context, and a
//      huge body cannot starve the list. A body is never cut: one that does not fit the
//      share waits for step 3.
//   2. One line per node, the best rank first: its place, its kind, its lines, how it was
//      reached, and its signature. A node whose line does not fit any more is left out,
//      and so is every node after it (leftOut.signatures).
//   3. The bodies of the nodes whose line is in, the best rank first: the asked ones kept
//      in step 1, then the others while room is left (an asked body that did not fit its
//      share is tried again here). A body that does not fit is left out (leftOut.bodies)
//      and the next smaller one is tried.
// The text is the list, then the bodies. A piece that holds other pieces (a file, a class
// with methods) has no body of its own here: its pieces have. The last line of the text
// says what was left out.
// (Measured 2026-12-11 on the real files of this repository, 25 asks, 8,000 characters:
// the code of the asked piece is in the context in 88% of the asks, before 0%, and a piece
// one link away that ranks last is still named as often as before.)
//
// ── THE GATE: contextFor(model, { store, view, gate, nodes, budget }) ────────
//
//   model    null (no model: the asker reads the context themselves), or the entry of the
//            model register: { name, kind: 'inside' | 'outside' }.
//   For no model and for an INSIDE model everything the asker may read is let through (the
//   nodes were filtered by the one read check before they were ranked: `gate`).
//
//   For an OUTSIDE model the context holds no notes,
//   no internal file and NO GRAPH DATA: no node, no link, no rank, no signature, no tag.
//   It is built ONLY from whole files of a code store,
//     - that the asker named by their path (a file, or a folder for the files under it):
//       a piece of the graph cannot be named for an outside model;
//     - that the asker may read (the one read check, `gate`, before a file is chosen or
//       counted);
//     - handed out by A SESSION OF THE OUTBOUND CHECK (boundary/outbound.mjs), as to every
//       outside asker: opts.outbound. The session refuses a store that is not of class
//       `code`, a closed door, a key without the right of the door, hidden content, a
//       secret, a break-glass change that waits for its review; and it writes the row of
//       the outbound log.
//   The graph layer stands below the boundary and cannot import it, so the session is
//   OPENED by the caller (server/model-link.mjs, which also sends the bytes through the
//   session) and handed in. Without a session nothing is made for an outside model. This
//   function reads no byte of a file for an outside model except through session.content.
//     - whose change passed the guards of the session: the history is walked back from the
//       head through session.change until the change that wrote each chosen file is
//       reached, so the label guard, the guard of the record and the break-glass
//       guard run for it as at the Git door and the CI door. A refusal ends the session.
//   opts for an outside model: { outbound, gate, line, files: [path], budget, store? }.
//
//   readGate(ctx)   the one read check of one ask as a gate: { nodes(list), path(path),
//                   paths(list), line(name) }, with a memory for the length of the ask (a
//                   node and a path are judged and logged once).

import { fail } from '../base/errors.mjs';
import { grayOf } from '../truth/gray.mjs';
import { placeOf, rankAround } from './ask.mjs';
import { lineReadable, pointOf } from './graph.mjs';
import { readsBytes, textOfBytes } from './reader/index.mjs';

// THE HOOK FOR NOTES. A design note that names a function appears in that
// function's context. The notebook (graph/notes.mjs) hands in one function:
//   setContextNotes(({ store, view, gate, nodes, room, ask }) => null | { text, notes, leftOut })
//     nodes   the asked pieces (they passed the one read check)
//     room    the bytes the notes may take: NOTES_SHARE percent of the budget
//     ask     the ctx of the ask (door/asks.mjs) when the caller handed it in (opts.ask):
//             with it the notes of the other stores of the company are read too, each
//             through the read check of its own store; without it only this store's
//     text    the lines for the context (at most `room` bytes); notes: [{ store, id, place,
//             line, names }]; leftOut: the readable notes that did not fit
// The hook is asked only for no model and for an INSIDE model: nothing below runs for an
// outside model, whose context holds no notes. What the notes take is taken off
// the budget of the pieces first, so the whole text stays inside the budget.
export const NOTES_SHARE = 20;
let notesHook = null;
export function setContextNotes(fn) {
  if (typeof fn !== 'function') fail('FAULT', 'the notes of a context are worked out by a function');
  notesHook = fn;
}

export const CONTEXT_FORMAT = 1;
export const TOKEN_BYTES = 4;
export const BUDGET_DEFAULT = 2000;
export const BUDGET_MIN = 50;
export const BUDGET_MAX = 200000;

const SIG_MAX = 300;
export const ASKED_SHARE = 35; // percent of the room the bodies of the asked pieces may take first
const TAIL_ROOM = 96; // bytes kept free for the line that says what was left out
const FILES_KEPT = 16;

const size = (text) => Buffer.byteLength(text, 'utf8');
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

// The text of the body of a node, read from the content its file has at the head of the
// view. null for a hidden content, a content that is not here, a file that is not text.
export function bodyReader(store, view) {
  // LRU cache (capacity = FILES_KEPT) backed by a Map. Map preserves insertion
  // order, so the head of the iterator is always the least-recently-used entry.
  // On a hit we delete and re-insert so the entry moves to the tail (most-recent).
  const files = new Map(); // path -> bytes | null
  const root = store.rootOf(view.head);
  const bytesOf = (path) => {
    if (files.has(path)) {
      // Hit: promote to MRU position.
      const cached = files.get(path);
      files.delete(path);
      files.set(path, cached);
      return cached;
    }
    let bytes = null;
    try {
      const e = store.trees.get(root, path);
      if (e && e.hash && e.mode !== 'link' && e.mode !== 'gitlink' && e.mode !== 'dir' && !grayOf(store, e.hash)) bytes = store.content.get(e.hash);
      // An office file: the offsets of its pieces are offsets in its masked
      // words, never in the file. The body of a slide is those words.
      if (bytes && readsBytes(path)) bytes = Buffer.from(textOfBytes(path, bytes), 'utf8');
    } catch {
      bytes = null;
    }
    // Evict the LRU entry before inserting so the cache never exceeds FILES_KEPT.
    if (files.size >= FILES_KEPT) files.delete(files.keys().next().value);
    files.set(path, bytes || null);
    return bytes || null;
  };
  return (node) => {
    if (node.kind === 'file' || node.state !== 'read' || !(node.end > node.start)) return null;
    if (view.out(node.id).some((l) => l.kind === 'contains')) return null;
    const bytes = bytesOf(node.path);
    if (!bytes || node.end > bytes.length) return null;
    return bytes.subarray(node.start, node.end).toString('utf8');
  };
}

export function contextText(ranked, opts = {}) {
  const budget = Number.isSafeInteger(opts.budget) ? Math.max(BUDGET_MIN, Math.min(opts.budget, BUDGET_MAX)) : BUDGET_DEFAULT;
  const room = budget * TOKEN_BYTES;
  const bodyOf = typeof opts.bodyOf === 'function' ? opts.bodyOf : () => null;
  const places = new Map(ranked.map((e) => [e.node.id, placeOf(e.node)]));
  const parts = [`Context: the pieces around what was asked, the nearest first (line ${opts.line || '-'}).\n`, '== pieces ==\n'];
  let used = size(parts[0]) + size(parts[1]) + TAIL_ROOM;
  const head = '== bodies ==\n';
  const lineOf = (e) => {
    const n = e.node;
    const how = !e.via ? 'asked' : e.via.inward ? `${e.via.kind} it: ${places.get(e.via.of) || '-'}` : `${e.via.kind} of ${places.get(e.via.of) || '-'}`;
    return `${placeOf(n)}  [${n.kind}, lines ${n.line}-${n.endLine}, rank ${e.rank}, ${how}]\n    ${clip(String(n.sig || n.name), SIG_MAX)}\n`;
  };
  const blockOf = (e) => {
    const text = bodyOf(e.node);
    return text === null || text === '' ? null : `-- ${places.get(e.node.id)}\n${text.endsWith('\n') ? text : `${text}\n`}`;
  };
  // 1. The bodies of the asked pieces, together at most ASKED_SHARE percent of the room.
  //    The asked pieces stand first in the ranking (rank RANK_START), so their lines come
  //    first in the list: room is kept for those lines too.
  const kept = new Map(); // id -> block
  const share = Math.floor(((room - used) * ASKED_SHARE) / 100);
  let reserved = 0;
  let askedLines = 0;
  for (const e of ranked) {
    if (e.via) continue;
    askedLines += size(lineOf(e));
    const block = blockOf(e);
    if (!block) continue;
    const cost = size(block) + (kept.size ? 0 : size(head));
    if (reserved + cost > share || used + reserved + cost + askedLines > room) continue;
    kept.set(e.node.id, block);
    reserved += cost;
  }
  used += reserved;
  // 2. One line per piece, the best first, in the room that is left.
  const pieces = [];
  let signatures = 0;
  let full = false;
  for (const e of ranked) {
    const line = lineOf(e);
    if (full || used + size(line) > room) {
      // Every node after the first that does not fit is left out too: the order is the rank.
      full = true;
      signatures += 1;
      continue;
    }
    parts.push(line);
    used += size(line);
    pieces.push({ id: e.node.id, place: places.get(e.node.id), rank: e.rank, body: false, entry: e });
  }
  // 3. The bodies: the asked ones that were kept, then the others, the best first, while
  //    room is left (an asked body that did not fit its share is tried here again).
  let bodies = 0;
  let headIn = false;
  const blocks = [];
  for (const p of pieces) {
    let block = kept.get(p.id) || null;
    if (!block) {
      block = blockOf(p.entry);
      if (!block) continue;
      const cost = size(block) + (headIn || kept.size ? 0 : size(head));
      if (used + cost > room) {
        bodies += 1;
        continue;
      }
      used += cost;
    }
    headIn = true;
    blocks.push(block);
    p.body = true;
  }
  if (blocks.length) parts.push(head, ...blocks);
  parts.push(signatures || bodies ? `== left out: ${signatures} pieces, ${bodies} bodies (the budget of ${budget} tokens) ==\n` : '== nothing was left out ==\n');
  const text = parts.join('');
  const bytes = size(text);
  return { text, bytes, tokens: Math.ceil(bytes / TOKEN_BYTES), budget, pieces: pieces.map(({ entry, ...rest }) => rest), leftOut: { signatures, bodies } };
}

// The one read check of one ask, as a gate. ctx: the ctx of an ask (door/asks.mjs).
export function readGate(ctx) {
  const yes = new Set();
  const no = new Set();
  const paths = new Map();
  const judge = (list) => {
    const fresh = [...new Set(list)].filter((path) => !paths.has(path));
    if (fresh.length) {
      const ok = new Set(ctx.filter(fresh.map((path) => ({ kind: 'file', id: path, pathOnly: true }))).map((p) => p.id));
      for (const path of fresh) paths.set(path, ok.has(path));
    }
  };
  return Object.freeze({
    nodes(list) {
      const fresh = [];
      const asked = new Set();
      for (const n of list) {
        if (yes.has(n.id) || no.has(n.id) || asked.has(n.id)) continue;
        asked.add(n.id);
        fresh.push(n);
      }
      if (fresh.length) {
        const ok = new Set(ctx.filter(fresh.map(pointOf)).map((p) => p.id));
        for (const n of fresh) (ok.has(n.id) ? yes : no).add(n.id);
      }
      const seen = new Set();
      return list.filter((n) => {
        if (!yes.has(n.id) || seen.has(n.id)) return false;
        seen.add(n.id);
        return true;
      });
    },
    path(path) {
      judge([path]);
      return paths.get(path);
    },
    paths(list) {
      judge(list);
      return list.filter((path) => paths.get(path));
    },
    // May the asker read this line at all (graph/graph.mjs lineReadable)? Not logged.
    line: (name) => lineReadable(ctx.may, name),
  });
}

// ── the context for an outside model ─────────────────────────────────────────

export const OUTSIDE_NAMED = 20; // files and folders one ask may name for an outside model
export const OUTSIDE_FILES = 500; // files looked at for one ask (the first ones, by path)
export const OUTSIDE_WALK = 20000; // changes walked back from the head for one ask

const isText = (bytes) => !bytes.includes(0);

// THE CHANGES BEHIND THE FILES. A file leaves only together with the change that wrote this
// version of it, as at the Git door and the CI door: the session of the outbound check
// judges a CHANGE (its label: a change made from tighter material without its release
// is not sent; its record; its break-glass review), and the list of the files of a version
// (session.files) does not ask those guards. So the history is walked back from the head
// through session.change, over all parents, until the change that wrote each chosen file is
// reached. A change the session refuses ends the session: nothing is sent. Bounded: at
// most OUTSIDE_WALK changes; a file whose change was not reached by then is not sent.
// Returns the files (as "path\nhash") whose change was not reached.
function notReached(session, head, files) {
  const need = new Set(files.map((f) => `${f.path}\n${f.hash}`));
  const seen = new Set([head]);
  let queue = [head];
  let walked = 0;
  while (need.size && queue.length && walked < OUTSIDE_WALK) {
    const next = [];
    for (const id of queue) {
      if (!need.size || walked >= OUTSIDE_WALK) break;
      walked += 1;
      const c = session.change(id);
      for (const e of c.entries) if (e.hash) need.delete(`${e.path}\n${e.hash}`);
      for (const p of c.parents) {
        if (seen.has(p)) continue;
        seen.add(p);
        next.push(p);
      }
    }
    queue = next;
  }
  return need;
}

function outsideContext(model, opts) {
  const session = opts.outbound;
  const gate = opts.gate;
  if (!session || typeof session.head !== 'function' || typeof session.change !== 'function' || typeof session.files !== 'function' || typeof session.content !== 'function') fail('STAYS_INSIDE', 'a context for an outside model is handed out by a session of the outbound check; without one nothing is made for an outside model');
  if (!gate || typeof gate.path !== 'function') fail('FAULT', 'a context is built behind the one read check');
  if (Array.isArray(opts.nodes) && opts.nodes.length) fail('STAYS_INSIDE', 'no piece of the graph is named for an outside model: the graph stays inside. Name files by their path');
  const named = (Array.isArray(opts.files) ? opts.files : []).filter((f) => typeof f === 'string' && f && f.length <= 4096).map((f) => f.replace(/\\/g, '/').replace(/\/+$/, ''));
  if (!named.length || named.length > OUTSIDE_NAMED) fail('USAGE', `for an outside model, name the files of the context by their path: one to ${OUTSIDE_NAMED} files or folders`);
  const line = typeof opts.line === 'string' && opts.line ? opts.line : 'main';
  // The line is judged before anything of it is asked of the session: a line the asker may
  // not read (the shelf of another builder) is a line that is not there (readGate: line).
  const head = typeof gate.line === 'function' && !gate.line(line) ? null : session.head(line);
  if (!head) fail('UNKNOWN', `there is no line "${line.slice(0, 120)}" in this store`);
  // The files of the line, as the session hands them out (a hidden one is marked).
  const wanted = (path) => named.some((f) => path === f || path.startsWith(`${f}/`));
  const found = session
    .files(head)
    .filter((f) => !f.hidden && f.hash && f.mode !== 'link' && f.mode !== 'gitlink' && f.mode !== 'dir' && wanted(f.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, OUTSIDE_FILES);
  // The one read check, before a file is chosen or counted.
  const all = found.map((f) => f.path);
  const mine = new Set(typeof gate.paths === 'function' ? gate.paths(all) : all.filter((path) => gate.path(path)));
  const allowed = found.filter((f) => mine.has(f.path));
  // The changes that wrote these files pass the guards of the session first (see above).
  const far = notReached(session, head, allowed);
  const files = allowed.filter((f) => !far.has(`${f.path}\n${f.hash}`));
  const unreached = allowed.length - files.length;
  const budget = Number.isSafeInteger(opts.budget) ? Math.max(BUDGET_MIN, Math.min(opts.budget, BUDGET_MAX)) : BUDGET_DEFAULT;
  const room = budget * TOKEN_BYTES;
  const parts = [`Context: files of the line ${line}, as they were named.\n`];
  let used = size(parts[0]) + TAIL_ROOM;
  const paths = [];
  let rawBytes = 0;
  let left = 0;
  let notText = 0;
  for (const f of files) {
    const head2 = `-- ${f.path}\n`;
    // The size is looked at first, so that the session hands out only what is sent.
    const known = opts.store ? opts.store.content.sizeOf(f.hash) : null;
    if (Number.isSafeInteger(known) && used + size(head2) + known > room) {
      left += 1;
      continue;
    }
    const bytes = session.content(f.hash, f.path);
    if (!bytes || !isText(bytes)) {
      notText += 1;
      continue;
    }
    const text = Buffer.from(bytes).toString('utf8');
    const block = `${head2}${text.endsWith('\n') ? text : `${text}\n`}`;
    if (used + size(block) > room) {
      left += 1;
      continue;
    }
    parts.push(block);
    used += size(block);
    rawBytes += bytes.length;
    paths.push(f.path);
  }
  const tail = `== left out: ${left} files (the budget of ${budget} tokens), ${notText} files that are not text${unreached ? `, ${unreached} files whose change lies more than ${OUTSIDE_WALK} changes back` : ''} ==\n`;
  parts.push(left || notText || unreached ? tail : '== nothing was left out ==\n');
  const text = parts.join('');
  const bytes = size(text);
  return {
    format: CONTEXT_FORMAT,
    model: model.name || null,
    outside: true,
    head,
    text,
    bytes,
    tokens: Math.ceil(bytes / TOKEN_BYTES),
    budget,
    pieces: [],
    paths,
    files: paths.length,
    rawBytes,
    leftOut: { signatures: 0, bodies: 0, unranked: 0, files: left, notText, unreached },
  };
}

// The gate. opts: { store, view, gate, nodes (the asked ones), budget }; for an outside
// model: { outbound, gate, line, files, budget, store? } (see the header).
export function contextFor(model, opts) {
  if (model !== null && model !== undefined) {
    if (typeof model !== 'object' || (model.kind !== 'inside' && model.kind !== 'outside')) fail('USAGE', 'a model is an entry of the model register: inside or outside');
    // Everything for an outside model is made in the one function above: nothing below
    // this line runs for it.
    if (model.kind === 'outside') return outsideContext(model, opts || {});
  }
  const { store, view, gate, nodes } = opts;
  const { ranked, leftOut } = rankAround(view, gate, nodes);
  let made = contextText(ranked, { budget: opts.budget, bodyOf: bodyReader(store, view), line: view.line });
  // The notes that name the asked pieces (the hook at the top of this file).
  // What they take is taken off the budget of the pieces, and the pieces are written again.
  let extra = null;
  if (notesHook) {
    try {
      extra = notesHook({ store, view, gate, nodes, room: Math.floor((made.budget * TOKEN_BYTES * NOTES_SHARE) / 100), ask: opts.ask || null });
    } catch {
      // The notes are an addition: a notebook that cannot be read never stops a context.
      extra = null;
    }
  }
  if (extra && typeof extra.text === 'string' && extra.text && Array.isArray(extra.notes)) {
    const took = size(extra.text);
    const budget = made.budget;
    const rest = contextText(ranked, { budget: budget - Math.ceil(took / TOKEN_BYTES), bodyOf: bodyReader(store, view), line: view.line });
    const bytes = rest.bytes + took;
    made = { ...rest, text: `${rest.text}${extra.text}`, bytes, tokens: Math.ceil(bytes / TOKEN_BYTES), budget, notes: extra.notes, leftOut: { ...rest.leftOut, notes: Number.isSafeInteger(extra.leftOut) ? extra.leftOut : 0 } };
  }
  // The size of the whole files the pieces of the context stand in, to set it against.
  const paths = new Set(made.pieces.map((p) => ranked.find((e) => e.node.id === p.id).node.path));
  let rawBytes = 0;
  const root = store.rootOf(view.head);
  for (const path of paths) {
    try {
      const e = store.trees.get(root, path);
      rawBytes += e && e.hash ? store.content.sizeOf(e.hash) || 0 : 0;
    } catch {
      rawBytes += 0;
    }
  }
  return { format: CONTEXT_FORMAT, model: model ? model.name || null : null, ...made, files: paths.size, rawBytes, leftOut: { ...made.leftOut, unranked: leftOut } };
}
