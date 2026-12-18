// THE WORDS INSIDE POWERPOINT, WORD AND EXCEL FILES. Our own reader of the zip
// container and of the XML text runs of a `.pptx`, a `.docx` and a `.xlsx` file: built-in modules
// only (node:zlib for inflateRaw and the check sum), no library, no code of another tool.
//
//   officeText(bytes)      -> the words of the file as ONE TEXT, already masked. This text,
//                             and never the file, is what the reader of the graph reads
//                             (graph/reader/office-text.mjs), what the index of the graph is
//                             made of and what a context shows. It never throws.
//   officeSections(bytes)  -> { sections: [{ title, lines }], problems, masked }; refuses
//                             (throws an error with `refused: true`) what is not safe
//   readZip(bytes)         -> { names, has(name), read(name) }; the container alone
//   xmlParagraphs(xml)     -> [text]: the text runs of one XML part, paragraph by paragraph
//   maskText(text)         -> { text, masked }: every secret-looking value replaced by the mask
//   linesOf(paragraph)     -> [line]: a paragraph cut into lines of at most LINE_MAX characters
//   tidyWords(text)        -> one line of words (no control character, single spaces)
//   sectionsText(got)      -> the text handed on (below) of { sections, problems, masked }
//   the limits below
//
// ── EVERY FILE IS UNSAFE INPUT ───────────────────────────────────────────────
//
// An office file comes from anywhere. Nothing of it is believed before it was checked, and
// what does not pass is REFUSED AS A WHOLE: the file is then one node of the graph with no
// words, and the reason stands in the problems of its reading.
//
// The container (the central directory at the end of the file is the only list that is read):
//   - the file itself is at most OFFICE_MAX_FILE bytes (the build of the graph hands over
//     no larger one);
//   - at most ZIP_MAX_ENTRIES entries; a name is at most ZIP_MAX_NAME bytes of valid UTF-8;
//   - NO PATH THAT LEAVES THE ARCHIVE: a name with "..", ".", an empty part, a backslash, a
//     drive letter, a slash at the start or a zero byte is refused. (Nothing is ever written
//     to a disk here; the check holds all the same, so that a file that tries is not read.)
//   - two entries with the same name (letter case not counted), two entries that share
//     their packed bytes or overlap, an entry whose local header names another file, an
//     encrypted entry, a container in several parts and the 64-bit form are refused;
//   - only the entries that hold text are unpacked (the slides, the document; never a
//     picture or a film). Each is at most ZIP_MAX_ENTRY bytes unpacked, all of them together
//     at most ZIP_MAX_TOTAL;
//   - A BOMB IS REFUSED: an entry that says it unpacks to more than ZIP_MAX_RATIO times its
//     packed size (above ZIP_RATIO_FLOOR bytes), and an entry that unpacks to more than it
//     says: the unpacking stops at the size the entry names (maxOutputLength), so a bomb
//     never fills the memory. The size and the check sum must be the ones the entry names.
//
// The XML: no document type declaration is taken (a "<!DOCTYPE" or "<!ENTITY" refuses the
// file: that is where an entity bomb lives); only the five fixed entities and numbered
// characters are turned into text; the scanner is flat (no recursion, so no depth can
// break it); at most OFFICE_MAX_TEXT characters of text and OFFICE_MAX_SECTIONS sections
// are taken, and the reading says what was left out.
//
// ── A SECRET INSIDE A SLIDE IS MASKED BEFORE ANYTHING IS INDEXED ─────────────
//
// The text of each slide (and of each part of a document) is handed to the secret scanner
// of the store (truth/secrets.mjs, inspectSecrets) as one text, its paragraphs line by
// line, BEFORE it is cut into lines and before any word of it is seen by the reader. A
// value the scanner finds is replaced by its fixed mask. So no secret-looking value is in
// the reading, in the index of names, in an evidence line, in a search answer or in a
// context. Runs of one paragraph are joined first, so a value that the file splits over
// two runs is found. The limits of the scanner are its own (a pass phrase of plain words is
// not found); a look-alike the owner accepted for stored files is masked here all the same.
// The file itself is never rewritten: the door's scanner reads text files, and an office
// file is not one. So the intake of the door HOLDS an office file whose words hold a
// secret-looking value (door/intake.mjs, with officeSecrets below, handed in by a setter):
// such a file is not stored. The mask here still stands for every file that is in a store.
//
// ── THE TEXT THAT IS HANDED ON ───────────────────────────────────────────────
//
//   # Slide 1                 a section: a slide, the speaker notes of a slide, or a group
//   the words of a paragraph  of paragraphs of a document ("Document 1", "Document 2", …:
//   more words                at most GROUP_CHARS characters each)
//   # Slide 2
//   #! refused: why           a line that starts with "#! " is a problem of the reading
//
// A line of words is at most LINE_MAX characters (a longer paragraph is cut at a space), so
// that a whole line fits into the evidence of a ref. A line of words that starts with "#"
// gets a space in front. The text is a pure function of the bytes of the file.
//
// What is read: `ppt/slides/slideN.xml` and `ppt/notesSlides/notesSlideN.xml`;
// `word/document.xml`, the footnotes, the end notes, the comments, the headers and the
// footers; the sheets of a workbook (below). What is not: text inside pictures, charts,
// embedded files, deleted text of a tracked change, the properties of the file. PDFs are
// not read.
//
// A WORKBOOK (.xlsx): one section per sheet, in the order of `xl/workbook.xml`, titled
// "Sheet NAME" (the name as the workbook gives it, masked like the words), and grouped like
// a document ("Sheet NAME 1", "Sheet NAME 2", … at most GROUP_CHARS characters each). A
// line is one row: the text of its cells, joined by " | ". A cell gives its shared string
// (`xl/sharedStrings.xml`), its inline string, or its stored value (a number, a yes/no, the
// result of a formula); a formula itself, a style and a phonetic reading are not read. A
// sheet is found through `xl/_rels/workbook.xml.rels`; a workbook without that list gives
// its `xl/worksheets/sheetN.xml` in their order, named "N". A sheet that is named but not
// in the container is a problem of the reading, not a refusal.

