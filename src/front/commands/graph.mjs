// The commands of the graph on the server and of the identity of a piece:
//   graph build          bring the graph of a line up to its newest change
//   graph status         is the graph up to date (and why not), and the size of each part
//   graph rebuild        empty the graph and build it again from the truth
//   graph measure GOLD   measure the graph against gold projects (the command
//                        list calls it "orchard measure")
//   node match A B       tell Orchard that two pieces are the same one, renamed or moved
//   node unmatch A B     tell Orchard that two pieces are NOT the same one
//   node corrections     the corrections in force
//
// A piece is named by its place: PATH::NAME, such as src/auth.js::User.login. PATH alone is
// the file itself. (The command list calls `node match` "node correct"; this build has
// both names, one for each direction.)
//
// The graph is worked-out data: it is asked for through the server like every read
// (env.ask), and a correction is a signed record like every decision (env.act).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { takeGraphNotices } from '../../graph/build.mjs';
import { fail } from '../../base/errors.mjs';
import { measureGold } from '../../graph/measure.mjs';
import { LINE, REASON, WHO, arg, day, opt, short, table, textId } from './kit.mjs';

const HELPERS = opt('helpers', 'number', 'how many helpers read files on the other cores of this computer for this build: 0 to 32, 0 for none (default: worked out from the cores and the free memory of this computer)');

export const GROUP = { name: 'graph', title: 'The knowledge graph' };

const A = arg('a', 'where the piece was: PATH::NAME (the place it was first seen at, or the place it stood at before it was renamed or moved)');
const B = arg('b', 'where the piece is now: PATH::NAME');

// "src/auth.js::User.login" -> ['src/auth.js', 'User.login']; "src/auth.js" -> the file.
function placeOf(text, what) {
  if (typeof text !== 'string' || !text) fail('USAGE', `${what} is a place: PATH::NAME, such as src/auth.js::User.login`);
  const cut = text.indexOf('::');
  const path = cut < 0 ? text : text.slice(0, cut);
  const qual = cut < 0 ? '' : text.slice(cut + 2);
  if (!path) fail('USAGE', `${what} is a place: PATH::NAME, such as src/auth.js::User.login`);
  return [path, qual];
}

const placeText = (p) => (p.qual ? `${p.path}::${p.qual}` : p.path);

function correct(input, env, same) {
  const why = textId(env, input.reason, 'the reason of the correction', { min: 3 });
  return env.act('node-match', { a: placeOf(input.a, 'the first piece'), b: placeOf(input.b, 'the second piece'), same, why });
}

const size = (n) => (n >= 1048576 ? `${Math.floor(n / 1048576)} MiB` : n >= 1024 ? `${Math.floor(n / 1024)} KiB` : `${n} bytes`);

// The index of words of the line (search inside the text of the files).
function wordsLines(d) {
  const w = d.words;
  if (!w) return [];
  if (w.state === 'none') return ['  the index of words: none yet, so a search does not look inside the text of the files. Build it: orchard graph build'];
  const lines = [`  the index of words (format ${w.format}): ${w.files} files, ${w.words} different words, ${size(w.bytes)} for this line and ${size(w.sharedBytes)} shared by all lines`];
  if (w.stopped) lines.push('  STOPPED: the index of words reached the bound of one build; some files wait. Run the build again: orchard graph build');
  else if (w.state === 'partial') lines.push('  the index of words is not complete: some files wait. Run: orchard graph build');
  return lines;
}

// Why the graph of a line is behind (graphStatus: behind). A question about the line
// (explain, search, …) brings its graph up first, as `graph build` does.
const BEHIND = {
  line: 'is behind the line: changes came after it; they are read at the next question about the line or `graph build`',
  format: 'was built with an older format of the reader; it is built again from the files at the next question about the line or `graph build`. That empties the graph of every other line too (each is built again at its own next question or `graph build`)',
  stamp: 'was built with other settings, other corrections or other hidden content; it is built again from the files at the next question about the line or `graph build`',
  pending: 'is behind: some files still wait for their links or their words; the next question about the line or `graph build` finishes them',
};

// Why the whole graph was built again for one line (graphStatus: emptied.why).
const WHY_ALL = { format: 'because it had been built with an older format of the reader', rebuild: 'by `graph rebuild`' };

