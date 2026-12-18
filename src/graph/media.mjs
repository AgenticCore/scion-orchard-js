// THE TEXT INSIDE PICTURES, FILMS, SOUND AND SUBTITLES. Our own readers of the text that
// a file of these kinds carries with it: built-in modules only (node:zlib to unpack), no
// library, no model. NOTHING IS SEEN OR HEARD: no picture is looked at and no sound is
// listened to. Only the text fields that the format itself holds are read, byte by byte,
// and the same bytes always give the same text.
//
//   mediaText(bytes, path)     -> the text of the file as ONE TEXT, already masked, in the
//                                 form of graph/office.mjs (sectionsText): "# Section" lines
//                                 and lines of words. Never throws.
//   mediaSections(bytes, path) -> { sections, problems, masked }; refuses (an error with
//                                 `refused: true`) a file that is not of its kind
//   mediaSecrets(bytes, scanOpts, path) -> [{ rule, part }]: for the intake of the door
//   MEDIA_EXTENSIONS, SUBTITLE_EXTENSIONS, the limits below
//
// WHAT IS READ, per kind (a field is a line "Label: text"):
//   .png          the text chunks: tEXt, zTXt (unpacked) and iTXt (unpacked when packed)
//   .jpg .jpeg    the comment (COM); the EXIF fields that hold text (the description, the
//                 maker, the model, the program, the artist, the copyright, the user
//                 comment and the Windows title, comment, author, key words and subject);
//                 the text of the XMP part (its element texts and attribute values)
//   .mp4 .m4a .m4v .mov
//                 the tags of the item list (moov/udta/meta/ilst: the title, the artist,
//                 the album, the comment, the description, … and free-form items), the
//                 QuickTime text fields of udta (©nam, ©cmt, …) and the chapter titles of a
//                 Nero chapter list (chpl)
//   .mp3          the ID3v2 tags (versions 2.2, 2.3, 2.4: the text frames, the comments,
//                 the user texts and the lyrics) and the ID3v1 tag at the end
//   .wav          the RIFF LIST/INFO texts (the name, the artist, the comment, …) and an
//                 ID3 tag in an "id3 " chunk
//   .flac         the Vorbis comments (and an ID3v2 tag in front of the stream)
//   .ogg .oga .opus
//                 the Vorbis comments of a Vorbis or Opus stream (its second packet)
//   .vtt .srt     the text of the cues, without the times, the numbers, the cue settings
//                 and the tags of style; a NOTE block of WebVTT is not taken
//
// ── EVERY FILE IS UNSAFE INPUT ───────────────────────────────────────────────
//   - the file is at most MEDIA_MAX_FILE bytes (the build of the graph hands no larger one);
//   - every length the file names is checked against the bytes that are there: a field
//     that runs past its box, chunk or segment ends the reading of that part, and the
//     reading says so;
//   - at most MEDIA_MAX_BOXES boxes, chunks, frames or pages are looked at, boxes are
//     nested at most MEDIA_MAX_DEPTH deep (a walk keeps its own list; no recursion);
//   - a packed text (zTXt, iTXt, an ID3 frame) is unpacked to at most MEDIA_MAX_FIELD bytes
//     (maxOutputLength: a bomb never fills the memory);
//   - at most MEDIA_MAX_TEXT characters of text and MEDIA_MAX_FIELDS fields are taken;
//   - the XML of XMP is read with the flat scanner of graph/office.mjs rules: a document
//     type declaration refuses that part.
// A part that is damaged is a problem of the reading; what was read before stands.
//
// ── A SECRET IS MASKED BEFORE ANYTHING IS INDEXED ────────────────────────────
// Each section is handed to the secret scanner of the store as one text, a field per line,
// before it is cut into lines (graph/office.mjs, maskText): no secret-looking value is in
// the reading, the index, an evidence line, an answer or a context. A picture, a film or a
// sound file is never rewritten: the intake of the door HOLDS one whose text holds a
// secret-looking value (door/intake.mjs, with mediaSecrets below). A subtitle file is a
// text: the door masks it in the stored bytes, like every text.

import { inflateSync } from 'node:zlib';
import { setMediaScanner } from '../door/intake.mjs';
import { inspectSecrets } from '../truth/secrets.mjs';
import { linesOf, maskText, sectionsText, tidyWords } from './office.mjs';

export const MEDIA_FORMAT = 1;
export const MEDIA_MAX_FILE = 64 * 1024 * 1024;
export const MEDIA_MAX_TEXT = 1024 * 1024;
export const MEDIA_MAX_FIELDS = 2000;
export const MEDIA_MAX_FIELD = 256 * 1024;
export const MEDIA_MAX_BOXES = 20000;
export const MEDIA_MAX_DEPTH = 8;
export const SUBTITLE_EXTENSIONS = ['.vtt', '.srt'];
export const MEDIA_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.mp4', '.m4a', '.m4v', '.mov', '.mp3', '.wav', '.flac', '.ogg', '.oga', '.opus'];

