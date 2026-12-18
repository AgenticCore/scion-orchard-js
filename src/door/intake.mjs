// The intake: how file contents (and the reason text) get into a store.
// It is part of the door: contents are looked at before they are stored.
//
//   - A file above the size limit of the store is held and reported; nothing is stored.
//   - A text is scanned for secrets. A value that is found is masked in the stored
//     bytes; the real value is sealed for every admin who has a vault key, and written
//     nowhere else. With "secrets.mode" = "hold" the whole file is held instead.
//   - A large text file (cut into pieces) with a secret in it is always held: it is not
//     rewritten on the way in.
//   - A PowerPoint, Word or Excel file (.pptx, .docx, .xlsx) whose words hold a secret is
//     held: an office file is a container, not a text, and is never rewritten on the way in.
//   - So is a picture, film or sound file (.png, .jpg, .mp4, .mp3, .wav, .flac, .ogg, …)
//     whose text fields hold a secret ('secret-in-media-file'; see MEDIA FILE below).
//   - A look-alike the owner accepted (rule book: "secrets.accepted") is left as it is.
// Whatever is held is said so in the answer: nothing is dropped silently.
//
// The log "secrets" keeps one row per masked value ("secret-record", format 1):
//   encode([1, masked content id, path, rule, line, time, who or null, [[admin key id, sealed], …]])
// It never holds the value in the clear.

import fs from 'node:fs';
import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { hasher, idFromBytes, idFromRaw, idOf, idToBytes } from '../base/hash.mjs';
import { WHOLE_LIMIT } from '../storage/chunker.mjs';
import { grayOf, secretDropped } from '../truth/gray.mjs';
import { hasMarks, hiddenTextScanner, holdsHiddenText } from '../truth/marks.mjs';
import { derivedWriterOf, removerOf, writerOf } from '../truth/record-writer.mjs';
import { registerOf } from '../truth/registry.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { seal, unseal } from '../truth/seal.mjs';
import { SCANNER_FORMAT, inspectSecrets, scanSecrets, streamScanner, textForm } from '../truth/secrets.mjs';
import { bringUsedUp, isFileContent } from '../truth/used.mjs';
import { forwardOf } from './forward.mjs';
import { openReader } from './reading.mjs';

export const SECRET_RECORD_FORMAT = 1;
// A content of this size or more gets a mark on disk when it was scanned, so that it is not
// read again. A smaller one is remembered only while the store is open: scanning it again
// costs less than a mark on disk for every small file would.
const MARK_FROM = 1024 * 1024;

