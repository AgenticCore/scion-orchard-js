// The commands that ask the knowledge graph and the two things a
// machine does by itself:
//   search [WORDS]        find pieces by name, place or tags
//   explain PIECE         what a piece is and how it hangs together with the rest
//   trace PIECE           follow the links from a piece outward, or inward
//   node history PIECE    the versions of a piece
//   context PIECE…        the best allowed material around pieces, inside a token budget
//   feature PIECE         the chain across layers: screen, call, route, handler, table
//   affected PIECE        what is affected if this piece changes
//   impact CHANGE         what one change affects: who must act, and how sure the graph is
//   local on | off        switch the plain search of this computer on or off
//   local search WORDS    search the code files of your working folder on this computer
//   autosave on | off     switch the automatic saves of this working folder on or off
//   autosave now          save the changed files to the side line of this working folder
//
// PIECE: a node id (n_…), a place (PATH::NAME, or PATH for a file), or a name that exactly
// one piece you may read carries.
//
// Every command that asks the graph goes through the server like every read (env.ask): it
// is checked there and written into the access log. The local search is the one thing
// that is answered on this computer, from the files it holds, for its person only.

import '../../graph/knowledge.mjs';
import { fail } from '../../base/errors.mjs';
import { LEFT_TEXT, NO_WORDS, PART_WORDS } from '../../graph/words.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { autosave, autosaveIsOn, switchAutosave } from '../../work/autosave.mjs';
import { localSearchIsOn, searchFolder, switchLocalSearch } from '../../work/local-search.mjs';
import { LIMIT, LINE, WHO, arg, day, needId, opt, short, table } from './kit.mjs';

const PIECE = arg('piece', 'the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), or its name');
const line = (input) => input.line || 'main';
// The lens of a persona: it only narrows what is shown; without it nothing changes.
const LENS = opt('lens', 'text', 'show only what the lens of this persona shows (a function word such as architect, developer, marketing, design, sales); it never widens what you may read');
const base = (input) => (input.lens ? { line: line(input), lens: input.lens } : { line: line(input) });
const ASK = { group: 'graph', who: WHO.key, store: 'write', key: true };
// Only under a folder, or not under it: the same two options in every search, in
// `note links` and in `affected`. They only narrow what you may read.
// (--under is one folder: the option "under" of `lens show` has the kind "text", and an
// option has one kind in the whole table. The asks take a list already.)
const UNDER = opt('under', 'text', 'only what stands under this folder (such as src or docs/guides)');
const NOT_UNDER = opt('not-under', 'list', 'leave out what stands under this folder (such as a copy of the project); give it once for each folder');
const folders = (input) => ({ ...(input.under ? { under: input.under } : {}), ...(input['not-under'] && input['not-under'].length ? { notUnder: input['not-under'] } : {}) });

const tableOf = (head, rows) => (rows.length ? table(head, rows) : []);
const nodeLine = (n) => `${n.place}  (${n.kind}, line ${n.line})`;
const linkLines = (rows) => (rows.length === 0 ? [] : table(['link', 'how', 'score', 'piece', 'line'], rows.map((l) => [l.kind, l.how, l.score, l.other.place, l.line === null ? '-' : l.line])));
const left = (n, what) => (n ? [`${n} more ${what} left out (a limit was reached).`] : []);
// An answer that stopped early says so, and never says "nothing found".
const stoppedEarly = (d) => (d.stopped ? ['The search stopped early: there was more to look through than one search looks at. There may be more: name a smaller folder or a more exact name.'] : []);

// What a search says about the index of words of the line: nothing when it is complete.
const wordsNote = (d) => (d.words === 'none' ? [NO_WORDS] : d.words === 'partial' ? [PART_WORDS] : []);

const leftText = (d) => (d.leftOutText ? [LEFT_TEXT(d.leftOutText)] : []);

// What a search that found nothing says: also how the words of the text are matched.
const NOTHING = 'Nothing found that you may read. In the text every word you give must stand in the same file; try fewer words.';

function searchText(d) {
  const notes = [...wordsNote(d), ...stoppedEarly(d)];
  if (!d.rows.length) return notes.length ? notes.join('\n') : NOTHING;
  const lines = table(['piece', 'kind', 'line', 'found by', 'contract'], d.rows.map((r) => [r.place, r.kind, r.at || r.line, r.why || 'name', String(r.sig || '').slice(0, 80)]));
  // Where the asked words stand in the text of a file.
  for (const r of d.rows) if (r.text) lines.push(`  ${r.path}, line ${r.at}${r.within ? `, in ${r.within.kind} "${r.within.name}"` : ''}: ${r.text}`);
  return [...lines, ...left(d.leftOut, 'pieces'), ...leftText(d), ...notes].join('\n');
}

