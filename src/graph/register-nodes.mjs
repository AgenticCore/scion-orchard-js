// Skills, Connectors and Plugins in the graph, and "who uses this?".
//
// ── THE NODES AND THE LINKS ──────────────────────────────────────────────────
//
// A team keeps the files of a Skill, the definition of a Connector and a Plugin on a line
// like any other files, and the readers of the graph read them like any other
// files. So their nodes are there already:
//   a Skill       the node of the file SKILL.md in the folder of the Skill (the folder is
//                 named as the Skill); its keys at the top are pieces of the kind "key"
//   a Connector   the node of the file CONNECTOR.md in the folder of the Connector
//   a Plugin      the node of the file PLUGIN.md
// This file adds the links between them. It is a further source of links of the build
// (graph/build.mjs, addLinkSource), called for every file whose links are worked out:
//
//   plugin-member   bundles   the node of PLUGIN.md -> the node of the SKILL.md (for a name
//                             under the key "skills") or of the CONNECTOR.md (under
//                             "connectors") that stands in a folder with the member's name.
//                             how: 'extracted', score 100: the Plugin says so itself.
//
// A member is found by its NAME (the part before "@" of "name@1.0.0"). Where several
// folders carry that name, the one nearest to the Plugin is taken (the longest shared start
// of the path; then the first path). The version is not compared here: which exact version
// a Plugin bundles is the matter of the register (truth/register.mjs), where a member is an
// entry id. (The build works the links of a file out again only when that file changed or a
// thing it names by a ref appeared, went or changed its kind; a change of a version number
// inside another file is neither.)
//
// What the answer for PLUGIN.md depends on, beyond its own reading: whether a file
// SKILL.md / CONNECTOR.md stands in a folder with a member's name. The build marks a file
// for a new look when a file appears in a folder whose name the file holds as a ref. So a
// PLUGIN.md names each member in its text as [[name]] (the hand-written test Plugin does):
// then a member that arrives after the Plugin is linked too, and a build from nothing gives
// the same links as the steps did. Without that line the link is made when PLUGIN.md
// itself changes.
//
// "An AI actor may use" (may-use) is NOT a link of the derived graph: an AI actor is a key
// and a record, not a file, so it is no node of a line. It is worked out from the records
// (the picks of the Directors, truth/register.mjs) each time it is asked, and handed out by
// register.users in the shape of a link: { kind: 'may-use', from: the actor's key id, to:
// the entry id, via: the picked entry }.
//
// ── THE ASK ──────────────────────────────────────────────────────────────────
//
//   register.users { entry } | { kind?, name, version }, line?
//     "Who uses this?" for one entry of the register:
//       plugins   the Plugins that bundle it (entries of the register the asker may read)
//       actors    the AI actors that may use it, each with the builder behind it. A builder
//                 sees their own actors; the owner, an admin and the auditor every actor
//       pickers   the Directors who picked it (a builder sees their own Director; the
//                 owner, an admin and the auditor every one)
//       links     the same as links: 'bundles' (Plugin entry -> this entry) and 'may-use'
//       graph     on the line asked for (default main): the nodes of this entry's
//                 definition file and the nodes of the PLUGIN.md files that bundle it; each
//                 node passed through the one read check before it is counted or shown.
//                 null when the line is not there.

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { defineAsk } from '../door/asks.mjs';
import { DEFINITION_FILE, ENTRY_KINDS, directorOf, entriesOf, entryNamed, entryOf, usersOf } from '../truth/register.mjs';
import { addLinkSource } from './build.mjs';
import { graphFor, pointOf } from './graph.mjs';

export const REGISTER_NODES_FORMAT = 1;
export const BUNDLES_RULE = 'plugin-member';
const MEMBER_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MEMBER_KEYS = Object.freeze([['skills', 'skill'], ['connectors', 'connector']]);

const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

// How many leading parts two paths share.
function shared(a, b) {
  const x = a.split('/');
  const y = b.split('/');
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n += 1;
  return n;
}