// AN OFFICE FILE. A `.pptx` or `.docx` is a zip container: the scanner above
// reads text and finds nothing in it, so a secret typed on a slide would be stored as it
// came. The careful way: an office file whose words hold a secret-looking value is HELD
// ('secret-in-office-file'), like a large text file with a secret: it is not rewritten on
// the way in and nothing of it is stored. The reader of the container lives in the graph
// layer (graph/office.mjs), above the door, so it hands its scanner in here when it is
// loaded: fn(bytes, scanOptions) -> [{ rule }] (never throws; a container it refuses as
// unsafe gives what it found until then). With no scanner handed in (a program without the
// graph), an office file is taken as before.
const OFFICE_NAME = /\.(pptx|docx|xlsx)$/i;
export const OFFICE_SCAN_MAX = 64 * 1024 * 1024;
let officeScanner = null;
export function setOfficeScanner(fn) {
  if (typeof fn !== 'function' || officeScanner) fail('FAULT', 'the scanner of office files is handed in once, as a function');
  officeScanner = fn;
}
// A MEDIA FILE. A picture, a film or a sound file carries text fields of its own (the
// text chunks of a PNG, the EXIF and XMP of a JPEG, the tags of an MP4, an MP3, a WAV, a
// FLAC or an Ogg file). The text scanner finds nothing in them, as in an office file, so
// they are held the same way ('secret-in-media-file') when a text field holds a
// secret-looking value. The reader lives in the graph layer (graph/media.mjs) and hands its
// scanner in: fn(bytes, scanOptions, path) -> [{ rule }] (never throws). A subtitle file
// (.vtt, .srt) is a text: it is masked in the stored bytes like every text.
const MEDIA_NAME = /\.(png|jpe?g|mp4|m4a|m4v|mov|mp3|wav|flac|ogg|oga|opus)$/i;
let mediaScanner = null;
export function setMediaScanner(fn) {
  if (typeof fn !== 'function' || mediaScanner) fail('FAULT', 'the scanner of media files is handed in once, as a function');
  mediaScanner = fn;
}
const isOfficeName = (path) => typeof path === 'string' && ((officeScanner !== null && OFFICE_NAME.test(path)) || (mediaScanner !== null && MEDIA_NAME.test(path)));
// Why a file of this name is held when a secret is in its text.
const heldWhy = (path) => (OFFICE_NAME.test(path) ? 'secret-in-office-file' : 'secret-in-media-file');
// The findings inside an office or media file that is in memory ([] for any other file).
function officeFindings(store, bytes, path, rules) {
  if (!isOfficeName(path) || bytes.length < 4 || bytes.length > OFFICE_SCAN_MAX) return [];
  if (OFFICE_NAME.test(path)) {
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return [];
    return officeScanner(bytes, scanOptions(store, rules)).map((f) => ({ rule: f.rule, line: null }));
  }
  return mediaScanner(bytes, scanOptions(store, rules), path).map((f) => ({ rule: f.rule, line: null }));
}
// The same for a content that is in the store already (what a clone sent in pieces): the
// reason it is held ('secret-in-office-file' or 'secret-in-media-file'), or false.
// (It was true or false before media files were read; a reason is true all the same.)
export function storedOfficeSecret(store, id, path) {
  if (!isOfficeName(path)) return false;
  const size = store.content.sizeOf(id);
  if (size === null || size === undefined || size > OFFICE_SCAN_MAX) return false;
  const bytes = store.content.get(id);
  return Boolean(bytes) && officeFindings(store, Buffer.from(bytes), path, rulesOf(store)).length > 0 ? heldWhy(path) : false;
}

// What the scanner needs to know about this store.
export function scanOptions(store, rules = rulesOf(store)) {
  return { storeId: store.id, accepted: new Set(rules['secrets.accepted']) };
}

// What was scanned while the store is open. Kept here, not on the store: no other code can
// say "this was scanned" for a content that was not.
// "Scanned" means: looked at for secrets, and for the hidden text the store knew then. So
// it holds only until something new is hidden: after that every content is looked at
// again when it is next used. (A copy that was stored
// before a hide must not still count as scanned and land after it.)
const scannedNow = new WeakMap(); // store -> { marks: how many marks the store had, ids: Set of content ids }

const marksSeq = (store) => store.records.head('marks').seq;
const seqBytes = (seq) => Buffer.from([SCANNER_FORMAT, (seq >>> 24) & 255, (seq >>> 16) & 255, (seq >>> 8) & 255, seq & 255]);

export function markScanned(store, id, size) {
  const marks = marksSeq(store);
  let seen = scannedNow.get(store);
  if (!seen || seen.marks !== marks || seen.ids.size > 200000) scannedNow.set(store, (seen = { marks, ids: new Set() }));
  seen.ids.add(id);
  if (size >= MARK_FROM) derivedWriterOf(store).set('scanned', id, seqBytes(marks));
}

export function wasScanned(store, id) {
  const marks = marksSeq(store);
  const seen = scannedNow.get(store);
  if (seen && seen.marks === marks && seen.ids.has(id)) return true;
  const mark = store.derived.get('scanned', id);
  return Boolean(mark && mark.value.equals(seqBytes(marks)));
}

// Scans a content that is in the store already, part by part. Returns the findings.
export function scanStored(store, id, opts) {
  const scanner = streamScanner(opts);
  const found = [];
  store.content.read(id, (part) => {
    if (found.length < 20) found.push(...scanner.push(part));
  });
  return found;
}

// Does a content that is in the store hold hidden text? path: where it stands or is meant for.
export function storedHoldsHidden(store, id, path) {
  const s = hiddenTextScanner(store, { path });
  store.content.read(id, (part) => s.push(part));
  return s.hits().length > 0;
}