// The text of a loose search: the same table with the words each row holds, and the words
// that nothing you may read holds.
function looseText(d) {
  const notes = [...wordsNote(d), ...stoppedEarly(d)];
  const none = (d.asked || []).filter((a) => a.rows === 0).map((a) => a.word);
  const noneNote = none.length ? [`No row you may read holds: ${none.join(', ')}.`] : [];
  if (!d.rows.length) return notes.length ? notes.join('\n') : 'Nothing found that you may read: none of your words stands in a name or in the text of a file you may read.';
  const lines = table(['piece', 'kind', 'line', 'found by', 'holds'], d.rows.map((r) => [r.place, r.kind, r.at || r.line, r.why || 'name', (r.holds || []).join(' ') || '-']));
  for (const r of d.rows) if (r.text) lines.push(`  ${r.path}, line ${r.at}${r.within ? `, in ${r.within.kind} "${r.within.name}"` : ''}: ${r.text}`);
  return [...lines, ...left(d.leftOut, 'pieces'), ...leftText(d), ...noneNote, ...notes].join('\n');
}

function explainText(d) {
  const n = d.node;
  const lines = [`${n.place}`, `  ${n.kind}${n.exported ? ', exported' : ''}, lines ${n.line}-${n.endLine}${n.language ? `, ${n.language}` : ''}, layer ${d.layer}`, `  contract: ${n.sig || '-'}`, `  id ${n.id}, version ${n.version}, ${d.versions} version${d.versions === 1 ? '' : 's'}`, `  tags: ${d.tags.join(' ')}`];
  if (d.standsIn) lines.push(`  stands in: ${nodeLine(d.standsIn)}`);
  if (d.holds.length) lines.push(`  holds: ${d.holds.map((h) => h.name).join(', ')}`);
  lines.push(d.uses.length ? `Uses (${d.uses.length}):` : 'Uses nothing the graph knows.');
  for (const row of linkLines(d.uses)) lines.push(`  ${row}`);
  lines.push(d.usedBy.length ? `Used by (${d.usedBy.length}):` : 'Nothing the graph knows uses it.');
  for (const row of linkLines(d.usedBy)) lines.push(`  ${row}`);
  const problems = Array.isArray(d.problems) ? d.problems : [];
  if (problems.length) lines.push('The reader says about this file:');
  for (const p of problems) lines.push(`  line ${p.line}: ${p.what}`);
  return [...lines, ...left(d.leftOut, 'links')].join('\n');
}

function traceText(d) {
  const places = new Map(d.nodes.map((n) => [n.id, n.place]));
  const lines = [`From ${d.node.place}, ${d.direction === 'in' ? 'inward (what uses it)' : 'outward (what it uses)'}, ${d.depth} links deep: ${d.nodes.length - 1} pieces.`];
  for (const s of d.steps) lines.push(`  ${'  '.repeat(s.hops - 1)}${places.get(s.from)}  --${s.kind} (${s.score})-->  ${places.get(s.to)}`);
  if (d.deeper) lines.push('The walk stopped at the depth; there is more behind it (--depth).');
  return [...lines, ...left(d.leftOut, 'pieces')].join('\n');
}

function featureText(d) {
  const lines = [`The feature around ${d.node.place}:`];
  for (const l of d.layers) {
    lines.push(`${l.layer}`);
    for (const n of l.nodes) lines.push(`  ${n.place}  (${n.kind}${n.side === 'start' ? ', asked' : n.side === 'backward' ? ', leads to it' : ''})`);
  }
  const places = new Map(d.layers.flatMap((l) => l.nodes).map((n) => [n.id, n.place]));
  lines.push(`Links (${d.steps.length}):`);
  for (const s of d.steps) lines.push(`  ${places.get(s.from)}  --${s.kind} (${s.score})-->  ${places.get(s.to)}`);
  return [...lines, ...left(d.leftOut, 'pieces')].join('\n');
}