function refuse(why) {
  const err = new Error(why);
  err.refused = true;
  throw err;
}

const extOf = (path) => {
  const base = String(path || '').split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
};

const asBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

// ── the fields that were found ───────────────────────────────────────────────

// A list of sections, each a list of fields, with the bounds of the header.
function fieldsBook() {
  const sections = new Map(); // title -> [line]
  const problems = [];
  let fields = 0;
  let chars = 0;
  let cut = false;
  let steps = 0;
  return {
    problems,
    // One field: "Label: text" (or the text alone when it has no label).
    add(section, label, text) {
      const value = tidyWords(String(text ?? '').replace(/\0+$/, ''));
      if (!value) return;
      if (fields >= MEDIA_MAX_FIELDS || chars >= MEDIA_MAX_TEXT) {
        cut = true;
        return;
      }
      let line = label ? `${tidyWords(label)}: ${value}` : value;
      if (line.length > MEDIA_MAX_TEXT - chars) {
        line = line.slice(0, MEDIA_MAX_TEXT - chars);
        cut = true;
      }
      fields += 1;
      chars += line.length;
      if (!sections.has(section)) sections.set(section, []);
      sections.get(section).push(line);
    },
    problem(text) {
      if (problems.length < 20 && !problems.includes(text)) problems.push(text);
    },
    // One more box, chunk, frame or page looked at; false past the bound.
    step() {
      steps += 1;
      if (steps > MEDIA_MAX_BOXES) {
        cut = true;
        return false;
      }
      return true;
    },
    done() {
      if (cut) problems.push(`left out: what is past ${MEDIA_MAX_FIELDS} fields, ${MEDIA_MAX_TEXT} characters or ${MEDIA_MAX_BOXES} parts`);
      return { sections: [...sections.entries()].map(([title, lines]) => ({ title, lines })), problems };
    },
  };
}

// Text in one of the forms the formats use.
const latin1 = (b) => b.toString('latin1');
const utf8 = (b) => new TextDecoder('utf-8').decode(b);
function utf16(b, bigEndian = null) {
  let body = b;
  let be = bigEndian;
  if (body.length >= 2 && body[0] === 0xfe && body[1] === 0xff) {
    be = true;
    body = body.subarray(2);
  } else if (body.length >= 2 && body[0] === 0xff && body[1] === 0xfe) {
    be = false;
    body = body.subarray(2);
  }
  return new TextDecoder(be ? 'utf-16be' : 'utf-16le').decode(body.subarray(0, body.length - (body.length % 2)));
}

// Unpacks zlib bytes to at most MEDIA_MAX_FIELD bytes, or null.
function unpack(bytes) {
  try {
    return inflateSync(bytes, { maxOutputLength: MEDIA_MAX_FIELD });
  } catch {
    return null;
  }
}

// ── PNG ──────────────────────────────────────────────────────────────────────

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPng(buf, book) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) refuse('the file is not a PNG picture (it lacks the PNG signature)');
  let p = 8;
  while (p + 12 <= buf.length && book.step()) {
    const len = buf.readUInt32BE(p);
    const type = latin1(buf.subarray(p + 4, p + 8));
    if (len > buf.length - p - 12) {
      book.problem(`the chunk "${type.replace(/[^\x20-\x7e]/g, '?')}" runs past the end of the file`);
      return;
    }
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IEND') return;
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const z = data.indexOf(0);
      if (z > 0 && z < 80) {
        const key = latin1(data.subarray(0, z));
        if (type === 'tEXt') book.add('PNG text', key, latin1(data.subarray(z + 1)));
        else if (type === 'zTXt') {
          const out = data[z + 1] === 0 ? unpack(data.subarray(z + 2)) : null;
          if (out) book.add('PNG text', key, latin1(out));
          else book.problem(`the packed text "${key.slice(0, 40)}" could not be unpacked`);
        } else {
          const packed = data[z + 1] === 1;
          const lang = data.indexOf(0, z + 3);
          const trans = lang < 0 ? -1 : data.indexOf(0, lang + 1);
          if (trans < 0) book.problem(`the text "${key.slice(0, 40)}" is damaged`);
          else {
            const raw = data.subarray(trans + 1);
            const text = packed ? unpack(raw) : raw;
            if (text) book.add('PNG text', key, utf8(text));
            else book.problem(`the packed text "${key.slice(0, 40)}" could not be unpacked`);
          }
        }
      }
    }
    p += 12 + len;
  }
}

// ── JPEG: COM, EXIF, XMP ─────────────────────────────────────────────────────