// The text form of a stored content, judged by its first part (null = not text).
const STOP = Symbol('stop');
function storedForm(store, id) {
  let form = null;
  try {
    store.content.read(id, (part) => {
      form = textForm(part);
      throw STOP;
    });
  } catch (err) {
    if (err !== STOP) throw err;
  }
  return form;
}

function sealAndLog(store, maskedId, givenPath, findings, values, opts) {
  // The path is kept in the clear. One with a secret in it is not written down.
  const path = scanSecrets(Buffer.from(String(givenPath), 'utf8'), { force: true }).length || /[\x00-\x1f\x7f]/.test(givenPath) ? '(a path that cannot be shown)' : givenPath;
  const register = registerOf(store);
  const admins = register.list().filter((k) => !k.revoked && k.roles.includes('admin') && k.vault);
  // A clone writes no record by itself (forward.mjs). The values are sealed here, on the
  // machine where they were found, and the sealed records wait until the change that holds
  // the masked content goes to the server; the server writes them down (takeSecrets).
  const forward = forwardOf(store);
  if (forward) {
    findings.forEach((f, i) => {
      forward.pending.push({ content: idToBytes(maskedId, 'content'), path, rule: f.rule, line: f.line, time: opts.now || 0, seals: admins.map((k) => [idToBytes(k.id, 'key'), seal(k.vault, values[i])]) });
    });
    for (const v of values) v.fill(0);
    return admins.length;
  }
  // The record of the secret (what, where, when) is kept for ever, in the log. The sealed
  // value is kept beside it, in the map "seals", so that two admins can take it away again
  // (a row of a log is never removed).
  const records = writerOf(store);
  records.transaction(() => {
    findings.forEach((f, i) => {
      const row = records.append('secrets', maskedId, encode([SECRET_RECORD_FORMAT, idToBytes(maskedId, 'content'), path, f.rule, f.line, opts.now || 0, opts.who ? idToBytes(opts.who, 'key') : null, []]));
      if (admins.length) records.set('seals', String(row.seq), encode(admins.map((k) => [idToBytes(k.id, 'key'), seal(k.vault, values[i])])));
    });
  });
  for (const v of values) v.fill(0); // the values are not kept in memory longer than needed
  return admins.length;
}

// The server's side of the above: the sealed records of secrets that a clone masked, sent
// with the masked contents. who: the key that sent them. A record is taken
// only for a masked content that is in the store, and only seals for admins who are admins
// here; the value itself never travels in the clear and is never seen by the server.
// Returns how many records were written.
export function takeSecrets(store, items, who, now) {
  if (!Array.isArray(items) || !items.length) return 0;
  if (items.length > 5000) fail('TOO_BIG', 'at most 5000 records of masked secrets go with one change');
  const register = registerOf(store);
  const adminIds = new Set(register.list().filter((k) => !k.revoked && k.roles.includes('admin') && k.vault).map((k) => k.id));
  const records = writerOf(store);
  let written = 0;
  records.transaction(() => {
    for (const item of items) {
      if (!item || typeof item !== 'object') fail('USAGE', 'a record of a masked secret is not readable');
      const maskedId = idFromBytes(item.content, 'content');
      if (!store.content.has(maskedId)) fail('NOT_LOCAL', 'a record of a masked secret names a content that was not sent');
      if (typeof item.path !== 'string' || item.path.length > 4096 || typeof item.rule !== 'string' || item.rule.length > 100 || !Number.isSafeInteger(item.line)) fail('USAGE', 'a record of a masked secret is not readable');
      const path = scanSecrets(Buffer.from(item.path, 'utf8'), { force: true }).length || /[\x00-\x1f\x7f]/.test(item.path) ? '(a path that cannot be shown)' : item.path;
      const seals = (Array.isArray(item.seals) ? item.seals : []).filter((s) => Array.isArray(s) && s.length === 2 && s[1] instanceof Uint8Array && s[1].length <= 4096 && adminIds.has(idFromBytes(s[0], 'key')));
      const row = records.append('secrets', maskedId, encode([SECRET_RECORD_FORMAT, idToBytes(maskedId, 'content'), path, item.rule, item.line, now, idToBytes(who, 'key'), []]));
      if (seals.length) records.set('seals', String(row.seq), encode(seals.map(([k, s]) => [Buffer.from(k), Buffer.from(s)])));
      written += 1;
    }
  });
  return written;
}

