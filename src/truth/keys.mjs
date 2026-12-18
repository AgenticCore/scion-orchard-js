import { execFileSync } from 'node:child_process';
// Keys: who is who. A person, an AI actor, an admin, a machine is a registered key.
// A name without its key proves nothing.
//
// A key is an Ed25519 key pair (built into Node). The public half is 32 bytes; its id is
// "y_" + the hash of those bytes. The private half never enters a store: it lives in a key
// file in the person's own key folder.
//
// What is signed ("signature", format 1): the bytes "orchard:sign", a zero byte, then the
// message. A signature made for one purpose can never be used for another, because every
// message starts with its purpose and the id of the store (see door/request.mjs).

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';

export const SIGNATURE_FORMAT = 1;
const PREFIX = Buffer.from('orchard:sign\0', 'utf8');

export function keyIdOf(publicKey) {
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) fail('BAD_ID', 'a public key is 32 bytes');
  return idOf('key', publicKey);
}

const rawPublic = (keyObject) => Buffer.from(keyObject.export({ format: 'jwk' }).x, 'base64url');
const publicObject = (raw) => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(raw).toString('base64url') }, format: 'jwk' });

// A signer: the thing that can sign for one key. { keyId, publicKey, sign(message) }
export function signerOf(privateKey) {
  const publicKey = rawPublic(createPublicKey(privateKey));
  return Object.freeze({
    keyId: keyIdOf(publicKey),
    publicKey,
    sign: (message) => edSign(null, Buffer.concat([PREFIX, message]), privateKey),
  });
}

export function generateKey() {
  const { privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, signer: signerOf(privateKey) };
}

// True only when `signature` was made over `message` by the private half of `publicKey`.
export function verifySignature(publicKey, message, signature) {
  try {
    if (!(signature instanceof Uint8Array) || signature.length !== 64) return false;
    return edVerify(null, Buffer.concat([PREFIX, message]), publicObject(publicKey), signature);
  } catch {
    return false;
  }
}

// ── Key files ───────────────────────────────────────────────────────────────
// One private key per file, as PEM text, optionally locked with a passphrase.

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function keyFileOf(keyDir, name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) fail('USAGE', 'a key name is 1 to 64 letters, digits, dots, dashes or underscores');
  return path.join(keyDir, `${name}.pem`);
}

export function saveKeyFile(keyDir, name, privateKey, { passphrase } = {}) {
  const file = keyFileOf(keyDir, name);
  if (fs.existsSync(file)) fail('EXISTS', `the key file ${file} exists already; a key is never overwritten`);
  fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  const pem = passphrase ? privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }) : privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(file, pem, { mode: 0o600, flag: 'wx' });
  return file;
}

// Where a path really is: links and junctions on the way are followed. (A folder that does
// not exist yet has no real place; its written path is used.)
function realPlace(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

// True when the two names mean the same file on this machine. Asked of the file system
// itself, so no platform is assumed: a file system that ignores upper and lower case says so.
function sameFile(a, b) {
  if (a === b) return true;
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

function inside(file, dir) {
  const top = realPlace(dir);
  let cur = realPlace(file);
  // Walk up from the file. Each folder on the way is compared as a file on disk, not as text.
  for (;;) {
    if (sameFile(cur, top)) return true;
    const up = path.dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

// Loads a key file and gives its signer. Refuses with KEY_UNSAFE a key file that is a
// symbolic link, that others can read (where the system has such rights), or that lies
// inside a store or project folder named in `notInside`, also when the path given reaches
// it through a link, a junction or other letter case.
// Known limit: on Windows a file has no such "mode"; who else may read the key file is not
// checked there by this function.
export function loadKeyFile(file, { passphrase, notInside = [] } = {}) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    fail('UNKNOWN', `there is no key file ${file}`);
  }
  if (stat.isSymbolicLink()) fail('KEY_UNSAFE', `the key file ${file} is a symbolic link`);
  if (!stat.isFile()) fail('KEY_UNSAFE', `${file} is not a plain file`);
  // A second name for the same file (a hard link) could lie inside a project while this one does not.
  if (stat.nlink > 1) fail('KEY_UNSAFE', `the key file ${file} has ${stat.nlink} names (hard links); keep one copy only, in your own key folder`);
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) fail('KEY_UNSAFE', `the key file ${file} can be read by other users; run: chmod 600 "${file}"`);
  for (const dir of notInside) if (dir && inside(file, dir)) fail('KEY_UNSAFE', `the key file ${file} lies inside ${dir}; a private key never lives in a project or a store`);
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: fs.readFileSync(file), format: 'pem', passphrase });
  } catch {
    fail('BAD_SIGNATURE', `the key file ${file} cannot be opened: wrong passphrase, or not a key file`);
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') fail('BAD_SIGNATURE', `the key file ${file} holds another kind of key`);
  return signerOf(privateKey);
}

// Shell-free external KMS/HSM signer hook (mirrors ORCHARD_SIGNER_CMD in orchard-rs).
// Pipes raw payload bytes on stdin and returns raw 64-byte signature Buffer from stdout.
export function signViaExternalHook(cmdParts, payloadBytes, timeoutMs = 15000) {
  if (!Array.isArray(cmdParts) || cmdParts.length === 0 || !cmdParts[0]) {
    fail('USAGE', 'signer hook command must be a non-empty array of [exe, ...args]');
  }
  const [exe, ...args] = cmdParts;
  const sig = execFileSync(exe, args, { input: Buffer.from(payloadBytes), shell: false, timeout: timeoutMs });
  if (!Buffer.isBuffer(sig) || sig.length === 0) fail('FAULT', 'external signer returned empty signature');
  return sig;
}
