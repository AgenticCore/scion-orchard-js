// Git's own object formats: the id of an object, and reading and writing the bodies of
// trees, commits and tags, byte for byte as Git writes them.
//
// Written from the public description of Git's object format. Every reader keeps the
// exact bytes, so that writing back what was read gives the same bytes and so the same id.

import { createHash } from 'node:crypto';
import { fail } from '../../base/errors.mjs';

const ALGOS = { sha1: 20, sha256: 32 };
const utf8 = new TextDecoder('utf-8', { fatal: true });

const asBytes = (x) => (Buffer.isBuffer(x) ? x : x instanceof Uint8Array ? Buffer.from(x.buffer, x.byteOffset, x.byteLength) : Buffer.from(String(x), 'utf8'));

// The number of id bytes of an algorithm name ('sha1' or 'sha256').
export function idLength(algo = 'sha1') {
  const n = ALGOS[algo];
  if (!n) fail('BAD_FORMAT', `unknown Git object format: ${algo}`);
  return n;
}

// The Git id (hex) of an object: the hash of "<type> <length>\0" followed by the body.
export function gitId(type, body, algo = 'sha1') {
  idLength(algo);
  const b = asBytes(body);
  return createHash(algo).update(`${type} ${b.length}\0`).update(b).digest('hex');
}

// The whole stored form of a loose object: "<type> <length>\0" + body (not yet deflated).
export function objectBytes(type, body) {
  const b = asBytes(body);
  return Buffer.concat([Buffer.from(`${type} ${b.length}\0`), b]);
}

const isHexId = (s) => typeof s === 'string' && (s.length === 40 || s.length === 64) && /^[0-9a-f]+$/.test(s);

function idBytesOf(id, where) {
  if (Buffer.isBuffer(id) || id instanceof Uint8Array) return asBytes(id);
  if (!isHexId(id)) fail('USAGE', `${where}: not a Git id: ${id}`);
  return Buffer.from(id, 'hex');
}

function textOrNull(bytes) {
  try {
    return utf8.decode(bytes);
  } catch {
    return null;
  }
}

// Reads a tree body into its entries, in stored order: { mode, name, nameBytes, id }.
// mode is the text exactly as stored ('100644', '40000', and old odd modes such as '100664').
export function parseTree(body, idBytes = 20) {
  const b = asBytes(body);
  const out = [];
  let pos = 0;
  while (pos < b.length) {
    const sp = b.indexOf(0x20, pos);
    if (sp < 0) fail('DAMAGED', `Git tree cut off at byte ${pos}: no space after the mode`);
    const mode = b.toString('latin1', pos, sp);
    if (!/^[0-7]{1,7}$/.test(mode)) fail('DAMAGED', `Git tree has a bad mode at byte ${pos}`);
    const nul = b.indexOf(0x00, sp + 1);
    if (nul < 0) fail('DAMAGED', `Git tree cut off at byte ${sp + 1}: no end to the name`);
    if (nul === sp + 1) fail('DAMAGED', `Git tree has an empty name at byte ${sp + 1}`);
    if (nul + 1 + idBytes > b.length) fail('DAMAGED', `Git tree cut off at byte ${nul + 1}: the id is not whole`);
    const nameBytes = Buffer.from(b.subarray(sp + 1, nul));
    out.push({ mode, name: textOrNull(nameBytes), nameBytes, id: b.toString('hex', nul + 1, nul + 1 + idBytes) });
    pos = nul + 1 + idBytes;
  }
  return out;
}

// True when a stored mode text is a folder (a tree).
export function isTreeMode(mode) {
  return (parseInt(String(mode), 8) & 0o170000) === 0o040000;
}

function modeText(mode) {
  if (typeof mode === 'number') return mode.toString(8);
  const m = String(mode);
  if (!/^[0-7]{1,7}$/.test(m)) fail('USAGE', `not a Git tree mode: ${m}`);
  return m;
}

// The order Git keeps tree entries in: by name bytes, where a folder compares as its name plus "/".
export function compareTreeEntries(a, b) {
  return Buffer.compare(a.key, b.key);
}

// Writes a tree body. Entries { mode, nameBytes or name, id }. Sorted in Git's order,
// unless { keepOrder: true } is given (for a rare old tree that Git stored out of order).
export function encodeTree(entries, opts = {}) {
  const rows = entries.map((e) => {
    const nameBytes = e.nameBytes ? asBytes(e.nameBytes) : Buffer.from(String(e.name), 'utf8');
    if (!nameBytes.length) fail('USAGE', 'a Git tree entry needs a name');
    if (nameBytes.includes(0)) fail('USAGE', 'a Git tree entry name may not hold a zero byte');
    const mode = modeText(e.mode);
    const key = isTreeMode(mode) ? Buffer.concat([nameBytes, Buffer.from('/')]) : nameBytes;
    return { mode, nameBytes, key, id: idBytesOf(e.id, 'tree entry') };
  });
  if (!opts.keepOrder) rows.sort(compareTreeEntries);
  const parts = [];
  for (const r of rows) parts.push(Buffer.from(`${r.mode} `, 'latin1'), r.nameBytes, Buffer.from([0]), r.id);
  return Buffer.concat(parts);
}

// "Name <email> 1700000000 +0100" -> { name, email, time, zone, line }
export function parsePerson(text) {
  const lt = text.indexOf('<');
  const gt = text.lastIndexOf('>');
  if (lt < 0 || gt < lt) return { name: null, email: null, time: null, zone: null, line: text };
  const name = text.slice(0, lt).replace(/ $/, '');
  const email = text.slice(lt + 1, gt);
  const m = /^ (\d+) ([+-]\d{4})$/.exec(text.slice(gt + 1));
  return { name, email, time: m ? Number(m[1]) : null, zone: m ? m[2] : null, line: text };
}