// ── PROOF OF POSSESSION (knowing a hash is never enough) ────────────────
//
// A change may name a content only when the key that offers it has shown that it HOLDS the
// bytes, or that it MAY READ them. (Otherwise a writer of one folder could name,
// in his own change, the content id of a file he could not read, at a path he could write;
// the change would land, and the object side would then hand him the bytes at that path.)
//
//   staged    the key sent the bytes itself: every content that passes stageBytes, stageFile
//             or stageReason with opts.who is remembered for the PERSON of that key. On a
//             server these are the asks objects.put and objects.list (door/remote.mjs).
//   vouched   the content is in the store already and the key did not send it: the key names
//             a change and a path where it stands, vouch() checks that it stands there and
//             that the key may read that path now (the one read check), and remembers it
//             like a staged one. With no place named, the key must be able to read it by its
//             id alone: a FILE content (truth/used.mjs) that the one read check opens to it
//             with no folder, the very judgment of objects.want.
//   knownTo   was it staged or vouched for the person of this key? The door asks this for
//             every entry and the reason of a change (door/checks.mjs, checkPacket).
//
// Where it is kept: worked-out data, the map "staged" of the derived store (key: the person
// word, or for an AI actor its key id, then "/" and 32 hex letters, 128 bits, of the content
// hash: nobody can make a second content with the same key). What was staged while the store is open
// waits in memory and is written in one step (keepStaged): by the door before it checks a
// change, and at the end of the server's asks.
// THE DERIVED STORE CAN BE DELETED. Then nothing is remembered: a change that waits for
// votes is checked again when it lands and may be refused then ("names a content that you
// have not sent"); the person reads the folder in again, which stages its files anew.
// Nothing is lost by that, and nothing is opened by it.
//
// On a clone nothing is judged here: the server judges. The forward of the clone sends the
// bytes of what the server asks for and names the rest as "known" (server/clone.mjs).
const STAGED_MAP = 'staged';
const STAGED_MARK = Buffer.from([1]);
const stagedNow = new WeakMap(); // store -> Set of keys not written yet

// The word a content is remembered for: the person of the key (all keys of one person, and
// the machines that work in that person's name, are one holder). An AI actor is a holder of
// its own, by its key id: it reads only inside its grant, so what its builder staged is not
// known to it by that alone.
const wordsOf = new WeakMap(); // store -> Map(key id -> person word); the person of a key never changes
function holderWord(store, who) {
  const wordOfRow = (row) => (row.kind !== 'actor' && typeof row.person === 'string' && row.person ? row.person : row.id);
  if (typeof who !== 'string') return who && typeof who.id === 'string' ? wordOfRow(who) : null;
  let words = wordsOf.get(store);
  if (!words) wordsOf.set(store, (words = new Map()));
  let word = words.get(who);
  if (word === undefined) {
    const row = registerOf(store).get(who);
    word = row ? wordOfRow(row) : who;
    if (row) words.set(who, word);
  }
  return word;
}
const stagedKey = (word, id) => `${word}/${String(id).slice(2, 34)}`;

// who: a key id, or the key row of the register. (Exported for the one other place where a
// key sends bytes: a large content that comes in pieces, door/remote.mjs objects.list.)
export function noteStaged(store, who, id) {
  const word = holderWord(store, who);
  if (!word || typeof id !== 'string') return;
  let set = stagedNow.get(store);
  if (!set) stagedNow.set(store, (set = new Set()));
  set.add(stagedKey(word, id));
  if (set.size >= 50000) keepStaged(store);
}

