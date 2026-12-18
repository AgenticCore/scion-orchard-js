// Old Git signatures: is a commit that comes in signed by one of
// the public keys given with the import?
//
// A signature is checked only when public keys are given (--signer-key FILE, any number).
// The result of each signed commit is one of three words:
//   checked      a given key verifies the signature over the commit
//   failed       the key of the signature was given (or keys were given and the signature
//                cannot be read here), and it does not verify
//   not-checked  no key was given, or not the key this signature names
// The result is a fact to read. It gives no trust, no right and no vote, anywhere.
//
// Two kinds of signature are read, written from their public descriptions:
//   - SSH signatures ("-----BEGIN SSH SIGNATURE-----", OpenSSH PROTOCOL.sshsig), with keys
//     ssh-ed25519, ssh-rsa (signatures rsa-sha2-256, rsa-sha2-512) and ecdsa-sha2-nistp256,
//     -nistp384, -nistp521. A key file holds OpenSSH public key lines ("ssh-ed25519 AAAA…",
//     also in the form of an "allowed signers" file).
//   - OpenPGP signatures ("-----BEGIN PGP SIGNATURE-----", RFC 4880): signature packets of
//     version 4, by RSA keys or by EdDSA keys on Ed25519 (algorithm 22), over SHA-1, SHA-224,
//     SHA-256, SHA-384 or SHA-512. A key file holds an OpenPGP public key, armored or not
//     (keys and subkeys of version 4).
// Anything else (an X.509 signature, a version 3 or 6 packet, another algorithm) cannot be
// read here: it is "failed" when keys were given, "not-checked" when none were.
//
// Only node:crypto checks. Nothing here reads a file: the caller hands the bytes in.

import { createHash, createPublicKey, verify } from 'node:crypto';
import { fail } from '../../base/errors.mjs';

export const SIG_RESULTS = Object.freeze(['checked', 'failed', 'not-checked']);

// A small error of this file, caught here: what cannot be read.
class Unreadable extends Error {}
const no = (why) => {
  throw new Unreadable(why);
};
// What cannot be read: our own small error, or a key or signature that node:crypto refuses
// to take (its errors have a code "ERR_…").
const isReadError = (err) => err instanceof Unreadable || Boolean(err && typeof err.code === 'string' && err.code.startsWith('ERR_'));

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
// An unsigned big number without its leading zero bytes.
const unsigned = (bytes) => {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i += 1;
  return bytes.subarray(i);
};
// A big number as exactly `size` bytes (left-padded with zeros).
const padded = (bytes, size) => {
  const b = unsigned(bytes);
  if (b.length > size) no('a number of the signature is too long');
  return Buffer.concat([Buffer.alloc(size - b.length), b]);
};

// ── Armor ────────────────────────────────────────────────────────────────────

function dearmor(text, label) {
  const lines = text.replace(/\r/g, '').split('\n');
  const start = lines.findIndex((l) => l.trim() === `-----BEGIN ${label}-----`);
  if (start < 0) no(`no "${label}" block`);
  const end = lines.findIndex((l, i) => i > start && l.trim() === `-----END ${label}-----`);
  if (end < 0) no(`the "${label}" block has no end`);
  let body = lines.slice(start + 1, end).map((l) => l.trim());
  if (label.startsWith('PGP')) {
    // Header lines ("Version: …") end with a blank line; the checksum line starts with "=".
    const blank = body.indexOf('');
    if (blank >= 0 && body.slice(0, blank).every((l) => /^[A-Za-z][A-Za-z0-9-]*: /.test(l))) body = body.slice(blank + 1);
    body = body.filter((l) => l !== '' && !(l.startsWith('=') && l.length === 5));
  }
  const joined = body.join('');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(joined)) no('the block is not base64');
  return Buffer.from(joined, 'base64');
}

// ── SSH ──────────────────────────────────────────────────────────────────────

