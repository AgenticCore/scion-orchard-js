// THE READERS OF SHEETS, PICTURES, FILMS, SOUND AND SUBTITLES (graph/office.mjs for .xlsx,
// graph/media.mjs for the rest): the text the format carries is read, byte by byte, with no
// model. What is tested, through the commands "read", "graph build", "search", "brain
// search" and "file words", on tiny files that the test builds itself with Node only:
//   1. every kind is read and its words are found by "search" and by "brain search";
//   2. a secret-looking value in them is masked on intake: a binary file is held whole
//      (it is never rewritten), a subtitle file is stored with the value masked, and the
//      reader masks the value in its text all the same;
//   3. a file the asker may not read stays hidden: no path, no word, no count of it.
//
// The fixtures hold real headers and real metadata of their kind. The picture, film and
// sound data in them is the least each format allows (one grey pixel of PNG, no frames of
// sound in FLAC, …); a JPEG, an MP4 and an Ogg file hold their metadata parts only.
//
// Run: node --test test/graph/media-readers.test.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { mediaText } from '../../src/graph/media.mjs';
import { officeText } from '../../src/graph/office.mjs';
import { MASK } from '../../src/truth/secrets.mjs';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const bin = path.join(root, 'bin', 'orchard.mjs');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-media-'));
const keys = path.join(base, 'keys');
const store = path.join(base, 'store');
const folder = path.join(base, 'work');
// A value the scanner of the store takes for a key (the form of a cloud access key).
const SECRET = 'AKIAQUILLTESTVALUE01';

function run(args, who = 'owner', ok = true) {
  try {
    return execFileSync(process.execPath, ['--disallow-code-generation-from-strings', bin, ...args, '--key', who], {
      cwd: folder,
      env: { ...process.env, ORCHARD_KEYS: keys, ORCHARD_STORE: store, ORCHARD_FOLDER: folder },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    if (ok) throw new Error(`orchard ${args.join(' ')} failed:\n${err.stdout || ''}${err.stderr || ''}`);
    return err.stdout || '';
  }
}
// An answer (or "nothing found", which also carries a result); never a refusal or a fault.
function ask(args, who) {
  const out = JSON.parse(run([...args, '--line', 'work', '--json'], who, false));
  if (!out.result) throw new Error(`orchard ${args.join(' ')} gave no answer: ${JSON.stringify(out.error || out)}`);
  return out;
}

// ── tiny files of each kind, built with Node only ────────────────────────────

const u16be = (n) => Buffer.from([n >> 8, n & 0xff]);
const u32be = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u32le = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const bytes = (...parts) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.isBuffer(p) ? p : Buffer.from(p))));

// A zip container (packed with deflate), as an office file is.
function zip(files) {
  const locals = [];
  const centrals = [];
  let at = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text, 'utf8');
    const packed = deflateRawSync(data);
    const nb = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nb.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nb.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(head, nb, packed);
    centrals.push(central, nb);
    at += 30 + nb.length + packed.length;
  }
  const list = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, list, end]);
}

function xlsx({ sheet, shared, inline }) {
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="${sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`],
    ['xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="${NS}" count="2" uniqueCount="2"><si><t>Item</t></si><si><r><t>${shared}</t></r><r><t xml:space="preserve"> rich</t></r></si></sst>`],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>${inline}</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>1200</v></c><c r="C2"><f>B2*2</f><v>2400</v></c></row></sheetData></worksheet>`],
  ]);
}

const pngChunk = (type, data) => bytes(u32be(data.length), type, data, u32be(crc32(bytes(type, data))));
function png({ title, intl, packed }) {
  return bytes(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk('IHDR', bytes(u32be(1), u32be(1), [8, 0, 0, 0, 0])),
    pngChunk('tEXt', bytes('Title\0', title)),
    pngChunk('iTXt', bytes('Description\0', [0, 0], 'en\0', '\0', Buffer.from(intl, 'utf8'))),
    pngChunk('zTXt', bytes('Comment\0', [0], deflateSync(Buffer.from(packed, 'latin1')))),
    pngChunk('IDAT', deflateSync(Buffer.from([0, 128]))),
    pngChunk('IEND', Buffer.alloc(0)),
  );
}