// Writes what waits in memory into the derived store, in one step.
export function keepStaged(store) {
  const set = stagedNow.get(store);
  if (!set || !set.size) return;
  const derived = derivedWriterOf(store);
  const keys = [...set];
  derived.transaction(() => {
    for (const key of keys) if (!store.derived.get(STAGED_MAP, key)) derived.set(STAGED_MAP, key, STAGED_MARK);
  });
  for (const key of keys) set.delete(key);
}

export function knownTo(store, who, id) {
  const word = holderWord(store, who);
  if (!word || typeof id !== 'string') return false;
  const key = stagedKey(word, id);
  const set = stagedNow.get(store);
  return Boolean((set && set.has(key)) || store.derived.get(STAGED_MAP, key));
}

// The key vouches for contents it did not send. who: a key id or a key row; items:
// [[content id, change id | null, path | null], …]. Returns how many of them are known to
// the key afterwards. What is not vouched is told to nobody here: the door refuses the
// change that names it.
export function vouch(store, who, items, now) {
  if (forwardOf(store)) return 0; // a clone: the server judges (see above)
  const row = typeof who === 'string' ? registerOf(store).get(who) : who;
  if (!row || row.revoked || !Array.isArray(items)) return 0;
  let reader = null;
  let known = 0;
  for (const item of items) {
    if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
    const [id, change, path] = item;
    if (knownTo(store, row, id)) {
      known += 1;
      continue;
    }
    if (grayOf(store, id) || !store.content.has(id)) continue;
    reader ||= openReader(store, row, now);
    let ok = false;
    if (typeof change === 'string' && typeof path === 'string') {
      const root = store.change(change) ? store.rootOf(change) : null;
      const at = root ? store.trees.get(root, path) : null;
      ok = Boolean(at && at.hash === id) && reader.may({ kind: 'content', id, folder: path });
    } else ok = isFileContent(store, id) && reader.may({ kind: 'content', id });
    if (!ok) continue;
    noteStaged(store, row, id);
    known += 1;
  }
  keepStaged(store);
  return known;
}

// The index "which contents do changes name" (truth/used.mjs) is worked-out data, and the
// derived store is written by the door: it is brought up here.
export function usedUp(store) {
  return bringUsedUp(store, derivedWriterOf(store));
}

// Stores bytes that are in memory. opts: { path, base, now, who }.
// Returns { id, size, masked: [{ rule, line }], sealedFor } or { held: why, size, masked? }.
// With opts.who (a key id) the content is remembered as staged by that key (see above).
export function stageBytes(store, bytes, opts = {}) {
  // A LINK (server/clone.mjs) holds no record and no content: the text a command is
  // about to send is held in memory until the forward sends it, and the intake of the
  // server looks at it like at every content. The rule book is not here, so the careful
  // way: a text with anything that looks like a secret is held on this machine, with no
  // look-alike accepted, and nothing of it is sent.
  if (store.link === true) {
    if (bytes.length >= WHOLE_LIMIT) return { held: 'too-large', size: bytes.length };
    const found = inspectSecrets(bytes, { storeId: store.id, accepted: new Set() }).findings;
    if (found.length) return { held: 'secret', size: bytes.length, masked: found.map((f) => ({ rule: f.rule, line: f.line })) };
    return { id: store.content.putBytes(bytes), size: bytes.length, masked: [] };
  }
  const rules = rulesOf(store);
  if (bytes.length > rules['limits.file_bytes']) return { held: 'too-large', size: bytes.length };
  let toStore = bytes;
  let values = [];
  const look = inspectSecrets(bytes, scanOptions(store, rules));
  const findings = look.findings;
  if (findings.length) {
    const report = findings.map((f) => ({ rule: f.rule, line: f.line }));
    if (rules['secrets.mode'] === 'hold' || bytes.length >= WHOLE_LIMIT) return { held: bytes.length >= WHOLE_LIMIT ? 'secret-in-large-file' : 'secret', size: bytes.length, masked: report };
    ({ bytes: toStore, values } = look.mask());
  }
  // A secret inside an office file: held, never stored (see OFFICE FILE above).
  const inside = officeFindings(store, bytes, opts.path, rules);
  if (inside.length) return { held: heldWhy(opts.path), size: bytes.length, masked: inside };
  // What was hidden or purged does not come back: not the very same bytes, and not a text
  // that holds what was hidden (truth/marks.mjs). The file is held; nothing of it is stored.
  if (grayOf(store, idOf('content', toStore)) || holdsHiddenText(store, toStore, opts.path)) return { held: 'hidden-content', size: bytes.length };
  const id = store.content.putBytes(toStore, opts.base ? { base: opts.base } : {});
  markScanned(store, id, toStore.length);
  if (opts.who) noteStaged(store, opts.who, id);
  const out = { id, size: toStore.length, masked: findings.map((f) => ({ rule: f.rule, line: f.line })) };
  if (findings.length) {
    store.files.flush();
    out.sealedFor = sealAndLog(store, id, opts.path || '', findings, values, opts);
  }
  return out;
}