function sshReader(buf) {
  let pos = 0;
  const need = (n) => {
    if (pos + n > buf.length) no('the SSH data is cut short');
  };
  const r = {
    u32() {
      need(4);
      const v = buf.readUInt32BE(pos);
      pos += 4;
      return v;
    },
    raw(n) {
      need(n);
      const v = buf.subarray(pos, pos + n);
      pos += n;
      return v;
    },
    bytes() {
      return r.raw(r.u32());
    },
    done: () => pos === buf.length,
  };
  return r;
}

const sshString = (bytes) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(bytes.length);
  return Buffer.concat([len, Buffer.from(bytes)]);
};

const CURVES = {
  nistp256: { crv: 'P-256', size: 32, hash: 'sha256' },
  nistp384: { crv: 'P-384', size: 48, hash: 'sha384' },
  nistp521: { crv: 'P-521', size: 66, hash: 'sha512' },
};

// An SSH public key blob -> { type, key (a KeyObject), curve? }.
function sshKey(blob) {
  const r = sshReader(blob);
  const type = r.bytes().toString('latin1');
  if (type === 'ssh-ed25519') {
    const pk = r.bytes();
    if (pk.length !== 32) no('an Ed25519 key is 32 bytes');
    return { type, key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64u(pk) }, format: 'jwk' }) };
  }
  if (type === 'ssh-rsa') {
    const e = r.bytes();
    const n = r.bytes();
    return { type, key: createPublicKey({ key: { kty: 'RSA', n: b64u(unsigned(n)), e: b64u(unsigned(e)) }, format: 'jwk' }) };
  }
  const m = /^ecdsa-sha2-(nistp256|nistp384|nistp521)$/.exec(type);
  if (m) {
    const curve = CURVES[m[1]];
    if (r.bytes().toString('latin1') !== m[1]) no('the curve of the key does not match its type');
    const q = r.bytes();
    if (q.length !== 1 + 2 * curve.size || q[0] !== 4) no('the point of the ECDSA key is not in its plain form');
    const x = q.subarray(1, 1 + curve.size);
    const y = q.subarray(1 + curve.size);
    return { type, curve, key: createPublicKey({ key: { kty: 'EC', crv: curve.crv, x: b64u(x), y: b64u(y) }, format: 'jwk' }) };
  }
  return no(`the SSH key type "${type.slice(0, 40)}" is not read here`);
}

const SSH_TYPE = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))$/;

// The SSH public keys in a text: every "type base64" pair of a line.
function sshKeysIn(text) {
  const out = [];
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const words = line.trim().split(/\s+/);
    for (let i = 0; i + 1 < words.length; i++) {
      if (!SSH_TYPE.test(words[i]) || !/^[A-Za-z0-9+/]+={0,2}$/.test(words[i + 1])) continue;
      const blob = Buffer.from(words[i + 1], 'base64');
      try {
        if (sshKey(blob).type === words[i]) out.push({ blob });
      } catch (err) {
        if (!isReadError(err)) throw err;
      }
    }
  }
  return out;
}

function checkSsh(text, payload, keys) {
  const r = sshReader(dearmor(text, 'SSH SIGNATURE'));
  if (r.raw(6).toString('latin1') !== 'SSHSIG') no('not an SSH signature');
  if (r.u32() !== 1) no('an SSH signature of another version');
  const pub = r.bytes();
  const namespace = r.bytes();
  const reserved = r.bytes();
  const hashName = r.bytes().toString('latin1');
  const sig = r.bytes();
  // The signature names its key: checked only when that key was given.
  if (!keys.ssh.some((k) => k.blob.equals(pub))) return 'not-checked';
  if (namespace.toString('latin1') !== 'git') return 'failed';
  if (hashName !== 'sha256' && hashName !== 'sha512') return 'failed';
  const digest = createHash(hashName).update(payload).digest();
  const signed = Buffer.concat([Buffer.from('SSHSIG', 'latin1'), sshString(namespace), sshString(reserved), sshString(Buffer.from(hashName, 'latin1')), sshString(digest)]);
  const k = sshKey(pub);
  const s = sshReader(sig);
  const sigType = s.bytes().toString('latin1');
  const sigBytes = s.bytes();
  let ok = false;
  if (k.type === 'ssh-ed25519') ok = sigType === 'ssh-ed25519' && verify(null, signed, k.key, sigBytes);
  else if (k.type === 'ssh-rsa') {
    const alg = sigType === 'rsa-sha2-512' ? 'sha512' : sigType === 'rsa-sha2-256' ? 'sha256' : null;
    ok = alg !== null && verify(alg, signed, k.key, sigBytes);
  } else {
    if (sigType !== k.type) return 'failed';
    const inner = sshReader(sigBytes);
    const rs = Buffer.concat([padded(inner.bytes(), k.curve.size), padded(inner.bytes(), k.curve.size)]);
    ok = verify(k.curve.hash, signed, { key: k.key, dsaEncoding: 'ieee-p1363' }, rs);
  }
  return ok ? 'checked' : 'failed';
}