import { crc32, inflateRawSync } from 'node:zlib';
import { setOfficeScanner } from '../door/intake.mjs';
import { inspectSecrets } from '../truth/secrets.mjs';

export const OFFICE_FORMAT = 1;
export const OFFICE_MAX_FILE = 64 * 1024 * 1024;
export const ZIP_MAX_ENTRIES = 5000;
export const ZIP_MAX_NAME = 512;
export const ZIP_MAX_ENTRY = 16 * 1024 * 1024;
export const ZIP_MAX_TOTAL = 64 * 1024 * 1024;
export const ZIP_MAX_RATIO = 200;
export const ZIP_RATIO_FLOOR = 1024 * 1024;
export const OFFICE_MAX_TEXT = 4 * 1024 * 1024;
export const OFFICE_MAX_SECTIONS = 2000;
export const LINE_MAX = 200;
export const GROUP_CHARS = 1000;

const END_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function refuse(why) {
  const err = new Error(why);
  err.refused = true;
  throw err;
}

// A name of an entry for a message: short, and with no control character in it.
const shownName = (name) => String(name).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 80);

function checkName(name) {
  const shown = shownName(name);
  if (name.includes('\0')) refuse(`the entry "${shown}" has a zero byte in its name`);
  if (name.includes('\\')) refuse(`the entry "${shown}" has a backslash in its name`);
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) refuse(`the entry "${shown}" names a place outside the archive`);
  const parts = name.split('/');
  // A folder entry ends in "/": its last part is empty and that is the only empty part.
  if (parts[parts.length - 1] === '') parts.pop();
  for (const part of parts) {
    if (part === '..' || part === '.' || part === '') refuse(`the path of the entry "${shown}" leaves the archive`);
  }
}

