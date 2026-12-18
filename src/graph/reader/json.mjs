// The reader for JSON. Built on ./tokens.mjs: read its header first.
//
// WHAT IT FINDS
//   pieces  every key of the FIRST level -> 'key' (see SETTINGS_DEPTH_MAX below for why not
//           the deeper ones). Its qual is its name: "scripts"; in a list at the top the
//           index stands in front: "[0].name". Its span runs from the key to the end of its
//           value, so the body of a key covers what stands in it. Its sig is its qual. A key
//           with an empty name is written `""`. Every key is exported (another file can
//           name it). (The key list itself can keep deeper keys, with the path as qual,
//           "metadata.version", and the key it stands in as parent: the keys at the top of
//           a note are read so.)
//   refs    none. A value that looks like a path, a route or an event is NOT guessed
//           into a ref.
//
// A file that does not parse gives the keys up to the fault and ONE problem (the line of
// the fault and what was expected there). A key whose value was not finished ends at the
// fault.
//
// WHAT IT DOES NOT FIND
//   - JSON with comments or with a comma after the last entry (tsconfig.json is often
//     written so): that is not JSON; the file gives the keys up to the first such place
//     and one problem.
//   - a key that stands inside another key: found by the search in the text, not a piece;
//   - more than SETTINGS_KEYS_MAX keys of the first level: the rest is counted in one
//     problem (a reading stays small; a lock file is not a map of the code).
//   - values: no value is kept, only where it stands.
//
// THE KEY LIST (shared with the readers of YAML and Markdown): keyList() gathers keys in
// the order of the file, each with the key it stands in and the list indexes between the
// two, and emit() makes the pieces at the end, when every end is known.

import { collector, clip } from './tokens.mjs';

export const LANGUAGE = 'json';
export const EXTENSIONS = ['.json'];

export const KEYS_MAX = 5000;
// A SETTINGS FILE GIVES ITS TOP KEYS ONLY (2026-11-30, measured on a real project of 23,000
// files: 70 of every 100 pieces of its graph were keys of JSON and YAML files, most of them
// deep inside lock files, schemas and expected results; the graph was larger than the files
// and every question walked through them). A key deep inside a settings file is not a thing
// that other files use: it is found by the search in the text, which reads every word of
// the file. So a JSON or YAML file gives the keys of its first level, at most
// SETTINGS_KEYS_MAX of them. (The keys at the top of a note are not touched by this.)
export const SETTINGS_DEPTH_MAX = 1;
export const SETTINGS_KEYS_MAX = 100;
const DEPTH_MAX = 200;
const KEY_NAME_MAX = 120;

// keyList() -> { add, emit, count }
//   add(name, parent, pending, start) -> the record of the key, or null when the file
//        already has KEYS_MAX keys. `parent` is the record of the key it stands in (or
//        null), `pending` the list indexes between the two ("[0]", "[1][2]", or ""),
//        `start` the character position of the key. Set `record.end` when its value ends.
//   emit(c, stop, cut)  makes the pieces in the collector `c`; a record with no end ends at
//        `stop`. `cut` is true when the reading stopped at a fault: the keys after it were
//        never seen, so the count of the keys left out is a lower bound ("at least N").
//   keyList({ depthMax, max }): only keys that stand at most `depthMax` maps deep are kept
//        (a deeper key gives null and is not counted as left out: it is the rule, not a
//        fault), and at most `max` keys of one file.
//
// A key that is refused because the file already has `max` keys still gives back a record,
// marked `refused`, that is not kept. The keys inside it then stand one level deeper, as in
// the file, so they are judged by `depthMax` like every other key and are never counted as
// keys of the first level.
export function keyList({ depthMax = Infinity, max = KEYS_MAX } = {}) {
  const recs = [];
  let more = 0;
  return {
    add(name, parent, pending, start) {
      const depth = parent ? parent.depth + 1 : 1;
      if (depth > depthMax) return null;
      if (recs.length >= max) {
        more += 1;
        return { name: String(name), parent: parent || null, pending: pending || '', start, end: -1, piece: null, depth, refused: true };
      }
      const rec = { name: String(name), parent: parent || null, pending: pending || '', start, end: -1, piece: null, depth };
      recs.push(rec);
      return rec;
    },
    count: () => recs.length,
    emit(c, stop, cut = false) {
      for (const rec of recs) {
        const parentQual = rec.parent && rec.parent.piece ? rec.parent.piece.qual : '';
        const prefix = `${parentQual}${rec.pending}`;
        const shown = rec.name === '' ? '""' : clip(rec.name, KEY_NAME_MAX);
        const qual = prefix === '' ? shown : `${prefix}.${shown}`;
        const end = rec.end >= 0 ? rec.end : Math.max(stop, rec.start + 1);
        rec.piece = c.piece({ kind: 'key', name: shown, qual, parent: parentQual === '' ? null : parentQual, start: rec.start, end, sig: qual, exported: true });
      }
      if (more > 0 && recs.length > 0) {
        const count = cut ? `at least ${more}` : `${more}`;
        const where = depthMax === 1 ? ' of the first level' : '';
        const keys = more === 1 && !cut ? 'key' : 'keys';
        const are = more === 1 && !cut ? 'is' : 'are';
        c.problem(recs[recs.length - 1].start, `${count} more ${keys}${where} of this file ${are} not listed (a file gives at most ${max} keys${where}; the search in the text still finds them)`);
      }
    },
  };
}