// The names under a key of the top of PLUGIN.md, each without its version.
function namesUnder(keys, key) {
  const v = keys && typeof keys === 'object' ? keys[key] : null;
  const list = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const at = item.lastIndexOf('@');
    const name = (at < 0 ? item : item.slice(0, at)).trim();
    if (MEMBER_NAME.test(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

// The definition file of a member on this line: SKILL.md or CONNECTOR.md in a folder with
// the member's name, the nearest to `from`. Returns the node or null.
function memberNode(view, from, kind, name) {
  const file = DEFINITION_FILE[kind];
  let best = null;
  let bestScore = -1;
  for (const n of view.byName(file)) {
    if (n.kind !== 'file' || baseOf(n.path) !== file || baseOf(folderOf(n.path)) !== name) continue;
    const score = shared(folderOf(from), n.path);
    if (score > bestScore || (score === bestScore && n.path < best.path)) {
      best = n;
      bestScore = score;
    }
  }
  return best;
}

// The links out of one file (the contract of resolveFile, graph/links.mjs).
export function registerLinks(view, path, reading) {
  if (baseOf(path) !== DEFINITION_FILE.plugin || !reading || !reading.keys) return [];
  const from = view.idAt(path, '');
  if (!from) return [];
  const links = [];
  for (const [key, kind] of MEMBER_KEYS) {
    const piece = (reading.pieces || []).find((p) => p.kind === 'key' && p.qual === key);
    const line = piece && Number.isSafeInteger(piece.line) && piece.line > 0 ? piece.line : 1;
    for (const name of namesUnder(reading.keys, key)) {
      const to = memberNode(view, path, kind, name);
      if (!to || to.id === from) continue;
      links.push({ kind: 'bundles', from, to: to.id, how: 'extracted', score: 100, evidence: [{ path, line }], rule: BUNDLES_RULE });
    }
  }
  return links;
}

addLinkSource(registerLinks);

// ── register.users ───────────────────────────────────────────────────────────

const isTop = (ctx) => ctx.who.id === ctx.register.owner || (ctx.who.kind === 'person' && (ctx.who.roles.includes('admin') || ctx.who.roles.includes('auditor')));

// The nodes of this entry on a line, and the Plugins that bundle them there.
function graphPart(ctx, e, line) {
  let view;
  try {
    // A line the asker may not read is a line that is not there (graph/graph.mjs lineFor).
    view = graphFor(ctx, line);
  } catch {
    return null;
  }
  const file = DEFINITION_FILE[e.kind];
  const found = view.byName(file).filter((n) => n.kind === 'file' && baseOf(n.path) === file && baseOf(folderOf(n.path)) === e.name);
  // The one read check, before anything is counted.
  const mine = new Set(ctx.filter(found.map(pointOf)).map((p) => p.id));
  const nodes = found.filter((n) => mine.has(n.id));
  const bundlers = [];
  const links = [];
  for (const n of nodes) {
    for (const l of view.in(n.id)) {
      if (l.kind !== 'bundles') continue;
      const from = view.node(l.from);
      if (from) bundlers.push({ node: from, to: n.id, rule: l.rule });
    }
  }
  const seen = new Set(ctx.filter(bundlers.map((b) => pointOf(b.node))).map((p) => p.id));
  for (const b of bundlers) if (seen.has(b.node.id)) links.push({ kind: 'bundles', from: b.node.id, to: b.to, path: b.node.path, rule: b.rule });
  return { line, head: view.head, nodes: nodes.map((n) => ({ id: n.id, path: n.path })), bundledBy: links };
}

defineAsk('register.users', {
  by: 'person',
  run(ctx, args) {
    let e = null;
    if (isId(args.entry, 'record')) e = entryOf(ctx.store, args.entry);
    else if (typeof args.name === 'string' && typeof args.version === 'string') e = entryNamed(ctx.store, ENTRY_KINDS.includes(args.kind) ? args.kind : null, args.name, args.version);
    else fail('USAGE', 'name an entry by its id (r_…), or by its name and its exact version');
    if (!e) fail('UNKNOWN', 'there is no such entry in the register (orchard register list)');
    ctx.read({ kind: 'register', id: e.id });
    const u = usersOf(ctx.store, e.id);
    // Plugins: entries of the register, through the one read check.
    const okPlugins = new Set(ctx.filter(u.plugins.map((p) => ({ kind: 'register', id: p.id }))).map((p) => p.id));
    const plugins = u.plugins.filter((p) => okPlugins.has(p.id));
    // Actors: one's own; every actor for the owner, an admin, the auditor (as actor.list:
    // door/actors.mjs). What the asker may not read is not shown and not counted.
    const top = isTop(ctx);
    const points = u.actors
      .filter((a) => top || a.person === ctx.person)
      .map((a) => ({ a, point: a.person === ctx.person ? { kind: 'board', id: a.actor, owner: ctx.person } : { kind: 'access', id: `actor-${a.actor}` } }));
    const kept = new Set(ctx.filter(points.map((x) => x.point)));
    const actors = points.filter((x) => kept.has(x.point)).map((x) => x.a);
    const mine = directorOf(ctx.store, ctx.person);
    const pickers = u.pickers.filter((p) => top || p === ctx.person || p === mine);
    const line = typeof args.line === 'string' && args.line ? args.line : 'main';
    const used = plugins.length > 0 || actors.length > 0 || pickers.length > 0;
    return {
      entry: { id: e.id, kind: e.kind, name: e.name, version: e.version, state: e.state },
      used,
      plugins: plugins.map((p) => ({ id: p.id, name: p.name, version: p.version, state: p.state })),
      actors: actors.map((a) => ({ actor: a.actor, name: a.name, person: a.person, via: a.via })),
      pickers,
      links: [...plugins.map((p) => ({ kind: 'bundles', from: p.id, to: e.id })), ...actors.map((a) => ({ kind: 'may-use', from: a.actor, to: e.id, via: a.via }))],
      // Every entry of the register with the same name: the versions beside this one.
      versions: entriesOf(ctx.store).filter((x) => x.kind === e.kind && x.name === e.name && x.state !== 'removed').map((x) => ({ id: x.id, version: x.version, state: x.state })),
      graph: graphPart(ctx, e, line),
    };
  },
});