function jpeg({ description, xmp, comment }) {
  // EXIF: a TIFF of little-endian order with one directory of two text fields.
  const desc = Buffer.from(`${description}\0`, 'latin1');
  const artist = Buffer.from('Test Artist\0', 'latin1');
  const dataAt = 8 + 2 + 2 * 12 + 4;
  const entry = (tag, value, offset) => bytes([tag & 0xff, tag >> 8], [2, 0], u32le(value.length), u32le(offset));
  const tiff = bytes('II', [0x2a, 0], u32le(8), [2, 0], entry(0x010e, desc, dataAt), entry(0x013b, artist, dataAt + desc.length), u32le(0), desc, artist);
  const exif = bytes('Exif\0\0', tiff);
  const xmpBody = bytes('http://ns.adobe.com/xap/1.0/\0', `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="Test Tool"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmp}</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta>`);
  const seg = (marker, body) => bytes([0xff, marker], u16be(body.length + 2), body);
  return bytes([0xff, 0xd8], seg(0xe1, exif), seg(0xe1, xmpBody), seg(0xfe, Buffer.from(comment, 'utf8')), [0xff, 0xd9]);
}

const box = (type, ...parts) => {
  const body = bytes(...parts);
  return bytes(u32be(8 + body.length), type, body);
};
function mp4({ brand = 'isom', title, comment, chapters }) {
  const data = (text) => box('data', u32be(1), u32be(0), Buffer.from(text, 'utf8'));
  const mvhd = box('mvhd', Buffer.alloc(12), u32be(1000), u32be(0), u32be(0x00010000), u16be(0x0100), Buffer.alloc(10), Buffer.alloc(36), Buffer.alloc(24), u32be(2));
  const hdlr = box('hdlr', Buffer.alloc(8), 'mdir', 'appl', Buffer.alloc(9));
  const ilst = box('ilst', box('\xa9nam', data(title)), box('\xa9cmt', data(comment)));
  const chpl = box('chpl', [1, 0, 0, 0], u32be(0), [chapters.length], ...chapters.map((c, k) => bytes(Buffer.from(BigInt(k * 10000000).toString(16).padStart(16, '0'), 'hex'), [Buffer.byteLength(c)], Buffer.from(c, 'utf8'))));
  return bytes(box('ftyp', brand.padEnd(4, ' '), u32be(512), 'isom', 'mp42'), box('moov', mvhd, box('udta', box('meta', u32be(0), hdlr, ilst), chpl)), box('mdat'));
}

function mp3({ title, artist, comment, oldTitle }) {
  const frame = (id, body) => bytes(id, u32be(body.length), [0, 0], body);
  const frames = bytes(frame('TIT2', bytes([0], title)), frame('TPE1', bytes([3], Buffer.from(artist, 'utf8'))), frame('COMM', bytes([0], 'eng', '\0', comment)));
  const size = frames.length;
  const syncsafe = [(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f];
  const v1 = Buffer.alloc(128);
  v1.write('TAG', 0, 'latin1');
  v1.write(oldTitle, 3, 'latin1');
  v1.write('Old Artist', 33, 'latin1');
  v1[127] = 255;
  // One MPEG-1 Layer III frame of silence (128 kbit/s, 44.1 kHz): 417 bytes.
  const sound = Buffer.alloc(417);
  sound.set([0xff, 0xfb, 0x90, 0x00]);
  return bytes('ID3', [3, 0, 0], syncsafe, frames, sound, v1);
}

function wav({ name, comment }) {
  const info = (id, text) => {
    const b = Buffer.from(`${text}\0`, 'utf8');
    return bytes(id, u32le(b.length), b, b.length % 2 ? [0] : []);
  };
  const list = bytes('INFO', info('INAM', name), info('ICMT', comment));
  const fmt = bytes(u16le(1), u16le(1), u32le(8000), u32le(8000), u16le(1), u16le(8));
  const body = bytes('WAVE', 'fmt ', u32le(fmt.length), fmt, 'data', u32le(2), [128, 128], 'LIST', u32le(list.length), list);
  return bytes('RIFF', u32le(body.length), body);
}
function u16le(n) {
  return Buffer.from([n & 0xff, n >> 8]);
}

const vorbis = (fields) => bytes(u32le(4), 'test', u32le(fields.length), ...fields.map((f) => bytes(u32le(Buffer.byteLength(f)), Buffer.from(f, 'utf8'))));
function flac({ title, comment }) {
  const info = Buffer.alloc(34);
  info.writeUInt16BE(4096, 0);
  info.writeUInt16BE(4096, 2);
  // 44100 Hz, 1 channel, 16 bits, 0 samples (no sound: a stream of length zero).
  info.writeBigUInt64BE((44100n << 44n) | (0n << 41n) | (15n << 36n), 10);
  const comments = vorbis([`TITLE=${title}`, `COMMENT=${comment}`]);
  return bytes('fLaC', [0, 0, 0, 34], info, [0x84, comments.length >> 16, (comments.length >> 8) & 0xff, comments.length & 0xff], comments);
}

// Ogg pages (with the check sum of Ogg: polynomial 0x04C11DB7, not reflected).
const OGG_TABLE = Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k += 1) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});
function oggPage(flags, seq, packet) {
  const lacing = [];
  let n = packet.length;
  while (n >= 255) {
    lacing.push(255);
    n -= 255;
  }
  lacing.push(n);
  const page = bytes('OggS', [0, flags], Buffer.alloc(8), u32le(7), u32le(seq), u32le(0), [lacing.length], lacing, packet);
  let crc = 0;
  for (const b of page) crc = ((crc << 8) ^ OGG_TABLE[((crc >>> 24) ^ b) & 0xff]) >>> 0;
  page.writeUInt32LE(crc, 22);
  return page;
}
function ogg({ title, comment }) {
  const id = bytes('\x01vorbis', u32le(0), [1], u32le(44100), u32le(0), u32le(128000), u32le(0), [0xb8, 1]);
  const tags = bytes('\x03vorbis', vorbis([`TITLE=${title}`, `COMMENT=${comment}`]), [1]);
  return bytes(oggPage(2, 0, id), oggPage(0, 1, tags));
}