function stateLine(d) {
  if (d.upToDate) return `The graph of the line "${d.line}" is up to date.`;
  if (!d.at && d.emptied) return `The graph of the line "${d.line}" is empty: it was emptied when the whole graph was built again for the line "${d.emptied.by}" (${WHY_ALL[d.emptied.why] || 'built again'}). It is built again at the next question about the line or \`graph build\`.`;
  if (!d.at) return `The graph of the line "${d.line}" is not built yet.`;
  return `The graph of the line "${d.line}" ${BEHIND[d.behind] || 'is behind the line'}.`;
}

// The words for the other lines whose graph was emptied with a build of the whole graph.
function othersEmptied(lines) {
  if (!lines.length) return '';
  const names = `${lines.slice(0, 5).join(', ')}${lines.length > 5 ? ', …' : ''}`;
  return lines.length === 1 ? ` The graph of the other line (${names}) was emptied with it; it is built again at its next question or \`graph build\`.` : ` The graphs of ${lines.length} other lines (${names}) were emptied with it; each is built again at its own next question or \`graph build\`.`;
}

// The line a question prints beside its answer (on standard error) when it had to build the
// whole graph again first because of an older format of the reader (graph/build.mjs
// takeGraphNotices). [] when nothing like that happened.
export function noticeLines() {
  return takeGraphNotices().map((n) => {
    const took = n.ms >= 1000 ? `${(n.ms / 1000).toFixed(1)} s` : `${Math.max(1, Math.round(n.ms))} ms`;
    return `Note: the graph of the line "${n.line}" was built again from the files before this answer, because it had been built with an older format of the reader. It took ${took}.${othersEmptied(n.emptied)}`;
  });
}

// The two parts, each on its own: they are different things and are never compared.
function partLines(d) {
  const one = d.partOne || { files: d.truthFiles, bytes: d.truthBytes };
  const two = d.partTwo || { bytes: d.bytes + d.sharedBytes };
  return [
    `  Part 1, the files of this line: ${one.files} file${one.files === 1 ? '' : 's'}, ${size(one.bytes)} as they are.`,
    `  Part 2, the graph and the word index: ${size(two.bytes)} on this computer. It stays here: it is never sent through the Git door, and it can be built again from Part 1 at any time.`,
  ];
}

const statusLines = (d) => [
  stateLine(d),
  `  the line stands at   ${d.head}`,
  `  the graph stands at  ${d.at || '-'}`,
  `  files ${d.files}, nodes ${d.nodes}, links ${d.links}`,
  ...partLines(d),
  `  the graph in rows: ${size(d.bytes)} for this line in ${d.rows} rows, ${size(d.sharedBytes)} shared by all lines in ${d.sharedRows} rows`,
  ...wordsLines(d),
];

// Where the bytes of Part 2 are (graph status --detail): one line per map, the largest
// first, with its share of Part 2.
function mapLines(d) {
  const maps = Array.isArray(d.maps) ? d.maps : [];
  if (!maps.length) return ['  the maps: none holds a row'];
  const rows = maps.map((m) => [m.map, m.shared ? 'all lines' : 'this line', m.rows, m.bytes, m.share === undefined ? '-' : `${m.share}%`]);
  return ['  the maps of Part 2 (a row is counted as its key and its value):', ...table(['map', 'of', 'rows', 'bytes', 'share of Part 2'], rows).map((row) => `    ${row}`)];
}

function doneLine(d) {
  const others = othersEmptied(d.emptiedLines || []);
  if (d.oldFormat) return `The graph of the line "${d.line}" was built again from the files: it had been built with an older format of the reader.${others}`;
  if (others && d.rebuilt) return `The graph of the line "${d.line}" was built from nothing.${others}`;
  if (d.rebuilt) return `The graph of the line "${d.line}" was built from nothing.`;
  if (d.changes || d.linked) return `The graph of the line "${d.line}" was brought up.`;
  return `The graph of the line "${d.line}" was up to date already.`;
}

const buildLines = (d) => [
  doneLine(d),
  `  changes walked ${d.changes}, files read ${d.read}, files whose links were worked out ${d.linked}${d.problems ? `, links left out ${d.problems}` : ''}`,
  ...statusLines(d).slice(1),
];

// ── graph measure ──────────────────────────────────────────────

