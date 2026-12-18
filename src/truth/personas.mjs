// PERSONAS: the lens and the Plugins of a function.
// This file only reads and judges: the door writes the records (door/personas.mjs).
//
// Three words mean one thing: the FUNCTION of a builder (truth/people.mjs,
// builder.fn), the ROLE and the PERSONA are all the kind of work a
// builder does. So a persona has no register of its own: IT IS A FUNCTION WORD, and what
// this file keeps for it is
//
//   its LENS      which kinds of node the builder is shown (shows), in which layers of a
//                 project (layers; null: every layer), and which kinds of store their machine
//                 should hold (stores). A lens widens no reading: the access rules of each
//                 store decide what a builder may read (the one read check); the lens only
//                 says how what they may read is shown. lensShows(lens, node) is the one
//                 function that applies it.
//   its PLUGINS   the exact entries of the register (kind plugin, truth/register.mjs) that
//                 the AI actors of a builder of that function may use. They follow the
//                 builder's function: usableFor
//                 below asks `usable` (the register, the deny list, the pick of the Director)
//                 and THEN the persona, with the function the builder has at that moment. So
//                 after a change of function an actor uses the new function's Plugins from
//                 its next call, and a Plugin the new function does not include stops at
//                 that call. A persona only narrows: what the Director did not
//                 pick is not usable, whatever the persona says.
//
// THE FIVE PERSONAS THE PROGRAM KNOWS (BUILT_IN): developer, architect, marketing, design,
// sales. Each has a lens without any record:
//   developer   every kind of node; should hold the code store
//   architect   architecture files and design documents and NO code nodes: the kinds file
//               and heading, in the layers docs and config; should hold the code store
//   marketing   files and headings (the cards and its notes); should hold the product
//               store and never the code store
//   sales       as marketing
//   design      files and headings (the design assets); should hold the asset store and
//               never the code store
// Any other function word has no lens until one is set: everything the builder may read is
// shown, and the Director's pick alone decides the Plugins.
//
// A persona whose Plugins were never set limits nothing by itself ("not set"); once they
// were set, only those Plugins (and their members) are usable, also when the list is empty.
//
// THE RECORD (log "register": the Plugins of a persona are picks of the register, and the
// ledger has no log of its own for personas; the fold of truth/register.mjs does not know
// the kind and passes it by):
//   persona-set { fn, shows, layers, stores, plugins, why }
//       fn       the function word
//       shows    [kinds of node] or null (as it was)
//       layers   [layer words] or null (as it was); an empty list: every layer
//       stores   [kinds of store] or null (as it was)
//       plugins  [entry ids (33 bytes)] or null (as it was); a list sets them exactly
//       why      the 33-byte id of the typed reason
//
// NO WRITER TOOL ("designers get design and video actors, not the writer").
// A persona whose lens shows no code node holds no Plugin that bundles a tool marked
// "changes" of a CODE CONNECTOR. A Connector is a code Connector unless its CONNECTOR.md
// names the kinds of store it works on with the key "stores" and "code" is not among them
// (a Connector that does not say counts as one that reaches the code: the safe side).
// writerFault judges it; the door refuses such a persona-set.
//
// A CHANGE OF FUNCTION. functionChange(store, from, to, t) says which Plugins
// the builder's actors would gain. With none, the change applies at once; else it waits for
// its approval. It judges the personas AS THEY STOOD BEFORE THE MOMENT t (records with a
// time strictly below t), so that the door, at the moment of the proposal, and the fold of
// the log "people", any time later, give the same answer from the records alone.
// givesNoNewPlugin is that answer as yes or no, for the fold of truth/people.mjs.

import { actorOf } from './actors.mjs';
import { isWord, ledgerMemory, safeId } from './ledger.mjs';
import * as people from './people.mjs';
import { ENTRY_KINDS, entryOf, manifestOf, readTop, usable } from './register.mjs';
import { registerOf } from './registry.mjs';
import { STORE_KINDS } from './stores.mjs';

export const PERSONAS_FORMAT = 1;
export const PERSONAS_LOG = 'register';
export const BUILT_IN = Object.freeze(['developer', 'architect', 'marketing', 'design', 'sales']);
export const MAX_PLUGINS = 100;