const vtt = (word, extra = '') => `WEBVTT\n\nNOTE this note is not a cue: ignoredword\n\n00:00.000 --> 00:01.500 align:start\n<v Ann>The ${word} speaks</v>\n\nintro\n00:00:01.500 --> 00:00:03.000\n<b>second</b> line ${extra}\n`;
const srt = (word, extra = '') => `1\n00:00:00,000 --> 00:00:01,000\n<i>The ${word} line</i>\n\n2\n00:00:01,000 --> 00:00:02,000\nanother line ${extra}\n`;

// The files of each kind: their unique word (readable copy), and how they are built.
const KINDS = [
  ['sheet.xlsx', 'quillsheet', (w) => xlsx({ sheet: `Budget ${w}`, shared: w, inline: `${w}inline` })],
  ['picture.png', 'lanternpng', (w) => png({ title: w, intl: `${w} described`, packed: `${w} packed` })],
  ['photo.jpg', 'marblejpg', (w) => jpeg({ description: w, xmp: `${w} title`, comment: `${w} comment` })],
  ['film.mp4', 'harbormp', (w) => mp4({ title: w, comment: `${w} note`, chapters: [`${w} opening`, 'Ending'] })],
  ['song.m4a', 'tundram', (w) => mp4({ brand: 'M4A', title: w, comment: `${w} note`, chapters: [] })],
  ['track.mp3', 'emberid', (w) => mp3({ title: w, artist: `${w} band`, comment: `${w} said`, oldTitle: `${w}old` })],
  ['sound.wav', 'meadowwav', (w) => wav({ name: w, comment: `${w} recorded` })],
  ['music.flac', 'prairieflac', (w) => flac({ title: w, comment: `${w} mastered` })],
  ['voice.ogg', 'canyonogg', (w) => ogg({ title: w, comment: `${w} spoken` })],
  ['talk.vtt', 'velvetcue', (w) => Buffer.from(vtt(w))],
  ['talk.srt', 'saffronsrt', (w) => Buffer.from(srt(w))],
];
const deniedWord = (w) => `${w}hidden`;
const leakWord = (w) => `${w}leak`;
const TEXT_KINDS = new Set(['talk.vtt', 'talk.srt']);
// A copy of each kind with the secret in its text.
const LEAKS = {
  'sheet.xlsx': (w) => xlsx({ sheet: 'Keys', shared: w, inline: `key ${SECRET}` }),
  'picture.png': (w) => png({ title: w, intl: `key ${SECRET}`, packed: 'plain' }),
  'photo.jpg': (w) => jpeg({ description: w, xmp: 'plain', comment: `key ${SECRET}` }),
  'film.mp4': (w) => mp4({ title: w, comment: `key ${SECRET}`, chapters: [] }),
  'song.m4a': (w) => mp4({ brand: 'M4A', title: w, comment: 'plain', chapters: [`key ${SECRET}`] }),
  'track.mp3': (w) => mp3({ title: w, artist: 'plain', comment: `key ${SECRET}`, oldTitle: 'old' }),
  'sound.wav': (w) => wav({ name: w, comment: `key ${SECRET}` }),
  'music.flac': (w) => flac({ title: w, comment: `key ${SECRET}` }),
  'voice.ogg': (w) => ogg({ title: w, comment: `key ${SECRET}` }),
  'talk.vtt': (w) => Buffer.from(vtt(w, `key ${SECRET}`)),
  'talk.srt': (w) => Buffer.from(srt(w, `key ${SECRET}`)),
};