// Stores a file from disk. Small files go through stageBytes. A large file is scanned in
// overlapping windows first, then stored piece by piece without being held in memory.
// Returns as stageBytes, plus changed: true when the file was written to while it was read.
//
// A large file is read twice: once to scan it, once to store it. What is stored must be
// what was scanned. So the scan also works out the id the content will have. When the
// stored content has another id, the file changed in between: the stored content is then
// scanned itself, and taken out of the store again when a secret is in it.
//
// The answer also holds stat: { size, mtimeNs, ino } of the file as it was when its bytes
// were read (for the reader's memory of what it has read).
// The file is opened once: on some systems every look at a file by its name costs as much
// as opening it, and a read of 20,000 files is mostly such looks.
export function stageFile(store, file, opts = {}) {
  const rules = rulesOf(store);
  const fd = fs.openSync(file, 'r');
  let size;
  let bytes = null;
  let changed = false;
  let stat;
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    size = Number(before.size);
    stat = { size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs, ino: before.ino };
    if (size > rules['limits.file_bytes']) return { held: 'too-large', size };
    if (size < WHOLE_LIMIT) {
      bytes = Buffer.allocUnsafe(size);
      let got = 0;
      while (got < size) {
        const n = fs.readSync(fd, bytes, got, size - got, got);
        if (n === 0) break;
        got += n;
      }
      if (opts.hook) opts.hook('bytes-read');
      const after = fs.fstatSync(fd, { bigint: true });
      changed = got !== size || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs;
      bytes = bytes.subarray(0, got);
    }
  } finally {
    fs.closeSync(fd);
  }
  if (bytes) return { ...stageBytes(store, bytes, opts), changed, stat };
  // A large office file: its words are scanned before anything is stored (it is read into
  // memory for that, up to OFFICE_SCAN_MAX; a larger one is taken as any large file that
  // is not text). officeId: the id of what was scanned, to see a change in between.
  let officeId = null;
  if (isOfficeName(opts.path) && size <= OFFICE_SCAN_MAX) {
    const all = fs.readFileSync(file);
    const inside = officeFindings(store, all, opts.path, rules);
    if (inside.length) return { held: heldWhy(opts.path), size, stat, masked: inside };
    officeId = idOf('content', all);
  }
  const scan = scanOptions(store, rules);
  const scanner = streamScanner(scan);
  const hidden = hiddenTextScanner(store, { path: opts.path });
  const lookForHidden = hasMarks(store);
  const h = hasher('content');
  const fd2 = fs.openSync(file, 'r');
  try {
    const block = Buffer.allocUnsafe(4 * 1024 * 1024);
    let pos = 0;
    for (;;) {
      const n = fs.readSync(fd2, block, 0, block.length, pos);
      if (n === 0) break;
      const part = block.subarray(0, n);
      h.update(part);
      hidden.push(part);
      const found = scanner.push(part);
      if (found.length) return { held: 'secret-in-large-file', size, stat, masked: found.map((f) => ({ rule: f.rule, line: null })) };
      if (scanner.form === null && !lookForHidden) break; // not text: it is not read twice
      pos += n;
    }
  } finally {
    fs.closeSync(fd2);
  }
  if (hidden.hits().length) return { held: 'hidden-content', size, stat };
  const scannedId = scanner.form === null && !lookForHidden ? null : idFromRaw('content', h.digest());
  if (scannedId && grayOf(store, scannedId)) return { held: 'hidden-content', size, stat };
  const out = store.content.putFile(file, opts.base ? { base: opts.base } : {});
  changed = out.changed;
  // What was stored is hidden or purged content, or (the file changed meanwhile) holds hidden text: out again.
  if (grayOf(store, out.id) || (out.id !== scannedId && lookForHidden && storedHoldsHidden(store, out.id, opts.path))) {
    removerOf(store).remove(out.id);
    return { held: 'hidden-content', size: out.size, stat, changed };
  }
  // Not text when it was looked at: what was stored must not be text either.
  const same = scannedId === null ? storedForm(store, out.id) === null : out.id === scannedId;
  if (!same) {
    changed = true;
    const found = scanStored(store, out.id, scan);
    if (found.length) {
      removerOf(store).remove(out.id);
      return { held: 'secret-in-large-file', size: out.size, stat, masked: found.map((f) => ({ rule: f.rule, line: null })), changed: true };
    }
  }
  // An office file that changed between its scan and its storing: what was stored is
  // scanned itself, and taken out again when a secret is in it.
  if (officeId !== null && out.id !== officeId && storedOfficeSecret(store, out.id, opts.path)) {
    removerOf(store).remove(out.id);
    return { held: heldWhy(opts.path), size: out.size, stat, masked: [], changed: true };
  }
  markScanned(store, out.id, out.size);
  if (opts.who) noteStaged(store, opts.who, out.id);
  return { id: out.id, size: out.size, masked: [], changed, stat };
}