const pct = (n) => (n === null ? '-' : `${n}%`);
const ruleTable = (rules) => table(['rule', 'how', 'score', 'found', 'right', 'precision', 'wanted', 'hit', 'recall'], rules.map((r) => [r.rule, r.how || '-', r.score === null ? '-' : r.score, r.found, r.right, pct(r.precision), r.wanted, r.hit, pct(r.recall)]));
const counts = (o) => Object.keys(o).sort().map((k) => `${k} ${o[k]}`).join(', ') || 'none';
const linkLine = (l) => `    ${l.from}  --${l.kind}-->  ${l.to}${l.rule ? `  (${l.rule})` : ''}`;

function measureLines(d) {
  const lines = [];
  for (const p of d.projects) {
    lines.push(`Gold project "${p.name}": ${p.files} files, ${p.nodes} nodes, ${p.links} links found.`);
    for (const row of ruleTable(p.rules)) lines.push(`  ${row}`);
    lines.push(`  not resolved inside a language (counted, never guessed): ${counts(p.unresolved)}`);
    lines.push(`  channel points with no other end: ${counts(p.unmatched)}`);
    const list = (title, items) => {
      if (!items.length) return;
      lines.push(`  ${title} (${items.length}):`);
      for (const l of items) lines.push(typeof l === 'string' ? `    ${l}` : linkLine(l));
    };
    list('FORBIDDEN links that were found', p.forbidden);
    list('Missing: in gold.json and not found', p.missing);
    list('Extra: found and not in gold.json', p.extra);
    list('Places gold.json names that are no piece of the graph', p.unknown);
    if (p.questions) {
      lines.push(`  questions: ${p.questions.allFound} of ${p.questions.asked} found all their places (${pct(p.questions.found)}); places found ${p.questions.hit} of ${p.questions.wanted} (recall ${pct(p.questions.recall)})`);
      for (const a of p.asked.filter((x) => !x.ok)) lines.push(`    MISSED: "${a.q}"${a.loose ? ' (loose)' : ''}${a.within ? ` within ${a.within} rows` : ''}: ${a.missing.join(', ')}${a.stopped ? ' (the search stopped early)' : ''}`);
    }
    lines.push('');
  }
  if (d.questions && d.projects.length > 1) lines.push(`Questions of all ${d.projects.length} gold projects together: ${d.questions.allFound} of ${d.questions.asked} found all their places (${pct(d.questions.found)}); places found ${d.questions.hit} of ${d.questions.wanted} (recall ${pct(d.questions.recall)}).`, '');
  if (d.projects.length > 1) {
    lines.push(`All ${d.projects.length} gold projects together:`);
    for (const row of ruleTable(d.rules)) lines.push(`  ${row}`);
    lines.push('');
  }
  if (!d.thresholds) lines.push('No thresholds file: nothing was judged.');
  else {
    lines.push(`Thresholds: ${d.thresholds}`);
    for (const b of d.below) lines.push(b.have === null ? `  BELOW: the rule ${b.rule} was not measured by any gold project (${b.what})` : `  BELOW: ${b.rule} ${b.what} is ${b.have}%, the threshold is ${b.need}%`);
    for (const a of d.above) lines.push(`  above: ${a.rule} ${a.what} is ${a.have}%, the threshold is ${a.need}% and may be raised`);
    if (d.notJudged.length) lines.push(`  rules with no threshold yet: ${d.notJudged.join(', ')}`);
    if (d.questions) {
      for (const b of d.questions.below) lines.push(b.have === null ? `  BELOW: the questions (${b.what}): no gold project holds a question` : `  BELOW: the questions ${b.what} is ${b.have}%, the threshold is ${b.need}%`);
      for (const a of d.questions.above) lines.push(`  above: the questions ${a.what} is ${a.have}%, the threshold is ${a.need}% and may be raised`);
      if (!d.questions.judged) lines.push('  the questions have no threshold yet ("questions": { "found": N, "recall": N } in the thresholds file)');
    }
  }
  if (d.forbidden) lines.push(`${d.forbidden} forbidden link${d.forbidden === 1 ? ' was' : 's were'} found.`);
  lines.push(d.ok ? 'The measure holds.' : 'The measure does NOT hold.');
  return lines.join('\n');
}