// The kinds of node (the kinds of a piece, graph/reader/index.mjs PIECE_KINDS) and the
// layers (graph/tags.mjs LAYERS). The truth layer cannot import the graph: the two lists
// are said again here, and a word that is not on them is refused by the door.
export const CODE_KINDS = Object.freeze(['function', 'class', 'method', 'variable', 'type', 'key', 'selector', 'element', 'route', 'table']);
export const NODE_KINDS = Object.freeze([...CODE_KINDS, 'heading', 'file']);
export const LENS_LAYERS = Object.freeze(['screen', 'style', 'client', 'api', 'server', 'data', 'config', 'docs', 'test', 'other']);

const lens = (shows, layers, stores) => Object.freeze({ shows: Object.freeze([...shows]), layers: layers ? Object.freeze([...layers]) : null, stores: Object.freeze([...stores]) });
const DEFAULTS = Object.freeze({
  developer: lens(NODE_KINDS, null, ['code']),
  architect: lens(['file', 'heading'], ['docs', 'config'], ['code']),
  marketing: lens(['file', 'heading'], null, ['product']),
  sales: lens(['file', 'heading'], null, ['product']),
  design: lens(['file', 'heading'], null, ['assets']),
});
const NO_LENS = lens(NODE_KINDS, null, []);

export const showsCode = (l) => l.shows.some((k) => CODE_KINDS.includes(k));
// The kinds of store a machine of this lens should not hold: the code store, for a lens
// that shows no code node.
export const neverHolds = (l) => (showsCode(l) ? [] : ['code']);

// Is this node shown through this lens? node: { kind, tags } (a node of the view of the
// graph: its tags hold "layer:<word>").
export function lensShows(l, node) {
  if (!l || !node || !l.shows.includes(node.kind)) return false;
  if (!l.layers) return true;
  const tags = Array.isArray(node.tags) ? node.tags : [];
  return l.layers.some((layer) => tags.includes(`layer:${layer}`));
}

// ── The fold ─────────────────────────────────────────────────────────────────

// byFn: function word -> [state after each record, oldest first]
const fresh = () => ({ byFn: new Map() });

const wordsOf = (list, allowed) => (Array.isArray(list) ? [...new Set(list.filter((w) => typeof w === 'string' && allowed.includes(w)))] : null);

function apply(s, e) {
  if (e.kind !== 'persona-set') return;
  const p = e.payload;
  if (!isWord(p.fn)) return;
  const history = s.byFn.get(p.fn) || [];
  const base = Object.hasOwn(DEFAULTS, p.fn) ? DEFAULTS[p.fn] : NO_LENS;
  const before = history.length ? history[history.length - 1] : { shows: [...base.shows], layers: base.layers ? [...base.layers] : null, stores: [...base.stores], plugins: null };
  const shows = wordsOf(p.shows, NODE_KINDS);
  const layers = wordsOf(p.layers, LENS_LAYERS);
  const stores = wordsOf(p.stores, STORE_KINDS);
  let plugins = before.plugins;
  if (Array.isArray(p.plugins)) plugins = [...new Set(p.plugins.map((b) => safeId(b, 'record')).filter(Boolean))].slice(0, MAX_PLUGINS);
  history.push({
    id: e.id,
    at: e.time,
    by: e.who,
    why: safeId(p.why, 'content'),
    shows: shows && shows.length ? shows : before.shows,
    layers: layers ? (layers.length ? layers : null) : before.layers,
    stores: stores || before.stores,
    plugins,
  });
  s.byFn.set(p.fn, history);
}

const stateOf = ledgerMemory(PERSONAS_LOG, fresh, apply);

// The state of a function word as it stood strictly before t (t undefined: now), or null
// when nothing was set by then.
function stateAt(store, fn, t) {
  const history = typeof fn === 'string' ? stateOf(store).byFn.get(fn) : null;
  if (!history) return null;
  if (t === undefined) return history[history.length - 1];
  let hit = null;
  for (const h of history) {
    if (h.at >= t) break;
    hit = h;
  }
  return hit;
}

// ── The lens ─────────────────────────────────────────────────────────────────

