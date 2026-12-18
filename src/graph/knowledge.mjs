// THE ASKS OF THE KNOWLEDGE GRAPH. They are defined in the graph
// layer (the door cannot import the graph) and loaded through graph/areas.mjs.
//
//   graph.search   { line?, q?, tags?, under?, notUnder?, limit?, loose? }
//                  loose: true lets any of the words match, a rare word weighing more
//                                                            find pieces by name, by a word
//                                                            inside the name, by place, tags
//                  under, notUnder: a folder or a list of folders (graph/ask.mjs foldersOf)
//   graph.explain  { line?, piece }                          what a piece is and hangs on
//   graph.trace    { line?, piece, direction?, kinds?, depth?, limit? }
//                                                            from a piece outward or inward
//   graph.history  { line?, piece }                          the versions of a piece
//   graph.context  { line?, pieces: [piece], budget? }       a ranked context in a token budget
//   graph.feature  { line?, piece }                          the chain across layers
//   graph.affected { line?, piece, depth?, limit?, under?, notUnder? }
//                                                            what is affected if a piece changes
//                  { line?, change, limit?, under?, notUnder? }
//                                                            what one change affects (alerts)
//
//   Every ask also takes lens?: a persona word (see lensIn below).
//
//   piece: a node id (n_…), a place (PATH::NAME, or PATH for a file), or a name that
//   exactly one piece the asker may read carries.
//
// EVERY ASK FOLLOWS THE ONE PATTERN: whatever the graph hands out is passed through the
// one read check (ctx.filter: checked and written into the access log) BEFORE it is
// ranked, counted, walked on from or handed back. The gate below is that check, with a
// memory for the length of one ask, so that a node is judged and logged once. A piece the
// asker may not read is not there for them: it gets the same answer as a piece that does
// not exist, it is never in a count, and a walk never passes through it.
//
// The key of an AI actor may ask: it reads for its builder, through the same check, and the
// row of the access log names both.

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { defineAsk } from '../door/asks.mjs';
import { changeOpenTo } from '../door/lines.mjs';
import { addRule } from '../door/reading.mjs';
import { isWord } from '../truth/ledger.mjs';
import { lensOf, lensShows, personaOf } from '../truth/personas.mjs';
import { checkRefName } from '../truth/refs.mjs';
import { rightsSet } from '../truth/rights.mjs';
import { affectedBy, alertsOf, changeEffects } from './alerts.mjs';
import { explainNode, featureOf, findPiece, folderKeep, foldersOf, historyOf, placeOf, searchNodes, shown, traceFrom } from './ask.mjs';
import { contextFor } from './context.mjs';
import { graphFor, pointOf } from './graph.mjs';
import './tags.mjs';

// A node in a store where no right was ever set. The default rights hold there: every
// live registered key reads the store, its files and their contents (the fallback rule of
// door/rights.mjs). That fallback does not name the kind 'node', so without this rule
// nobody could read a node of such a store, while everybody reads the file it stands in.
// The rule opens exactly what the fallback opens for the file, and nothing once the first
// right is set (then the rule "right" judges the node by its path). The cleaner place is
// one word in STAGE1_KINDS of door/rights.mjs.
addRule('node-open', (ctx, point) => (point.kind === 'node' && typeof point.folder === 'string' && !rightsSet(ctx.store) ? { via: 'registered' } : null), 85);

// The one read check of one ask, as a gate (graph/alerts.mjs says what a gate is).
function gateOf(ctx, lens) {
  const yes = new Set();
  const no = new Set();
  const paths = new Map();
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
        // The lens after the read check: a node the lens does not show is not there either.
        for (const n of fresh) (ok.has(n.id) && (!lens || lensShows(lens, n)) ? yes : no).add(n.id);
      }
      const seen = new Set();
      return list.filter((n) => {
        if (!yes.has(n.id) || seen.has(n.id)) return false;
        seen.add(n.id);
        return true;
      });
    },
    path(path) {
      if (!paths.has(path)) paths.set(path, ctx.filter([{ kind: 'file', id: path, pathOnly: true }]).length > 0);
      return paths.get(path);
    },
  });
}

