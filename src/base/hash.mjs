// Hashing ("hash", format 1).
//
// Every hash is sha256 over "orchard:<domain>" + one zero byte + the data.
// The domain says what kind of thing the hash names, so a hash of one kind
// can never be mistaken for another kind. The list of domains is closed.
//
// An id is text: one letter for the kind, "_", then 64 hex characters.
// Inside encoded records an id is 33 bytes: one tag byte, then the 32 hash bytes.

import { createHash, createHmac } from 'node:crypto';
import { fail } from './errors.mjs';

export const HASH_FORMAT = 1;

// domain -> [letter in the text id, tag byte in records]
export const DOMAINS = Object.freeze({
  content: ['f', 1], // the bytes of one file version, a reason, any stored text
  chunk: ['k', 2], // one piece of a large content
  change: ['c', 3], // one change record
  tree: ['t', 4], // one folder listing (worked out, never truth)
  key: ['y', 5], // one registered public key
  proposal: ['p', 6], // what voters sign for
  record: ['r', 7], // any other signed or chained record
  snapshot: ['s', 8], // the files of a project at one point (worked out)
  manifest: ['m', 9], // the list of pieces of one large content; carries the hash of that content
  node: ['n', 10], // one node of the knowledge graph: worked out from its file and name, never random
});

const byLetter = new Map();
const byTag = new Map();
for (const [name, [letter, tag]] of Object.entries(DOMAINS)) {
  byLetter.set(letter, name);
  byTag.set(tag, name);
}

// Domains that never become ids: they only separate hash inputs.
const PLAIN_DOMAINS = new Set(['chain', 'sign', 'mark', 'seal']);

function prefixOf(domain) {
  if (!DOMAINS[domain] && !PLAIN_DOMAINS.has(domain)) fail('FAULT', `unknown hash domain: ${domain}`);
  return Buffer.from(`orchard:${domain}\0`, 'utf8');
}

export function hasher(domain) {
  const h = createHash('sha256');
  h.update(prefixOf(domain));
  return h;
}

export function hashBytes(domain, ...parts) {
  const h = hasher(domain);
  for (const p of parts) h.update(p);
  return h.digest();
}

export function idFromRaw(domain, raw) {
  const row = DOMAINS[domain];
  if (!row) fail('FAULT', `domain ${domain} has no ids`);
  if (raw.length !== 32) fail('BAD_ID', 'a hash must be 32 bytes');
  return `${row[0]}_${Buffer.from(raw).toString('hex')}`;
}

export function idOf(domain, ...parts) {
  return idFromRaw(domain, hashBytes(domain, ...parts));
}

const ID_RE = /^([a-z])_([0-9a-f]{64})$/;

export function parseId(id, wantDomain) {
  const m = typeof id === 'string' ? ID_RE.exec(id) : null;
  const domain = m ? byLetter.get(m[1]) : undefined;
  if (!domain) fail('BAD_ID', `not a valid id: ${String(id).slice(0, 80)}`);
  if (wantDomain && domain !== wantDomain) fail('BAD_ID', `expected the id of a ${wantDomain}, got the id of a ${domain}`);
  return { domain, raw: Buffer.from(m[2], 'hex') };
}

export function isId(id, wantDomain) {
  const m = typeof id === 'string' ? ID_RE.exec(id) : null;
  if (!m) return false;
  const domain = byLetter.get(m[1]);
  return Boolean(domain) && (!wantDomain || domain === wantDomain);
}

// Returns the domain name of a text id (e.g. "change" for a c_… id), or null
// when the input is not a valid id. Never throws. Use when you need to branch on
// the kind of an id you received from outside without catching a thrown error.
// Examples: domainOf("c_ab12…") -> "change"; domainOf("not-an-id") -> null.
export function domainOf(id) {
  const m = typeof id === 'string' ? ID_RE.exec(id) : null;
  if (!m) return null;
  return byLetter.get(m[1]) || null;
}

// The 33-byte form used inside encoded records.
export function idToBytes(id, wantDomain) {
  const { domain, raw } = parseId(id, wantDomain);
  const out = Buffer.allocUnsafe(33);
  out[0] = DOMAINS[domain][1];
  raw.copy(out, 1);
  return out;
}

export function idFromBytes(bytes, wantDomain) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 33) fail('BAD_ID', 'an id inside a record must be 33 bytes');
  const domain = byTag.get(bytes[0]);
  if (!domain) fail('BAD_ID', `unknown id tag ${bytes[0]}`);
  if (wantDomain && domain !== wantDomain) fail('BAD_ID', `expected the id of a ${wantDomain}, got the id of a ${domain}`);
  return idFromRaw(domain, bytes.subarray(1));
}

export const ZERO_CHAIN = Buffer.alloc(32);

// One step of a hash chain over an append-only log ("chain", format 1).
// Every records store backend must give exactly this value.
export const CHAIN_FORMAT = 1;

export function chainNext(prevChain, log, seq, key, body) {
  const h = hasher('chain');
  h.update(prevChain);
  const head = Buffer.from(`${log}\0${seq}\0${key}\0`, 'utf8');
  h.update(head);
  h.update(createHash('sha256').update(body).digest());
  return h.digest();
}

// A keyed mark ("mark", format 1): lets the system recognise bytes without keeping them.
export const MARK_FORMAT = 1;

export function keyedMark(key, data) {
  return createHmac('sha256', key).update(prefixOf('mark')).update(data).digest();
}