// The container. Refuses what is not safe (see the header); reads nothing but the list.
export function readZip(bytes) {
  if (!(bytes instanceof Uint8Array)) refuse('there are no bytes to read');
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = buf.length;
  if (n > OFFICE_MAX_FILE) refuse(`the file is larger than ${OFFICE_MAX_FILE} bytes`);
  if (n < 22) refuse('the file is too short to be a zip container');
  // The end record: the last one whose comment ends exactly at the end of the file.
  let end = -1;
  const lowest = Math.max(0, n - 22 - 65535);
  for (let i = n - 22; i >= lowest; i -= 1) {
    if (buf.readUInt32LE(i) === END_SIG && i + 22 + buf.readUInt16LE(i + 20) === n) {
      end = i;
      break;
    }
  }
  if (end < 0) refuse('the file is not a zip container (it has no end record)');
  const count = buf.readUInt16LE(end + 10);
  const listSize = buf.readUInt32LE(end + 12);
  const listAt = buf.readUInt32LE(end + 16);
  if (buf.readUInt16LE(end + 4) !== 0 || buf.readUInt16LE(end + 6) !== 0 || buf.readUInt16LE(end + 8) !== count) refuse('the container is in several parts');
  if (count === 0xffff || listSize === 0xffffffff || listAt === 0xffffffff) refuse('the container is of the 64-bit form, which is not read');
  if (count > ZIP_MAX_ENTRIES) refuse(`the container has ${count} entries; at most ${ZIP_MAX_ENTRIES} are taken`);
  if (listAt + listSize !== end) refuse('the list of entries does not stand where the end record says');

  const entries = new Map();
  const lower = new Set();
  let p = listAt;
  for (let k = 0; k < count; k += 1) {
    if (p + 46 > end || buf.readUInt32LE(p) !== CENTRAL_SIG) refuse('the list of entries is damaged');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const packed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > end) refuse('the list of entries is damaged');
    if (nameLen === 0 || nameLen > ZIP_MAX_NAME) refuse(`an entry has a name of ${nameLen} bytes; at most ${ZIP_MAX_NAME} are taken`);
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    let name;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch {
      refuse('an entry has a name that is not UTF-8');
    }
    checkName(name);
    if (flags & 0x41) refuse(`the entry "${shownName(name)}" is encrypted`);
    if (packed === 0xffffffff || size === 0xffffffff || at === 0xffffffff || buf.readUInt16LE(p + 34) !== 0) refuse('the container is of the 64-bit form or in several parts, which is not read');
    const key = name.toLowerCase();
    if (lower.has(key)) refuse(`two entries are named "${shownName(name)}"`);
    lower.add(key);
    entries.set(name, { name, nameBytes, method, crc, packed, size, at, from: 0 });
    p = next;
  }
  if (p !== end) refuse('the list of entries is damaged');

  // The packed bytes of the entries: each behind its own local header, none inside another.
  const sorted = [...entries.values()].sort((a, b) => a.at - b.at);
  for (let k = 0; k < sorted.length; k += 1) {
    const e = sorted[k];
    const limit = k + 1 < sorted.length ? sorted[k + 1].at : listAt;
    if (e.at + 30 > limit || buf.readUInt32LE(e.at) !== LOCAL_SIG) refuse(`the entry "${shownName(e.name)}" does not stand where the list says (or two entries share their bytes)`);
    const nameLen = buf.readUInt16LE(e.at + 26);
    const extraLen = buf.readUInt16LE(e.at + 28);
    e.from = e.at + 30 + nameLen + extraLen;
    if (e.from + e.packed > limit) refuse(`the bytes of the entry "${shownName(e.name)}" run into the next entry`);
    if (nameLen !== e.nameBytes.length || !buf.subarray(e.at + 30, e.at + 30 + nameLen).equals(e.nameBytes)) refuse(`the entry "${shownName(e.name)}" carries another name in front of its bytes`);
  }

  let total = 0;
  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    // The unpacked bytes of one entry, or null when there is no such entry.
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const shown = shownName(name);
      if (e.method !== 0 && e.method !== 8) refuse(`the entry "${shown}" is packed in a way that is not read`);
      if (e.size > ZIP_MAX_ENTRY) refuse(`the entry "${shown}" unpacks to ${e.size} bytes; at most ${ZIP_MAX_ENTRY} are taken`);
      if (total + e.size > ZIP_MAX_TOTAL) refuse(`the text entries of the file unpack to more than ${ZIP_MAX_TOTAL} bytes together`);
      if (e.size > ZIP_RATIO_FLOOR && e.size > e.packed * ZIP_MAX_RATIO) refuse(`the entry "${shown}" unpacks to more than ${ZIP_MAX_RATIO} times its packed size (a zip bomb)`);
      const raw = buf.subarray(e.from, e.from + e.packed);
      let out;
      if (e.method === 0) out = raw;
      else if (e.size === 0 && e.packed <= 2) out = Buffer.alloc(0);
      else {
        try {
          out = inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) });
        } catch {
          refuse(`the entry "${shown}" unpacks to more than it says, or its packed bytes are damaged (a zip bomb is refused)`);
        }
      }
      if (out.length !== e.size) refuse(`the entry "${shown}" does not have the size it names`);
      if (crc32(out) !== e.crc) refuse(`the entry "${shown}" does not have the check sum it names`);
      total += e.size;
      return out;
    },
  };
}