// ── OpenPGP ──────────────────────────────────────────────────────────────────

// The packets of a binary OpenPGP message: [{ tag, body }].
function packetsOf(buf) {
  const out = [];
  let pos = 0;
  const byte = () => {
    if (pos >= buf.length) no('an OpenPGP packet is cut short');
    const v = buf[pos];
    pos += 1;
    return v;
  };
  const u = (n) => {
    if (pos + n > buf.length) no('an OpenPGP packet is cut short');
    const v = buf.readUIntBE(pos, n);
    pos += n;
    return v;
  };
  while (pos < buf.length) {
    const b = byte();
    if (!(b & 0x80)) no('not an OpenPGP packet');
    let tag;
    let len;
    if (b & 0x40) {
      tag = b & 0x3f;
      const o1 = byte();
      if (o1 < 192) len = o1;
      else if (o1 < 224) len = ((o1 - 192) << 8) + byte() + 192;
      else if (o1 === 255) len = u(4);
      else no('an OpenPGP packet of partial lengths is not read here');
    } else {
      tag = (b >> 2) & 0x0f;
      const kind = b & 3;
      len = kind === 0 ? u(1) : kind === 1 ? u(2) : kind === 2 ? u(4) : buf.length - pos;
    }
    if (pos + len > buf.length) no('an OpenPGP packet is cut short');
    out.push({ tag, body: buf.subarray(pos, pos + len) });
    pos += len;
  }
  return out;
}

function mpiReader(body, start) {
  let pos = start;
  return {
    next() {
      if (pos + 2 > body.length) no('an OpenPGP number is cut short');
      const bits = body.readUInt16BE(pos);
      const n = (bits + 7) >> 3;
      if (pos + 2 + n > body.length) no('an OpenPGP number is cut short');
      const v = body.subarray(pos + 2, pos + 2 + n);
      pos += 2 + n;
      return v;
    },
    get pos() {
      return pos;
    },
  };
}

const ED25519_OID = '2b06010401da470f01';

// A public key packet (or subkey) of version 4 -> { keyId, key, algo } or null.
function pgpKey(body) {
  if (body.length < 6 || body[0] !== 4) return null;
  const algo = body[5];
  let key = null;
  if (algo === 1 || algo === 2 || algo === 3) {
    const m = mpiReader(body, 6);
    const n = m.next();
    const e = m.next();
    key = createPublicKey({ key: { kty: 'RSA', n: b64u(unsigned(n)), e: b64u(unsigned(e)) }, format: 'jwk' });
  } else if (algo === 22) {
    const oidLen = body[6];
    if (oidLen === undefined || 7 + oidLen > body.length) no('the curve of an OpenPGP key is cut short');
    const oid = body.subarray(7, 7 + oidLen).toString('hex');
    if (oid !== ED25519_OID) return null;
    const q = mpiReader(body, 7 + oidLen).next();
    if (q.length !== 33 || q[0] !== 0x40) return null;
    key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64u(q.subarray(1)) }, format: 'jwk' });
  } else return null;
  const head = Buffer.alloc(3);
  head[0] = 0x99;
  head.writeUInt16BE(body.length, 1);
  const fingerprint = createHash('sha1').update(head).update(body).digest();
  return { keyId: fingerprint.subarray(12).toString('hex'), algo, key };
}

