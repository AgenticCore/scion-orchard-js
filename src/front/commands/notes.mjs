// The commands of the notebook (everything is a command):
//   note links NOTE       what a note links to and names, and what links to it
//   note stale            the notes that name a piece whose contract changed
//   note search WORDS     search the notes, the tagged files and the words inside office files
//   tag add FILE TAG…     put tags (and a description) on any file, through a companion note
//   tag list [FILE]       the tags of one file, or every tag of the stores
//   tag find TAG          every file that carries a tag
//   file words FILE       the words that were read out of an office or media file
//
// The store of --store is the home store of the company; a further store (the notes store
// of a team, the design asset store) is opened beside it with --with FOLDER, and one of
// them is picked with --in NAME (its name on the list of stores). Without --in every store
// that is open is looked through, each behind its own access rules.
//
// Every command that reads goes through the server like every read (env.ask): checked
// there and written into the access log of the store the thing is in. `tag add` writes an
// ordinary file (the companion note, door/notebook.mjs) into the working folder and reads
// it into the store through the one door, like `orchard read --only`.
//
// (`note search` is not on the planned command list: the list has `tag find` for a tag and
// leaves the search over several stores to the main knowledge base. It is
// the command of the ask notes.search.)

import fs from 'node:fs';
import path from 'node:path';
import '../../graph/notes.mjs';
import { fail } from '../../base/errors.mjs';
import { isPath } from '../../base/paths.mjs';
import { companionOf, companionText, tagWord, targetOf } from '../../door/notebook.mjs';
import { LEFT_TEXT, NO_WORDS, PART_WORDS } from '../../graph/words.mjs';
import { loadState, stateFileOf } from '../../work/folder-state.mjs';
import { readFolder } from '../../work/read.mjs';
import { LIMIT, LINE, REASON, WHO, arg, day, opt, short, table } from './kit.mjs';

export const GROUP = { name: 'notes', title: 'Notes, tags and the words inside office files' };

const IN = opt('in', 'text', 'only this store of the company: its name on the list of stores (orchard store list). Without it, every store that is open here (--with FOLDER)');
const ASK = { group: 'notes', who: WHO.key, store: 'write', key: true };

// Only under a folder, or not under it: the same two options as in `search`. They only
// narrow what you may read.
const UNDER = opt('under', 'text', 'only what stands under this folder (such as docs or src/app)');
const NOT_UNDER = opt('not-under', 'list', 'leave out what stands under this folder (such as a copy of the project); give it once for each folder');

// What every ask of the notebook takes: the line, the one store that was picked, and the
// folders.
function scope(input, more = {}) {
  const args = { line: input.line || 'main', ...more };
  if (input.in) args.store = input.in;
  if (input.limit) args.limit = input.limit;
  if (input.under) args.under = input.under;
  if (input['not-under'] && input['not-under'].length) args.notUnder = input['not-under'];
  return args;
}

