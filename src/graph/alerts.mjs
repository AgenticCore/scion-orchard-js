// ALERTS: what depends on what a change touched, and the notice a builder
// gets when a change touches what they use.
//
//   dependentsOf(view, id)                 -> [{ id, kind, score, rule, how }]
//       The nodes that depend on a node, one link away. Unfiltered: for code that filters.
//   affectedBy(view, gate, id, opts?)      -> { rows, leftOut }
//       What is affected when a node changes: its dependents, walked inward, each with a
//       confidence. opts: { depth (default 3), limit (default ALERTS_MAX), must }.
//   changeEffects(store, view, change)     -> { change, parent, touched, leftOut }
//       What one change did to the pieces of the files it touched. Unfiltered.
//   alertsOf(view, gate, effects, opts?)   -> { touched, alerts, leftOut, stopped }
//       The alerts of a change, for one asker: only what the gate lets through.
//   openGate                               a gate that lets everything through, for code
//                                          that judges each builder afterwards (the notices)
//
// A GATE is how the one read check comes in: { nodes(list) -> the nodes the asker may
// read, path(path) -> may the asker read a file at this path }. This file checks nothing by
// itself and hands out nothing that did not pass the gate: a dependent the asker may not
// read is not walked, not counted and not damped against.
//
// ── CONTRACT OR INSIDE ───────────────────────────────────────────────────────
//
// For every file a change touched, the pieces of the version before (the file at the first
// parent of the change) are set against the pieces of the version after, by their qualified
// name. Both readings are a function of the two contents alone, so the answer is the same
// after the graph was deleted and built again.
//   contract   the sig is another one (or the kind, or the piece is no longer exported):
//              whoever depends on it MUST ACT
//   internal   only the body is another one: QUIET. No caller is alerted
//   removed    the piece is gone: whoever still names it must act
//   renamed    the piece is gone from its place and a piece with the same body was born in
//              this change: whoever still names it by the old name must act
// A new piece and a new file alert nobody.
//
// WHO DEPENDS. A link runs from the piece that depends to the piece it depends on (a call,
// an import, a request to a route, a route to its handler, a query to its table), so the
// dependents of a node are the other ends of its links IN. Two kinds run the other way: an
// event runs from the emitter to the listener and a key from the writer to the reader;
// there the dependents are the ends of the links OUT. 'contains' and 'runs-before' are no
// dependence.
//
// THE DEPENDENTS OF A PIECE THAT IS GONE. The links of a deleted node go with it, and the
// links are worked out at the head only (a build from nothing never holds the links of a
// past change), so they cannot be walked. What is asked instead is the truth at the head:
// which files STILL NAME the piece (view.refPaths), in a ref that reached it: a ref in its
// own file, or in a file that imports its file (the link to the file is still there: 100;
// or, when the file itself is gone, an import whose module text ends in its name:
// GONE_BY_MODULE), and that does not stand for another piece of that name now. Those are
// exactly the places that are broken until somebody acts. A caller that the same change
// repaired names it no more and gets no alert. A route or a table that is gone is looked
// for by its name in the calls and the SQL (the score of the channel rule).
//
// CONFIDENCE (0 to 100): the score of the link an alert came over; over several links the
// scores are multiplied (90 and 95 give 85). HUBS ARE DAMPED: when more than HUB_CALLERS
// nodes depend on one node, the confidence of each is cut by HUB_CALLERS / their number,
// and only the first ALERTS_MAX alerts are handed out (the answer says how many were left
// out). So a helper that everything calls does not flood.
//
// ── THE NOTICE ─────────────────────────────────────────────────────────
//
// A builder USES a piece when a piece they wrote a version of depends on it. The source
// "graph-changes" looks at the last NOTICE_CHANGES changes of the line NOTICE_LINE (not
// older than the 30 days a notice to know lives) and gives a builder one notice to know
// for each piece a change touched in its contract that they use:
//   what  'used-piece-changed' | 'used-piece-removed'
//   name  "<node id>@<change id>": the piece and the change. For a piece that is gone the
//         node is the builder's own piece that still names it (the gone one has no node).
//   ask   the person who made the change
// No path, no name of a piece, no content. A builder who may not read the piece (couldRead
// on the node's point, and on their own piece) gets none; the maker of the change gets none.

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { couldRead } from '../door/reading.mjs';
import { grayOf } from '../truth/gray.mjs';
import { DAY_MS } from '../truth/ledger.mjs';
import { TO_KNOW_DAYS, registerNoticeSource } from '../truth/notices.mjs';
import { readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { MAX_FILE_BYTES_DEFAULT } from './build.mjs';
import { CHANNEL_SCORES } from './channels.mjs';
import { GraphRows, graphOf, lineKey } from './graph.mjs';
import { ownBodies } from './identity.mjs';
import { languageOf, readText } from './reader/index.mjs';

export const HUB_CALLERS = 20;
export const ALERTS_MAX = 60;
export const AFFECTED_DEPTH = 3;
export const GONE_BY_MODULE = 70; // an import whose module text ends in the name of a file that is gone
export const GONE_METHOD = 70; // a method is called on a receiver: the name alone says less
export const NOTICE_LINE = 'main';
export const NOTICE_CHANGES = 30;

const ENTRIES_MAX = 400; // files of one change that are looked at
const REF_FILES_MAX = 200; // files that name a gone piece
const VERSIONS_LOOKED = 10;
const DEPEND_IN = new Set(['imports', 'calls', 'refers', 'extends', 'requests', 'handles', 'queries', 'may-use', 'bundles', 'names']);
const DEPEND_OUT = new Set(['emits', 'writes-key']);
const NAMING = new Set(['call', 'ref', 'extends', 'import']);
const RESOLVED = new Set(['calls', 'refers', 'extends', 'imports']);

export const openGate = Object.freeze({ nodes: (list) => list, path: () => true });

// THE WALK OVER MANY CANDIDATE FILES. A list of candidates is never cut before the read
// check: a cut that counts files the asker may not read hides the ones behind them. The
// paths are walked in batches; each batch goes through the gate (as the node of the file:
// every piece of a file is judged by the path of its file); what is allowed is kept; the
// walk goes on until `want` readable files are kept or the candidates end. The work of one
// ask stays bounded: at most WALK_SCAN candidates are looked at.
//   -> { paths: the readable ones, in the order given, stopped: true when candidates were
//        left that were not looked at (there may be more: the answer says so) }
// Without a gate (a caller that filters afterwards itself) every candidate counts.
export const WALK_SCAN = 2000; // candidate files looked at for one name of one ask
const WALK_BATCH = 50;
export function walkReadable(view, gate, paths, want) {
  const kept = [];
  let at = 0;
  while (at < paths.length && kept.length < want && at < WALK_SCAN) {
    const batch = paths.slice(at, Math.min(at + WALK_BATCH, WALK_SCAN));
    at += batch.length;
    let ok = null;
    const nodeOf = new Map();
    if (gate) {
      for (const path of batch) {
        const id = view.idAt(path, '');
        // At a glance: a file the asker may not read is never decoded.
        const node = !id ? null : typeof view.glimpse === 'function' ? view.glimpse(id) : view.node(id);
        if (node) nodeOf.set(path, node);
      }
      ok = new Set(gate.nodes([...nodeOf.values()]).map((n) => n.id));
    }
    for (const path of batch) {
      if (kept.length >= want) {
        // The rest of this batch was judged and is not taken: there is more.
        return { paths: kept, stopped: true };
      }
      if (!ok || (nodeOf.has(path) && ok.has(nodeOf.get(path).id))) kept.push(path);
    }
  }
  return { paths: kept, stopped: at < paths.length };
}

// ── who depends on a node ────────────────────────────────────────────────────

export function dependentsOf(view, id) {
  const best = new Map();
  const take = (other, l) => {
    const have = best.get(other);
    if (!have || have.score < l.score) best.set(other, { id: other, kind: l.kind, score: l.score, rule: l.rule, how: l.how });
  };
  for (const l of view.in(id)) if (DEPEND_IN.has(l.kind)) take(l.from, l);
  for (const l of view.out(id)) if (DEPEND_OUT.has(l.kind)) take(l.to, l);
  return [...best.values()].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}

// The readable dependents of one node, damped when they are many: [{ node, kind, rule,
// how, confidence }], the surest first. `base`: the confidence of the node they hang on.
function ring(view, gate, id, base) {
  const found = dependentsOf(view, id);
  const nodes = [];
  for (const d of found) {
    const n = view.node(d.id);
    if (n) nodes.push(n);
  }
  const mine = new Map(gate.nodes(nodes).map((n) => [n.id, n]));
  const kept = found.filter((d) => mine.has(d.id));
  const many = kept.length > HUB_CALLERS;
  return kept.map((d) => {
    let confidence = Math.floor((base * d.score) / 100);
    if (many) confidence = Math.floor((confidence * HUB_CALLERS) / kept.length);
    return { node: mine.get(d.id), kind: d.kind, rule: d.rule, how: d.how, confidence, hub: many };
  });
}

// What is affected when the node `id` changes. rows: [{ node, of, kind, rule, how, hops,
// confidence, must, hub }]: `of` is the id of the node it depends on; must: it is one
// link away from a contract change (opts.must), so it must act; further away it is to be
// looked at. opts.keep: (path) => boolean, the folders the asker narrowed the answer to: a
// node outside them is walked through but not shown and not counted.
export function affectedBy(view, gate, id, opts = {}) {
  const depth = Number.isSafeInteger(opts.depth) && opts.depth >= 1 ? Math.min(opts.depth, 8) : AFFECTED_DEPTH;
  const limit = Number.isSafeInteger(opts.limit) && opts.limit >= 1 ? Math.min(opts.limit, 500) : ALERTS_MAX;
  const keep = typeof opts.keep === 'function' ? opts.keep : null;
  const seen = new Set([id]);
  const rows = [];
  let level = [{ id, confidence: 100 }];
  let leftOut = 0;
  for (let hops = 1; hops <= depth && level.length; hops += 1) {
    const next = [];
    for (const at of level) {
      for (const d of ring(view, gate, at.id, at.confidence)) {
        if (seen.has(d.node.id)) continue;
        seen.add(d.node.id);
        if (keep && !keep(d.node.path)) {
          if (d.confidence > 0) next.push({ id: d.node.id, confidence: d.confidence });
          continue;
        }
        if (rows.length >= limit) {
          leftOut += 1;
          continue;
        }
        rows.push({ node: d.node, of: at.id, kind: d.kind, rule: d.rule, how: d.how, hops, confidence: d.confidence, must: Boolean(opts.must) && hops === 1, hub: d.hub });
        if (d.confidence > 0) next.push({ id: d.node.id, confidence: d.confidence });
      }
    }
    level = next;
  }
  return { rows, leftOut };
}

// ── what a change did ────────────────────────────────────────────────────────

const byQualOf = (reading) => {
  const out = new Map();
  for (const p of reading.pieces) if (!out.has(p.qual)) out.set(p.qual, p);
  return out;
};

const sameBody = (a, b) => Buffer.from(a.body).equals(Buffer.from(b.body));

// The reading of one content at one path, or null when there is none to compare with (a
// link, a hidden content, a file that is too large or not text, a content that is not
// here). The reading the build kept is taken when it is there; else the file is read again
// (the same function of the same bytes).
function readingOfContent(store, rows, path, hash, mode) {
  if (!hash || mode === 'link' || mode === 'gitlink' || mode === 'dir') return null;
  if (grayOf(store, hash)) return null;
  const language = languageOf(path);
  const kept = rows.stored(hash, language);
  if (kept) return kept;
  try {
    const size = store.content.sizeOf(hash);
    if (size !== null && size > MAX_FILE_BYTES_DEFAULT) return null;
    const bytes = store.content.get(hash);
    if (!bytes || bytes.subarray(0, 8192).includes(0)) return null;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return ownBodies(readText(path, text), Buffer.from(text, 'utf8'));
  } catch {
    return null;
  }
}

// touched: [{ what: 'contract' | 'internal' | 'removed' | 'renamed', id (the node at the
// head, or null), path, qual, name, kind, before (sig), after (sig or null), to ({ path,
// qual, name } of a renamed piece, else null) }]
// leftOut: { files: touched files past the limit, unread: files whose two versions could
// not both be read, moved: pieces that are no longer at that place at the head }
export function changeEffects(store, view, changeId) {
  if (!isId(changeId, 'change')) fail('USAGE', 'a change is named by its id (c_…)');
  const c = store.change(changeId);
  if (!c) fail('UNKNOWN', `there is no change ${changeId} in this store`);
  const parent = c.parents[0] || null;
  const oldRoot = parent ? store.rootOf(parent) : null;
  const rows = new GraphRows(store.derived, lineKey(view.line));
  const leftOut = { files: Math.max(0, c.entries.length - ENTRIES_MAX), unread: 0, moved: 0 };
  const pairs = []; // [{ path, before, after }]
  for (const e of c.entries.slice(0, ENTRIES_MAX)) {
    const old = oldRoot ? store.trees.get(oldRoot, e.path) : null;
    const before = old ? readingOfContent(store, rows, e.path, old.hash, old.mode) : null;
    const after = e.hash ? readingOfContent(store, rows, e.path, e.hash, e.mode) : null;
    if (old && (!before || (e.hash && !after))) {
      leftOut.unread += 1;
      // What was born in a file that cannot be compared is still a place a piece moved to.
      if (after) pairs.push({ path: e.path, before: null, after });
      continue;
    }
    pairs.push({ path: e.path, before, after });
  }
  // The pieces that were born in this change, by their body: where a gone piece went.
  const born = new Map(); // body (hex) + kind -> { path, qual, name }
  for (const pair of pairs) {
    if (!pair.after) continue;
    const had = pair.before ? byQualOf(pair.before) : new Map();
    for (const p of pair.after.pieces) {
      if (p.kind === 'file' || had.has(p.qual)) continue;
      const key = `${Buffer.from(p.body).toString('hex')}.${p.kind}`;
      if (!born.has(key)) born.set(key, { path: pair.path, qual: p.qual, name: p.name });
    }
  }
  const touched = [];
  for (const pair of pairs) {
    if (!pair.before) continue;
    const now = pair.after ? byQualOf(pair.after) : new Map();
    for (const p of pair.before.pieces) {
      if (p.kind === 'file') continue;
      const q = now.get(p.qual);
      const item = { what: '', id: null, path: pair.path, qual: p.qual, name: p.name, kind: p.kind, before: p.sig, after: q ? q.sig : null, to: null };
      if (q) {
        if (q.sig !== p.sig || q.kind !== p.kind || (p.exported && !q.exported)) item.what = 'contract';
        else if (!sameBody(p, q)) item.what = 'internal';
        else continue;
        item.id = view.idAt(pair.path, p.qual);
        if (!item.id) {
          leftOut.moved += 1;
          continue;
        }
      } else {
        const went = born.get(`${Buffer.from(p.body).toString('hex')}.${p.kind}`) || null;
        if (went && went.name === p.name && went.path === pair.path) continue; // it only moved inside its file: quiet
        item.what = went ? 'renamed' : 'removed';
        if (went) {
          item.to = went;
          item.id = view.idAt(went.path, went.qual);
        }
      }
      touched.push(item);
    }
  }
  return { change: c.id, parent, author: c.author, time: c.time, touched, leftOut };
}

// ── who still names a piece that is gone ─────────────────────────────────────

const stem = (name) => {
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
};

// The names an import may call a file by: its name without the extension, and for an index
// file the name of its folder.
function moduleNamesOf(path) {
  const parts = path.split('/');
  const base = stem(parts[parts.length - 1]);
  const out = [base];
  if ((base === 'index' || base === '__init__' || base === 'mod') && parts.length > 1) out.push(parts[parts.length - 2].toLowerCase());
  return out;
}

// How surely the file `path` reached the file `target` before: 100 when a link to the file
// is still there, GONE_BY_MODULE when an import names it by its module text, else 0.
function reached(view, path, reading, target) {
  const fileId = view.idAt(target, '');
  if (fileId) {
    for (const n of view.inFile(path)) {
      if (view.out(n.id).some((l) => l.kind === 'imports' && l.to === fileId)) return 100;
    }
  }
  const names = moduleNamesOf(target);
  for (const r of reading.refs) {
    if (r.kind !== 'import' || typeof r.module !== 'string') continue;
    const parts = r.module.toLowerCase().split(/[\\/.:]+/).filter(Boolean);
    const last = parts[parts.length - 1];
    const lastButOne = parts[parts.length - 2];
    if (names.includes(last) || (lastButOne && names.includes(lastButOne))) return GONE_BY_MODULE;
  }
  return 0;
}

// [{ id, confidence, rule }]: the nodes that still name the gone piece `item`, and that
// the asker may read. The list of the files that hold the name is never cut before the
// read check: the files are walked one by one, the pieces of each go through the gate, and
// a file counts against REF_FILES_MAX only when the asker may read a piece of it that names
// the gone one. The work stays bounded (WALK_SCAN files); tell.stopped is set when files
// were left that were not looked at.
function stillNaming(view, gate, item, tell) {
  const out = new Map();
  const channel = item.kind === 'route' ? { ref: 'http-call', score: CHANNEL_SCORES['http-route-match'], rule: 'names-gone-route' } : item.kind === 'table' ? { ref: 'sql', score: CHANNEL_SCORES['sql-table-match'], rule: 'names-gone-table' } : null;
  const lower = item.name.toLowerCase();
  const names = (r) => (channel ? r.kind === channel.ref && typeof r.name === 'string' && r.name.toLowerCase() === lower : NAMING.has(r.kind) && r.name === item.name);
  const paths = view.refPaths(item.name);
  let counted = 0;
  for (let at = 0; at < paths.length; at += 1) {
    if (counted >= REF_FILES_MAX || at >= WALK_SCAN) {
      tell.stopped = true;
      break;
    }
    const path = paths[at];
    const reading = view.reading(path);
    if (!reading) continue;
    const hits = reading.refs.filter(names);
    if (!hits.length) continue;
    let confidence;
    let rule;
    if (channel) {
      confidence = channel.score;
      rule = channel.rule;
    } else if (path === item.path) {
      // Its own file: only while no piece of the file carries that name now.
      if (reading.pieces.some((p) => p.kind !== 'file' && p.name === item.name)) continue;
      confidence = 100;
      rule = 'names-gone-piece';
    } else {
      confidence = reached(view, path, reading, item.path);
      rule = confidence === 100 ? 'names-gone-piece' : 'names-gone-module';
    }
    if (!channel && item.kind === 'method') confidence = Math.min(confidence, GONE_METHOD);
    if (confidence <= 0) continue;
    const here = new Set();
    for (const r of hits) {
      const id = view.idAt(path, r.from) || view.idAt(path, '');
      if (!id || here.has(id)) continue;
      // The name stands for another piece now: nothing is broken there.
      if (!channel) {
        const other = view.out(id).some((l) => {
          if (!RESOLVED.has(l.kind)) return false;
          const to = view.node(l.to);
          return Boolean(to) && to.kind !== 'file' && to.name === item.name;
        });
        if (other) continue;
      }
      here.add(id);
    }
    if (!here.size) continue;
    // The one read check, before the file counts.
    const nodes = [];
    for (const id of here) {
      const n = view.node(id);
      if (n) nodes.push(n);
    }
    const mine = gate.nodes(nodes);
    if (!mine.length) continue;
    counted += 1;
    for (const n of mine) {
      const have = out.get(n.id);
      if (!have || have.confidence < confidence) out.set(n.id, { id: n.id, confidence, rule });
    }
  }
  return [...out.values()].sort((a, b) => b.confidence - a.confidence || (a.id < b.id ? -1 : 1));
}

// ── the alerts of a change, for one asker ────────────────────────────────────

const WHAT_ORDER = ['removed', 'renamed', 'contract', 'internal'];

// One touched piece of a change for one asker: { node } (the node at the head, or null for
// a piece that is gone) when the asker may see the item, else null. EVERY place the item
// names is a point of the read check: the node at the head, the path the piece stood at
// BEFORE (a piece that moved out of a file the asker may not read brings neither its old
// place nor its old signature along), and the place it went to. An item with a place the
// asker may not read is not there for them.
export function seenItem(view, gate, item) {
  let node = null;
  if (item.id) {
    node = view.node(item.id);
    if (!node || !gate.nodes([node]).length) return null;
    if (node.path !== item.path && !gate.path(item.path)) return null;
  } else {
    if (!gate.path(item.path)) return null;
    if (item.to && item.to.path !== item.path && !gate.path(item.to.path)) return null;
  }
  return { node };
}

// touched: what the asker may read of effects.touched, each with `node` (the node at the
// head, or null for a piece that is gone) and `must` (its dependents must act).
// alerts: [{ node, of (index into touched), kind, rule, how, hops, confidence, must, hub }]
// A body-only edit ('internal') is in touched and raises no alert.
export function alertsOf(view, gate, effects, opts = {}) {
  const limit = Number.isSafeInteger(opts.limit) && opts.limit >= 1 ? Math.min(opts.limit, 500) : ALERTS_MAX;
  const touched = [];
  for (const item of effects.touched) {
    const seen = seenItem(view, gate, item);
    if (!seen) continue;
    touched.push({ ...item, node: seen.node, must: item.what !== 'internal' });
  }
  touched.sort((a, b) => WHAT_ORDER.indexOf(a.what) - WHAT_ORDER.indexOf(b.what) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || (a.qual < b.qual ? -1 : a.qual > b.qual ? 1 : 0));
  const alerts = [];
  let leftOut = 0;
  const tell = { stopped: false };
  const seen = new Set();
  // opts.keep: the folders the asker narrowed the alerts to (as in affectedBy).
  const keep = typeof opts.keep === 'function' ? opts.keep : null;
  const push = (row) => {
    const key = `${row.of}\n${row.node.id}`;
    if (seen.has(key) || (keep && !keep(row.node.path))) return;
    seen.add(key);
    if (alerts.length >= limit) leftOut += 1;
    else alerts.push(row);
  };
  touched.forEach((item, of) => {
    if (item.what === 'internal') return;
    if (item.what === 'contract') {
      const got = affectedBy(view, gate, item.id, { depth: 2, limit, must: true, keep });
      leftOut += got.leftOut;
      for (const r of got.rows) push({ node: r.node, of, kind: r.kind, rule: r.rule, how: r.how, hops: r.hops, confidence: r.confidence, must: r.must, hub: r.hub });
      return;
    }
    // Gone from its place: whoever still names it.
    const found = stillNaming(view, gate, item, tell);
    const nodes = [];
    for (const f of found) {
      const n = view.node(f.id);
      if (n) nodes.push(n);
    }
    const mine = new Map(gate.nodes(nodes).map((n) => [n.id, n]));
    const kept = found.filter((f) => mine.has(f.id));
    const many = kept.length > HUB_CALLERS;
    for (const f of kept) {
      const confidence = many ? Math.floor((f.confidence * HUB_CALLERS) / kept.length) : f.confidence;
      push({ node: mine.get(f.id), of, kind: 'names', rule: f.rule, how: 'inferred', hops: 1, confidence, must: true, hub: many });
    }
  });
  alerts.sort((a, b) => Number(b.must) - Number(a.must) || b.confidence - a.confidence || a.of - b.of || (a.node.id < b.node.id ? -1 : 1));
  // stopped: more files hold the name of a gone piece than one ask looks at.
  return { touched, alerts, leftOut, stopped: tell.stopped };
}

// ── the notice ───────────────────────────────────────────────────────────────

const remembered = new WeakMap(); // store -> { head, rows, users }

// The must-act alerts of the last changes of the line, unfiltered, worked out once per
// head: [{ change, author (person), time, what, id (the touched node or null), path,
// dependents: [{ id, path }] }]
function recentAlerts(store, now) {
  const ref = readRef(store, NOTICE_LINE);
  if (!ref || !ref.target) return null;
  let memo = remembered.get(store);
  if (memo && memo.head === ref.target) return memo;
  const view = graphOf(store, NOTICE_LINE);
  const register = registerOf(store);
  const rows = [];
  let cur = view.head;
  for (let n = 0; cur && n < NOTICE_CHANGES; n += 1) {
    const c = store.change(cur);
    if (!c || now >= c.time + TO_KNOW_DAYS * DAY_MS) break;
    const effects = changeEffects(store, view, c.id);
    const got = alertsOf(view, openGate, effects, { limit: ALERTS_MAX });
    got.touched.forEach((item, of) => {
      if (!item.must) return;
      const dependents = got.alerts.filter((a) => a.of === of && a.must).map((a) => ({ id: a.node.id, path: a.node.path }));
      if (dependents.length) rows.push({ change: c.id, author: register.personOf(c.author), time: c.time, what: item.what === 'contract' ? 'used-piece-changed' : 'used-piece-removed', id: item.what === 'contract' ? item.id : null, path: item.node ? item.node.path : item.path, dependents });
    });
    cur = c.parents[0] || null;
  }
  memo = { head: ref.target, view, rows, users: new Map() };
  remembered.set(store, memo);
  return memo;
}

// The persons who wrote a version of a node (the last VERSIONS_LOOKED versions).
function usersOf(store, memo, id) {
  let users = memo.users.get(id);
  if (users) return users;
  users = new Set();
  const register = registerOf(store);
  for (const v of memo.view.versions(id).slice(-VERSIONS_LOOKED)) {
    const c = store.change(v.change);
    const person = c ? register.personOf(c.author) : null;
    if (person) users.add(person);
  }
  if (memo.users.size > 5000) memo.users.clear();
  memo.users.set(id, users);
  return users;
}

registerNoticeSource('graph-changes', (store, person, now) => {
  let memo;
  try {
    memo = recentAlerts(store, now);
  } catch {
    // No graph can be read here (a store that is open for reading only, a line that is
    // not there): no notice, and the board is shown without it.
    return [];
  }
  if (!memo) return [];
  const out = [];
  for (const row of memo.rows) {
    if (row.author === person) continue;
    const mine = row.dependents.find((d) => usersOf(store, memo, d.id).has(person) && couldRead(store, person, { kind: 'node', id: d.id, folder: d.path }, now));
    if (!mine) continue;
    // The piece itself: a builder who may not read it is told nothing.
    const point = { kind: 'node', id: row.id || mine.id, folder: row.path };
    if (!couldRead(store, person, point, now)) continue;
    out.push({ kind: 'to-know', what: row.what, name: `${row.id || mine.id}@${row.change}`, date: row.time, ask: row.author ? [row.author] : [] });
  }
  return out;
});