function pgpKeysIn(bytes) {
  const text = bytes.toString('latin1');
  const bin = text.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----') ? dearmor(text, 'PGP PUBLIC KEY BLOCK') : bytes[0] & 0x80 ? bytes : null;
  if (!bin) return [];
  const out = [];
  for (const p of packetsOf(bin)) {
    if (p.tag !== 6 && p.tag !== 14) continue;
    try {
      const k = pgpKey(p.body);
      if (k) out.push(k);
    } catch (err) {
      if (!isReadError(err)) throw err;
    }
  }
  return out;
}

const HASHES = { 2: 'sha1', 8: 'sha256', 9: 'sha384', 10: 'sha512', 11: 'sha224' };

// The subpackets of a signature: [{ type, data }].
function subpackets(area) {
  const out = [];
  let pos = 0;
  while (pos < area.length) {
    const o1 = area[pos];
    let len;
    if (o1 < 192) {
      len = o1;
      pos += 1;
    } else if (o1 < 255) {
      if (pos + 1 >= area.length) no('a subpacket is cut short');
      len = ((o1 - 192) << 8) + area[pos + 1] + 192;
      pos += 2;
    } else {
      if (pos + 5 > area.length) no('a subpacket is cut short');
      len = area.readUInt32BE(pos + 1);
      pos += 5;
    }
    if (len < 1 || pos + len > area.length) no('a subpacket is cut short');
    out.push({ type: area[pos] & 0x7f, data: area.subarray(pos + 1, pos + len) });
    pos += len;
  }
  return out;
}

