// The commands of the main knowledge base over several stores (everything is a
// command):
//   brain search WORDS     one search over the stores you may read; every answer names its store
//   brain explain PIECE    what one piece is, in which store, and what the other stores say of it
//   brain context PIECE…   one context over the stores that hold the pieces, in one token budget
//   store links [A] [B]    the links the main knowledge base found between the stores
//
// "The brain" here is the main knowledge base, not the LLM. The store of --store is the home
// store of the company; every further store is opened beside it with --with FOLDER, and one
// of them is picked with --in NAME (its name on the list of stores). An archived store is
// looked at only when it is named with --in.
//
// Every command goes through the server like every read (env.ask): each store is read
// behind its own access rules, with your key as it is registered there, and every read is
// written into the access log of the store the thing is in. Nothing here writes into a
// store: a link between two stores is worked out when it is asked for.
//
// (`store links` is on the planned command list. `brain search`, `brain explain` and
// `brain context` are not: the list has `search`, `explain` and `context`, which
// ask the graph of one store.)
//
// askBrain is the part of the command `ask` (the link to the LLM, commands/models.mjs) for
// several open stores: the context comes from the brain.

import '../../graph/brain.mjs';
import { LEFT_TEXT, NO_WORDS, PART_WORDS } from '../../graph/words.mjs';
import { callModel, wireBody } from '../../server/model-link.mjs';
import { LIMIT, MAIN_LINE as LINE, WHO, arg, opt, table } from './kit.mjs';

export const GROUP = { name: 'brain', title: 'The main knowledge base over several stores' };

const IN = opt('in', 'text', 'only this store of the company: its name on the list of stores (orchard store list); an archived store is looked at only when it is named here. Without it, every store that is open here (--with FOLDER) and not archived');
const ASK = { group: 'brain', who: WHO.key, store: 'write', key: true };
const SOURCES_SENT = 400;

function scope(input, more = {}) {
  const args = { line: input.line || 'main', ...more };
  if (input.in) args.store = input.in;
  if (input.limit) args.limit = input.limit;
  return args;
}

