// The reader for the words inside PowerPoint, Word and Excel files.
//
// THIS READER GETS BYTES, NOT TEXT. An office file is a zip container, so the build of the
// graph cannot hand it over as text. A reader that exports `fromBytes` is asked first
// (reader/index.mjs: readsBytes, textOfBytes):
//
//   fromBytes(bytes, { path }) -> text     the words of the file, ALREADY MASKED by the
//                                          secret scanner (graph/office.mjs says how the
//                                          container is read, what is refused, and the form
//                                          of the text)
//   read(text, { path })       -> the reading of THAT text (never of the file)
//   MAX_BYTES                  the largest file that is handed over
//
// So the offsets, the lines and the bodies of the pieces of an office file are those of the
// masked text, and nothing that was masked can reach the reading.
//
// WHAT IT FINDS
//   pieces  one piece of the kind 'heading' per section: a slide ("Slide 3"), the speaker
//           notes of a slide, a group of paragraphs of a document ("Document 2"), or a
//           group of rows of a sheet ("Sheet Budget 1"). Its
//           span is the section; its body changes when the words of the section change.
//   refs    of the kind 'ref', standing in their section: ONE PER WORD of a line (small
//           letters; each word once per line), with the whole masked line as evidence (a
//           line is at most 200 characters). The index of the graph keeps, for every name
//           of a ref, the files that hold it: that is how a search finds a file by a word
//           inside it (graph/notes.mjs, notes.search) without a second index.
//   problems  a file that was refused ("refused: …"), what was left out, and how many
//           values were masked.
//
// A word: letters and digits of any script, with "_", "-" and "'" inside; 2 to 60
// characters. The mask itself is no word. At most WORDS_MAX refs per file are made; the
// reading says when there were more. The links of the graph make nothing of these refs
// (graph/links.mjs resolves the languages of code only).

import { OFFICE_MAX_FILE, officeText } from '../office.mjs';
import { MASK } from '../../truth/secrets.mjs';
import { collector, clip } from './tokens.mjs';

export const LANGUAGE = 'office';
export const EXTENSIONS = ['.pptx', '.docx', '.xlsx'];
export const MAX_BYTES = OFFICE_MAX_FILE;
export const WORDS_MAX = 50000;

const WORD = /[\p{L}\p{N}][\p{L}\p{N}_'-]*/gu;

export function fromBytes(bytes) {
  return officeText(bytes);
}

// A word without the marks ' _ - at its end. (A plain loop: the pattern /['_-]+$/ starts
// again at every mark of a long run inside a word, such as a line of dashes between two
// letters, and took time that grew with the square of the run.)
function withoutEndMarks(word) {
  let end = word.length;
  while (end > 0 && (word[end - 1] === "'" || word[end - 1] === '_' || word[end - 1] === '-')) end -= 1;
  return end === word.length ? word : word.slice(0, end);
}

// The words of one line, each once, in small letters.
export function wordsOf(line) {
  const out = [];
  const seen = new Set();
  for (const m of String(line).replaceAll(MASK, ' ').toLowerCase().matchAll(WORD)) {
    const word = withoutEndMarks(m[0]);
    if (word.length < 2 || word.length > 60 || seen.has(word)) continue;
    seen.add(word);
    out.push(word);
  }
  return out;
}

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    readSections(source, c);
  } catch (err) {
    c.problem(0, `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  return c.done(null);
}

function readSections(source, c) {
  const sections = []; // { title, start, end, lines: [{ pos, text }] }
  let cur = null;
  let p = 0;
  while (p < source.length) {
    let e = source.indexOf('\n', p);
    if (e < 0) e = source.length;
    const raw = source.slice(p, e);
    if (raw.startsWith('#! ')) c.problem(p, raw.slice(3));
    else if (raw.startsWith('# ')) {
      if (cur) cur.end = p;
      cur = { title: clip(raw.slice(2).trim(), 150) || 'Section', start: p, end: source.length, lines: [] };
      sections.push(cur);
    } else if (raw.trim() !== '' && cur) cur.lines.push({ pos: p, text: raw });
    p = e + 1;
  }
  let made = 0;
  let more = 0;
  for (const s of sections) {
    const piece = c.piece({ kind: 'heading', name: s.title, qual: s.title, start: s.start, end: s.end, sig: s.title, exported: true });
    for (const line of s.lines) {
      for (const word of wordsOf(line.text)) {
        if (made >= WORDS_MAX) {
          more += 1;
          continue;
        }
        c.ref('ref', piece.qual, word, line.pos);
        made += 1;
      }
    }
  }
  if (more > 0) c.problem(source.length, `left out: ${more} words past the first ${WORDS_MAX} are not in the index`);
}