function checkPgp(text, payload, keys) {
  const sigs = packetsOf(dearmor(text, 'PGP SIGNATURE')).filter((p) => p.tag === 2);
  if (sigs.length !== 1) no('one signature packet is expected');
  const body = sigs[0].body;
  if (body.length < 6 || body[0] !== 4) no('only OpenPGP signatures of version 4 are read here');
  const type = body[1];
  const algo = body[2];
  const hashName = HASHES[body[3]];
  const hashedLen = body.readUInt16BE(4);
  if (6 + hashedLen + 2 > body.length) no('the signature is cut short');
  const hashed = body.subarray(6, 6 + hashedLen);
  const unhashedLen = body.readUInt16BE(6 + hashedLen);
  const after = 8 + hashedLen + unhashedLen;
  if (after + 2 > body.length) no('the signature is cut short');
  const unhashed = body.subarray(8 + hashedLen, 8 + hashedLen + unhashedLen);
  const left16 = body.subarray(after, after + 2);
  // Which key signed: the issuer (16) or the issuer fingerprint (33) subpackets.
  const issuers = new Set();
  for (const sp of [...subpackets(hashed), ...subpackets(unhashed)]) {
    if (sp.type === 16 && sp.data.length === 8) issuers.add(sp.data.toString('hex'));
    if (sp.type === 33 && sp.data.length === 21 && sp.data[0] === 4) issuers.add(sp.data.subarray(13).toString('hex'));
  }
  const candidates = issuers.size ? keys.pgp.filter((k) => issuers.has(k.keyId)) : keys.pgp;
  if (!candidates.length) return 'not-checked';
  if (!hashName || (type !== 0x00 && type !== 0x01)) return 'failed';
  // A text signature is made over the text with every line ending as CR LF.
  const data = type === 0x01 ? Buffer.from(payload.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1') : payload;
  const hashedPart = body.subarray(0, 6 + hashedLen);
  const trailer = Buffer.alloc(6);
  trailer[0] = 0x04;
  trailer[1] = 0xff;
  trailer.writeUInt32BE(hashedPart.length, 2);
  const message = Buffer.concat([data, hashedPart, trailer]);
  const digest = createHash(hashName).update(message).digest();
  if (!digest.subarray(0, 2).equals(left16)) return 'failed';
  const rsa = (a) => a === 1 || a === 2 || a === 3;
  for (const k of candidates) {
    if (!(k.algo === algo || (rsa(k.algo) && rsa(algo)))) continue;
    let ok = false;
    try {
      if (rsa(algo)) {
        const size = Math.ceil(k.key.asymmetricKeyDetails.modulusLength / 8);
        ok = verify(hashName, message, k.key, padded(mpiReader(body, after + 2).next(), size));
      } else if (algo === 22) {
        const r2 = mpiReader(body, after + 2);
        const rs = Buffer.concat([padded(r2.next(), 32), padded(r2.next(), 32)]);
        ok = verify(null, digest, k.key, rs);
      }
    } catch (err) {
      if (!isReadError(err)) throw err;
      ok = false;
    }
    if (ok) return 'checked';
  }
  return 'failed';
}

// ── What the import uses ─────────────────────────────────────────────────────

// The public keys of the files given with an import. files: [{ name, bytes }].
// Returns { ssh: [{ blob }], pgp: [{ keyId, key, algo }], given: number of keys }.
// A file that holds no key that can be read here is refused (USAGE), so that a mistyped
// file does not turn every signature into "not checked" without a word.
export function signerKeys(files = []) {
  const out = { ssh: [], pgp: [], given: 0 };
  for (const f of files) {
    const bytes = Buffer.from(f.bytes);
    let found = 0;
    try {
      const pgp = pgpKeysIn(bytes);
      out.pgp.push(...pgp);
      found += pgp.length;
    } catch (err) {
      if (!isReadError(err)) throw err;
    }
    if (!found) {
      const ssh = sshKeysIn(bytes.toString('utf8'));
      out.ssh.push(...ssh);
      found += ssh.length;
    }
    if (!found) fail('USAGE', `the key file ${String(f.name).slice(0, 200)} holds no SSH or OpenPGP public key that can be read here (ssh-ed25519, ssh-rsa, ecdsa-sha2-nistp256/384/521; OpenPGP RSA or Ed25519 keys of version 4)`);
    out.given += found;
  }
  return out;
}

// The signature of a commit: { text, payload } (payload: the bytes that were signed, the
// commit without its signature header), or null when the commit is not signed.
//   body    the whole commit, as Git stores it (tree and parent lines, then the rest)
//   format  'sha1' (header "gpgsig") or 'sha256' (header "gpgsig-sha256")
export function commitSignature(body, format = 'sha1') {
  const header = Buffer.from(`${format === 'sha256' ? 'gpgsig-sha256' : 'gpgsig'} `, 'latin1');
  const b = Buffer.from(body);
  const keep = [];
  let sig = null;
  let inSig = false;
  let pos = 0;
  while (pos < b.length) {
    let end = b.indexOf(0x0a, pos);
    if (end < 0) end = b.length;
    const line = b.subarray(pos, end);
    if (line.length === 0) {
      // The blank line before the message, and the message: kept whole.
      keep.push(b.subarray(pos));
      break;
    }
    if (inSig && line[0] === 0x20) sig.push(line.subarray(1));
    else {
      inSig = false;
      if (sig === null && line.subarray(0, header.length).equals(header)) {
        inSig = true;
        sig = [line.subarray(header.length)];
      } else keep.push(b.subarray(pos, Math.min(end + 1, b.length)));
    }
    pos = end + 1;
  }
  if (!sig) return null;
  return { text: Buffer.concat(sig.flatMap((l, i) => (i ? [Buffer.from('\n'), l] : [l]))).toString('latin1'), payload: Buffer.concat(keep) };
}

// The result of one signature: 'checked' | 'failed' | 'not-checked'.
export function checkOldSignature(sig, keys) {
  if (!sig || !keys || !keys.given) return 'not-checked';
  try {
    if (sig.text.includes('-----BEGIN SSH SIGNATURE-----')) return checkSsh(sig.text, sig.payload, keys);
    if (sig.text.includes('-----BEGIN PGP SIGNATURE-----')) return checkPgp(sig.text, sig.payload, keys);
    return 'failed';
  } catch (err) {
    if (isReadError(err)) return 'failed';
    throw err;
  }
}