let readAnswer = null;

before(() => {
  fs.mkdirSync(keys, { recursive: true });
  for (const [dir, make] of [['pub', (w, f) => f(w)], ['secret', (w, f) => f(deniedWord(w))]]) {
    fs.mkdirSync(path.join(folder, dir), { recursive: true });
    for (const [file, word, build] of KINDS) fs.writeFileSync(path.join(folder, dir, file), make(word, build));
  }
  fs.mkdirSync(path.join(folder, 'pub', 'leak'), { recursive: true });
  for (const [file, word] of KINDS) fs.writeFileSync(path.join(folder, 'pub', 'leak', file), LEAKS[file](leakWord(word)));
  run(['key', 'make', 'owner']);
  const made = run(['key', 'make', 'reader']);
  const readerPublic = /Its public key: ([0-9a-f]{64})/.exec(made)[1];
  run(['init', '--name', 'media', '--class', 'code']);
  readAnswer = JSON.parse(run(['read', '--line', 'work', '--reason', 'the media test reads its files', '--json'], 'owner', false));
  run(['graph', 'build', '--line', 'work']);
  run(['key', 'add', '--public', readerPublic, '--name', 'reader', '--person', 'reader']);
  run(['access', 'set', 'write', '--person', 'owner', '--reason', 'the owner writes everything']);
  run(['access', 'set', 'read', '--person', 'reader', '--path', 'pub', '--reason', 'the reader reads pub only']);
});

after(() => fs.rmSync(base, { recursive: true, force: true }));