// The lens of a function word: { shows, layers, stores, never, set: true when a record set
// it, builtIn }. A function with no lens (null, or a word nothing was set for): everything.
export function lensOf(store, fn) {
  const h = stateAt(store, fn, undefined);
  const builtIn = typeof fn === 'string' && Object.hasOwn(DEFAULTS, fn);
  const base = h || (builtIn ? DEFAULTS[fn] : NO_LENS);
  const out = { shows: [...base.shows], layers: base.layers ? [...base.layers] : null, stores: [...base.stores], set: Boolean(h), builtIn };
  return { ...out, never: neverHolds(out) };
}

// The lens of a builder: by their function.
export function lensFor(store, person) {
  const b = people.builderOf(store, person);
  const fn = b ? b.fn : null;
  return { fn, ...lensOf(store, fn) };
}

// ── The Plugins ──────────────────────────────────────────────────────────────

// { set, entries: [entry ids] }: the Plugins of a function as they stood before t (t
// undefined: now). set false: never set, so the persona limits nothing.
export function pluginsAt(store, fn, t) {
  const h = stateAt(store, fn, t);
  return h && h.plugins ? { set: true, entries: [...h.plugins] } : { set: false, entries: [] };
}

export const pluginsOf = (store, fn) => pluginsAt(store, fn, undefined);

// What a change of function would give the builder's AI actors, judged on the personas as
// they stood before t:
//   { atOnce, gives: [entry ids the new function has and the old one had not],
//     unlimited: true when the new function limits nothing and the old one did }
export function functionChange(store, from, to, t) {
  const old = pluginsAt(store, from, t);
  const next = pluginsAt(store, to, t);
  // The old function limited nothing: the actors had everything their Director picked.
  if (!old.set) return { atOnce: true, gives: [], unlimited: false };
  if (!next.set) return { atOnce: false, gives: [], unlimited: true };
  const gives = next.entries.filter((id) => !old.entries.includes(id));
  return { atOnce: gives.length === 0, gives, unlimited: false };
}

// For the fold of the log "people": does a change of function alone, from one
// function to another at the time t, give the builder's AI actors no new Plugin?
export function givesNoNewPlugin(store, from, to, t) {
  if (!Number.isSafeInteger(t)) return false;
  return functionChange(store, from ?? null, to ?? null, t).atOnce;
}
// Handed to truth/people.mjs (which this file imports, so it cannot import this file).
people.setFunctionJudge(givesNoNewPlugin);

// Does the fold of the log "people" apply such a change at once? (truth/people.mjs says so
// with the mark FUNCTION_AT_ONCE when its step "tree-propose" asks givesNoNewPlugin. While
// the mark is missing, every change of function waits, and the door says so.)
export const functionFoldReady = () => people.FUNCTION_AT_ONCE === true;

// ── No writer tool ───────────────────────────────────────────────────────────

// Is this Connector a code Connector? (See the header.) entry: an entry of the register.
export function isCodeConnector(store, entry) {
  if (!entry || entry.kind !== 'connector') return false;
  const m = manifestOf(store, entry.hash);
  const file = m ? m.files.find((f) => f.path === 'CONNECTOR.md') : null;
  if (!file) return true;
  let top = null;
  try {
    const bytes = store.content.get(file.id);
    top = bytes ? readTop(Buffer.from(bytes).toString('utf8')) : null;
  } catch {
    top = null;
  }
  const said = top ? top.get('stores') : undefined;
  const list = (Array.isArray(said) ? said : typeof said === 'string' ? said.split(',') : []).map((w) => String(w).trim().toLowerCase()).filter(Boolean);
  if (!list.length || list.some((w) => !STORE_KINDS.includes(w))) return true;
  return list.includes('code');
}

// The writer tools a list of entries holds: [{ plugin, connector, tool }] with the name and
// version of each. An entry that is a Plugin is looked through its members.
export function writerTools(store, entryIds) {
  const out = [];
  const named = (e) => `${e.name}@${e.version}`;
  for (const id of entryIds) {
    const e = entryOf(store, id);
    if (!e) continue;
    const connectors = e.kind === 'connector' ? [e] : e.members.map((m) => entryOf(store, m)).filter((m) => m && m.kind === 'connector');
    for (const c of connectors) {
      if (!isCodeConnector(store, c)) continue;
      for (const t of c.tools) if (t.mark === 'changes') out.push({ plugin: named(e), connector: named(c), tool: t.name });
    }
  }
  return out;
}