// ── the text runs of one XML part ────────────────────────────────────────────

const ENTITY = /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g;
const FIXED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function plain(text) {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY, (whole, word) => {
    if (word[0] !== '#') return FIXED[word];
    const code = word[1] === 'x' ? Number.parseInt(word.slice(2), 16) : Number.parseInt(word.slice(1), 10);
    if (!Number.isSafeInteger(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '';
    return String.fromCodePoint(code);
  });
}

// One line of words: no control character, single spaces, no space at the ends.
export const tidyWords = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();

// The end of the tag that starts at `lt`: the ">" that is not inside a quoted value.
function tagEnd(xml, lt) {
  let quote = '';
  for (let i = lt + 1; i < xml.length; i += 1) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

// The paragraphs of one part: the text of every `t` element (a:t of a slide, w:t of a
// document), joined per paragraph (the `p` element). A tab and a line break are a space.
// max: how many characters are taken; the answer says when there were more.
export function xmlParagraphs(xml, max = OFFICE_MAX_TEXT) {
  const out = [];
  let cur = '';
  let inText = false;
  let taken = 0;
  let more = false;
  const add = (text) => {
    if (taken >= max) {
      more = true;
      return;
    }
    const piece = text.length > max - taken ? text.slice(0, max - taken) : text;
    if (piece.length < text.length) more = true;
    taken += piece.length;
    cur += piece;
  };
  const close = () => {
    const line = tidyWords(cur);
    if (line) out.push(line);
    cur = '';
  };
  const n = xml.length;
  let i = 0;
  while (i < n && !more) {
    const lt = xml.indexOf('<', i);
    const stop = lt < 0 ? n : lt;
    if (inText && stop > i) add(plain(xml.slice(i, stop)));
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) {
      const e = xml.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt + 9);
      if (inText) add(xml.slice(lt + 9, e < 0 ? n : e));
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<!', lt)) refuse('a part of the file holds a document type declaration, which is not taken');
    if (xml.startsWith('<?', lt)) {
      const e = xml.indexOf('?>', lt + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    const gt = tagEnd(xml, lt);
    if (gt < 0) break;
    const closing = xml[lt + 1] === '/';
    const selfClosing = xml[gt - 1] === '/';
    let k = lt + (closing ? 2 : 1);
    const from = k;
    while (k < gt && !/[\s/>]/.test(xml[k])) k += 1;
    const name = xml.slice(from, k);
    const local = name.slice(name.lastIndexOf(':') + 1);
    if (local === 't') inText = !closing && !selfClosing;
    else if (local === 'tab' || local === 'br' || local === 'cr') add(' ');
    else if (local === 'p' && (closing || selfClosing)) {
      close();
      inText = false;
    }
    i = gt + 1;
  }
  close();
  return { paragraphs: out, more };
}

function textOfPart(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder('utf-8').decode(bytes);
}

// ── a workbook (.xlsx) ───────────────────────────────────────────────────────

// The tags and the text between them of one XML part, flat (no recursion), with the same
// refusals as xmlParagraphs: onTag(local, tag, closing, selfClosing), onText(text). The
// text of a CDATA section is text; a comment and an instruction are skipped.
function xmlWalk(xml, onTag, onText) {
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    const stop = lt < 0 ? n : lt;
    if (stop > i) onText(plain(xml.slice(i, stop)));
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) {
      const e = xml.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt + 9);
      onText(xml.slice(lt + 9, e < 0 ? n : e));
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (xml.startsWith('<!', lt)) refuse('a part of the file holds a document type declaration, which is not taken');
    if (xml.startsWith('<?', lt)) {
      const e = xml.indexOf('?>', lt + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    const gt = tagEnd(xml, lt);
    if (gt < 0) break;
    const closing = xml[lt + 1] === '/';
    const selfClosing = xml[gt - 1] === '/';
    let k = lt + (closing ? 2 : 1);
    const from = k;
    while (k < gt && !/[\s/>]/.test(xml[k])) k += 1;
    const name = xml.slice(from, k);
    if (onTag(name.slice(name.lastIndexOf(':') + 1), xml.slice(lt, gt + 1), closing, selfClosing) === false) return;
    i = gt + 1;
  }
}

// The value of one attribute of a tag (its local name; any prefix), or null.
function attrOf(tag, local) {
  const re = /\s(?:[\w.-]+:)?([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of tag.matchAll(re)) if (m[1] === local) return plain(m[2] ?? m[3] ?? '');
  return null;
}

// The sheets of a workbook, in its order: [{ name, title, sheet: true }]. [] for a
// container that is no workbook (a .pptx, a .docx), so nothing changes for those.
function sheetsOf(zip) {
  if (!zip.has('xl/workbook.xml')) {
    return numbered(zip.names, /^xl\/worksheets\/sheet(\d{1,6})\.xml$/).map((s) => ({ name: s.name, title: `Sheet ${s.n}`, grouped: true, sheet: true }));
  }
  const targets = new Map();
  if (zip.has('xl/_rels/workbook.xml.rels')) {
    xmlWalk(textOfPart(zip.read('xl/_rels/workbook.xml.rels')), (local, tag, closing) => {
      if (local !== 'Relationship' || closing) return;
      const id = attrOf(tag, 'Id');
      const target = attrOf(tag, 'Target');
      if (id === null || target === null || target.includes('..') || target.includes('\\')) return;
      targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    }, () => {});
  }
  const out = [];
  const seen = new Set();
  let k = 0;
  xmlWalk(textOfPart(zip.read('xl/workbook.xml')), (local, tag, closing) => {
    if (local !== 'sheet' || closing) return;
    k += 1;
    const name = tidyWords(attrOf(tag, 'name') ?? '') || String(k);
    const id = attrOf(tag, 'id');
    const part = id !== null && targets.has(id) ? targets.get(id) : `xl/worksheets/sheet${k}.xml`;
    if (seen.has(part)) return;
    seen.add(part);
    out.push({ name: part, title: `Sheet ${name}`, grouped: true, sheet: true });
  }, () => {});
  return out;
}

// The shared strings of a workbook: [text] (the text of each item; a phonetic reading is
// not read). max: how many characters are taken.
function sharedStringsOf(zip, max) {
  const out = [];
  if (!zip.has('xl/sharedStrings.xml')) return out;
  let cur = '';
  let inText = false;
  let phonetic = 0;
  let taken = 0;
  xmlWalk(textOfPart(zip.read('xl/sharedStrings.xml')), (local, tag, closing, selfClosing) => {
    if (local === 'rPh') phonetic += closing ? -1 : selfClosing ? 0 : 1;
    else if (local === 't') inText = !closing && !selfClosing;
    else if (local === 'si' && (closing || selfClosing)) {
      out.push(tidyWords(cur));
      cur = '';
      if (taken >= max) return false;
    }
    return true;
  }, (text) => {
    if (!inText || phonetic > 0 || taken >= max) return;
    const piece = text.slice(0, max - taken);
    taken += piece.length;
    cur += piece;
  });
  return out;
}

// The rows of one sheet as lines: the text of its cells, joined by " | ". The same answer
// as xmlParagraphs: { paragraphs, more }.
function sheetRows(xml, shared, max) {
  const out = [];
  let cells = [];
  let cell = null; // { type, value, inline }
  let into = null; // 'v' | 't' (inside an inline string)
  let inline = false;
  let taken = 0;
  let more = false;
  const valueOf = (c) => {
    if (c.type === 's') {
      const at = Number.parseInt(c.value.trim(), 10);
      return Number.isSafeInteger(at) && at >= 0 && at < shared.length ? shared[at] : '';
    }
    if (c.type === 'inlineStr') return c.inline;
    if (c.type === 'b') return c.value.trim() === '1' ? 'TRUE' : c.value.trim() === '0' ? 'FALSE' : c.value;
    return c.value;
  };
  const row = () => {
    const line = cells.map((c) => tidyWords(c)).filter(Boolean).join(' | ');
    cells = [];
    if (!line) return;
    if (taken >= max) {
      more = true;
      return;
    }
    const piece = line.length > max - taken ? line.slice(0, max - taken) : line;
    if (piece.length < line.length) more = true;
    taken += piece.length;
    out.push(piece);
  };
  xmlWalk(xml, (local, tag, closing, selfClosing) => {
    if (more) return false;
    if (local === 'c') {
      if (!closing) cell = { type: attrOf(tag, 't') || 'n', value: '', inline: '' };
      if ((closing || selfClosing) && cell) {
        cells.push(valueOf(cell));
        cell = null;
      }
    } else if (local === 'v') into = !closing && !selfClosing && cell ? 'v' : null;
    else if (local === 'is') inline = !closing && !selfClosing;
    else if (local === 't') into = !closing && !selfClosing && cell && inline ? 't' : null;
    else if (local === 'row' && (closing || selfClosing)) row();
    return true;
  }, (text) => {
    if (!cell || !into) return;
    if (into === 'v') cell.value += text;
    else cell.inline += text;
  });
  row();
  return { paragraphs: out, more };
}

// The text of one part, paragraph by paragraph (a row of a sheet is a paragraph).
// shared: () -> the shared strings of a workbook (read once, when the first sheet asks).
function partParagraphs(zip, part, room, shared) {
  const bytes = zip.read(part.name);
  if (bytes === null) return { paragraphs: [], more: false, missing: true };
  if (part.sheet) return sheetRows(textOfPart(bytes), shared(), room);
  return xmlParagraphs(textOfPart(bytes), room);
}

// ── masking, and the lines ───────────────────────────────────────────────────

// The text with every secret-looking value replaced by the mask: { text, masked }.
export function maskText(text) {
  const bytes = Buffer.from(text, 'utf8');
  const seen = inspectSecrets(bytes);
  if (!seen.findings.length) return { text, masked: 0 };
  return { text: seen.mask().bytes.toString('utf8'), masked: seen.findings.length };
}

// A paragraph as lines of at most LINE_MAX characters, cut at a space where there is one.
export function linesOf(paragraph) {
  const out = [];
  let rest = paragraph;
  while (rest.length > LINE_MAX) {
    let cut = rest.lastIndexOf(' ', LINE_MAX);
    if (cut < LINE_MAX / 2) {
      cut = LINE_MAX;
      const last = rest.charCodeAt(cut - 1);
      if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
    }
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

const numbered = (names, pattern) => {
  const out = [];
  for (const name of names) {
    const m = pattern.exec(name);
    if (m) out.push({ name, n: m[1] === '' ? 0 : Number(m[1]) });
  }
  return out.sort((a, b) => a.n - b.n || (a.name < b.name ? -1 : 1));
};

// The parts of the container that hold words, in a fixed order: [{ name, title, grouped }].
function partsOf(zip) {
  const parts = [];
  for (const s of numbered(zip.names, /^ppt\/slides\/slide(\d{1,6})\.xml$/)) parts.push({ name: s.name, title: `Slide ${s.n}`, grouped: false });
  for (const s of numbered(zip.names, /^ppt\/notesSlides\/notesSlide(\d{1,6})\.xml$/)) parts.push({ name: s.name, title: `Speaker notes ${s.n}`, grouped: false });
  if (zip.has('word/document.xml')) parts.push({ name: 'word/document.xml', title: 'Document', grouped: true });
  for (const [file, title] of [['word/footnotes.xml', 'Footnotes'], ['word/endnotes.xml', 'End notes'], ['word/comments.xml', 'Comments']]) {
    if (zip.has(file)) parts.push({ name: file, title, grouped: true });
  }
  for (const s of numbered(zip.names, /^word\/header(\d{0,6})\.xml$/)) parts.push({ name: s.name, title: `Header${s.n ? ` ${s.n}` : ''}`, grouped: true });
  for (const s of numbered(zip.names, /^word\/footer(\d{0,6})\.xml$/)) parts.push({ name: s.name, title: `Footer${s.n ? ` ${s.n}` : ''}`, grouped: true });
  for (const sheet of sheetsOf(zip)) parts.push(sheet);
  return parts;
}

// The shared strings of a workbook, read once, when the first sheet asks for them.
function sharedOnce(zip) {
  let shared = null;
  return () => (shared ??= sharedStringsOf(zip, OFFICE_MAX_TEXT));
}

// The sections of an office file, masked. Refuses (an error with `refused: true`) a file
// that is not safe or not an office file of the two kinds.
export function officeSections(bytes) {
  const zip = readZip(bytes);
  const parts = partsOf(zip);
  if (!parts.length) refuse('the container holds no slide and no document (it is not a .pptx or .docx file)');
  const sections = [];
  const problems = [];
  let masked = 0;
  let room = OFFICE_MAX_TEXT;
  let cutText = false;
  let cutSections = 0;
  const shared = sharedOnce(zip);
  for (const part of parts) {
    if (room <= 0) {
      cutText = true;
      break;
    }
    const got = partParagraphs(zip, part, room, shared);
    if (got.missing) {
      problems.push(`a sheet named in the workbook is not in the container (${shownName(part.name)})`);
      continue;
    }
    if (got.more) cutText = true;
    if (!got.paragraphs.length) continue;
    // THE MASK COMES FIRST: the whole part as one text, a paragraph per line. (The title of
    // a sheet is a name from the file: it is masked with its words, as their first line.)
    const safe = maskText((part.sheet ? [part.title, ...got.paragraphs] : got.paragraphs).join('\n'));
    masked += safe.masked;
    room -= safe.text.length;
    const split = safe.text.split('\n');
    const title = part.sheet ? tidyWords(split.shift()).slice(0, 150) || 'Sheet' : part.title;
    const lines = [];
    for (const paragraph of split) for (const line of linesOf(tidyWords(paragraph))) lines.push(line);
    if (!lines.length) continue;
    const groups = [];
    if (!part.grouped) groups.push({ title, lines });
    else {
      let cur = [];
      let size = 0;
      for (const line of lines) {
        if (cur.length && size + line.length > GROUP_CHARS) {
          groups.push({ title: `${title} ${groups.length + 1}`, lines: cur });
          cur = [];
          size = 0;
        }
        cur.push(line);
        size += line.length;
      }
      if (cur.length) groups.push({ title: `${title} ${groups.length + 1}`, lines: cur });
    }
    for (const g of groups) {
      if (sections.length >= OFFICE_MAX_SECTIONS) cutSections += 1;
      else sections.push(g);
    }
  }
  if (cutText) problems.push(`left out: the text past ${OFFICE_MAX_TEXT} characters`);
  if (cutSections) problems.push(`left out: ${cutSections} sections past the first ${OFFICE_MAX_SECTIONS}`);
  return { sections, problems, masked };
}

// FOR THE INTAKE OF THE DOOR (door/intake.mjs): the secret-looking values in the words of
// an office file, as [{ rule, part }] (at most 20), found with the scanner options of the
// store (so a look-alike the owner accepted is not one). Never throws: a container that is
// refused as unsafe gives what was found until then. The door holds a file with a finding;
// it is handed over here because the door layer cannot import this one.
export function officeSecrets(bytes, scanOpts = {}) {
  const found = [];
  let room = OFFICE_MAX_TEXT;
  try {
    const zip = readZip(bytes);
    const shared = sharedOnce(zip);
    for (const part of partsOf(zip)) {
      if (room <= 0 || found.length >= 20) break;
      const got = partParagraphs(zip, part, room, shared);
      if (!got.paragraphs.length) continue;
      const text = (part.sheet ? [part.title, ...got.paragraphs] : got.paragraphs).join('\n');
      room -= text.length;
      for (const f of inspectSecrets(Buffer.from(text, 'utf8'), scanOpts).findings) found.push({ rule: f.rule, part: part.title });
    }
  } catch {
    // (not a container that is read: what was found until here stands)
  }
  return found.slice(0, 20);
}
setOfficeScanner(officeSecrets);

// The words of an office file as one text (see the header). Never throws: a file that is
// refused gives one line that says why.
export function officeText(bytes) {
  let got;
  try {
    got = officeSections(bytes);
  } catch (err) {
    const why = err && err.refused === true ? String(err.message) : 'the file could not be read as an office file';
    return `#! refused: ${tidyWords(why).slice(0, 180)}\n`;
  }
  return sectionsText(got);
}

// The text handed on (see the header) of { sections: [{ title, lines }], problems, masked }:
// the one form every reader of bytes gives (an office file here, a media file in
// graph/media.mjs), so graph/reader/office-text.mjs reads them all the same way.
export function sectionsText(got) {
  const lines = [];
  for (const s of got.sections) {
    lines.push(`# ${s.title}`);
    for (const line of s.lines) lines.push(line.startsWith('#') ? ` ${line}` : line);
  }
  if (got.masked) lines.push(`#! masked: ${got.masked} secret-looking value${got.masked === 1 ? ' was' : 's were'} masked before anything was indexed`);
  for (const p of got.problems) lines.push(`#! ${p}`);
  return `${lines.join('\n')}\n`;
}