// What a parser of this folder throws at a fault: where, and what was expected.
export const faultAt = (pos, what) => ({ fault: true, pos, what });

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

// Walks the text as JSON and adds every key to `keys`. Throws faultAt(…) at the first
// place that is not JSON.
function parseJson(text, keys) {
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const ws = () => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) i += 1;
      else break;
    }
  };

  // The string that starts at i: the index moves behind it. With `decode`, its value.
  const string = (decode) => {
    const start = i;
    let j = i + 1;
    for (;;) {
      if (j >= n) throw faultAt(start, 'a text in quotes is not closed');
      const c = text.charCodeAt(j);
      if (c === 34) break;
      if (c === 92) j += 2;
      else if (c < 32) throw faultAt(j, 'a line break or a control character stands inside a text in quotes');
      else j += 1;
    }
    i = j + 1;
    if (!decode) return '';
    try {
      const value = JSON.parse(text.slice(start, i));
      return typeof value === 'string' ? value : '';
    } catch {
      throw faultAt(start, 'a key has a broken escape');
    }
  };

  const value = (ctx, depth) => {
    if (depth > DEPTH_MAX) throw faultAt(i, `the file is nested deeper than ${DEPTH_MAX} levels`);
    ws();
    if (i >= n) throw faultAt(n, 'the text ends where a value is expected');
    const ch = text[i];
    if (ch === '{') {
      i += 1;
      ws();
      if (text[i] === '}') {
        i += 1;
        return;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') throw faultAt(Math.min(i, n), 'a key in quotes is expected here');
        const start = i;
        const name = string(true);
        ws();
        if (text[i] !== ':') throw faultAt(Math.min(i, n), 'a colon is expected after a key');
        i += 1;
        const rec = keys.add(name, ctx.rec, ctx.pending, start);
        value(rec ? { rec, pending: '' } : ctx, depth + 1);
        if (rec) rec.end = i;
        ws();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === '}') {
          i += 1;
          return;
        }
        throw faultAt(Math.min(i, n), 'a comma or a closing } is expected here');
      }
    }
    if (ch === '[') {
      i += 1;
      ws();
      if (text[i] === ']') {
        i += 1;
        return;
      }
      for (let index = 0; ; index++) {
        value({ rec: ctx.rec, pending: `${ctx.pending}[${index}]` }, depth + 1);
        ws();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === ']') {
          i += 1;
          return;
        }
        throw faultAt(Math.min(i, n), 'a comma or a closing ] is expected here');
      }
    }
    if (ch === '"') {
      string(false);
      return;
    }
    if (text.startsWith('true', i) || text.startsWith('null', i)) {
      i += 4;
      return;
    }
    if (text.startsWith('false', i)) {
      i += 5;
      return;
    }
    NUMBER.lastIndex = i;
    const num = NUMBER.exec(text);
    if (num && num[0] !== '') {
      i += num[0].length;
      return;
    }
    throw faultAt(i, `a value is expected here, not ${JSON.stringify(clip(text.slice(i, i + 12), 12))}`);
  };

  value({ rec: null, pending: '' }, 0);
  ws();
  if (i < n) throw faultAt(i, 'text stands after the end of the value');
}

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  const keys = keyList({ depthMax: SETTINGS_DEPTH_MAX, max: SETTINGS_KEYS_MAX });
  let stop = source.length;
  let cut = false;
  try {
    parseJson(source, keys);
  } catch (err) {
    cut = true;
    if (err && err.fault === true) {
      stop = err.pos;
      c.problem(err.pos, `this is not JSON: ${err.what}`);
    } else c.problem(0, `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  try {
    keys.emit(c, stop, cut);
  } catch (err) {
    c.problem(0, `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  return c.done();
}