export const ROWS = [
  {
    name: 'graph measure',
    group: 'graph',
    summary: 'Measure the graph against gold projects: small projects written by hand with every link that must and must not be found, and, if the gold file holds them, questions with the places a search must bring back. Shows precision and recall per rule, what was not resolved, and for the questions how many found all their places, the recall and each question that missed. The thresholds may only go up.',
    who: WHO.anyone,
    store: 'none',
    key: false,
    args: [arg('gold', 'a gold project (a folder with gold.json), or a folder of gold projects')],
    options: [
      opt('thresholds', 'path', 'the thresholds file (default: thresholds.json beside the gold projects)'),
      opt('temp', 'path', 'a new or empty folder for the scratch stores; it is kept (default: a folder of the system temp folder, removed afterwards)'),
    ],
    run(input, env) {
      const gold = path.resolve(env.cwd, input.gold);
      const temp = input.temp || fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-measure-'));
      try {
        return measureGold(gold, temp, { now: env.now, thresholds: input.thresholds || null });
      } finally {
        if (!input.temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
      }
    },
    exit: (d) => (d.ok ? 0 : 2),
    text: measureLines,
  },
  {
    name: 'graph build',
    group: 'graph',
    summary: 'Bring the knowledge graph of a line up to its newest change, and with it the index of words that lets a search look inside the text of the files (a line that has none gets it here). Only the files that changed are read; a graph built with an older format of the reader is built again from the files, and the answer says so. One build brings up the words of at most 50000 files; past that it says "stopped" and the next build goes on. The graph is worked-out data: it is never a record.',
    who: WHO.person,
    store: 'write',
    key: true,
    options: [LINE, HELPERS],
    run(input, env) {
      return env.ask('graph.build', { line: input.line || 'main', rebuild: false, helpers: input.helpers });
    },
    text: (d) => buildLines(d).join('\n'),
  },
  {
    name: 'graph status',
    group: 'graph',
    summary: 'See whether the graph of a line is up to date with the newest change, and why not when it is behind. It shows the two parts apart: the files of the line (Part 1) and the graph with the word index (Part 2), which stays on this computer and can be built again from the files at any time. Nothing is changed.',
    who: WHO.key,
    store: 'write',
    key: true,
    options: [LINE, opt('detail', 'flag', 'also show the rows and bytes of each map')],
    run(input, env) {
      const d = env.ask('graph.status', { line: input.line || 'main' });
      // The text function sees only the answer: the wish for the detail travels in it.
      return input.detail ? { ...d, detail: true } : d;
    },
    exit: (d) => (d.upToDate ? 0 : 2),
    text: (d) => (d.detail ? [...statusLines(d), ...mapLines(d)] : statusLines(d)).join('\n'),
  },
  {
    name: 'graph rebuild',
    group: 'graph',
    summary: 'Empty the whole graph and build the graph of a line again from the truth. It gives the same nodes and the same links as before.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    options: [LINE, HELPERS],
    run(input, env) {
      return env.ask('graph.build', { line: input.line || 'main', rebuild: true, helpers: input.helpers });
    },
    text: (d) => buildLines(d).join('\n'),
  },
  {
    name: 'node match',
    group: 'graph',
    summary: 'Tell Orchard that two pieces are the same one, renamed or moved, when it did not see that. The piece keeps its id and its versions. A person\'s correction wins.',
    who: WHO.builder,
    store: 'write',
    key: true,
    args: [A, B],
    options: [REASON],
    run(input, env) {
      return correct(input, env, true);
    },
    text: (d) => `Recorded (${d.id}): ${placeText(d.b)} is the same piece as ${placeText(d.a)}. The graph is built again with it the next time it is read.`,
  },
  {
    name: 'node unmatch',
    group: 'graph',
    summary: 'Tell Orchard that two pieces are NOT the same one, when it joined them wrongly. The second piece becomes a node of its own.',
    who: WHO.builder,
    store: 'write',
    key: true,
    args: [A, B],
    options: [REASON],
    run(input, env) {
      return correct(input, env, false);
    },
    text: (d) => `Recorded (${d.id}): ${placeText(d.b)} is not the same piece as ${placeText(d.a)}. The graph is built again with it the next time it is read.`,
  },
  {
    name: 'node corrections',
    group: 'graph',
    summary: 'List the corrections of the graph that are in force: which pieces a person said are the same one, and which are not.',
    who: WHO.key,
    store: 'write',
    key: true,
    options: [opt('path', 'text', 'only the corrections that name this file')],
    run(input, env) {
      return env.ask('nodes.corrections', input.path ? { path: input.path } : {});
    },
    text: (d) => (d.rows.length ? table(['record', 'when', 'by', 'was', '', 'is now'], d.rows.map((r) => [short(r.id), day(r.at), r.person || '-', placeText(r.a), r.same ? 'same as' : 'NOT', placeText(r.b)])).join('\n') : 'No corrections.'),
  },
];