// Splits the header part of a commit or tag into { key, value } (value as bytes, continuation
// lines joined with "\n" and without their leading space), and finds the message.
function readHeaders(b, from) {
  const headers = [];
  let pos = from;
  while (pos < b.length) {
    if (b[pos] === 0x0a) return { headers, message: Buffer.from(b.subarray(pos + 1)) };
    let end = b.indexOf(0x0a, pos);
    if (end < 0) end = b.length;
    if (b[pos] === 0x20 && headers.length) {
      const last = headers[headers.length - 1];
      last.value = Buffer.concat([last.value, Buffer.from('\n'), b.subarray(pos + 1, end)]);
    } else {
      const sp = b.indexOf(0x20, pos);
      const keyEnd = sp >= 0 && sp < end ? sp : end;
      headers.push({ key: b.toString('latin1', pos, keyEnd), value: Buffer.from(b.subarray(Math.min(keyEnd + 1, end), end)) });
    }
    pos = end + 1;
  }
  return { headers, message: Buffer.alloc(0) };
}

function readIdLine(b, pos, key, where) {
  const prefix = `${key} `;
  if (b.toString('latin1', pos, pos + prefix.length) !== prefix) return null;
  const end = b.indexOf(0x0a, pos);
  if (end < 0) fail('DAMAGED', `Git ${where} cut off in its ${key} line`);
  const id = b.toString('latin1', pos + prefix.length, end);
  if (!isHexId(id)) fail('DAMAGED', `Git ${where} has a bad ${key} id`);
  return { id, next: end + 1 };
}

// Reads a commit body: { tree, parents, rest } where rest is the exact bytes after the tree
// and parent lines; plus author, committer, message (bytes), headers (from rest), encoding.
export function parseCommit(body) {
  const b = asBytes(body);
  const t = readIdLine(b, 0, 'tree', 'commit');
  if (!t) fail('DAMAGED', 'Git commit does not start with a tree line');
  const parents = [];
  let pos = t.next;
  for (;;) {
    const p = readIdLine(b, pos, 'parent', 'commit');
    if (!p) break;
    parents.push(p.id);
    pos = p.next;
  }
  const rest = Buffer.from(b.subarray(pos));
  const { headers, message } = readHeaders(rest, 0);
  const one = (key) => {
    const h = headers.find((x) => x.key === key);
    return h ? parsePerson(h.value.toString('utf8')) : null;
  };
  const enc = headers.find((x) => x.key === 'encoding');
  return { tree: t.id, parents, rest, author: one('author'), committer: one('committer'), encoding: enc ? enc.value.toString('latin1') : null, message, headers };
}

// Writes a commit body from { tree, parents, rest }.
export function encodeCommit({ tree, parents = [], rest }) {
  if (!isHexId(tree)) fail('USAGE', `encodeCommit: not a Git id: ${tree}`);
  let head = `tree ${tree}\n`;
  for (const p of parents) {
    if (!isHexId(p)) fail('USAGE', `encodeCommit: not a Git id: ${p}`);
    head += `parent ${p}\n`;
  }
  return Buffer.concat([Buffer.from(head, 'latin1'), asBytes(rest ?? Buffer.alloc(0))]);
}

const TAG_TYPES = new Set(['commit', 'tree', 'blob', 'tag']);

// Reads a tag body: { object, type, tag, tagBytes, rest } where rest is the exact bytes after
// the tag line; plus tagger, message (bytes), headers.
export function parseTag(body) {
  const b = asBytes(body);
  const o = readIdLine(b, 0, 'object', 'tag');
  if (!o) fail('DAMAGED', 'Git tag does not start with an object line');
  let pos = o.next;
  const line = (key) => {
    const prefix = `${key} `;
    if (b.toString('latin1', pos, pos + prefix.length) !== prefix) fail('DAMAGED', `Git tag has no ${key} line`);
    const end = b.indexOf(0x0a, pos);
    if (end < 0) fail('DAMAGED', `Git tag cut off in its ${key} line`);
    const v = Buffer.from(b.subarray(pos + prefix.length, end));
    pos = end + 1;
    return v;
  };
  const type = line('type').toString('latin1');
  if (!TAG_TYPES.has(type)) fail('DAMAGED', `Git tag names an unknown type: ${type}`);
  const tagBytes = line('tag');
  const rest = Buffer.from(b.subarray(pos));
  const { headers, message } = readHeaders(rest, 0);
  const tg = headers.find((x) => x.key === 'tagger');
  return { object: o.id, type, tag: textOrNull(tagBytes), tagBytes, rest, tagger: tg ? parsePerson(tg.value.toString('utf8')) : null, message, headers };
}

// Writes a tag body from { object, type, tag or tagBytes, rest }.
export function encodeTag({ object, type, tag, tagBytes, rest }) {
  if (!isHexId(object)) fail('USAGE', `encodeTag: not a Git id: ${object}`);
  if (!TAG_TYPES.has(type)) fail('USAGE', `encodeTag: not a Git object type: ${type}`);
  const name = tagBytes ? asBytes(tagBytes) : Buffer.from(String(tag), 'utf8');
  return Buffer.concat([Buffer.from(`object ${object}\ntype ${type}\ntag `, 'latin1'), name, Buffer.from('\n'), asBytes(rest ?? Buffer.alloc(0))]);
}
