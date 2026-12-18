// Playbooks in the graph, and the asks
// that read them: the parts of one Playbook with their sources, "what depends on this
// piece", and "who uses this Plugin?".
//
// ── THE NODES ────────────────────────────────────────────────────────────────
// A Playbook is a folder of files on a line of the Playbook store (truth/playbooks.mjs says
// the layout), and the reader of Markdown reads them like any other file. So the nodes are
// there already, each with its source (its file and line):
//   the Playbook     the node of the file PLAYBOOK.md of the folder
//   a phase          the node of the file phases/<phase>.md
//   a Plugin         named under the key "plugins" of PLAYBOOK.md (the piece of the kind
//                    'key' with the qual "plugins" is its source); where a folder with the
//                    Plugin's name holds PLUGIN.md on the same line, that file's node
//   a team place     the "## place" heading in team.md
//   a piece of work  the "## piece" heading in the file of its phase
//
// ── THE LINKS (a further source of links of the build: addLinkSource) ────────
// Every link is 'extracted', score 100: the files say so themselves. A link goes OUT of a
// node of the file that says it (the build keeps the links of a file with that file):
//   playbook-phase     phase-of      the file of a phase -> PLAYBOOK.md (the phase is in its
//                                    list "phases")
//   playbook-order     waits-for     the file of a phase -> the file of a phase it waits for
//                                    (its key "after"; else the phase before it in the list)
//   playbook-plugin    uses          PLAYBOOK.md -> PLUGIN.md of a Plugin it names
//   playbook-place     place-of      a place heading of team.md -> PLAYBOOK.md
//   playbook-behind    works-for     an AI actor place -> the builder place behind it ("- of:")
//   playbook-account   accountable   the file of a phase -> the place heading of its ONE
//                                    accountable builder
//   playbook-actor     done-by       a piece heading -> the AI actor place ("- actor:")
//   playbook-builder   allotted-to   a piece heading -> the builder place ("- builder:")
//   playbook-depends   depends-on    a piece heading -> a piece it depends on ("- after:")
// "What depends on this piece" is the links 'depends-on' that END at its node (view.in).
//
// WHAT THE BUILD LOOKS AT AGAIN. The links of a file are worked out again when the file
// changed, or when a thing it names by a [[ref]] appeared, went or changed. So the files of
// a Playbook name what they point at as [[name]]: a place and a piece in the "- key:" lines
// of a section ("- actor: [[researcher]]"), and in the text the Playbook ([[video-editor]]),
// the phase a phase waits for and the Plugins. The hand-written test Playbook does. Then a
// file that arrives after the one that names it is linked too, and a build from nothing
// gives the same links as the steps did. (The reader reports of a line only its [[refs]],
// with the line as written: a "- actor: researcher" without the brackets is read by the
// truth and the door, and makes no link.)
//
// ── THE ASKS ─────────────────────────────────────────────────────────────────
//   playbook.graph { name | folder, line?, piece? }
//       the nodes of one Playbook on a line (default main): its phases, its Plugins, its
//       team places and its pieces, each with its source; with `piece` ("phase/piece") also
//       what depends on that piece, from the links. Every node is passed through the one
//       read check before it is counted or shown.
//   playbook.users { plugin, version? }
//       "who uses this?" for a Plugin: the Playbooks whose newest published version names it
//       (from the records and the files of the version), and the PLAYBOOK.md nodes of the
//       line that name it. For a Skill or a Connector ask register.users first: it names
//       the Plugins that bundle it.

import { fail } from '../base/errors.mjs';
import { defineAsk } from '../door/asks.mjs';
import { folderPoint } from '../door/playbooks.mjs';
import { PHASES_DIR, PLAYBOOK_FILE, TEAM_FILE, definitionOf, isPlaybookFolder, isPlaybookName, isPlaybookStore, playbookOf, playbooksOf } from '../truth/playbooks.mjs';
import { DEFINITION_FILE, ENTRY_NAME } from '../truth/register.mjs';
import { addLinkSource } from './build.mjs';
import { graphFor, pointOf } from './graph.mjs';