const EXIF_TEXT = new Map([
  [0x010e, 'Description'],
  [0x010f, 'Make'],
  [0x0110, 'Model'],
  [0x0131, 'Software'],
  [0x013b, 'Artist'],
  [0x8298, 'Copyright'],
]);
const EXIF_WINDOWS = new Map([
  [0x9c9b, 'Title'],
  [0x9c9c, 'Comment'],
  [0x9c9d, 'Author'],
  [0x9c9e, 'Keywords'],
  [0x9c9f, 'Subject'],
]);
const EXIF_USER_COMMENT = 0x9286;
const EXIF_SUB_IFD = 0x8769;
const TIFF_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

function readExif(tiff, book) {
  if (tiff.length < 8) return;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) {
    book.problem('the EXIF part has no byte order');
    return;
  }
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const todo = [u32(4)];
  const seen = new Set();
  while (todo.length && book.step()) {
    const at = todo.shift();
    if (seen.has(at) || at < 8 || at + 2 > tiff.length) continue;
    seen.add(at);
    const count = u16(at);
    for (let k = 0; k < count && book.step(); k += 1) {
      const e = at + 2 + k * 12;
      if (e + 12 > tiff.length) {
        book.problem('the EXIF part is damaged');
        break;
      }
      const tag = u16(e);
      const type = u16(e + 2);
      const n = u32(e + 4);
      const size = (TIFF_SIZE[type] || 0) * n;
      const where = size <= 4 ? e + 8 : u32(e + 8);
      if (tag === EXIF_SUB_IFD && seen.size < MEDIA_MAX_DEPTH) {
        todo.push(u32(e + 8));
        continue;
      }
      const label = EXIF_TEXT.get(tag) || EXIF_WINDOWS.get(tag) || (tag === EXIF_USER_COMMENT ? 'User comment' : null);
      if (!label || !size || size > MEDIA_MAX_FIELD || where + size > tiff.length) continue;
      const value = tiff.subarray(where, where + size);
      if (EXIF_WINDOWS.has(tag)) book.add('EXIF', label, utf16(value, false));
      else if (tag === EXIF_USER_COMMENT) {
        const code = latin1(value.subarray(0, 8));
        const body = value.subarray(8);
        book.add('EXIF', label, code.startsWith('UNICODE') ? utf16(body, !le) : code.startsWith('ASCII') || code === '\0'.repeat(8) ? latin1(body) : '');
      } else book.add('EXIF', label, utf8(value));
    }
  }
}

// The text of an XMP packet: the text of its elements and the values of its attributes
// (not the name spaces). Flat; a document type declaration refuses the part.
function readXmp(xml, book) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    book.problem('the XMP part holds a document type declaration, which is not taken');
    return;
  }
  const decode = (t) => t.replace(/&(lt|gt|amp|quot|apos);/g, (_, w) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[w]);
  let i = 0;
  let last = '';
  while (i < xml.length && book.step()) {
    const lt = xml.indexOf('<', i);
    const stop = lt < 0 ? xml.length : lt;
    const text = decode(xml.slice(i, stop));
    if (text.trim()) book.add('XMP', last, text);
    if (lt < 0) break;
    const gt = xml.indexOf('>', lt);
    if (gt < 0) break;
    const tag = xml.slice(lt, gt + 1);
    if (!tag.startsWith('</') && !tag.startsWith('<?') && !tag.startsWith('<!')) {
      const name = /^<([\w:.-]+)/.exec(tag);
      const local = name ? name[1].slice(name[1].lastIndexOf(':') + 1) : '';
      if (local !== 'li' && local !== 'Alt' && local !== 'Seq' && local !== 'Bag') last = local;
      for (const m of tag.matchAll(/\s([\w.-]+):([\w.-]+)\s*=\s*"([^"]*)"/g)) {
        if (m[1] === 'xmlns' || m[1] === 'rdf' || m[1] === 'xml' || m[1] === 'x') continue;
        book.add('XMP', m[2], decode(m[3]));
      }
    }
    i = gt + 1;
  }
}

const XMP_HEAD = 'http://ns.adobe.com/xap/1.0/\0';

function readJpeg(buf, book) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) refuse('the file is not a JPEG picture (it lacks the start mark)');
  let p = 2;
  while (p + 4 <= buf.length && book.step()) {
    if (buf[p] !== 0xff) {
      book.problem('a segment of the JPEG file is damaged');
      return;
    }
    const marker = buf[p + 1];
    if (marker === 0xff) {
      p += 1;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return; // the end, or the picture data
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2;
      continue;
    }
    const len = buf.readUInt16BE(p + 2);
    if (len < 2 || p + 2 + len > buf.length) {
      book.problem('a segment of the JPEG file runs past the end of the file');
      return;
    }
    const data = buf.subarray(p + 4, p + 2 + len);
    if (marker === 0xfe) book.add('JPEG comment', '', utf8(data));
    else if (marker === 0xe1) {
      if (latin1(data.subarray(0, 6)) === 'Exif\0\0') readExif(data.subarray(6), book);
      else if (latin1(data.subarray(0, XMP_HEAD.length)) === XMP_HEAD) readXmp(utf8(data.subarray(XMP_HEAD.length)), book);
    }
    p += 2 + len;
  }
}