const lineOf = (args) => checkRefName(args.line === undefined || args.line === null ? 'main' : args.line);
const numberOf = (value) => (Number.isSafeInteger(value) && value >= 1 ? value : undefined);
const words = (value, max) => (Array.isArray(value) ? value.filter((w) => typeof w === 'string' && w && w.length <= 200).slice(0, max) : []);
const brief = (node) => ({ id: node.id, place: placeOf(node), kind: node.kind, name: node.name, line: node.line });

// The optional argument `lens` of every ask: a persona (a function word, truth/personas.mjs).
// It filters the nodes AFTER the one read check and before anything is ranked, counted or
// walked on from; it widens nothing. Without it nothing changes.
function lensIn(ctx, args) {
  if (args.lens === undefined || args.lens === null) return null;
  if (!isWord(args.lens)) fail('USAGE', 'a lens is named by the word of its persona, such as architect');
  if (!personaOf(ctx.store, args.lens)) fail('UNKNOWN', `there is no persona "${args.lens}"; see: orchard persona list`);
  return lensOf(ctx.store, args.lens);
}

function open(ctx, args) {
  const lens = lensIn(ctx, args);
  // The line is judged before its graph is opened (graph/graph.mjs lineFor).
  const view = graphFor(ctx, lineOf(args));
  return { view, gate: gateOf(ctx, lens) };
}

defineAsk('graph.search', {
  run(ctx, args) {
    if (args.loose !== undefined && args.loose !== null && typeof args.loose !== 'boolean') fail('USAGE', 'loose is true or false: true lets any of the words match');
    const { view, gate } = open(ctx, args);
    const loose = args.loose === true;
    const got = searchNodes(view, gate, { q: typeof args.q === 'string' ? args.q : '', tags: words(args.tags, 12), under: args.under, notUnder: args.notUnder, limit: numberOf(args.limit), byWords: true, byText: true, readWords: true, ...(loose ? { loose: true } : {}) });
    // loose: every row also says which of the asked words it holds (holds), and the answer
    // says for each asked word how many of its rows hold it (asked: [{ word, rows }]).
    if (loose) return { line: view.line, loose: true, rows: got.rows.map((r) => ({ ...shown(r.node), tags: r.tags, rank: r.rank, why: r.byText ? 'text' : r.byWord ? 'word of the name' : 'name', holds: r.holds, at: r.at, text: r.text, within: r.within })), asked: got.asked, leftOut: got.leftOut, leftOutText: got.leftOutText, stopped: got.stopped, words: got.words };
    // why: 'name' | 'word of the name' | 'text' (found by its text only) | 'link' (one link
    // away from a row that was found, when little was found: graph/ask.mjs spreadAround).
    // at, text, within: where the asked words stand in the text of the file (null and ''
    // for a row whose text does not hold them; a file found by its name can carry them too).
    // words: the state of the index of words of the line ('none': the text was not searched).
    return { line: view.line, rows: got.rows.map((r) => ({ ...shown(r.node), tags: r.tags, rank: r.rank, why: r.byLink ? 'link' : r.byText ? 'text' : r.byWord ? 'word of the name' : 'name', at: r.at, text: r.text, within: r.within })), leftOut: got.leftOut, leftOutText: got.leftOutText, stopped: got.stopped, words: got.words };
  },
});

defineAsk('graph.explain', {
  run(ctx, args) {
    const { view, gate } = open(ctx, args);
    return { line: view.line, ...explainNode(view, gate, findPiece(view, gate, args.piece)) };
  },
});