function affectedText(d) {
  if (d.change) {
    const lines = [`The change ${d.change} touched ${d.touched.length} piece${d.touched.length === 1 ? '' : 's'}:`];
    const words = { contract: 'contract changed: who depends on it must act', internal: 'inside only: quiet, no caller is alerted', removed: 'removed: who still names it must act', renamed: 'renamed or moved: who still names it the old way must act' };
    d.touched.forEach((t, i) => {
      lines.push(`  ${i + 1}. ${t.place}  (${t.kind})  ${words[t.what]}`);
      if (t.what === 'contract') lines.push(`       was: ${t.before}`, `       now: ${t.after}`);
      if (t.to) lines.push(`       now at: ${t.to}`);
    });
    lines.push(d.alerts.length ? `Alerts (${d.alerts.length}):` : 'No alerts: nothing that depends on a changed contract.');
    for (const row of tableOf(['', 'piece', 'of', 'over', 'links', 'confidence'], d.alerts.map((a) => [a.must ? 'MUST ACT' : 'look at', a.node.place, a.of + 1, a.kind, a.hops, `${a.confidence}%${a.hub ? ' (damped)' : ''}`]))) lines.push(`  ${row}`);
    // (the JSON says `stopped`; the text form said nothing.)
    if (d.stopped) lines.push('The look at this change stopped early: there was more to look through than one ask looks at. There may be more alerts than these.');
    return [...lines, ...left(d.leftOut, 'alerts')].join('\n');
  }
  const lines = [d.rows.length ? `If ${d.node.place} changes its contract, ${d.rows.length} piece${d.rows.length === 1 ? ' is' : 's are'} affected:` : `Nothing the graph knows depends on ${d.node.place}.`];
  for (const row of tableOf(['piece', 'over', 'links', 'confidence'], d.rows.map((r) => [r.node.place, r.kind, r.hops, `${r.confidence}%${r.hub ? ' (damped)' : ''}`]))) lines.push(`  ${row}`);
  return [...lines, ...left(d.leftOut, 'pieces')].join('\n');
}

// The key of this command as the key register of the store knows it.
function whoOf(env) {
  const signer = env.needSigner();
  return registerOf(env.store).live(signer.keyId);
}