const where = (r) => `${r.store}: ${r.place}`;
const left = (n, what) => (n ? [`${n} more ${what} left out (a limit was reached).`] : []);
const clipped = (text, max = 100) => {
  const t = String(text || '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
const tableOf = (head, rows) => (rows.length ? table(head, rows) : []);

function searchText(d) {
  // An answer that stopped early says so, and never says "nothing found".
  const early = d.stopped ? ['The search stopped early: more files hold these words than one search looks at. There may be more: use a more exact word, or name a store.'] : [];
  // A store without an index of words: its text was not searched, and the answer says so.
  if (d.index === 'none') early.unshift(`${NO_WORDS} (${(d.noIndex || []).join(', ')})`);
  else if (d.index === 'partial') early.unshift(PART_WORDS);
  if (!d.rows.length) return early.length ? early.join('\n') : 'Nothing found that you may read.';
  const lines = table(['store', 'piece', 'kind', 'line', 'found by', 'rank in its store'], d.rows.map((r) => [r.store, r.place, r.kind, r.line, r.why.join(', '), `${r.rank} (${r.pos}.)`]));
  for (const r of d.rows) if (r.text) lines.push(`  ${where(r)}${r.at ? `, line ${r.at}` : ''}${r.within ? `, in ${r.within.kind} "${r.within.name}"` : ''}: ${clipped(r.text, 160)}`);
  lines.push(`Stores looked through: ${d.stores.map((s) => `${s.store} (${s.storeKind}): ${s.found}`).join(', ')}.`);
  return [...lines, ...left(d.leftOut, 'results'), ...(d.leftOutText ? [LEFT_TEXT(d.leftOutText)] : []), ...early].join('\n');
}

const linkRows = (links) => tableOf(['from', 'line', 'as written', 'to', 'kind', 'how'], links.map((l) => [where(l.from), l.at, clipped(l.as, 40), `${where(l.to)} (${l.to.kind})`, l.kind, l.how]));

function explainText(d) {
  const n = d.node;
  const lines = [`${d.store}: ${n.place}  (store of the kind ${d.storeKind})`, `  ${n.kind}${n.exported ? ', exported' : ''}, lines ${n.line}-${n.endLine}${n.language ? `, ${n.language}` : ''}, layer ${d.layer}`, `  contract: ${n.sig || '-'}`, `  id ${n.id}, version ${n.version}, ${d.versions} version${d.versions === 1 ? '' : 's'}`, `  tags: ${d.tags.join(' ')}`];
  if (d.standsIn) lines.push(`  stands in: ${d.standsIn.place}`);
  if (d.holds.length) lines.push(`  holds: ${d.holds.map((h) => h.name).join(', ')}`);
  const inStore = (rows) => tableOf(['link', 'how', 'score', 'piece', 'line'], rows.map((l) => [l.kind, l.how, l.score, l.other.place, l.line === null ? '-' : l.line]));
  lines.push(d.uses.length ? `Uses, in its own store (${d.uses.length}):` : 'Uses nothing the graph of its store knows.');
  for (const row of inStore(d.uses)) lines.push(`  ${row}`);
  lines.push(d.usedBy.length ? `Used by, in its own store (${d.usedBy.length}):` : 'Nothing the graph of its store knows uses it.');
  for (const row of inStore(d.usedBy)) lines.push(`  ${row}`);
  lines.push(d.namedBy.length ? `Notes that name it (${d.namedBy.length}):` : 'No note you may read names it.');
  for (const row of linkRows(d.namedBy)) lines.push(`  ${row}`);
  if (d.names.length) {
    lines.push(`It names (${d.names.length}):`);
    for (const row of linkRows(d.names)) lines.push(`  ${row}`);
  }
  return [...lines, ...left(d.leftOut + d.linksLeftOut, 'links')].join('\n');
}

function linksText(d) {
  const head = d.piece ? `${where(d.piece)}: ${d.links.length} link${d.links.length === 1 ? '' : 's'} to other stores.` : `${d.links.length} link${d.links.length === 1 ? '' : 's'} between the stores ${d.stores.map((s) => s.store).join(', ') || '(none that you may read)'}.`;
  return [head, ...linkRows(d.links).map((row) => `  ${row}`), 'They are worked out now, from the names in each store; none is written into a store.', ...left(d.leftOut, 'links'), ...(d.more ? ['Not every note was looked through (a limit was reached).'] : [])].join('\n');
}

function contextText(d) {
  if (d.empty) return 'Nothing that you may read matches, so no context was made.';
  return `${d.text}${d.text.endsWith('\n') ? '' : '\n'}(${d.pieces.length} pieces and ${d.notes.length} notes from ${d.stores.map((s) => s.store).join(', ')}; ${d.bytes} bytes, ${d.tokens} of ${d.budget} tokens; the ${d.files} files they stand in hold ${d.rawBytes} bytes)`;
}

// The command `ask` with several stores open. args: { question, line, pieces, model?,
// budget? }, as the command made them. -> what the command returns, or null when the model
// is an outside one: an outside model gets files of a code store only, through the outbound
// check, so the command goes its way of one store.
export function askBrain(env, args) {
  const d = env.ask('brain.context', { question: args.question, line: args.line, pieces: args.pieces || [], forModel: true, ...(args.model ? { model: args.model } : {}), ...(args.budget ? { budget: args.budget } : {}) });
  if (!d.model) return { answered: false, sent: false, why: d.why, names: d.names };
  if (d.outside) return null;
  if (d.empty) return { answered: false, sent: false, why: 'empty', model: d.model.name, outside: false };
  const answer = callModel(d.model, wireBody(d.model.name, d.text, args.question));
  // The answer returns through the access rules: its sources are read again, each in its
  // own store.
  const seen = new Set();
  const sources = [];
  for (const s of [...d.pieces, ...d.notes]) {
    const key = `${s.store}\n${s.id}`;
    if (seen.has(key) || sources.length >= SOURCES_SENT) continue;
    seen.add(key);
    sources.push({ store: s.store, id: s.id });
  }
  const back = env.ask('brain.answer', { line: d.line, model: d.model.name, sources });
  if (!back.ok) return { answered: false, sent: true, why: back.why, model: d.model.name };
  return { answered: true, sent: true, model: d.model.name, kind: d.model.kind, answer, sources: back.sources.map((s) => ({ id: s.id, place: where(s), store: s.store })), context: { bytes: d.bytes, tokens: d.tokens, budget: d.budget, stores: d.stores.map((s) => s.store) } };
}

export const ROWS = [
  {
    ...ASK,
    name: 'brain search',
    summary: 'Search all the stores you may read at once: code, notes, product, design. A thing is found by its name and by a word inside its name: a heading "Release plan 2027" by "2027", a function findUserById by "user". A file is also found by the words of its running text (notes, Markdown, code, plain text): every word you give must stand somewhere in the same file, in any order and on any line, and the answer names the line, the heading or function it belongs to and a short piece of the line, with secrets masked. A thing whose name is what you asked for, or holds all your words, stands above a match in the text; a name that holds only some of several words (also a name that is just one of them) stands under it. Not looked at: hidden content, files larger than the setting graph.max_file_bytes, binary files. Every answer names its store. What you may not read is never ranked, counted or hinted at, and a store that does not know your key is not looked at; --under and --not-under only narrow that.',
    args: [arg('words', 'a name, a place (PATH::NAME), a few words, or a tag written #tag; leave it out to list a folder by tags', { need: false, many: true })],
    options: [IN, LINE, LIMIT, opt('tag', 'list', 'only pieces with this tag, such as kind:function, layer:api, language:markdown; give it once for each tag'), opt('under', 'text', 'only what stands under this folder, in every store (such as src or docs/guides)'), opt('not-under', 'list', 'leave out what stands under this folder, in every store (such as a copy of the project); give it once for each folder')],
    run(input, env) {
      const args = scope(input, { q: (input.words || []).join(' ') });
      if (input.tag && input.tag.length) args.tags = input.tag;
      if (input.under) args.under = input.under;
      if (input['not-under'] && input['not-under'].length) args.notUnder = input['not-under'];
      return env.ask('brain.search', args);
    },
    exit: (d) => (d.rows.length ? 0 : 2),
    text: searchText,
  },
  {
    ...ASK,
    name: 'brain explain',
    summary: 'See what one piece is, which store it is in, how it hangs together with the rest of that store, and which notes of the other stores name it.',
    args: [arg('piece', 'the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), the name of a note, or its name')],
    options: [IN, LINE],
    run: (input, env) => env.ask('brain.explain', scope(input, { piece: input.piece })),
    text: explainText,
  },
  {
    ...ASK,
    name: 'brain context',
    summary: 'Get the best allowed material around one or more pieces from all the stores you may read, inside one token budget: each part under the name of its store, with the notes that name the pieces. It says what was left out.',
    args: [arg('piece', 'a piece: its id (n_…), its place (PATH::NAME), the name of a note, or its name; give one to eight', { many: true })],
    options: [IN, LINE, opt('budget', 'number', 'the budget in tokens; a token is counted as 4 bytes (default 2000)')],
    run(input, env) {
      const args = scope(input, { pieces: input.piece });
      if (input.budget) args.budget = input.budget;
      return env.ask('brain.context', args);
    },
    exit: (d) => (d.empty ? 2 : 0),
    text: contextText,
  },
  {
    ...ASK,
    name: 'store links',
    group: 'stores',
    summary: 'See the links the main knowledge base found between two stores: a note of one store that names a piece of another. They are worked out on the server and never written into a store.',
    args: [arg('first', 'a store, by its name on the list: only its links (leave it out for the links between all open stores)', { need: false }), arg('second', 'a second store: only the links between the two', { need: false })],
    options: [LINE, LIMIT, opt('piece', 'list', 'only the links of this piece or note: its id (n_…), its place (PATH::NAME) or its name')],
    run(input, env) {
      const args = { line: input.line || 'main' };
      const names = [input.first, input.second].filter(Boolean);
      if (names.length) args.store = names;
      if (input.piece && input.piece.length) args.piece = input.piece[0];
      if (input.limit) args.limit = input.limit;
      return env.ask('brain.links', args);
    },
    exit: (d) => (d.links.length ? 0 : 2),
    text: linksText,
  },
];