// ── MP4 / M4A: the item list, the QuickTime texts, the chapters ──────────────

// The names of the items of an item list (moov/udta/meta/ilst), as labels.
const ILST = new Map([
  ['©nam', 'Title'],
  ['©ART', 'Artist'],
  ['aART', 'Album artist'],
  ['©alb', 'Album'],
  ['©cmt', 'Comment'],
  ['desc', 'Description'],
  ['ldes', 'Long description'],
  ['©des', 'Description'],
  ['©gen', 'Genre'],
  ['©day', 'Date'],
  ['©wrt', 'Composer'],
  ['©too', 'Encoder'],
  ['©lyr', 'Lyrics'],
  ['©grp', 'Grouping'],
  ['cprt', 'Copyright'],
  ['©cpy', 'Copyright'],
  ['©aut', 'Author'],
  ['©inf', 'Information'],
  ['©key', 'Keywords'],
  ['©dir', 'Director'],
  ['©prd', 'Producer'],
  ['tvsh', 'Show'],
  ['tven', 'Episode'],
  ['tvnn', 'Network'],
  ['sonm', 'Sort title'],
  ['soar', 'Sort artist'],
  ['soal', 'Sort album'],
  ['keyw', 'Keywords'],
  ['catg', 'Category'],
]);
const CONTAINERS = new Set(['moov', 'udta', 'meta', 'ilst', 'trak', 'mdia', 'minf', 'stbl']);

// The boxes of one span: [{ type, from, to }] (the body), with the bound of the file.
function boxesOf(buf, from, to, book) {
  const out = [];
  let p = from;
  while (p + 8 <= to && book.step()) {
    let size = buf.readUInt32BE(p);
    const type = latin1(buf.subarray(p + 4, p + 8));
    let head = 8;
    if (size === 1) {
      if (p + 16 > to) break;
      const big = buf.readBigUInt64BE(p + 8);
      size = big > BigInt(to - p) ? to - p + 1 : Number(big);
      head = 16;
    } else if (size === 0) size = to - p;
    if (size < head || p + size > to) {
      book.problem(`the box "${type.replace(/[^\x20-\x7e©]/g, '?')}" runs past the box it is in`);
      break;
    }
    out.push({ type, from: p + head, to: p + size });
    p += size;
  }
  return out;
}

function ilstValue(buf, item, book) {
  // An item holds a "data" box: 4 bytes of type, 4 of language, then the value. Type 1 is
  // UTF-8, type 2 UTF-16 (big endian); other types (numbers, pictures) are not text.
  const out = [];
  for (const d of boxesOf(buf, item.from, item.to, book)) {
    if (d.type !== 'data' || d.to - d.from < 8) continue;
    const kind = buf.readUInt32BE(d.from) & 0xffffff;
    const body = buf.subarray(d.from + 8, d.to);
    if (kind === 1) out.push(utf8(body));
    else if (kind === 2) out.push(utf16(body, true));
  }
  return out;
}

function readMp4(buf, book) {
  if (buf.length < 8) refuse('the file is too short to be an MP4 file');
  const first = latin1(buf.subarray(4, 8));
  if (!['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip'].includes(first)) refuse('the file is not an MP4 file (it does not start with a box)');
  // The walk keeps its own list of boxes to open (no recursion), at most MEDIA_MAX_DEPTH deep.
  const todo = [{ from: 0, to: buf.length, depth: 0, parent: '' }];
  while (todo.length) {
    const span = todo.shift();
    for (const box of boxesOf(buf, span.from, span.to, book)) {
      if (box.type === 'meta') {
        // A "meta" box of the ISO form has 4 bytes of version and flags first (zero); the
        // QuickTime form has not: its first child box starts at once, and a box is never of
        // the size zero there.
        const iso = box.to - box.from >= 4 && buf.readUInt32BE(box.from) === 0;
        if (span.depth + 1 <= MEDIA_MAX_DEPTH) todo.push({ from: box.from + (iso ? 4 : 0), to: box.to, depth: span.depth + 1, parent: 'meta' });
      } else if (span.parent === 'ilst') {
        if (box.type === '----') {
          // A free-form item: its "name" box names it, its "data" box holds the text.
          let name = 'Item';
          for (const c of boxesOf(buf, box.from, box.to, book)) if (c.type === 'name' && c.to - c.from > 4) name = utf8(buf.subarray(c.from + 4, c.to));
          for (const v of ilstValue(buf, box, book)) book.add('MP4 tags', name, v);
        } else {
          const label = ILST.get(box.type);
          if (label) for (const v of ilstValue(buf, box, book)) book.add('MP4 tags', label, v);
        }
      } else if (span.parent === 'udta' && box.type === 'chpl') {
        readChapters(buf, box, book);
      } else if (span.parent === 'udta' && box.type.startsWith('©') && ILST.has(box.type)) {
        // A QuickTime text: 2 bytes of length, 2 of language, then the text (one or more).
        let p = box.from;
        while (p + 4 <= box.to) {
          const len = buf.readUInt16BE(p);
          if (p + 4 + len > box.to) break;
          book.add('MP4 tags', ILST.get(box.type), utf8(buf.subarray(p + 4, p + 4 + len)));
          p += 4 + len;
        }
      } else if (CONTAINERS.has(box.type) && span.depth + 1 <= MEDIA_MAX_DEPTH) {
        todo.push({ from: box.from, to: box.to, depth: span.depth + 1, parent: box.type });
      }
    }
  }
}

