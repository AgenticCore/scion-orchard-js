// Marks: how a store recognises hidden text without keeping it.
//
// When content is hidden, its plain bytes leave the store. What stays are marks. Of each
// piece only a keyed mark is kept (base/hash.mjs, "mark" format 1); a mark is not the text
// and cannot be turned back into it. Four kinds:
//   - lines: every line of the text that is long enough to mean something.
//   - runs:  the bytes are cut into short runs (24 to 96 bytes) at places that depend only
//            on the bytes nearby, so a copy of the bytes inside another file is cut the
//            same way again (after a few dozen bytes). This also works for files that are
//            not text.
//   - words: five words in a row (letters and digits only), so that a copy with another
//            sign in front of every line (a comment, a quote, a bullet) is the same text.
//            About two in five of them are kept.
//   - paths: the paths at which the hidden content stood ("hidden paths").
//
// Before it is cut, the text is brought into one plain form, so that a copy in another
// dress is the same text: UTF-16 is read as text, a mark at the start is dropped, upper
// and lower case are the same, and any run of spaces, tabs and line ends is one space (for
// lines: the line ends are kept, and the spaces around a line are dropped).
//
// A file or record "holds hidden text" (the rule of the store):
//   - when it has ONE marked line, at any path; or
//   - when it stands at a hidden path and has ONE marked run, or ONE marked piece of
//     five words; or
//   - (on top of that rule) when it has at least three marked runs of one hidden content
//     and at least one in twenty of that content's runs, at any path. This catches a copy
//     that is not text, or text that was re-flowed into other lines.
//
// Everything of a hidden content is marked. So a file that shares a line with it (the
// licence text at its top, the lines of an older version) is refused from then on, and
// the leak detector names it. Nothing is left out by itself. The admin can name contents
// that stay ("keep"): what the hidden content shares with them is not marked. That is the
// admin's signed choice, written down with the hide; and before a hide, the door says
// which contents share lines with the one to hide (hidePlan in door/gray.mjs). Only the
// sweep of old deleted files keeps everything else by itself: it is a clean-up, and must
// not make a file that is in use unusable.
//
// What is not recognised, said plainly:
//   - the hidden text in other words, translated, or in another character set than
//     UTF-8 and UTF-16;
//   - a copy inside a packed, encoded or encrypted form (a zip, a gzip, base64, text with
//     escape signs inside its words, an image of the text), or with unseen characters or
//     other signs put inside its words;
//   - at a path that is not a hidden path: a piece of a line (less than a whole line of 20
//     characters), a line with something added to it (a comment sign in front, several
//     lines joined into one), and fewer than three runs of a content that is not text;
//   - at a hidden path: fewer than eight words of it in a row;
//   - text that the hidden content shares with a content the admin named as kept.
//
// Stored in the records of the store, append-only:
//   log "markkey"   one row: 32 random bytes, the key of this store's marks
//   log "marks"     key: the mark (24 hex letters); body: its group (4 bytes: one hidden
//                   content), then 0 for a run, 1 for a line, 2 for a path, 3 for words
// Never served to anyone, like every record of hidden content.

import { randomBytes } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { keyedMark } from '../base/hash.mjs';
import { GEAR } from '../storage/chunker.mjs';
import { logMemory } from './log-cache.mjs';
import { writerOf } from './record-writer.mjs';

const MIN = 24; // the shortest run that is marked
const MAX = 96;
const CUT_MASK = 0x1f; // a cut about every 32 bytes after the shortest run
const LINE_MIN = 20; // the shortest line (in its plain form) that is marked
const LINE_MAX = 4096;
const MARK_BYTES = 12;
const ENOUGH = 3;
const SHARE = 20; // one in twenty
const HOLDER_SHARE = 0.5; // another content with this share of the hidden text "holds" it
const RUN = 0;
const LINE = 1;
const PATH = 2;
const WORDS = 3;
const WORD_RUN = 5; // how many words in a row make one piece
const WINNOW = 4; // of every four word pieces in a row, at least one is marked
const KIND_NAMES = ['runs', 'lines', 'paths', 'words'];

