// The vault: the sealed copy of hidden content ("vault", format 1).
//
// When content is hidden, its plain bytes leave the file store. One copy is kept, sealed for
// the admins who have a vault key: <store>/vault/<content id>.sealed. Only a purge by two
// admins removes it. Nothing but an admin's private vault key opens it.
//
// The file:
//   4 bytes     the length of the head
//   head        encode([1, content id (33 bytes), [[admin key id (33 bytes), sealed key], …], nonce start (8 bytes)])
//               sealed key: a fresh 32-byte key, sealed for that admin's vault key (seal.mjs)
//   frames      the content in pieces of at most 1 MiB, each:
//                 4 bytes   the length of the plain piece
//                 1 byte    1 for the last frame, else 0
//                 the piece, encrypted with AES-256-GCM under the fresh key
//                 (nonce: the nonce start, then the number of the frame as 4 bytes;
//                  extra data: the content id and the last-frame byte)
//                 16 bytes  the tag
// A content with no bytes has one frame of length 0. A file that is cut off, changed, or
// put together from frames of another file does not open.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { seal, unseal } from './seal.mjs';

export const VAULT_FORMAT = 1;
const FRAME = 1024 * 1024;

export function vaultFileOf(store, id) {
  return path.join(store.dir, 'vault', `${id}.sealed`);
}

// The sealed bytes of a content, as a list of buffers (the file is these, one after the other).
//   readers: [{ id, vault }] the admins' key ids and public vault keys
//   eachPart(onPart): gives the plain bytes, part by part
//   opts.key, opts.nonce, opts.seal: for fixed test vectors only
export function sealContent(id, readers, eachPart, onBytes, opts = {}) {
  const key = opts.key || randomBytes(32);
  const nonceStart = opts.nonce || randomBytes(8);
  const idBytes = idToBytes(id, 'content');
  const head = encode([VAULT_FORMAT, idBytes, readers.map((r, i) => [idToBytes(r.id, 'key'), seal(r.vault, key, opts.seal ? opts.seal[i] : {})]), nonceStart]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  onBytes(len);
  onBytes(head);
  let n = 0;
  let held = Buffer.alloc(0);
  const frame = (piece, last) => {
    const nonce = Buffer.alloc(12);
    nonceStart.copy(nonce, 0);
    nonce.writeUInt32BE(n, 8);
    n += 1;
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.concat([idBytes, Buffer.from([last ? 1 : 0])]));
    const body = Buffer.concat([cipher.update(piece), cipher.final()]);
    const h = Buffer.alloc(5);
    h.writeUInt32BE(piece.length);
    h[4] = last ? 1 : 0;
    onBytes(Buffer.concat([h, body, cipher.getAuthTag()]));
  };
  eachPart((part) => {
    held = held.length ? Buffer.concat([held, part]) : Buffer.from(part);
    while (held.length > FRAME) {
      frame(held.subarray(0, FRAME), false);
      held = Buffer.from(held.subarray(FRAME));
    }
  });
  frame(held, true);
  key.fill(0);
}

// Writes the sealed copy of a content. The file is complete, or not there.
export function writeVault(store, id, readers, eachPart) {
  const file = vaultFileOf(store, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    sealContent(id, readers, eachPart, (b) => {
      let off = 0;
      while (off < b.length) off += fs.writeSync(fd, b, off, b.length - off);
    });
    fs.fsyncSync(fd);
  } catch (err) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(tmp, file);
  return file;
}

// Opens sealed bytes with one admin's private vault key. Returns the plain content.
export function openSealed(bytes, id, adminKeyId, vaultPrivate) {
  const cut = () => fail('DAMAGED', `the sealed copy of ${id} is cut off or changed`);
  if (bytes.length < 4) cut();
  const headLen = bytes.readUInt32BE(0);
  if (4 + headLen > bytes.length) cut();
  let head;
  try {
    head = decode(bytes.subarray(4, 4 + headLen));
  } catch {
    cut();
  }
  if (!Array.isArray(head) || head.length !== 4) cut();
  if (head[0] > VAULT_FORMAT) fail('BAD_FORMAT', `the sealed copy has format ${head[0]}`);
  if (idFromBytes(head[1], 'content') !== id) fail('DAMAGED', `this is the sealed copy of another content, not of ${id}`);
  const mine = head[2].find((r) => idFromBytes(r[0], 'key') === adminKeyId);
  if (!mine) fail('NOT_ALLOWED', 'this content was not sealed for your key');
  const key = unseal(vaultPrivate, mine[1]);
  const out = [];
  let at = 4 + headLen;
  for (let n = 0; ; n++) {
    if (at + 5 > bytes.length) cut();
    const len = bytes.readUInt32BE(at);
    const last = bytes[at + 4];
    if (len > FRAME || at + 5 + len + 16 > bytes.length) cut();
    const nonce = Buffer.alloc(12);
    Buffer.from(head[3]).copy(nonce, 0);
    nonce.writeUInt32BE(n, 8);
    try {
      const d = createDecipheriv('aes-256-gcm', key, nonce);
      d.setAAD(Buffer.concat([Buffer.from(head[1]), Buffer.from([last ? 1 : 0])]));
      d.setAuthTag(bytes.subarray(at + 5 + len, at + 5 + len + 16));
      out.push(Buffer.concat([d.update(bytes.subarray(at + 5, at + 5 + len)), d.final()]));
    } catch {
      cut();
    }
    at += 5 + len + 16;
    if (last) break;
  }
  if (at !== bytes.length) cut();
  return Buffer.concat(out);
}

export function readVault(store, id, adminKeyId, vaultPrivate) {
  let bytes;
  try {
    bytes = fs.readFileSync(vaultFileOf(store, id));
  } catch {
    fail('UNKNOWN', `there is no sealed copy of ${id} (it was purged, or it was never hidden)`);
  }
  return openSealed(bytes, id, adminKeyId, vaultPrivate);
}

// Is the whole sealed copy of this content in the vault? (A half-written one has another name.)
export function sealedThere(store, id) {
  try {
    return fs.statSync(vaultFileOf(store, id)).isFile();
  } catch {
    return false;
  }
}

// Every file in the vault folder: [{ file, name, content: the id it is the sealed copy of
// (null: not a name of the vault), tmp: the process that was writing it (null: complete) }].
export function vaultFiles(store) {
  const dir = path.dirname(vaultFileOf(store, 'f_0'));
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.sort().map((name) => {
    const m = /^([a-z]_[0-9a-f]{64})\.sealed(?:\.([0-9]+)\.tmp)?$/.exec(name);
    return { file: path.join(dir, name), name, content: m ? m[1] : null, tmp: m && m[2] ? Number(m[2]) : null };
  });
}

// Takes the sealed copy of a content away, with whatever a writer that was killed left of
// it. (A half-written copy under its temporary name would otherwise stay after a purge, and an
// admin key would still open it.)
//   ids: a Set of content ids.
export function dropVault(store, ids) {
  if (!ids.size) return;
  for (const f of vaultFiles(store)) if (f.content !== null && ids.has(f.content)) fs.rmSync(f.file, { force: true });
}

// Takes away what writers that are gone left half-written in the vault. Returns how many.
export function tidyVault(store) {
  let n = 0;
  for (const f of vaultFiles(store)) {
    if (f.tmp === null || f.tmp === process.pid) continue;
    let alive = true;
    try {
      process.kill(f.tmp, 0);
    } catch (err) {
      alive = err.code === 'EPERM';
    }
    if (alive) continue;
    fs.rmSync(f.file, { force: true });
    n += 1;
  }
  return n;
}