// The reason of a change is content too: it is scanned and masked like a file.
export function stageReason(store, text, opts = {}) {
  if (typeof text !== 'string') fail('NO_REASON', 'every change needs a reason');
  return stageBytes(store, Buffer.from(text, 'utf8'), { ...opts, path: '(the reason)' });
}

export function decodeSecretRecord(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 8) fail('DAMAGED', 'a secret record is not readable');
  if (v[0] > SECRET_RECORD_FORMAT) fail('BAD_FORMAT', `a secret record has format ${v[0]}`);
  return { content: idFromBytes(v[1], 'content'), path: v[2], rule: v[3], line: v[4], time: v[5], who: v[6] ? idFromBytes(v[6], 'key') : null, seals: v[7].map(([k, s]) => [idFromBytes(k, 'key'), s]) };
}

// What is known about masked secrets: where, which rule, when, by whom. Never a value.
export function listSecrets(store) {
  const out = [];
  let after = 0;
  for (;;) {
    const rows = store.records.range('secrets', after, 500);
    if (!rows.length) break;
    for (const row of rows) {
      const r = decodeSecretRecord(row.body);
      out.push({ seq: row.seq, content: r.content, path: r.path, rule: r.rule, line: r.line, time: r.time, who: r.who, sealedFor: sealsOf(store, row.seq).map((s) => s[0]), dropped: secretDropped(store, row.seq) });
      after = row.seq;
    }
  }
  return out;
}

// An admin opens the sealed value of one secret record with their own vault key.
// adminKeyId: the admin's key in the register; vaultPrivate: the private half of their vault key.
export function readSealedSecret(store, seq, adminKeyId, vaultPrivate) {
  const row = store.records.at('secrets', seq);
  if (!row) fail('UNKNOWN', `there is no secret record ${seq}`);
  if (secretDropped(store, seq)) fail('UNKNOWN', 'the sealed copy of this secret was dropped by two admins; its value is kept nowhere');
  const seals = sealsOf(store, seq);
  const mine = seals.find((s) => s[0] === adminKeyId);
  if (!mine) fail('NOT_ALLOWED', seals.length ? 'this value was not sealed for your key' : 'no admin had a vault key when this secret was masked, so its value was kept nowhere');
  return unseal(vaultPrivate, mine[1]);
}

// The sealed copies of one masked secret: [[admin key id, sealed value], …].
function sealsOf(store, seq) {
  const row = store.records.get('seals', String(seq));
  return row ? decode(row.value).map(([k, s]) => [idFromBytes(k, 'key'), s]) : [];
}