// A Nero chapter list: version and flags, (4 more bytes when the version is 1), the count,
// then per chapter 8 bytes of time, 1 byte of length and the title.
function readChapters(buf, box, book) {
  let p = box.from;
  if (p + 5 > box.to) return;
  const version = buf[p];
  p += 4;
  if (version !== 0) p += 4;
  if (p >= box.to) return;
  const count = buf[p];
  p += 1;
  for (let k = 0; k < count && p + 9 <= box.to; k += 1) {
    const len = buf[p + 8];
    if (p + 9 + len > box.to) {
      book.problem('the chapter list is damaged');
      return;
    }
    book.add('MP4 chapters', `Chapter ${k + 1}`, utf8(buf.subarray(p + 9, p + 9 + len)));
    p += 9 + len;
  }
}

// ── ID3 (MP3, and inside WAV and FLAC) ───────────────────────────────────────

const ID3_NAMES = new Map([
  ['TIT2', 'Title'],
  ['TT2', 'Title'],
  ['TIT1', 'Grouping'],
  ['TIT3', 'Subtitle'],
  ['TPE1', 'Artist'],
  ['TP1', 'Artist'],
  ['TPE2', 'Album artist'],
  ['TALB', 'Album'],
  ['TAL', 'Album'],
  ['TCOM', 'Composer'],
  ['TCON', 'Genre'],
  ['TCOP', 'Copyright'],
  ['TPUB', 'Publisher'],
  ['TENC', 'Encoded by'],
  ['TSSE', 'Encoder'],
  ['TYER', 'Year'],
  ['TDRC', 'Date'],
  ['TEXT', 'Lyricist'],
  ['COMM', 'Comment'],
  ['COM', 'Comment'],
  ['USLT', 'Lyrics'],
  ['ULT', 'Lyrics'],
  ['TXXX', 'User text'],
  ['TXX', 'User text'],
]);

// The text of an ID3 frame in its encoding (0 Latin-1, 1 UTF-16 with a mark, 2 UTF-16 big
// endian, 3 UTF-8), the parts split at their zero ends.
function id3Strings(enc, body) {
  const wide = enc === 1 || enc === 2;
  const parts = [];
  let start = 0;
  for (let i = 0; i <= body.length; i += wide ? 2 : 1) {
    const end = i >= body.length || (wide ? i + 1 < body.length && body[i] === 0 && body[i + 1] === 0 : body[i] === 0);
    if (!end) continue;
    const piece = body.subarray(start, Math.min(i, body.length));
    parts.push(enc === 0 ? latin1(piece) : enc === 3 ? utf8(piece) : utf16(piece, enc === 2 ? true : null));
    start = i + (wide ? 2 : 1);
  }
  return parts;
}

// Undoes the "unsynchronisation" of ID3 (a 0xFF 0x00 is a 0xFF).
function resync(b) {
  const out = [];
  for (let i = 0; i < b.length; i += 1) {
    out.push(b[i]);
    if (b[i] === 0xff && b[i + 1] === 0x00) i += 1;
  }
  return Buffer.from(out);
}

const syncsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