const where = (r) => `${r.store}: ${r.place}`;
const left = (n, what) => (n ? [`${n} more ${what} left out (a limit was reached).`] : []);
const clipped = (text, max = 100) => {
  const t = String(text || '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

function linksText(d) {
  const lines = [`${where(d.note)}${d.isNote ? '' : '  (not a note: it has no links of its own)'}`];
  if (d.otherNames.length) lines.push(`  other names: ${d.otherNames.join(', ')}`);
  if (d.tags.length) lines.push(`  tags: ${d.tags.map((t) => `#${t}`).join(' ')}`);
  const out = d.links.filter((l) => l.kind === 'note' || l.kind === 'missing' || l.kind === 'web');
  const names = d.links.filter((l) => l.kind === 'names');
  lines.push(out.length ? `Links to (${out.length}${d.missing ? `, ${d.missing} missing` : ''}):` : 'Links to nothing.');
  const endOf = (l) => (l.to ? `${where(l.to)}${l.headingMissing ? ' (the heading is not there)' : ''}` : l.kind === 'web' ? 'an address outside' : 'no note you may read');
  const outRows = out.map((l) => [l.kind === 'missing' ? 'MISSING' : l.kind, `${l.target}${l.as ? ` (shown as "${l.as}")` : ''}`, l.line, endOf(l)]);
  for (const row of out.length ? table(['', 'as written', 'line', 'ends at'], outRows) : []) lines.push(`  ${row}`);
  const shared = Array.isArray(d.shared) ? d.shared : [];
  lines.push(names.length ? `Names (${names.length}):` : shared.length ? 'Names no single piece of code.' : 'Names no piece of code you may read.');
  for (const row of names.length ? table(['as written', 'line', 'piece'], names.map((l) => [l.target, l.line, `${where(l.to)} (${l.to.kind})${l.why ? `: ${l.why}` : ''}`])) : []) lines.push(`  ${row}`);
  if (d.unnamed.length) lines.push(`  Code names that stand for no piece here: ${d.unnamed.join(', ')}`);
  // A bare name that several pieces share is tied to none of them.
  if (shared.length) {
    lines.push(`Not tied (${shared.length}): a name that several pieces share; name the file to tie it (\`src/a.js::name\`, or the file somewhere in the note):`);
    for (const row of table(['as written', 'line', 'pieces of that name'], shared.map((s) => [s.name, s.line, s.pieces]))) lines.push(`  ${row}`);
  }
  const back = d.back;
  lines.push(back.linkedBy.length ? `What links here (${back.linkedBy.length}):` : 'Nothing links here.');
  for (const row of back.linkedBy.length ? table(['note', 'line', 'the line'], back.linkedBy.map((l) => [where(l), l.at, clipped(l.text, 80)])) : []) lines.push(`  ${row}`);
  if (back.namedBy.length) {
    lines.push(`Notes that name it (${back.namedBy.length}); they appear in its context (orchard context):`);
    for (const row of table(['note', 'line', 'the line'], back.namedBy.map((l) => [where(l), l.at, clipped(l.text, 80)]))) lines.push(`  ${row}`);
  }
  if (back.notScanned) lines.push(`${back.notScanned} notes of the store were not looked through (a limit was reached).`);
  return [...lines, ...left(d.leftOut + back.leftOut, 'links')].join('\n');
}

const WHAT = { changed: 'its contract changed', removed: 'it was removed', renamed: 'it was renamed or moved' };

function staleText(d) {
  if (!d.rows.length) return `No note names a piece whose contract changed in the last ${d.changes} changes (${d.days} days) and was left as it is.`;
  const lines = [`${d.rows.length} note${d.rows.length === 1 ? ' names' : 's name'} a piece that changed and ${d.rows.length === 1 ? 'was' : 'were'} not brought up to date since:`];
  for (const r of d.rows) {
    lines.push(`  ${where(r)}, line ${r.at}: names \`${r.names}\``);
    lines.push(`      ${r.piece.store}: ${r.piece.place} (${r.piece.kind}): ${WHAT[r.what] || r.what} on ${day(r.when)} (${short(r.change)})`);
    if (r.what === 'changed') lines.push(`      was: ${clipped(r.before, 120)}`, `      now: ${clipped(r.after, 120)}`);
  }
  return [...lines, ...left(d.leftOut, 'notes')].join('\n');
}

function searchText(d) {
  // An answer that stopped early says so, and never says "nothing found".
  const early = d.stopped ? ['The search stopped early: more files hold these words than one search looks at. There may be more: use a more exact word, or name a store.'] : [];
  // A store without an index of words: its text was not searched, and the answer says so.
  if (d.index === 'none') early.unshift(`${NO_WORDS} (${(d.noIndex || []).join(', ')})`);
  else if (d.index === 'partial') early.unshift(PART_WORDS);
  if (!d.rows.length) return early.length ? early.join('\n') : 'Nothing found that you may read. In the text every word you give must stand in the same note; try fewer words.';
  const lines = [];
  for (const r of d.rows) {
    const linked = r.linkedBy ? `; ${r.linkedBy} note${r.linkedBy === 1 ? ' links' : 's link'} to it` : '';
    lines.push(`${where(r)}  (${r.kind}; found by ${r.why.join(', ')}${r.through ? `; through its companion note ${r.through}` : ''}${linked})`);
    if (r.text) lines.push(`    ${r.at ? `line ${r.at}${r.within ? `, under "${r.within.name}"` : ''}: ` : ''}${clipped(r.text, 200)}`);
  }
  return [...lines, ...left(d.leftOut, 'results'), ...(d.leftOutText ? [LEFT_TEXT(d.leftOutText)] : []), ...early].join('\n');
}

function tagsText(d) {
  if (d.file) {
    return [`${where(d.file)}`, d.tags.length ? `  tags: ${d.tags.map((t) => `#${t}`).join(' ')}` : '  It carries no tag.', ...(d.description ? [`  description: ${d.description}`] : []), ...(d.companion ? [`  through its companion note ${d.companion.path}`] : [])].join('\n');
  }
  if (d.tag !== undefined) {
    if (!d.rows.length) return `No file you may read carries the tag #${d.tag}.`;
    return [`#${d.tag}: ${d.rows.length} file${d.rows.length === 1 ? '' : 's'}`, ...table(['file', 'kind', 'tagged through', 'description'], d.rows.map((r) => [where(r), r.kind, r.through || 'itself', clipped(r.description || '-', 60)])).map((row) => `  ${row}`), ...left(d.leftOut, 'files')].join('\n');
  }
  if (!d.tags.length) return 'No tag in the notes you may read.';
  return [...table(['tag', 'files', 'stores'], d.tags.map((t) => [`#${t.tag}`, t.files, t.stores.join(', ')])), ...left(d.leftOut, 'tags'), ...(d.notScanned ? [`${d.notScanned} notes were not looked through (a limit was reached).`] : [])].join('\n');
}

function wordsText(d) {
  const lines = [`${where(d.file)}`];
  if (d.refused) return [...lines, `Refused, so none of its words are indexed: ${d.refused}`].join('\n');
  if (d.state !== 'read') return [...lines, `It was not read (${d.state}); none of its words are indexed.`].join('\n');
  if (d.masked) lines.push(`${d.masked} secret-looking value${d.masked === 1 ? ' was' : 's were'} masked before anything was indexed.`);
  if (!d.sections.length) lines.push('No words were found in it.');
  for (const s of d.sections) {
    lines.push(`${s.title}`);
    for (const l of s.lines) lines.push(`  ${l}`);
  }
  for (const p of d.problems) lines.push(`Note: ${p}`);
  return lines.join('\n');
}

// A path a person typed, as a path of the project inside the working folder.
function relOf(env, file) {
  const full = path.resolve(env.cwd, file);
  const inFolder = path.relative(env.folder, full);
  const rel = (inFolder && !inFolder.startsWith('..') && !path.isAbsolute(inFolder) ? inFolder : file).split(path.sep).join('/').replace(/^\.\//, '');
  if (!isPath(rel)) fail('USAGE', `"${String(file).slice(0, 120)}" is not a file of this working folder (${env.folder})`);
  return rel;
}

export const ROWS = [
  {
    ...ASK,
    name: 'note links',
    summary: 'See what a note links to and what links to it. A link to a note that is not there is shown as missing, never dropped. A design note that names a function appears in that function\'s AI context. A name in backticks with its file (`src/a.js::login`) or its owner (`User.login`) names that piece. A bare name (`login`) names a piece only when one piece of that name is there, or when the note names the file of one of them somewhere; a bare name that several pieces share is tied to none of them and is listed once, with how many pieces share it. --under and --not-under narrow the names and the notes that link here, never the links the note writes to other notes.',
    args: [arg('note', 'the note: its path, its name, one of its other names (the key "aliases"), or a piece of code (to see the notes that name it)')],
    options: [IN, LINE, UNDER, NOT_UNDER],
    run(input, env) {
      const args = scope(input, { note: input.note });
      return { ...env.ask('notes.links', args), back: env.ask('notes.backlinks', args) };
    },
    text: linksText,
  },
  {
    ...ASK,
    name: 'note stale',
    summary: 'List the notes that name a function whose inputs or outputs changed, so they can be brought up to date. The writer of such a note also gets a notice.',
    args: [],
    options: [IN, LINE, LIMIT],
    run: (input, env) => env.ask('notes.stale', scope(input)),
    exit: (d) => (d.rows.length ? 2 : 0),
    text: staleText,
  },
  {
    ...ASK,
    name: 'note search',
    summary: 'Search the notes, the tagged files and the words inside PowerPoint, Word and Excel files and the text fields of picture, film, sound and subtitle files. A note and a heading are found by their name and by a word inside it, and a note also by the words of its running text: every word you give must stand somewhere in the note, and the answer names the line, the heading it stands under and a short piece of the line. The order is fixed: (1) a name or a heading that is your words, (2) a name or a heading that holds all your words, (3) a note whose own name is one of your words, whole, (4) a match in the text of a note that other notes link to, more linking notes first, (5) the other matches in the text, the closer together your words stand the higher, (6) a heading or a note that holds only some of your words; then the path, so the same question gives the same order every time. Not looked at: hidden content, notes larger than the setting graph.max_file_bytes. What you may not read is never ranked, counted or hinted at (a note you may not read is not counted as a linking note); --under and --not-under only narrow that. A secret is masked before anything is indexed or shown.',
    args: [arg('words', 'words, the name of a note, or a tag written #tag', { need: false, many: true })],
    options: [IN, LINE, LIMIT, opt('tag', 'list', 'only what carries this tag (its own, or through its companion note); give it once for each tag'), UNDER, NOT_UNDER],
    run(input, env) {
      const args = scope(input, { q: (input.words || []).join(' ') });
      if (input.tag && input.tag.length) args.tags = input.tag;
      return env.ask('notes.search', args);
    },
    exit: (d) => (d.rows.length ? 0 : 2),
    text: searchText,
  },
  {
    name: 'tag add',
    group: 'notes',
    summary: 'Put a tag on any file, also a design file or a deck, through a small companion note beside it (deck.pptx.note.md). The note is an ordinary versioned file and goes into the store through the one door.',
    who: WHO.key,
    store: 'write',
    key: true,
    folder: true,
    args: [arg('file', 'the file in your working folder'), arg('tags', 'a tag, such as brand or area/launch; give one or more', { need: false, many: true })],
    options: [opt('about', 'text', 'a description of the file, in a sentence'), opt('line', 'text', 'the line the change goes to (default: the line the folder follows, or main)'), REASON],
    run(input, env) {
      const rel = relOf(env, input.file);
      if (targetOf(rel)) fail('USAGE', `"${rel}" is itself a companion note; name the file it stands beside`);
      const full = path.join(env.folder, ...rel.split('/'));
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) fail('UNKNOWN', `there is no file ${rel} in the working folder ${env.folder}`);
      const add = (input.tags || []).map(tagWord);
      if (!add.length && input.about === undefined) fail('USAGE', 'name at least one tag, or a description with --about');
      const beside = companionOf(rel);
      const noteFile = path.join(env.folder, ...beside.split('/'));
      const old = fs.existsSync(noteFile) ? fs.readFileSync(noteFile, 'utf8') : null;
      const made = companionText(old, { file: rel, add, about: input.about === undefined ? null : input.about });
      if (made.text !== old) fs.writeFileSync(noteFile, made.text);
      const state = loadState(stateFileOf(env.folder), env.store.id);
      const ref = input.line || state.line || 'main';
      const reason = input.reason || `tags of ${rel}: ${made.tags.map((t) => `#${t}`).join(' ')}`;
      const report = readFolder(env.store, env.folder, { signer: env.signer, ref, reason, now: env.now, only: [beside] });
      return { file: rel, note: beside, tags: made.tags, added: made.added, description: made.description, line: ref, state: report.state, changes: report.changes, held: report.held, masked: report.masked };
    },
    exit: (d) => (d.state === 'conflict' || d.held.length ? 2 : 0),
    text: (d) =>
      [
        `${d.file} carries: ${d.tags.map((t) => `#${t}`).join(' ') || '(no tag)'}${d.description ? `\n  description: ${d.description}` : ''}`,
        d.changes.length ? `The companion note ${d.note} went to the line "${d.line}" (${d.state}).` : `The companion note ${d.note} is as the line "${d.line}" holds it: nothing to offer (${d.state}).`,
        ...d.held.map((h) => `Not taken: ${h.path} (${h.why}). ${h.next || ''}`.trimEnd()),
        ...d.masked.map((m) => `A secret-looking value (${m.rule}) in ${m.path}, line ${m.line}, is stored masked.`),
      ].join('\n'),
  },
  {
    ...ASK,
    name: 'tag list',
    summary: 'See the tags of a file, or all tags of the stores that are open, each with the number of files you may read that carry it.',
    args: [arg('file', 'the file: its path or the name of a note; leave it out for every tag', { need: false })],
    options: [IN, LINE],
    run: (input, env) => env.ask('notes.tags', scope(input, input.file ? { file: input.file } : {})),
    text: tagsText,
  },
  {
    ...ASK,
    name: 'tag find',
    summary: 'Find every file that carries a tag: notes, and through their companion notes also decks, PDFs, images and films.',
    args: [arg('tag', 'the tag, with or without "#"')],
    options: [IN, LINE],
    run: (input, env) => env.ask('notes.tags', scope(input, { tag: input.tag })),
    exit: (d) => (d.rows.length ? 0 : 2),
    text: tagsText,
  },
  {
    ...ASK,
    name: 'file words',
    summary: 'See the words Orchard read out of a PowerPoint, Word or Excel file for search, slide by slide or sheet by sheet; or the text fields of a picture, film, sound or subtitle file (PNG text, JPEG EXIF, XMP and comment, MP4 and M4A tags and chapters, MP3 ID3, WAV INFO, FLAC and Ogg comments, the cues of .vtt and .srt). Nothing is seen or heard: only the text the format carries is read. A secret inside the text is masked first; a file that is not safe (a zip bomb, a path that leaves the archive) or not of its kind is refused and none of its words are indexed.',
    args: [arg('file', 'the path of the office file (.pptx, .docx, .xlsx) or media file (.png, .jpg, .mp4, .mp3, .wav, .flac, .ogg, .vtt, .srt, …) in the store')],
    options: [IN, LINE],
    run: (input, env) => env.ask('notes.words', scope(input, { file: input.file })),
    exit: (d) => (d.refused ? 2 : 0),
    text: wordsText,
  },
];