// Which text form a stream of bytes has, judged by its first bytes:
// 'utf16le' | 'utf16be' | 'bytes' (UTF-8, or not text), and how many bytes of mark to skip.
function formOf(head) {
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) return { form: 'utf16le', skip: 2 };
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) return { form: 'utf16be', skip: 2 };
  if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return { form: 'bytes', skip: 3 };
  // No mark: UTF-16 text in a Western script has a zero in every second byte.
  const n = Math.min(head.length & ~1, 64);
  if (n >= 8) {
    let even = 0;
    let odd = 0;
    for (let i = 0; i < n; i += 2) {
      if (head[i] === 0 && head[i + 1] !== 0) even += 1;
      if (head[i + 1] === 0 && head[i] !== 0) odd += 1;
    }
    if (odd * 2 >= n * 0.8) return { form: 'utf16le', skip: 0 };
    if (even * 2 >= n * 0.8) return { form: 'utf16be', skip: 0 };
  }
  return { form: 'bytes', skip: 0 };
}

// Turns a stream of bytes into UTF-8 text bytes (UTF-16 is read as text; anything else is
// passed on as it is). push(part), end(); onText(bytes).
function asText(onText) {
  let head = Buffer.alloc(0);
  let form = null;
  let decoder = null;
  let carry = null; // one byte of a UTF-16 pair that has not come yet
  const feed = (part) => {
    if (form === 'bytes') {
      if (part.length) onText(part);
      return;
    }
    let bytes = carry ? Buffer.concat([carry, part]) : Buffer.from(part);
    carry = null;
    if (bytes.length & 1) {
      carry = Buffer.from(bytes.subarray(bytes.length - 1));
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    if (!bytes.length) return;
    if (form === 'utf16be') bytes = Buffer.from(bytes).swap16();
    const text = decoder.write(bytes);
    if (text) onText(Buffer.from(text, 'utf8'));
  };
  const decide = () => {
    const f = formOf(head);
    form = f.form;
    if (form !== 'bytes') decoder = new StringDecoder('utf16le');
    const rest = head.subarray(f.skip);
    head = null;
    feed(rest);
  };
  return {
    push(part) {
      if (form) feed(part);
      else {
        head = Buffer.concat([head, part]);
        if (head.length >= 64) decide();
      }
    },
    end() {
      if (!form) decide();
      if (decoder) {
        const text = decoder.end();
        if (text) onText(Buffer.from(text, 'utf8'));
      }
    },
  };
}

const isSpace = (b) => b === 32 || (b >= 9 && b <= 13);

// The plain form of one line: lower case, one space for every run of spaces and tabs, none
// around it.
function plainLine(bytes) {
  return bytes.toString('utf8').toLowerCase().replace(/\s+/g, ' ').trim();
}

// The plain form of a path, for a "hidden path".
const plainPath = (path) => path.normalize('NFC').toLowerCase();

// Cuts a stream of bytes into runs and lines, in the plain form. push(part) as often as
// needed, then end(). onPiece(kind, bytes): kind 0 = a run, 1 = a line; and, when
// opts.words is set, 3 = five words in a row (letters and digits only: whatever stands
// between words, a comment sign, a quote mark, a bullet, another line end, is left out).
export function pieceCutter(onPiece, opts = {}) {
  // Words.
  const wantWords = Boolean(opts.words);
  let word = [];
  const lastWords = [];
  const endWord = () => {
    if (!word.length) return;
    lastWords.push(Buffer.from(word).toString('latin1'));
    word = [];
    if (lastWords.length > WORD_RUN) lastWords.shift();
    if (lastWords.length === WORD_RUN) onPiece(WORDS, Buffer.from(lastWords.join(' '), 'latin1'));
  };
  const words = (part) => {
    for (let i = 0; i < part.length; i++) {
      const b = part[i];
      if ((b >= 48 && b <= 57) || (b >= 97 && b <= 122) || b >= 128) {
        if (word.length < 64) word.push(b);
      } else if (b >= 65 && b <= 90) {
        if (word.length < 64) word.push(b + 32);
      } else endWord();
    }
  };
  // Lines.
  let line = [];
  let lineLen = 0;
  const endLine = () => {
    if (lineLen >= LINE_MIN && lineLen <= LINE_MAX) {
      const text = plainLine(Buffer.concat(line));
      if ([...text].length >= LINE_MIN) onPiece(LINE, Buffer.from(text, 'utf8'));
    }
    line = [];
    lineLen = 0;
  };
  // Runs, over the bytes with case and spaces evened out.
  let pending = Buffer.alloc(0);
  let h = 0;
  let cut = 0;
  let scanned = 0;
  let anyRun = false;
  let spaceBefore = true; // spaces at the very start are dropped
  const runs = (folded) => {
    pending = pending.length ? Buffer.concat([pending, folded]) : folded;
    while (scanned < pending.length) {
      h = ((h << 1) + GEAR[pending[scanned]]) | 0;
      scanned += 1;
      const len = scanned - cut;
      if ((len >= MIN && (h & CUT_MASK) === 0) || len >= MAX) {
        onPiece(RUN, pending.subarray(cut, scanned));
        anyRun = true;
        cut = scanned;
        h = 0;
      }
    }
    if (cut > 0) {
      pending = Buffer.from(pending.subarray(cut));
      scanned -= cut;
      cut = 0;
    }
  };
  const text = asText((part) => {
    if (wantWords) words(part);
    let from = 0;
    for (let nl = part.indexOf(10, from); nl >= 0; nl = part.indexOf(10, from)) {
      if (lineLen <= LINE_MAX) {
        line.push(part.subarray(from, nl));
        lineLen += nl - from;
      }
      endLine();
      from = nl + 1;
    }
    if (from < part.length && lineLen <= LINE_MAX) {
      line.push(Buffer.from(part.subarray(from)));
      lineLen += part.length - from;
    }
    const folded = Buffer.allocUnsafe(part.length);
    let n = 0;
    for (let i = 0; i < part.length; i++) {
      const b = part[i];
      if (isSpace(b)) {
        if (!spaceBefore) folded[n++] = 32;
        spaceBefore = true;
      } else {
        folded[n++] = b >= 65 && b <= 90 ? b + 32 : b;
        spaceBefore = false;
      }
    }
    if (n) runs(folded.subarray(0, n));
  });
  return {
    push: (part) => text.push(part),
    end() {
      text.end();
      endLine();
      if (wantWords) endWord();
      if (pending.length >= MIN || (!anyRun && pending.length >= 8)) onPiece(RUN, pending);
      pending = Buffer.alloc(0);
    },
  };
}

// The key of the store's marks: the first row of the log "markkey". It is read from the
// log every time it is needed (one small read), so nothing that is remembered can stand in
// for it.
function markKey(store, make) {
  let row = store.records.at('markkey', 1);
  if (!row && make) {
    writerOf(store).append('markkey', 'key', randomBytes(32));
    row = store.records.at('markkey', 1);
  }
  return row ? Buffer.from(row.body) : null;
}

// Pre-computed 1-byte prefix for each kind (RUN=0, LINE=1, PATH=2, WORDS=3), so that the
// hot path of markOf does not allocate a new Buffer on every call.
const KIND_PREFIX = [0, 1, 2, 3].map((k) => Buffer.from([k]));
const markOf = (key, kind, piece) => keyedMark(key, Buffer.concat([KIND_PREFIX[kind], piece])).subarray(0, MARK_BYTES).toString('hex');
const groupOf = (key, contentId) => keyedMark(key, Buffer.from(`group:${contentId}`, 'utf8')).subarray(0, 4);

// The group of a hidden content, as the log "marks" names it (8 hex letters), or null when
// the store has no marks yet.
export function markGroupOf(store, contentId) {
  const key = markKey(store, false);
  return key ? groupOf(key, contentId).toString('hex') : null;
}

// The marks of a content that is about to be hidden.
//   eachPart(onPart)   gives its plain bytes, part by part
//   opts.paths         the paths at which it stands or stood
//   opts.others(visit) calls visit(id, eachPart) for every other content of the store
//   opts.keep          ids of contents the admin names as "this stays, its text is no
//                      secret": what the hidden content shares with them is not marked
//   opts.keptMarks     for the sweep of old deleted files: the marks that contents which
//                      are still in use share with what is swept (sharedMarks, below).
//                      They are left out, and the other contents are not walked again.
// Nothing is left out of the marks by itself: only what the admin names, by a signed act.
// (While shared text was left out automatically, a content planted beforehand could keep
// any line from being marked.)
// Returns {
//   rows       [{ key, body }] to append to the log "marks" (in the caller's transaction)
//   counts     { lines, runs, words, paths, kept: marks left out because a kept content has them }
//   alsoHolds  ids of other contents (not kept) that hold half or more of the text
//   shares     the other contents (not kept) that hold at least one line of it, most
//              first, at most 20: [{ content, lines }]; sharing: how many there are
//   test(bytes) -> does a text hold one of the pieces that are being marked
// }. Makes the key of the store's marks when there is none yet (opts.plan: only to say
// what a hide would do; nothing is written).
export function marksFor(store, contentId, eachPart, opts = {}) {
  const key = markKey(store, !opts.plan) || randomBytes(32);
  const group = groupOf(key, contentId);
  const mine = new Map(); // mark -> kind (runs and lines)
  const wordMarks = []; // every piece of five words, in order
  const cutter = pieceCutter(
    (kind, piece) => {
      const mark = markOf(key, kind, piece);
      if (kind === WORDS) wordMarks.push(mark);
      else mine.set(mark, kind);
    },
    { words: true },
  );
  eachPart((part) => cutter.push(part));
  cutter.end();
  // Of every WINNOW word pieces in a row, the smallest mark is kept: so any run of
  // WORD_RUN + WINNOW - 1 words of the text holds a marked piece, with far fewer marks.
  const words = new Set();
  for (let i = 0; i + WINNOW <= wordMarks.length; i++) {
    let least = wordMarks[i];
    for (let j = i + 1; j < i + WINNOW; j++) if (wordMarks[j] < least) least = wordMarks[j];
    words.add(least);
  }
  if (wordMarks.length && wordMarks.length < WINNOW) words.add([...wordMarks].sort()[0]);
  for (const mark of words) mine.set(mark, WORDS);
  const total = [0, 0, 0, 0];
  for (const kind of mine.values()) total[kind] += 1;
  // What other contents hold of it.
  const keep = new Set(opts.keep || []);
  const kept = new Set();
  const alsoHolds = [];
  const shares = [];
  if (opts.keptMarks) {
    for (const mark of mine.keys()) if (opts.keptMarks.has(mark)) kept.add(mark);
  } else if (opts.others && mine.size) {
    opts.others((id, eachOther) => {
      if (id === contentId) return;
      const shared = new Set();
      const c = pieceCutter(
        (kind, piece) => {
          const mark = markOf(key, kind, piece);
          if (mine.get(mark) === kind) shared.add(mark);
        },
        { words: true },
      );
      eachOther((part) => c.push(part));
      c.end();
      if (!shared.size) return;
      if (keep.has(id)) {
        for (const mark of shared) kept.add(mark);
        return;
      }
      const n = [0, 0, 0, 0];
      for (const mark of shared) n[mine.get(mark)] += 1;
      if ((total[LINE] > 0 && n[LINE] >= total[LINE] * HOLDER_SHARE) || (total[RUN] > 0 && n[RUN] >= total[RUN] * HOLDER_SHARE)) alsoHolds.push(id);
      if (n[LINE] > 0) shares.push({ content: id, lines: n[LINE] });
    });
  }
  const rows = [];
  const counts = { lines: 0, runs: 0, words: 0, paths: 0, kept: kept.size };
  const marked = new Map();
  for (const [mark, kind] of mine) {
    if (kept.has(mark)) continue;
    rows.push({ key: mark, body: Buffer.concat([group, Buffer.from([kind])]) });
    marked.set(mark, kind);
    counts[KIND_NAMES[kind]] += 1;
  }
  for (const path of new Set((opts.paths || []).map(plainPath))) {
    rows.push({ key: markOf(key, PATH, Buffer.from(path, 'utf8')), body: Buffer.concat([group, Buffer.from([PATH])]) });
    counts.paths += 1;
  }
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  shares.sort((a, b) => b.lines - a.lines || (a.content < b.content ? -1 : 1));
  const test = (bytes) => {
    let hit = false;
    const c = pieceCutter(
      (kind, piece) => {
        if (!hit && marked.get(markOf(key, kind, piece)) === kind) hit = true;
      },
      { words: true },
    );
    c.push(bytes);
    c.end();
    return hit;
  };
  return { rows, alsoHolds: alsoHolds.sort(), shares: shares.slice(0, 20), sharing: shares.length, counts, test };
}

// For a sweep: the marks that the contents which stay in use share with the contents that
// are swept, found in one walk over the staying contents (not one walk for every swept file).
//   hiding    [eachPart]: the contents that are about to be hidden
//   staying(visit): calls visit(eachPart) for every content that is still in use
// Only contents that are in use count. (Otherwise every stored
// content would count, also one that nobody had landed. A copy planted beforehand kept the
// text from being marked, and was taken by the door after the sweep.)
// Returns the Set of shared marks.
export function sharedMarks(store, hiding, staying) {
  const key = markKey(store, true);
  const mine = new Map(); // mark -> kind
  for (const eachPart of hiding) {
    const c = pieceCutter((kind, piece) => mine.set(markOf(key, kind, piece), kind), { words: true });
    eachPart((part) => c.push(part));
    c.end();
  }
  const shared = new Set();
  if (!mine.size) return shared;
  staying((eachOther) => {
    const c = pieceCutter(
      (kind, piece) => {
        const mark = markOf(key, kind, piece);
        if (mine.get(mark) === kind) shared.add(mark);
      },
      { words: true },
    );
    eachOther((part) => c.push(part));
    c.end();
  });
  return shared;
}

// Every mark of the store, and how many runs, lines, paths and word pieces each group has.
// Read once and kept while the store is open; only new rows are read again.
const known = logMemory('marks', () => ({ marks: new Map(), groups: new Map(), rows: new Map() }), (cache, row) => {
  const group = Buffer.from(row.body.subarray(0, 4)).toString('hex');
  const kind = row.body[4] >= 0 && row.body[4] <= 3 ? row.body[4] : RUN;
  cache.rows.set(group, (cache.rows.get(group) || 0) + 1);
  if (cache.marks.has(row.key)) return;
  cache.marks.set(row.key, { group, kind });
  const g = cache.groups.get(group) || [0, 0, 0, 0];
  g[kind] += 1;
  cache.groups.set(group, g);
}, 2000);

export function hasMarks(store) {
  return store.records.head('marks').seq > 0;
}

// Is this mark in the log already? (For the door, which appends only new ones.)
export function isMarked(store, mark) {
  return known(store).marks.has(mark);
}

// How many rows of the log "marks" belong to this group (for verify and the leak detector).
export function markRowsOf(store, group) {
  return hasMarks(store) ? known(store).rows.get(group) || 0 : 0;
}

// Did hidden content stand at this path?
export function isHiddenPath(store, path) {
  if (!hasMarks(store)) return false;
  return known(store).marks.get(markOf(markKey(store, false), PATH, Buffer.from(plainPath(path), 'utf8')))?.kind === PATH;
}

const enough = (hits, total) => total > 0 && hits >= Math.max(Math.min(ENOUGH, total), Math.ceil(total / SHARE));

// A checker for one stream of bytes. push(part) as often as needed, then hits():
// the hidden contents this stream holds text of ([] = none), each { group, runs, lines, why }.
//   opts.path: the path the bytes stand at or are meant for (a hidden path is stricter).
export function hiddenTextScanner(store, opts = {}) {
  if (!hasMarks(store)) return { push() {}, hits: () => [] };
  const key = markKey(store, false);
  const all = known(store);
  // opts.strict: judge the bytes as if they stood at a hidden path. For short words that
  // are kept in the clear for ever or that leave the company (a tag, a path, a note, a
  // name): one marked run or one piece of five marked words in a row is enough. ("re: "
  // in front of a hidden line must not make it a different line.)
  const atHiddenPath = Boolean(opts.strict) || (typeof opts.path === 'string' && isHiddenPath(store, opts.path));
  const found = new Map(); // group -> [Set of run marks, Set of line marks, unused, Set of word marks]
  // The pieces of five words are looked for only at a hidden path (or when asked plainly):
  // they cost a mark for every word of the text that is looked at.
  const cutter = pieceCutter(
    (kind, piece) => {
      const mark = markOf(key, kind, piece);
      const m = all.marks.get(mark);
      if (m === undefined || m.kind !== kind) return;
      if (!found.has(m.group)) found.set(m.group, [new Set(), new Set(), null, new Set()]);
      found.get(m.group)[kind].add(mark);
    },
    { words: atHiddenPath || Boolean(opts.words) },
  );
  let ended = false;
  return {
    push: (part) => cutter.push(part),
    hits() {
      if (!ended) { cutter.end(); ended = true; }
      const out = [];
      for (const [group, [runs, lines, , words]] of found) {
        const where = opts.strict ? 'in words kept in the clear' : 'at a hidden path';
        const why = lines.size ? 'a marked line' : atHiddenPath && runs.size ? `a marked run ${where}` : atHiddenPath && words.size ? `marked words in a row ${where}` : enough(runs.size, all.groups.get(group)[RUN]) ? 'marked runs' : null;
        if (why) out.push({ group, runs: runs.size, lines: lines.size, words: words.size, why });
      }
      return out;
    },
  };
}

// Do these bytes hold hidden text? path: where they stand or are meant for.
// strict: the bytes are short words kept in the clear (see hiddenTextScanner).
export function holdsHiddenText(store, bytes, path, strict = false) {
  if (!hasMarks(store)) return false;
  const s = hiddenTextScanner(store, { path, strict });
  s.push(bytes);
  return s.hits().length > 0;
}