// Why these Plugins may not belong to a persona with this lens, or null.
export function writerFault(store, l, entryIds) {
  if (showsCode(l)) return null;
  const tools = writerTools(store, entryIds);
  if (!tools.length) return null;
  const t = tools[0];
  return `the Plugin ${t.plugin} holds a writer tool: "${t.tool}" of the Connector ${t.connector} is marked "changes" and reaches the code. A persona that is shown no code holds no such tool`;
}

// ── Personas as they are handed out ──────────────────────────────────────────

function pluginRow(store, id) {
  const e = entryOf(store, id);
  if (!e) return { id, kind: null, name: null, version: null, state: 'unknown', tools: [] };
  const tools = [];
  for (const m of e.members) {
    const c = entryOf(store, m);
    if (c && c.kind === 'connector') for (const t of c.tools) tools.push({ connector: c.name, tool: t.name, mark: t.mark, code: isCodeConnector(store, c) });
  }
  return { id, kind: e.kind, name: e.name, version: e.version, state: e.state, tools };
}

// One persona: { fn, builtIn, lens, plugins: { set, entries: [row] }, since, by, record }
export function personaOf(store, fn) {
  if (!isWord(fn)) return null;
  const h = stateAt(store, fn, undefined);
  const l = lensOf(store, fn);
  if (!h && !l.builtIn) return null;
  const p = pluginsOf(store, fn);
  return {
    fn,
    builtIn: l.builtIn,
    lens: { shows: l.shows, layers: l.layers, stores: l.stores, never: l.never, set: l.set },
    plugins: { set: p.set, entries: p.entries.map((id) => pluginRow(store, id)) },
    since: h ? h.at : null,
    by: h ? registerOf(store).personOf(h.by) : null,
    record: h ? h.id : null,
    changes: (stateOf(store).byFn.get(fn) || []).length,
  };
}

// Every persona: the five the program knows, then every other function word one was set for.
export function personas(store) {
  const names = [...BUILT_IN, ...[...stateOf(store).byFn.keys()].filter((fn) => !BUILT_IN.includes(fn)).sort()];
  return names.map((fn) => personaOf(store, fn));
}

// The builders (switched on) who have this function.
export const buildersWith = (store, fn) => people.builders(store).filter((b) => !b.off && b.fn === fn).map((b) => b.person).sort();

// ── usableFor: `usable`, and then the persona of the builder behind the actor ──
//
// The same arguments and the same answers as usable (truth/register.mjs). One more reason
// why not:
//   'not-in-persona'   the function of the builder behind the actor has its Plugins set, and
//                      this entry is none of them and no member of one
// With ok, the answer also names `persona`: the function word that was judged, or null when
// that function limits nothing.
export function usableFor(store, actorKey, entry, now) {
  const out = usable(store, actorKey, entry, now);
  if (!out.ok || actorKey === null || actorKey === undefined) return out;
  const a = actorOf(store, actorKey);
  const b = a && a.person ? people.builderOf(store, a.person) : null;
  const fn = b ? b.fn : null;
  const mine = pluginsOf(store, fn);
  if (!mine.set) return { ...out, persona: null };
  const id = out.entry.id;
  const holds = (pluginId) => {
    if (pluginId === id) return true;
    const e = entryOf(store, pluginId);
    return Boolean(e && e.kind === ENTRY_KINDS[2] && e.state === 'in' && e.members.includes(id));
  };
  if (mine.entries.some(holds)) return { ...out, persona: fn };
  const register = registerOf(store);
  const owner = register.personOf(register.owner);
  return {
    ok: false,
    why: 'not-in-persona',
    says: `the ${out.entry.kind} "${out.entry.name}" ${out.entry.version} is not among the Plugins of the function "${fn}" of the builder behind this AI actor`,
    entry: id,
    stopped: id,
    block: null,
    ask: owner ? [owner] : [],
  };
}