export const PLAYBOOK_NODES_FORMAT = 1;
export const PLAYBOOK_LINKS = Object.freeze(['phase-of', 'waits-for', 'uses', 'place-of', 'works-for', 'accountable', 'done-by', 'allotted-to', 'depends-on']);

const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const PART = /^[a-z0-9][a-z0-9-]{0,39}$/;

const unwrap = (text) =>
  String(text)
    .replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1')
    .trim();

// The names under a key of the top of a file (a list, or names with commas between them).
function namesUnder(keys, key) {
  const v = keys && typeof keys === 'object' ? keys[key] : null;
  if (v === undefined || v === null) return [];
  const list = Array.isArray(v) ? v : String(v).split(',');
  return list.filter((x) => typeof x === 'string' || typeof x === 'number').map((x) => unwrap(x)).filter(Boolean);
}

const lineOfKey = (reading, key) => {
  const piece = (reading.pieces || []).find((p) => p.kind === 'key' && p.qual === key);
  return piece && Number.isSafeInteger(piece.line) && piece.line > 0 ? piece.line : 1;
};

// The "## name" headings of a file: [{ name, qual, line }].
function sections(reading) {
  return (reading && reading.pieces ? reading.pieces : []).filter((p) => p.kind === 'heading' && typeof p.sig === 'string' && /^## /.test(p.sig) && PART.test(p.name)).map((p) => ({ name: p.name, qual: p.qual, line: p.line }));
}

// The node of a "## name" section of a file of the line, or null.
function sectionId(view, path, name) {
  const s = sections(view.reading(path)).find((x) => x.name === name);
  return s ? view.idAt(path, s.qual) : null;
}

// The key of a "- key: value" line a ref stands in ("done when" -> "done-when"), or null.
function keyOfLine(text) {
  const m = /^\s*[-*+]\s+([A-Za-z][A-Za-z -]{0,29}):/.exec(String(text || ''));
  return m ? m[1].trim().toLowerCase().replace(/\s+/g, '-') : null;
}

// Where a path stands in a Playbook folder: { folder, what: 'playbook' | 'team' | 'phase',
// phase }, or null. A folder is a Playbook folder when PLAYBOOK.md stands in it on the line.
function partOf(view, path) {
  const base = baseOf(path);
  const dir = folderOf(path);
  if (base === PLAYBOOK_FILE && dir) return { folder: dir, what: 'playbook', phase: null };
  if (base === TEAM_FILE && dir && view.idAt(`${dir}/${PLAYBOOK_FILE}`, '')) return { folder: dir, what: 'team', phase: null };
  if (baseOf(dir) === PHASES_DIR && base.endsWith('.md')) {
    const folder = folderOf(dir);
    if (folder && view.idAt(`${folder}/${PLAYBOOK_FILE}`, '')) return { folder, what: 'phase', phase: base.slice(0, -3) };
  }
  return null;
}

// PLUGIN.md in a folder with the Plugin's name on this line, the nearest to `from`.
function pluginNode(view, from, name) {
  const file = DEFINITION_FILE.plugin;
  let best = null;
  let bestScore = -1;
  const mine = from.split('/');
  for (const n of view.byName(file)) {
    if (n.kind !== 'file' || baseOf(n.path) !== file || baseOf(folderOf(n.path)) !== name) continue;
    const other = n.path.split('/');
    let score = 0;
    while (score < mine.length && score < other.length && mine[score] === other[score]) score += 1;
    if (score > bestScore || (score === bestScore && n.path < best.path)) {
      best = n;
      bestScore = score;
    }
  }
  return best;
}

const link = (kind, from, to, rule, path, line) => ({ kind, from, to, how: 'extracted', score: 100, evidence: [{ path, line: Number.isSafeInteger(line) && line > 0 ? line : 1 }], rule });

// The links out of one file (the contract of resolveFile, graph/links.mjs).
export function playbookLinks(view, path, reading) {
  if (!reading || !path.endsWith('.md')) return [];
  const part = partOf(view, path);
  if (!part) return [];
  const fileId = view.idAt(path, '');
  if (!fileId) return [];
  const top = `${part.folder}/${PLAYBOOK_FILE}`;
  const team = `${part.folder}/${TEAM_FILE}`;
  const out = [];
  const add = (kind, from, to, rule, line) => {
    if (from && to && from !== to) out.push(link(kind, from, to, rule, path, line));
  };

  if (part.what === 'playbook') {
    if (!reading.keys) return [];
    const line = lineOfKey(reading, 'plugins');
    for (const item of namesUnder(reading.keys, 'plugins')) {
      const at = item.lastIndexOf('@');
      const name = (at < 0 ? item : item.slice(0, at)).trim();
      if (!ENTRY_NAME.test(name)) continue;
      const to = pluginNode(view, path, name);
      if (to) add('uses', fileId, to.id, 'playbook-plugin', line);
    }
    return out;
  }

  const topId = view.idAt(top, '');
  if (part.what === 'team') {
    const mine = sections(reading);
    for (const s of mine) add('place-of', view.idAt(path, s.qual), topId, 'playbook-place', s.line);
    for (const r of reading.refs || []) {
      if (r.kind !== 'ref' || keyOfLine(r.text) !== 'of') continue;
      const from = mine.find((s) => s.qual === r.from);
      const to = mine.find((s) => s.name === r.name);
      if (from && to) add('works-for', view.idAt(path, from.qual), view.idAt(path, to.qual), 'playbook-behind', r.line);
    }
    return out;
  }

  // The file of a phase.
  const topReading = view.reading(top);
  const listed = namesUnder(topReading ? topReading.keys : null, 'phases');
  const index = listed.indexOf(part.phase);
  if (index < 0) return [];
  add('phase-of', fileId, topId, 'playbook-phase', 1);
  const keys = reading.keys || {};
  const after = Object.hasOwn(keys, 'after') ? namesUnder(keys, 'after') : index ? [listed[index - 1]] : [];
  for (const other of after) if (listed.includes(other)) add('waits-for', fileId, view.idAt(`${part.folder}/${PHASES_DIR}/${other}.md`, ''), 'playbook-order', lineOfKey(reading, 'after'));
  const who = namesUnder(keys, 'accountable');
  if (who.length === 1) add('accountable', fileId, sectionId(view, team, who[0]), 'playbook-account', lineOfKey(reading, 'accountable'));
  const mine = sections(reading);
  for (const r of reading.refs || []) {
    if (r.kind !== 'ref' || typeof r.name !== 'string') continue;
    const from = mine.find((s) => s.qual === r.from);
    if (!from) continue;
    const fromId = view.idAt(path, from.qual);
    const key = keyOfLine(r.text);
    if (key === 'actor') add('done-by', fromId, sectionId(view, team, r.name), 'playbook-actor', r.line);
    else if (key === 'builder') add('allotted-to', fromId, sectionId(view, team, r.name), 'playbook-builder', r.line);
    else if (key === 'after') {
      const name = r.name.replace('#', '/');
      const cut = name.indexOf('/');
      const to = cut < 0 ? sectionId(view, path, name) : sectionId(view, `${part.folder}/${PHASES_DIR}/${name.slice(0, cut)}.md`, name.slice(cut + 1));
      add('depends-on', fromId, to, 'playbook-depends', r.line);
    }
  }
  return out;
}

addLinkSource(playbookLinks);

// ── playbook.graph ───────────────────────────────────────────────────────────

function viewFor(ctx, args) {
  const line = typeof args.line === 'string' && args.line ? args.line : 'main';
  try {
    // A line the asker may not read is a line that is not there (graph/graph.mjs lineFor).
    return graphFor(ctx, line);
  } catch {
    fail('UNKNOWN', `there is no line "${line.slice(0, 80)}" in this store, or its graph cannot be built (orchard graph build --line ${line.slice(0, 80)})`);
  }
  return null;
}

defineAsk('playbook.graph', {
  run(ctx, args) {
    if (!isPlaybookStore(ctx.store)) fail('NOT_ALLOWED', 'Playbooks live in the Playbook store; send this to that store');
    let folder = args.folder;
    if (folder === undefined || folder === null) {
      if (!isPlaybookName(args.name)) fail('USAGE', 'name the Playbook, or the folder it stands in');
      const pb = playbookOf(ctx.store, args.name, ctx.now);
      folder = pb ? pb.folder : args.name;
    }
    if (!isPlaybookFolder(folder)) fail('USAGE', 'the folder of a Playbook is a path in the store, such as video-editor');
    const view = viewFor(ctx, args);
    const top = `${folder}/${PLAYBOOK_FILE}`;
    const topNode = view.node(view.idAt(top, '') || '');
    if (!topNode) fail('UNKNOWN', `the line "${view.line}" holds no ${top}`);
    // Everything that may be shown, found first; then the one read check; then the answer.
    const found = new Map(); // node id -> node
    const keep = (n) => {
      if (n) found.set(n.id, n);
      return n;
    };
    keep(topNode);
    const reading = view.reading(top);
    const pluginsKey = keep(view.node(view.idAt(top, 'plugins') || ''));
    const phases = [];
    const places = [];
    for (const l of view.in(topNode.id)) {
      const n = keep(view.node(l.from));
      if (!n) continue;
      if (l.kind === 'phase-of') phases.push(n);
      else if (l.kind === 'place-of') places.push(n);
    }
    const listed = namesUnder(reading ? reading.keys : null, 'phases');
    phases.sort((a, b) => listed.indexOf(baseOf(a.path).slice(0, -3)) - listed.indexOf(baseOf(b.path).slice(0, -3)));
    const pieces = [];
    for (const ph of phases) for (const n of view.inFile(ph.path)) if (n.kind === 'heading' && /^## /.test(n.sig) && PART.test(n.name)) pieces.push(keep(n));
    const uses = view.out(topNode.id).filter((l) => l.kind === 'uses');
    for (const l of uses) keep(view.node(l.to));
    const ok = new Set(ctx.filter([...found.values()].map(pointOf)).map((p) => p.id));
    if (!ok.has(topNode.id)) fail('NOT_ALLOWED', 'you may not read this Playbook');
    const source = (n) => ({ path: n.path, line: n.line });
    const nameOf = (id) => (ok.has(id) && found.get(id) ? found.get(id).name : null);
    const outOf = (n, kind) => view.out(n.id).filter((l) => l.kind === kind && ok.has(l.to));
    const phaseName = (n) => baseOf(n.path).slice(0, -3);
    const pieceId = (n) => `${phaseName(n)}/${n.name}`;
    const answer = {
      line: view.line,
      head: view.head,
      playbook: { node: topNode.id, name: baseOf(folder), source: source(topNode) },
      phases: phases.filter((n) => ok.has(n.id)).map((n) => ({
        name: phaseName(n),
        node: n.id,
        source: source(n),
        waitsFor: outOf(n, 'waits-for').map((l) => (found.get(l.to) ? phaseName(found.get(l.to)) : null)).filter(Boolean),
        accountable: outOf(n, 'accountable').map((l) => nameOf(l.to)).filter(Boolean)[0] || null,
      })),
      plugins: namesUnder(reading ? reading.keys : null, 'plugins').map((item) => {
        const at = item.lastIndexOf('@');
        const name = at < 0 ? item : item.slice(0, at);
        const file = uses.map((l) => found.get(l.to)).find((n) => n && ok.has(n.id) && baseOf(folderOf(n.path)) === name) || null;
        return { name, version: at < 0 ? null : item.slice(at + 1), node: pluginsKey && ok.has(pluginsKey.id) ? pluginsKey.id : null, source: { path: top, line: pluginsKey ? pluginsKey.line : 1 }, file: file ? { node: file.id, path: file.path } : null };
      }),
      places: places.filter((n) => ok.has(n.id)).sort((a, b) => a.line - b.line).map((n) => ({ name: n.name, node: n.id, source: source(n), worksFor: outOf(n, 'works-for').map((l) => nameOf(l.to)).filter(Boolean)[0] || null })),
      pieces: pieces.filter((n) => ok.has(n.id)).map((n) => ({
        id: pieceId(n),
        node: n.id,
        source: source(n),
        actor: outOf(n, 'done-by').map((l) => nameOf(l.to)).filter(Boolean)[0] || null,
        builder: outOf(n, 'allotted-to').map((l) => nameOf(l.to)).filter(Boolean)[0] || null,
        dependsOn: outOf(n, 'depends-on').map((l) => (found.get(l.to) ? pieceId(found.get(l.to)) : null)).filter(Boolean),
      })),
    };
    if (typeof args.piece === 'string' && args.piece) {
      const want = args.piece.replace('#', '/');
      const node = pieces.find((n) => ok.has(n.id) && pieceId(n) === want);
      if (!node) fail('UNKNOWN', `the Playbook has no piece "${want.slice(0, 80)}" on the line "${view.line}"; a piece is named as phase/piece`);
      // What depends on this piece: the links that end at it, both ends readable.
      answer.piece = want;
      answer.dependents = view
        .in(node.id)
        .filter((l) => l.kind === 'depends-on' && ok.has(l.from) && found.get(l.from))
        .map((l) => ({ id: pieceId(found.get(l.from)), node: l.from, source: source(found.get(l.from)), rule: l.rule, evidence: l.evidence.map((e) => ({ path: e.path, line: e.line, text: e.text })) }));
    }
    return answer;
  },
});

// ── playbook.users ───────────────────────────────────────────────────────────

defineAsk('playbook.users', {
  run(ctx, args) {
    if (!isPlaybookStore(ctx.store)) fail('NOT_ALLOWED', 'Playbooks live in the Playbook store; send this to that store');
    if (typeof args.plugin !== 'string' || !ENTRY_NAME.test(args.plugin)) fail('USAGE', 'name the Plugin: small letters, digits and dashes');
    const version = typeof args.version === 'string' && args.version ? args.version : null;
    const names = (p) => p.name === args.plugin && (!version || p.version === version);
    // The published Playbooks, each through the one read check before it is counted.
    const all = playbooksOf(ctx.store, ctx.now);
    const kept = new Set(ctx.filter(all.map((pb) => folderPoint(pb.folder))).map((pt) => pt.id));
    const playbooks = [];
    for (const pb of all) {
      if (!kept.has(pb.folder)) continue;
      const d = definitionOf(ctx.store, pb.name);
      const hit = d && d.def ? d.def.plugins.find(names) : null;
      if (hit) playbooks.push({ name: pb.name, version: d.version.n, change: d.version.change, plugin: hit.name, pluginVersion: hit.version, owner: pb.owner, retired: Boolean(pb.retired) });
    }
    // The line: the PLAYBOOK.md files that name it now.
    const view = viewFor(ctx, args);
    const found = [];
    for (const n of view.byName(PLAYBOOK_FILE)) {
      if (n.kind !== 'file' || baseOf(n.path) !== PLAYBOOK_FILE) continue;
      const reading = view.reading(n.path);
      const hit = namesUnder(reading ? reading.keys : null, 'plugins').find((item) => {
        const at = item.lastIndexOf('@');
        return names({ name: at < 0 ? item : item.slice(0, at), version: at < 0 ? null : item.slice(at + 1) });
      });
      if (hit) found.push({ n, hit, line: lineOfKey(reading, 'plugins') });
    }
    const ok = new Set(ctx.filter(found.map((x) => pointOf(x.n))).map((p) => p.id));
    const nodes = found.filter((x) => ok.has(x.n.id)).map((x) => ({ node: x.n.id, path: x.n.path, line: x.line, names: x.hit }));
    return { plugin: args.plugin, version, used: playbooks.length > 0 || nodes.length > 0, playbooks, line: view.line, nodes };
  },
});
