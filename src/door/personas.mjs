// The door's side of the personas and the lens per role. truth/personas.mjs says what a persona is.
//
// Act (log "register"; on the short list of the admin log, with an alert to the owner, the
// auditor and the admins):
//   persona-set { fn, shows, layers, stores, plugins, why }   by the owner. It sets the lens
//       of a function word and which Plugins of the register belong to it. A Plugin must be
//       in the register and usable (reviewed, not blocked, its hash unchanged). A persona
//       that is shown no code is refused a Plugin with a writer tool (a tool marked
//       "changes" of a code Connector). The owner alone sets it, at once,
//       because a Plugin added to a persona gives tools to the AI actors of every builder
//       of that function (a change that adds tools is never an admin's alone).
//
// Asks:
//   persona.list   the personas with their lens and their Plugins
//   persona.show   { fn }: one persona, its Plugins with every tool and its mark, and the
//                  builders who have that function
//   lens.show      { fn, line, under, limit }: the lens of the asker's own function (or of a
//                  named one), and with a line: the nodes of that line as the lens shows
//                  them. The lens is applied first, then THE ONE READ CHECK: a node the
//                  asker may not read is not shown and not counted, whatever the lens says.
//
// A CHANGE OF FUNCTION. The act tree-propose (door/people.mjs) asks the rule
// this file hands in (setFunctionRule): a change of function alone that gives the builder's
// AI actors no new Plugin applies at once; one that gives a new Plugin waits for its
// approval, and the answer names the Plugins it would give. "At once" is carried out by the
// fold of the log "people" (truth/people.mjs), from the records alone; while that fold does
// not know the rule (truth/personas.mjs, functionFoldReady), the door lets every change of
// function wait, as before, and never says "applied" for a change that waits.

import { fail } from '../base/errors.mjs';
import { idOut, wordIn } from '../truth/ledger.mjs';
import { builderOf } from '../truth/people.mjs';
import { LENS_LAYERS, MAX_PLUGINS, NODE_KINDS, buildersWith, functionChange, functionFoldReady, lensOf, lensShows, neverHolds, personaOf, personas, pluginsOf, writerFault, writerTools } from '../truth/personas.mjs';
import { entryOf, usable } from '../truth/register.mjs';
import { STORE_KINDS } from '../truth/stores.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { graphIfLoaded } from './nodes.mjs';
import { setFunctionRule } from './people.mjs';

const MIN_REASON = 3;
const TOLD = Object.freeze(['owner', 'auditor', 'admins']);
const MAX_FILES = 2000;
const MAX_SHOWN = 500;

const none = (v) => v === null || v === undefined;
const named = (e) => `${e.name}@${e.version}`;
const pointOf = (fn) => ({ kind: 'register', id: `persona:${fn}` });

function fnIn(v) {
  const fn = wordIn(v, 'the function');
  if (fn.length > 40) fail('USAGE', 'a function word is at most 40 characters');
  return fn;
}

// A list of words of a fixed set, or null when the field was left out.
function listIn(v, allowed, what, mayBeEmpty) {
  if (none(v)) return null;
  if (!Array.isArray(v) || v.length > allowed.length) fail('USAGE', `${what} is a list of: ${allowed.join(', ')}`);
  for (const w of v) if (!allowed.includes(w)) fail('USAGE', `"${String(w).slice(0, 40)}" is not ${what}; it is one of: ${allowed.join(', ')}`);
  const out = [...new Set(v)];
  if (!out.length && !mayBeEmpty) fail('USAGE', `${what} is needed: one of ${allowed.join(', ')}`);
  return out;
}

// ── persona-set ──────────────────────────────────────────────────────────────

