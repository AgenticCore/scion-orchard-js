// Sealing: bytes that only the holders of certain private keys can read ("seal", format 1).
// Used for the real value of a masked secret (for the admins) and, later, for hidden content.
//
// A vault key is an X25519 key pair (built into Node). Its private half lives in the admin's
// own key folder; its 32-byte public half is in the key register.
//
//   sealed = 01, ephemeral public key (32), nonce (12), ciphertext, tag (16)
// A fresh key pair is made for every seal. The shared secret of that pair and the reader's
// key goes through HKDF-SHA256 (info "orchard:seal") to an AES-256-GCM key.
// The ephemeral public key and the reader's public key are bound into the tag.

import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { fail } from '../base/errors.mjs';

export const SEAL_FORMAT = 1;
// A seal is: 1 format byte + 32 ephemeral public key + 12 nonce + 0+ ciphertext + 16 auth tag.
export const SEAL_MIN_BYTES = 1 + 32 + 12 + 16;

const INFO = Buffer.from('orchard:seal', 'utf8');

const rawPublic = (keyObject) => Buffer.from(keyObject.export({ format: 'jwk' }).x, 'base64url');
const publicObject = (raw) => createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(raw).toString('base64url') }, format: 'jwk' });

export function generateVaultKey() {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return { privateKey, publicKey: rawPublic(publicKey) };
}

export function vaultPublicOf(privateKey) {
  return rawPublic(createPublicKey(privateKey));
}

function keyFor(shared, ephemeral, reader) {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([ephemeral, reader]), INFO, 32));
}

// Seals bytes for one reader. opts.ephemeral and opts.nonce are for fixed test vectors only.
export function seal(readerPublic, bytes, opts = {}) {
  if (!(readerPublic instanceof Uint8Array) || readerPublic.length !== 32) fail('USAGE', 'a vault key is 32 bytes');
  const eph = opts.ephemeral || generateKeyPairSync('x25519').privateKey;
  const ephPublic = rawPublic(createPublicKey(eph));
  const shared = diffieHellman({ privateKey: eph, publicKey: publicObject(readerPublic) });
  const nonce = opts.nonce || randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(shared, ephPublic, Buffer.from(readerPublic)), nonce);
  cipher.setAAD(Buffer.concat([ephPublic, Buffer.from(readerPublic)]));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([Buffer.from([SEAL_FORMAT]), ephPublic, nonce, body, cipher.getAuthTag()]);
}

// Returns true when `bytes` has the right length and format byte to be a seal,
// without attempting to open it. Use before unseal() when the caller wants a
// fast pre-check with a clear error path.
export function isSeal(bytes) {
  return bytes instanceof Uint8Array && bytes.length >= SEAL_MIN_BYTES && bytes[0] === SEAL_FORMAT;
}

// Opens a seal with the reader's private key. Refuses (BAD_SIGNATURE) what was not sealed
// for this key or was changed.
export function unseal(readerPrivate, sealed) {
  if (!(sealed instanceof Uint8Array) || sealed.length < SEAL_MIN_BYTES) fail('DAMAGED', 'a seal is cut off');
  if (sealed[0] !== SEAL_FORMAT) fail('BAD_FORMAT', `a seal has format ${sealed[0]}`);
  const buf = Buffer.from(sealed);
  const ephPublic = buf.subarray(1, 33);
  const nonce = buf.subarray(33, 45);
  const tag = buf.subarray(buf.length - 16);
  const body = buf.subarray(45, buf.length - 16);
  const reader = rawPublic(createPublicKey(readerPrivate));
  try {
    const shared = diffieHellman({ privateKey: readerPrivate, publicKey: publicObject(ephPublic) });
    const decipher = createDecipheriv('aes-256-gcm', keyFor(shared, ephPublic, reader), nonce);
    decipher.setAAD(Buffer.concat([ephPublic, reader]));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    fail('BAD_SIGNATURE', 'the seal does not open with this key');
  }
}

// A vault private key from a 32-byte seed (for fixed test vectors).
export function vaultKeyFromSeed(seed) {
  return createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
}