export const ROWS = [
  {
    ...ASK,
    name: 'search',
    summary: 'Search the graph of a line: a piece by its name, by a word inside its name (a heading, a function, a file), by its place, or by tags inside a folder; and a file by the words of its running text (notes, Markdown, code, plain text, also the words inside a quoted string of code) or by the words Orchard read out of it (the slides, pages and sheets of .pptx, .docx and .xlsx files; the text fields of pictures, films, sound and subtitle files: PNG text, JPEG EXIF, XMP and comment, MP4 and M4A tags and chapters, MP3 ID3, WAV INFO, FLAC and Ogg comments, the cues of .vtt and .srt). For the text every word you give must stand somewhere in the same file, in any order and on any line; when a question of several words finds only a few such files you may read, files that hold some of the words come too, ranked under them (with --loose any of the words may match, a rare word weighs more, and each row says which words it holds); words that stand closer together rank higher, and the line shown is the first one where they stand side by side in your order, else the place where they stand nearest. The answer names the file, the line, the heading or function the line belongs to and a short piece of the line, with secrets masked. A thing whose name is what you asked for, or holds all your words, stands above a match in the text; a name that holds only some of several words (also a name that is just one of them) stands under it. Not looked at: hidden content, files larger than the setting graph.max_file_bytes, binary files other than the kinds whose text fields are read above (nothing is seen or heard: only the text the format carries). What you may not read is never ranked, counted or hinted at; --under and --not-under only narrow that.',
    args: [arg('words', 'a name, a place (PATH::NAME) or a few words; leave it out to list a folder by tags', { need: false, many: true })],
    options: [LINE, LENS, LIMIT, opt('tag', 'list', 'only pieces with this tag, such as kind:function, layer:api, language:python, framework:express, folder:server or a topic word; give it once for each tag'), UNDER, NOT_UNDER, opt('loose', 'flag', 'let ANY of the words match, in a name or in the text: a rare word weighs more than a common one, and what holds more of the words, and rarer ones, stands higher; each row says which of your words it holds. How rare a word is, is counted only over what you may read')],
    run(input, env) {
      if (input.loose && !(input.words || []).length) fail('USAGE', '--loose needs words to look for, such as: orchard search --loose login token. To list a folder by tags, search without --loose');
      const args = { ...base(input), q: (input.words || []).join(' '), tags: input.tag || [], ...folders(input) };
      if (input.limit) args.limit = input.limit;
      if (input.loose) args.loose = true;
      return env.ask('graph.search', args);
    },
    exit: (d) => (d.rows.length ? 0 : 2),
    text: (d) => (d.loose ? looseText(d) : searchText(d)),
  },
  {
    ...ASK,
    name: 'explain',
    summary: 'See what one piece is and how it hangs together with the rest: its contract, what it uses and what uses it.',
    args: [PIECE],
    options: [LINE, LENS],
    run: (input, env) => env.ask('graph.explain', { ...base(input), piece: input.piece }),
    text: explainText,
  },
  {
    ...ASK,
    name: 'trace',
    summary: 'Follow the links from a piece, across layers: outward (what it uses, down to the table) or inward (what uses it, up to the screen).',
    args: [PIECE],
    options: [LINE, LENS, LIMIT, opt('inward', 'flag', 'walk to what uses the piece instead of what it uses'), opt('link', 'list', 'only this kind of link (calls, imports, requests, handles, queries, …); give it once for each kind'), opt('depth', 'number', 'how many links deep (default 4)')],
    run(input, env) {
      const args = { ...base(input), piece: input.piece, direction: input.inward ? 'in' : 'out', kinds: input.link || [] };
      if (input.depth) args.depth = input.depth;
      if (input.limit) args.limit = input.limit;
      return env.ask('graph.trace', args);
    },
    text: traceText,
  },
  {
    ...ASK,
    name: 'node history',
    summary: 'See the versions of one piece: each change that gave it another body, when, and by whom. A move or a rename makes no version.',
    args: [PIECE],
    options: [LINE, LENS],
    run: (input, env) => env.ask('graph.history', { ...base(input), piece: input.piece }),
    text: (d) => [`${d.node.place}: ${d.versions.length} version${d.versions.length === 1 ? '' : 's'}`, ...table(['version', 'when', 'by', 'change'], d.versions.map((v) => [v.version, day(v.time), v.person || '-', short(v.change)])).map((row) => `  ${row}`)].join('\n'),
  },
  {
    ...ASK,
    name: 'context',
    summary: 'Get the best allowed material around one or more pieces inside a token budget, for an AI agent: the code of the asked pieces first (at most 35% of the budget), then the contracts of the pieces around them, then more bodies while the budget lasts. It says what was left out.',
    args: [arg('piece', 'a piece: its id (n_…), its place (PATH::NAME) or its name; give one to eight', { many: true })],
    options: [LINE, LENS, opt('budget', 'number', 'the budget in tokens; a token is counted as 4 bytes (default 2000)')],
    run(input, env) {
      const args = { ...base(input), pieces: input.piece };
      if (input.budget) args.budget = input.budget;
      return env.ask('graph.context', args);
    },
    text: (d) => `${d.text}${d.text.endsWith('\n') ? '' : '\n'}(${d.pieces.length} pieces, ${d.bytes} bytes, ${d.tokens} of ${d.budget} tokens; the ${d.files} files they stand in hold ${d.rawBytes} bytes)`,
  },
  {
    ...ASK,
    name: 'feature',
    summary: 'See everything that belongs to one feature, across files and layers: the screen, the call, the route, the handler, the table.',
    args: [PIECE],
    options: [LINE, LENS],
    run: (input, env) => env.ask('graph.feature', { ...base(input), piece: input.piece }),
    text: featureText,
  },
  {
    ...ASK,
    name: 'affected',
    summary: 'Ask what is affected if this piece changes its contract, before you change it, with how sure the graph is. With --under or --not-under only the affected pieces of those folders are shown; the links are still followed through every folder you may read.',
    args: [PIECE],
    options: [LINE, LENS, LIMIT, opt('depth', 'number', 'how many links deep (default 3)'), UNDER, NOT_UNDER],
    run(input, env) {
      const args = { ...base(input), piece: input.piece, ...folders(input) };
      if (input.depth) args.depth = input.depth;
      if (input.limit) args.limit = input.limit;
      return env.ask('graph.affected', args);
    },
    text: affectedText,
  },
  {
    ...ASK,
    name: 'impact',
    summary: 'See what one change affects. Who uses a piece is alerted when its contract changed (or it was removed or renamed), not when only its inside changed.',
    args: [arg('change', 'the change id (c_…)')],
    options: [LINE, LENS, LIMIT],
    run(input, env) {
      const args = { ...base(input), change: needId(input.change, 'change', 'the change') };
      if (input.limit) args.limit = input.limit;
      return env.ask('graph.affected', args);
    },
    text: affectedText,
  },
  {
    name: 'local on',
    group: 'graph',
    summary: 'Switch on the plain search over the code files this computer holds. For its own person only; the switch is kept in your key folder and never travels.',
    who: WHO.holder,
    store: 'none',
    key: false,
    run: (input, env) => ({ ...switchLocalSearch(env.keysDir, true), keys: env.keysDir }),
    text: () => 'The local search of this computer is on. It searches the code files of your working folder, for you only: orchard local search WORDS',
  },
  {
    name: 'local off',
    group: 'graph',
    summary: 'Switch the local search of this computer off.',
    who: WHO.holder,
    store: 'none',
    key: false,
    run: (input, env) => ({ ...switchLocalSearch(env.keysDir, false), keys: env.keysDir }),
    text: () => 'The local search of this computer is off.',
  },
  {
    name: 'local search',
    group: 'graph',
    summary: 'Search the code files of your own working folder on this computer. Never notes, never internal content, never for an AI actor. It is partial: it knows only the files this computer holds.',
    who: WHO.person,
    store: 'read',
    key: true,
    folder: true,
    args: [arg('words', 'the text to look for (letter case is not counted)', { many: true })],
    options: [LIMIT],
    run(input, env) {
      const got = searchFolder({ store: env.store, who: whoOf(env), keysDir: env.keysDir, folder: env.folder, text: input.words.join(' '), limit: input.limit || undefined });
      return { on: localSearchIsOn(env.keysDir), ...got };
    },
    exit: (d) => (d.hits.length ? 0 : 2),
    text: (d) => [...d.hits.map((h) => `${h.path}:${h.line}: ${h.text}`), `${d.hits.length} hit${d.hits.length === 1 ? '' : 's'} in ${d.files} code files of this folder${d.leftOut ? `; ${d.leftOut} more left out (--limit)` : ''}${d.notHeld ? `; ${d.notHeld} files are not held (not code, not text, or too large)` : ''}.`].join('\n'),
  },
  {
    name: 'autosave on',
    group: 'graph',
    summary: 'Switch the automatic saves of this working folder on. Each folder saves to a side line of its own; a save reaches another line only with a person\'s reason.',
    who: WHO.holder,
    store: 'none',
    key: false,
    folder: true,
    run: (input, env) => ({ ...switchAutosave(env.folder, true), folder: env.folder }),
    text: (d) => `Automatic saves are on for ${d.folder}. Save with: orchard autosave now`,
  },
  {
    name: 'autosave off',
    group: 'graph',
    summary: 'Switch the automatic saves of this working folder off.',
    who: WHO.holder,
    store: 'none',
    key: false,
    folder: true,
    run: (input, env) => ({ ...switchAutosave(env.folder, false), folder: env.folder }),
    text: (d) => `Automatic saves are off for ${d.folder}.`,
  },
  {
    name: 'autosave now',
    group: 'graph',
    summary: 'Save the changed files of this working folder to its own side line (auto/<you>/<the folder\'s short name>), through the one door. The folder keeps following its line.',
    who: WHO.person,
    store: 'write',
    key: true,
    folder: true,
    options: [opt('adopt', 'flag', 'this folder takes over a side line of its name that is there already')],
    run(input, env) {
      if (!autosaveIsOn(env.folder)) fail('USAGE', 'automatic saves are switched off for this working folder; switch them on first: orchard autosave on');
      return autosave(env.store, env.folder, { signer: env.needSigner(), now: env.now, adopt: Boolean(input.adopt) });
    },
    text: (d) =>
      [
        d.changes.length ? `Saved to the side line "${d.line}": ${d.added} new, ${d.changed} changed, ${d.deleted} deleted (${d.changes.map(short).join(', ')}).` : `Nothing to save: the side line "${d.line}" holds the folder as it is${d.state === 'nothing-to-do' ? '' : ` (${d.state})`}.`,
        ...(d.startedAt ? [`The side line was started at the change the folder was built on (${short(d.startedAt)}).`] : []),
        ...d.held.map((h) => `  held: ${h.path} (${h.why})`),
        ...d.skipped.map((s) => `  skipped: ${s.path} (${s.why})`),
      ].join('\n'),
  },
];