// Reads one ID3v2 tag at `at`; returns its whole size (0 when there is none).
function readId3v2(buf, at, book) {
  if (at + 10 > buf.length || latin1(buf.subarray(at, at + 3)) !== 'ID3') return 0;
  const major = buf[at + 3];
  const flags = buf[at + 5];
  const size = syncsafe(buf, at + 6);
  const whole = 10 + size + (flags & 0x10 ? 10 : 0);
  if (major < 2 || major > 4) {
    book.problem(`the ID3 tag has the version 2.${major}, which is not read`);
    return whole;
  }
  if (at + 10 + size > buf.length) {
    book.problem('the ID3 tag runs past the end of the file');
    return buf.length - at;
  }
  let body = buf.subarray(at + 10, at + 10 + size);
  if (flags & 0x80 && major < 4) body = resync(body);
  let p = 0;
  if (flags & 0x40) {
    // An extended header: its size counts itself in 2.4 (syncsafe), not in 2.3.
    if (body.length < 4) return whole;
    p = major === 4 ? syncsafe(body, 0) : body.readUInt32BE(0) + 4;
  }
  const idLen = major === 2 ? 3 : 4;
  const headLen = major === 2 ? 6 : 10;
  while (p + headLen <= body.length && book.step()) {
    const id = latin1(body.subarray(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break; // the padding
    const len = major === 2 ? body.readUIntBE(p + 3, 3) : major === 4 ? syncsafe(body, p + 4) : body.readUInt32BE(p + 4);
    const frameFlags = major === 2 ? 0 : body.readUInt16BE(p + 8);
    if (p + headLen + len > body.length) {
      book.problem(`the ID3 frame "${id}" runs past the end of the tag`);
      break;
    }
    let data = body.subarray(p + headLen, p + headLen + len);
    p += headLen + len;
    const label = ID3_NAMES.get(id) || (id[0] === 'T' && id !== 'TXXX' && id !== 'TXX' ? id : null);
    if (!label || !data.length) continue;
    // A frame of 2.4 may be packed, carry a length in front, or be unsynchronised by itself.
    if (major === 4) {
      if (frameFlags & 0x0001) data = data.subarray(4);
      if (frameFlags & 0x0002) data = resync(data);
      if (frameFlags & 0x0008) {
        const out = unpack(data);
        if (!out) {
          book.problem(`the packed ID3 frame "${id}" could not be unpacked`);
          continue;
        }
        data = out;
      }
      if (frameFlags & 0x0004) continue; // encrypted: not read
    } else if (major === 3 && frameFlags & 0x00c0) {
      if (frameFlags & 0x0040) continue; // encrypted
      const out = unpack(data.subarray(4));
      if (!out) continue;
      data = out;
    }
    const enc = data[0];
    if (enc > 3) continue;
    if (id === 'COMM' || id === 'COM' || id === 'USLT' || id === 'ULT') {
      const [desc, ...rest] = id3Strings(enc, data.subarray(4));
      book.add('ID3 tags', desc && desc.trim() ? `${label} (${desc})` : label, rest.filter(Boolean).join(' '));
    } else if (id === 'TXXX' || id === 'TXX') {
      const [desc, ...rest] = id3Strings(enc, data.subarray(1));
      book.add('ID3 tags', desc && desc.trim() ? desc : label, rest.filter(Boolean).join(' '));
    } else book.add('ID3 tags', label, id3Strings(enc, data.subarray(1)).filter(Boolean).join(' / '));
  }
  return whole;
}

function readId3v1(buf, book) {
  if (buf.length < 128) return;
  const t = buf.subarray(buf.length - 128);
  if (latin1(t.subarray(0, 3)) !== 'TAG') return;
  const field = (from, len) => latin1(t.subarray(from, from + len)).replace(/\0.*$/s, '');
  book.add('ID3v1 tag', 'Title', field(3, 30));
  book.add('ID3v1 tag', 'Artist', field(33, 30));
  book.add('ID3v1 tag', 'Album', field(63, 30));
  book.add('ID3v1 tag', 'Year', field(93, 4));
  book.add('ID3v1 tag', 'Comment', field(97, t[125] === 0 && t[126] !== 0 ? 28 : 30));
}

function readMp3(buf, book) {
  const head = readId3v2(buf, 0, book);
  const sync = buf.length > head + 1 && buf[head] === 0xff && (buf[head + 1] & 0xe0) === 0xe0;
  const tagEnd = buf.length >= 128 && latin1(buf.subarray(buf.length - 128, buf.length - 125)) === 'TAG';
  if (!head && !sync && !tagEnd) refuse('the file is not an MP3 file (it has no ID3 tag and no frame of sound at its start)');
  readId3v1(buf, book);
}

// ── WAV: RIFF LIST/INFO ──────────────────────────────────────────────────────

const RIFF_INFO = new Map([
  ['INAM', 'Title'],
  ['IART', 'Artist'],
  ['IPRD', 'Album'],
  ['ICMT', 'Comment'],
  ['ICOP', 'Copyright'],
  ['ICRD', 'Date'],
  ['IGNR', 'Genre'],
  ['ISFT', 'Software'],
  ['ISBJ', 'Subject'],
  ['IKEY', 'Keywords'],
  ['IENG', 'Engineer'],
  ['ITCH', 'Technician'],
  ['ISRC', 'Source'],
  ['ITRK', 'Track'],
]);

function readWav(buf, book) {
  if (buf.length < 12 || latin1(buf.subarray(0, 4)) !== 'RIFF' || latin1(buf.subarray(8, 12)) !== 'WAVE') refuse('the file is not a WAV file (it lacks RIFF and WAVE)');
  const end = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  let p = 12;
  while (p + 8 <= end && book.step()) {
    const id = latin1(buf.subarray(p, p + 4));
    const len = buf.readUInt32LE(p + 4);
    if (p + 8 + len > end) {
      book.problem(`the chunk "${id.replace(/[^\x20-\x7e]/g, '?')}" runs past the end of the file`);
      return;
    }
    if (id === 'LIST' && len >= 4 && latin1(buf.subarray(p + 8, p + 12)) === 'INFO') {
      let q = p + 12;
      const stop = p + 8 + len;
      while (q + 8 <= stop && book.step()) {
        const sub = latin1(buf.subarray(q, q + 4));
        const n = buf.readUInt32LE(q + 4);
        if (q + 8 + n > stop) {
          book.problem('the INFO list is damaged');
          break;
        }
        const label = RIFF_INFO.get(sub);
        if (label) book.add('RIFF INFO', label, utf8(buf.subarray(q + 8, q + 8 + n)));
        q += 8 + n + (n % 2);
      }
    } else if (id === 'id3 ' || id === 'ID3 ') readId3v2(buf.subarray(p + 8, p + 8 + len), 0, book);
    p += 8 + len + (len % 2);
  }
}

// ── Vorbis comments (FLAC, Ogg Vorbis, Opus) ─────────────────────────────────

function vorbisComments(b, book) {
  if (b.length < 8) return;
  let p = 0;
  const vendor = b.readUInt32LE(p);
  p += 4 + vendor;
  if (p + 4 > b.length) {
    book.problem('the Vorbis comments are damaged');
    return;
  }
  const count = b.readUInt32LE(p);
  p += 4;
  for (let k = 0; k < count && p + 4 <= b.length && book.step(); k += 1) {
    const len = b.readUInt32LE(p);
    if (p + 4 + len > b.length) {
      book.problem('the Vorbis comments are damaged');
      return;
    }
    const field = utf8(b.subarray(p + 4, p + 4 + len));
    p += 4 + len;
    const eq = field.indexOf('=');
    if (eq <= 0) continue;
    const key = field.slice(0, eq).toUpperCase();
    if (key === 'METADATA_BLOCK_PICTURE' || key === 'COVERART') continue; // a picture, not text
    book.add('Vorbis comments', key.charAt(0) + key.slice(1).toLowerCase().replaceAll('_', ' '), field.slice(eq + 1));
  }
}

function readFlac(buf, book) {
  const head = readId3v2(buf, 0, book);
  if (buf.length < head + 4 || latin1(buf.subarray(head, head + 4)) !== 'fLaC') refuse('the file is not a FLAC file (it lacks "fLaC")');
  let p = head + 4;
  while (p + 4 <= buf.length && book.step()) {
    const last = buf[p] & 0x80;
    const type = buf[p] & 0x7f;
    const len = buf.readUIntBE(p + 1, 3);
    if (p + 4 + len > buf.length) {
      book.problem('a block of the FLAC file runs past the end of the file');
      return;
    }
    if (type === 4) vorbisComments(buf.subarray(p + 4, p + 4 + len), book);
    p += 4 + len;
    if (last) return;
  }
}

// The second packet of the first stream of an Ogg file (the comments), from its pages.
function readOgg(buf, book) {
  if (buf.length < 27 || latin1(buf.subarray(0, 4)) !== 'OggS') refuse('the file is not an Ogg file (it lacks "OggS")');
  let p = 0;
  let serial = null;
  let packet = [];
  let packets = 0;
  let size = 0;
  while (p + 27 <= buf.length && packets < 2 && book.step()) {
    if (latin1(buf.subarray(p, p + 4)) !== 'OggS') {
      book.problem('a page of the Ogg file is damaged');
      return;
    }
    const segs = buf[p + 26];
    const s = buf.readUInt32LE(p + 14);
    const table = p + 27;
    if (table + segs > buf.length) return;
    let at = table + segs;
    for (let k = 0; k < segs; k += 1) {
      const len = buf[table + k];
      if (at + len > buf.length) {
        book.problem('a page of the Ogg file runs past the end of the file');
        return;
      }
      if (serial === null) serial = s;
      if (s === serial) {
        if (size + len > MEDIA_MAX_FIELD) {
          book.problem('the comments of the Ogg file are too long to be read');
          return;
        }
        packet.push(buf.subarray(at, at + len));
        size += len;
        if (len < 255) {
          packets += 1;
          if (packets === 2) {
            const b = Buffer.concat(packet);
            if (latin1(b.subarray(0, 7)) === '\x03vorbis') vorbisComments(b.subarray(7), book);
            else if (latin1(b.subarray(0, 8)) === 'OpusTags') vorbisComments(b.subarray(8), book);
            return;
          }
          packet = [];
          size = 0;
        }
      }
      at += len;
    }
    p = at;
  }
}

// ── subtitles (.vtt, .srt) ───────────────────────────────────────────────────

const CUE_TIME = /^\s*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}/;

// The words of a cue line: no tag of style (<b>, <c.name>, <00:01.000>, <v Name>), the
// fixed entities turned into text.
function cueWords(line) {
  return line
    .replace(/<v(?:\.[^\s>]*)?\s+([^>]*)>/g, '$1: ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(lt|gt|amp|nbsp|lrm|rlm);/g, (_, w) => ({ lt: '<', gt: '>', amp: '&', nbsp: ' ', lrm: '', rlm: '' })[w]);
}

function readSubtitles(text, ext, book) {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  if (ext === '.vtt' && !/^WEBVTT(?:[ \t].*)?$/.test(lines[0] || '')) refuse('the file is not a WebVTT file (its first line is not "WEBVTT")');
  let k = ext === '.vtt' ? 1 : 0;
  let cues = 0;
  while (k < lines.length && book.step()) {
    // A block: lines up to an empty line.
    const block = [];
    while (k < lines.length && lines[k].trim() === '') k += 1;
    while (k < lines.length && lines[k].trim() !== '') block.push(lines[k++]);
    if (!block.length) break;
    const timeAt = block.findIndex((l) => CUE_TIME.test(l));
    if (timeAt < 0) continue; // a NOTE, a STYLE, a REGION, or the header of WebVTT
    cues += 1;
    const words = block
      .slice(timeAt + 1)
      .map(cueWords)
      .join(' ');
    book.add(`Cues ${Math.floor((cues - 1) / 50) + 1}`, '', words);
  }
  if (!cues) book.problem('the file holds no cue');
}

// ── the sections of a file ───────────────────────────────────────────────────

const READ_BY = {
  '.png': readPng,
  '.jpg': readJpeg,
  '.jpeg': readJpeg,
  '.mp4': readMp4,
  '.m4a': readMp4,
  '.m4v': readMp4,
  '.mov': readMp4,
  '.mp3': readMp3,
  '.wav': readWav,
  '.flac': readFlac,
  '.ogg': readOgg,
  '.oga': readOgg,
  '.opus': readOgg,
};

// The fields of a file, not masked yet: { sections: [{ title, lines }], problems }.
function fieldsOf(bytes, path) {
  if (!(bytes instanceof Uint8Array)) refuse('there are no bytes to read');
  const buf = asBuffer(bytes);
  if (buf.length > MEDIA_MAX_FILE) refuse(`the file is larger than ${MEDIA_MAX_FILE} bytes`);
  const ext = extOf(path);
  const book = fieldsBook();
  if (SUBTITLE_EXTENSIONS.includes(ext)) readSubtitles(utf8(buf), ext, book);
  else if (READ_BY[ext]) {
    try {
      READ_BY[ext](buf, book);
    } catch (err) {
      if (err && err.refused === true) throw err;
      // (A length that the checks above did not catch: what was read stands.)
      book.problem('a part of the file is damaged; what was read before it stands');
    }
  } else refuse(`the file "${ext}" is not of a kind that is read`);
  return book.done();
}

// The sections of a file, masked. Refuses (an error with `refused: true`) what is not of
// its kind.
export function mediaSections(bytes, path) {
  const got = fieldsOf(bytes, path);
  const sections = [];
  let masked = 0;
  for (const s of got.sections) {
    // THE MASK COMES FIRST: the whole section as one text, a field per line.
    const safe = maskText(s.lines.join('\n'));
    masked += safe.masked;
    const lines = [];
    for (const field of safe.text.split('\n')) for (const line of linesOf(tidyWords(field))) lines.push(line);
    if (lines.length) sections.push({ title: s.title, lines });
  }
  return { sections, problems: got.problems, masked };
}

// The text of a file (see the header). Never throws: a file that is refused gives one line
// that says why.
export function mediaText(bytes, path) {
  let got;
  try {
    got = mediaSections(bytes, path);
  } catch (err) {
    const why = err && err.refused === true ? String(err.message) : 'the file could not be read';
    return `#! refused: ${tidyWords(why).slice(0, 180)}\n`;
  }
  return sectionsText(got);
}

// FOR THE INTAKE OF THE DOOR (door/intake.mjs): the secret-looking values in the text of a
// picture, film or sound file, as [{ rule, part }] (at most 20), found with the scanner
// options of the store. Never throws.
export function mediaSecrets(bytes, scanOpts = {}, path = '') {
  const found = [];
  try {
    for (const s of fieldsOf(bytes, path).sections) {
      for (const f of inspectSecrets(Buffer.from(s.lines.join('\n'), 'utf8'), scanOpts).findings) {
        found.push({ rule: f.rule, part: s.title });
        if (found.length >= 20) return found;
      }
    }
  } catch {
    // (not a file of its kind: nothing was found in it)
  }
  return found;
}
setMediaScanner(mediaSecrets);