defineAsk('graph.trace', {
  run(ctx, args) {
    const { view, gate } = open(ctx, args);
    const node = findPiece(view, gate, args.piece);
    if (args.direction !== undefined && args.direction !== 'in' && args.direction !== 'out') fail('USAGE', 'a trace goes "out" (what the piece uses) or "in" (what uses the piece)');
    return { line: view.line, node: brief(node), ...traceFrom(view, gate, node, { direction: args.direction || 'out', kinds: words(args.kinds, 20), depth: numberOf(args.depth), limit: numberOf(args.limit) }) };
  },
});

defineAsk('graph.history', {
  run(ctx, args) {
    const { view, gate } = open(ctx, args);
    const node = findPiece(view, gate, args.piece);
    return { line: view.line, node: brief(node), versions: historyOf(ctx.store, view, node) };
  },
});

defineAsk('graph.context', {
  run(ctx, args) {
    const { view, gate } = open(ctx, args);
    const names = words(args.pieces, 8);
    if (!names.length) fail('USAGE', 'a context is asked for one to eight pieces');
    const nodes = names.map((name) => findPiece(view, gate, name));
    // No model: the asker reads the context. Another ask hands in the model.
    // ask: the notes of the other stores of the company that name these pieces.
    // own: true (the graph tools of an AI actor, front/tools.mjs): only the notes of this
    // store, so that everything the answer holds is a file of this store.
    const made = contextFor(null, { store: ctx.store, view, gate, nodes, budget: numberOf(args.budget), ask: args.own === true ? null : ctx });
    return { line: view.line, asked: nodes.map(brief), ...made };
  },
});

defineAsk('graph.feature', {
  run(ctx, args) {
    const { view, gate } = open(ctx, args);
    return { line: view.line, ...featureOf(view, gate, findPiece(view, gate, args.piece)) };
  },
});

defineAsk('graph.affected', {
  run(ctx, args) {
    const { view, gate } = open(ctx, args);
    const limit = numberOf(args.limit);
    // under / notUnder: only the affected pieces of these folders are shown and counted. The
    // walk itself still goes through every piece the asker may read, so a piece that is
    // reached over a piece of another folder is still found.
    const keep = folderKeep(foldersOf(args.under, 'under'), foldersOf(args.notUnder, 'not-under'));
    if (args.change !== undefined && args.change !== null) {
      if (typeof args.change !== 'string' || !isId(args.change, 'change')) fail('USAGE', 'a change is named by its id (c_…)');
      // A change that stands only on the private line of another person is a change that is
      // not there (door/lines.mjs, changeOpenTo), in the words of truth/refs.mjs.
      if (ctx.store.change(args.change) && !changeOpenTo(ctx.store, ctx.may, args.change)) fail('UNKNOWN', `there is no change ${args.change}`);
      const got = alertsOf(view, gate, changeEffects(ctx.store, view, args.change), { limit, keep });
      return {
        line: view.line,
        change: args.change,
        touched: got.touched.map((t) => ({ what: t.what, must: t.must, place: t.qual ? `${t.path}::${t.qual}` : t.path, name: t.name, kind: t.kind, before: t.before, after: t.after, to: t.to ? `${t.to.path}::${t.to.qual}` : null, node: t.node ? t.node.id : null })),
        alerts: got.alerts.map((a) => ({ node: brief(a.node), of: a.of, kind: a.kind, rule: a.rule, how: a.how, hops: a.hops, confidence: a.confidence, must: a.must, hub: a.hub })),
        leftOut: got.leftOut,
        stopped: got.stopped,
      };
    }
    const node = findPiece(view, gate, args.piece);
    const got = affectedBy(view, gate, node.id, { depth: numberOf(args.depth), limit, must: false, keep });
    return {
      line: view.line,
      node: brief(node),
      rows: got.rows.map((r) => ({ node: brief(r.node), of: r.of, kind: r.kind, rule: r.rule, how: r.how, hops: r.hops, confidence: r.confidence, hub: r.hub })),
      leftOut: got.leftOut,
    };
  },
});