test('each reader gives the text fields of its kind, without times, numbers or tags of style', () => {
  const textOf = (file, buf) => (file.endsWith('.xlsx') ? officeText(buf) : mediaText(buf, file));
  const expect = {
    'sheet.xlsx': ['# Sheet Budget quillsheet 1', 'Item | quillsheetinline', 'quillsheet rich | 1200 | 2400'],
    'picture.png': ['# PNG text', 'Title: lanternpng', 'Description: lanternpng described', 'Comment: lanternpng packed'],
    'photo.jpg': ['# EXIF', 'Description: marblejpg', 'Artist: Test Artist', '# XMP', 'title: marblejpg title', 'CreatorTool: Test Tool', '# JPEG comment', 'marblejpg comment'],
    'film.mp4': ['# MP4 tags', 'Title: harbormp', 'Comment: harbormp note', '# MP4 chapters', 'Chapter 1: harbormp opening', 'Chapter 2: Ending'],
    'song.m4a': ['Title: tundram', 'Comment: tundram note'],
    'track.mp3': ['# ID3 tags', 'Title: emberid', 'Artist: emberid band', 'Comment: emberid said', '# ID3v1 tag', 'Title: emberidold', 'Artist: Old Artist'],
    'sound.wav': ['# RIFF INFO', 'Title: meadowwav', 'Comment: meadowwav recorded'],
    'music.flac': ['# Vorbis comments', 'Title: prairieflac', 'Comment: prairieflac mastered'],
    'voice.ogg': ['# Vorbis comments', 'Title: canyonogg', 'Comment: canyonogg spoken'],
    'talk.vtt': ['# Cues 1', 'Ann: The velvetcue speaks', 'second line'],
    'talk.srt': ['# Cues 1', 'The saffronsrt line', 'another line'],
  };
  for (const [file, word, build] of KINDS) {
    const text = textOf(file, build(word));
    const lines = text.split('\n');
    for (const want of expect[file]) assert.ok(lines.includes(want), `${file}: the line "${want}" is in\n${text}`);
    assert.ok(!text.includes('#! refused'), `${file} is read, not refused:\n${text}`);
    assert.ok(!/-->|\d\d:\d\d[.,]\d{3}|<\/?[a-z]/i.test(text), `${file}: no time, arrow or tag of style is left:\n${text}`);
  }
  assert.ok(!mediaText(Buffer.from(vtt('x')), 'talk.vtt').includes('ignoredword'), 'a NOTE of WebVTT is no cue');
  // Not of its kind: refused with one line that says why; never a throw.
  assert.match(mediaText(Buffer.from('not a picture'), 'x.png'), /^#! refused: the file is not a PNG picture/);
  assert.match(mediaText(Buffer.from('hello'), 'x.vtt'), /^#! refused: the file is not a WebVTT file/);
  // A damaged file gives what was read before the damage, and says so.
  const cut = build => build.subarray(0, build.length - 40);
  assert.match(mediaText(cut(png({ title: 'a', intl: 'b', packed: 'c' })), 'x.png'), /#! the chunk/);
});

test('every kind is found by its words through "search" and "brain search"', () => {
  for (const [file, word] of KINDS) {
    for (const cmd of [['search'], ['brain', 'search']]) {
      const out = ask([...cmd, word], 'reader');
      const paths = (out.result.rows || []).map((r) => r.path);
      assert.ok(paths.includes(`pub/${file}`), `orchard ${cmd.join(' ')} ${word} finds pub/${file}; it found: ${JSON.stringify(paths)}`);
    }
  }
  // "file words" shows what was read, section by section.
  const words = ask(['file', 'words', 'pub/film.mp4'], 'reader').result;
  assert.ok(JSON.stringify(words).includes('harbormp opening'), JSON.stringify(words).slice(0, 400));
});

test('a secret in a binary file holds the whole file on intake; in a subtitle it is masked; no answer holds it', () => {
  const held = new Map();
  const walk = (v) => {
    if (!v || typeof v !== 'object') return;
    if (typeof v.path === 'string' && typeof v.why === 'string') held.set(v.path, v.why);
    for (const inner of Array.isArray(v) ? v : Object.values(v)) walk(inner);
  };
  walk(readAnswer.result.held);
  for (const [file] of KINDS) {
    const where = `pub/leak/${file}`;
    if (TEXT_KINDS.has(file)) assert.ok(!held.has(where), `${where} is a text: stored with the value masked, not held`);
    else assert.equal(held.get(where), file.endsWith('.xlsx') ? 'secret-in-office-file' : 'secret-in-media-file', `${where} is held on intake: ${JSON.stringify([...held])}`);
  }
  // The subtitle files are stored and found, with the value masked.
  for (const file of TEXT_KINDS) {
    const word = leakWord(KINDS.find((k) => k[0] === file)[1]);
    const out = ask(['brain', 'search', word], 'owner');
    assert.ok(out.result.rows.some((r) => r.path === `pub/leak/${file}`), `${word} finds pub/leak/${file}`);
    const words = JSON.stringify(ask(['file', 'words', `pub/leak/${file}`], 'owner').result);
    assert.ok(words.includes(MASK), `the words of pub/leak/${file} show the mask: ${words.slice(0, 300)}`);
  }
  // No answer of any kind holds the value.
  for (const [, word] of KINDS) {
    for (const cmd of [['search'], ['brain', 'search']]) assert.ok(!JSON.stringify(ask([...cmd, leakWord(word)], 'owner')).includes(SECRET), `${cmd.join(' ')} ${leakWord(word)} shows no secret`);
  }
  assert.ok(!JSON.stringify(ask(['search', 'akiaquilltestvalue01'], 'owner')).includes(SECRET), 'the value itself is no word of the index');
  // The reader masks it as well (a look-alike the owner accepted is masked here all the same).
  for (const [file, word] of KINDS) {
    const buf = LEAKS[file](leakWord(word));
    const text = file.endsWith('.xlsx') ? officeText(buf) : mediaText(buf, file);
    assert.ok(!text.includes(SECRET) && text.includes(MASK) && /#! masked: 1 secret-looking value/.test(text), `${file}: the reader masks the value:\n${text}`);
  }
});

test('a file the asker may not read stays hidden: no path, no word, no count', () => {
  for (const [file, word] of KINDS) {
    const hidden = deniedWord(word);
    // The owner finds the denied copy: it is really there.
    const owner = ask(['brain', 'search', hidden], 'owner');
    assert.ok(owner.result.rows.some((r) => r.path === `secret/${file}`), `the owner finds secret/${file} by ${hidden}`);
    for (const cmd of [['search'], ['brain', 'search']]) {
      const asked = ask([...cmd, hidden], 'reader');
      const text = JSON.stringify(asked);
      assert.equal((asked.result.rows || []).length, 0, `${cmd.join(' ')} ${hidden}: no row for the reader`);
      assert.ok(!text.includes('secret/'), `${cmd.join(' ')} ${hidden}: no path of the denied file`);
      assert.equal(asked.result.leftOut || 0, 0, `${cmd.join(' ')} ${hidden}: nothing counted as left out`);
      const readable = JSON.stringify(ask([...cmd, word], 'reader'));
      assert.ok(!readable.includes('secret/') && !readable.includes(hidden), `${cmd.join(' ')} ${word}: the readable answer names nothing denied`);
    }
  }
  const refused = JSON.parse(run(['file', 'words', 'secret/film.mp4', '--line', 'work', '--json'], 'reader', false));
  assert.ok(!JSON.stringify(refused).includes('harbormphidden'), 'the words of a denied file are not shown');
});