defineAct('persona-set', {
  log: 'register',
  fields: ['fn', 'shows', 'layers', 'stores', 'plugins', 'why'],
  by: 'person',
  admin: 'persona-set',
  run(ctx) {
    const p = ctx.payload;
    if (ctx.who.id !== ctx.register.owner) fail('NOT_ALLOWED', 'the lens and the Plugins of a function are set by the owner: a Plugin of a persona gives tools to the AI actors of every builder of that function');
    const fn = fnIn(p.fn);
    const shows = listIn(p.shows, NODE_KINDS, 'a kind of node', false);
    const layers = listIn(p.layers, LENS_LAYERS, 'a layer', true);
    const stores = listIn(p.stores, STORE_KINDS, 'a kind of store', true);
    let plugins = null;
    if (!none(p.plugins)) {
      if (!Array.isArray(p.plugins) || p.plugins.length > MAX_PLUGINS) fail('USAGE', `the Plugins of a persona are a list of at most ${MAX_PLUGINS} entries of the register`);
      plugins = [];
      for (const raw of p.plugins) {
        const id = idOut(raw, 'record', 'the id of a Plugin');
        const e = entryOf(ctx.store, id);
        if (!e) fail('UNKNOWN', `there is no entry ${id} in the register`);
        if (e.kind !== 'plugin') fail('USAGE', `the ${e.kind} "${e.name}" is no Plugin: a persona names Plugins, and a Plugin bundles its Skills and Connectors`);
        const u = usable(ctx.store, null, id, ctx.now);
        if (!u.ok) fail('NOT_ALLOWED', `${u.says}; only what is in the register belongs to a persona`);
        if (!plugins.includes(id)) plugins.push(id);
      }
    }
    if (!shows && !layers && !stores && !plugins) fail('USAGE', 'say what is set: what the function is shown, the stores it should hold, or its Plugins');
    if (none(p.why)) fail('NEEDS_REASON', 'the reason is needed');
    const why = ctx.contentId(p.why, 'the reason');
    if ([...(ctx.textOf(why) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `the reason is needed, in at least ${MIN_REASON} characters`);
    const lensBefore = lensOf(ctx.store, fn);
    const had = pluginsOf(ctx.store, fn);
    const lens = { shows: shows || lensBefore.shows, layers: layers ? (layers.length ? layers : null) : lensBefore.layers, stores: stores || lensBefore.stores };
    const now = plugins || had.entries;
    const fault = writerFault(ctx.store, lens, now);
    if (fault) fail('NOT_ALLOWED', fault);
    const added = plugins ? plugins.filter((id) => !had.entries.includes(id)) : [];
    const removed = plugins ? had.entries.filter((id) => !plugins.includes(id)) : [];
    const builders = buildersWith(ctx.store, fn);
    return {
      result: {
        fn,
        lens: { ...lens, never: neverHolds(lens) },
        limits: Boolean(plugins) || had.set,
        plugins: now.map((id) => named(entryOf(ctx.store, id))),
        added: added.map((id) => named(entryOf(ctx.store, id))),
        removed: removed.map((id) => named(entryOf(ctx.store, id) || { name: id, version: '' })),
        first: Boolean(plugins) && !had.set,
        builders: builders.length,
        why,
      },
      about: { fn, added: added.length, removed: removed.length, builders: builders.length, persona: ctx.id },
      alerts: [{ kind: 'persona-set', to: [...TOLD] }],
    };
  },
});

// ── A change of function: at once, or it waits ─────────────────

// change: what tree-propose is about to answer: { person, manager, teams, fn }.
// Returns null (not a change of function alone), or
//   { atOnce, gives: ['name@version'], unlimited, held }
//   held: the change would apply at once, but the fold of the log "people" does not carry
//   that out yet, so it waits like every other.
setFunctionRule((ctx, change) => {
  if (!change || !change.fn || change.manager || (Array.isArray(change.teams) && change.teams.length)) return null;
  const b = builderOf(ctx.store, change.person);
  const j = functionChange(ctx.store, b ? b.fn : null, change.fn, ctx.now);
  const ready = functionFoldReady();
  const gives = j.gives.map((id) => {
    const e = entryOf(ctx.store, id);
    return e ? named(e) : id;
  });
  return { atOnce: j.atOnce && ready, gives, unlimited: j.unlimited, held: j.atOnce && !ready };
});

// ── Asks ─────────────────────────────────────────────────────────────────────

const personaRow = (store, p) => ({
  fn: p.fn,
  builtIn: p.builtIn,
  lens: p.lens,
  limits: p.plugins.set,
  plugins: p.plugins.entries.map((e) => ({ id: e.id, name: e.name, version: e.version, state: e.state, tools: e.tools })),
  since: p.since,
  by: p.by,
  changes: p.changes,
  builders: buildersWith(store, p.fn).length,
});

defineAsk('persona.list', {
  by: 'person',
  run(ctx) {
    const all = personas(ctx.store);
    const kept = new Set(ctx.filter(all.map((p) => pointOf(p.fn))).map((pt) => pt.id));
    return { personas: all.filter((p) => kept.has(pointOf(p.fn).id)).map((p) => personaRow(ctx.store, p)) };
  },
});

defineAsk('persona.show', {
  by: 'person',
  run(ctx, args) {
    const fn = fnIn(args.fn);
    ctx.read(pointOf(fn));
    const p = personaOf(ctx.store, fn);
    if (!p) fail('UNKNOWN', `there is no persona "${fn}": no lens and no Plugins were set for that function (orchard persona list)`);
    const who = buildersWith(ctx.store, fn);
    const kept = new Set(ctx.filter(who.map((person) => ({ kind: 'builder', id: person }))).map((pt) => pt.id));
    const ids = p.plugins.entries.map((e) => e.id);
    return {
      ...personaRow(ctx.store, p),
      people: who.filter((person) => kept.has(person)),
      writerTools: writerTools(ctx.store, ids),
      changing: p.plugins.entries.flatMap((e) => e.tools.filter((t) => t.mark === 'changes').map((t) => ({ plugin: e.name, connector: t.connector, tool: t.tool, code: t.code }))),
    };
  },
});

defineAsk('lens.show', {
  by: 'person',
  run(ctx, args) {
    const own = ctx.builder ? ctx.builder.fn : null;
    const fn = none(args.fn) ? own : fnIn(args.fn);
    const l = lensOf(ctx.store, fn);
    const out = {
      person: ctx.person,
      fn,
      own: fn === own,
      known: l.set || l.builtIn,
      lens: { shows: l.shows, layers: l.layers, stores: l.stores, never: l.never },
      plugins: pluginsOf(ctx.store, fn).set ? pluginsOf(ctx.store, fn).entries.map((id) => entryOf(ctx.store, id)).filter(Boolean).map(named) : null,
      line: null,
      nodes: [],
      more: false,
    };
    if (none(args.line)) return out;
    if (typeof args.line !== 'string' || !args.line || args.line.length > 200) fail('USAGE', 'the line is named by its name');
    const under = none(args.under) ? '' : String(args.under).slice(0, 512);
    const limit = Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, MAX_SHOWN) : 100;
    const graph = graphIfLoaded();
    if (!graph) fail('UNKNOWN', 'the knowledge graph is not loaded in this program, so no node can be shown');
    // The line is judged before its graph is opened (door/lines.mjs: a private line of
    // another person is a line that is not there; a change id is no line).
    if (/^c_[0-9a-f]{64}$/.test(args.line) || !ctx.may({ kind: 'line', id: args.line })) fail('UNKNOWN', `there is no line named "${args.line}"`);
    const view = graph.graphOf(ctx.store, args.line);
    const files = view.files(under);
    const seen = [];
    // File by file: the lens first, then the one read check on what the lens shows.
    for (const path of files.slice(0, MAX_FILES)) {
      const shown = view.inFile(path).filter((n) => lensShows(l, n));
      if (!shown.length) continue;
      const allowed = new Set(ctx.filter(shown.map((n) => graph.pointOf(n))).map((pt) => pt.id));
      for (const n of shown) if (allowed.has(n.id)) seen.push({ id: n.id, kind: n.kind, name: n.name, path: n.path, line: n.line, layer: ((n.tags || []).find((t) => t.startsWith('layer:')) || 'layer:other').slice(6) });
      if (seen.length > limit) break;
    }
    out.line = args.line;
    out.more = seen.length > limit || files.length > MAX_FILES;
    out.nodes = seen.slice(0, limit);
    return out;
  },
});
