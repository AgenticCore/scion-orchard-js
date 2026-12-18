// A certificate of our own making.
//
// A server that listens beyond this machine must speak HTTPS, and for that it needs a
// certificate and its key. Node has no command to make one, and nothing is downloaded. So
// this file writes a small self-signed X.509 certificate itself: an ECDSA key on the curve
// P-256, signed with SHA-256, good for the name or the address the server is reached at.
//
// Nobody else signs it. A client trusts it because it is told its fingerprint (the SHA-256
// of the certificate's bytes) and accepts exactly that certificate ("orchard remote add
// NAME URL --pin FINGERPRINT"): a company's own server needs no outside authority.
//
// The time is handed in (now); the serial number is random.

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { fail } from '../base/errors.mjs';

// ── DER, as much of it as a certificate needs ────────────────────────────────

function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  let head;
  if (body.length < 128) head = Buffer.from([tag, body.length]);
  else {
    const bytes = [];
    for (let n = body.length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
    head = Buffer.from([tag, 0x80 + bytes.length, ...bytes]);
  }
  return Buffer.concat([head, body]);
}

const seq = (...parts) => der(0x30, ...parts);
const set = (...parts) => der(0x31, ...parts);
const oid = (bytes) => der(0x06, Buffer.from(bytes));
const utf8 = (text) => der(0x0c, Buffer.from(text, 'utf8'));
const bits = (bytes) => der(0x03, Buffer.from([0]), bytes);
const octets = (bytes) => der(0x04, bytes);
const explicit = (n, inner) => der(0xa0 + n, inner);

function integer(bytes) {
  let b = Buffer.from(bytes);
  while (b.length > 1 && b[0] === 0 && b[1] < 0x80) b = b.subarray(1);
  if (b[0] >= 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return der(0x02, b);
}

// A time: UTCTime up to 2049, GeneralizedTime from 2050 on (as X.509 asks).
function time(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  const rest = `${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`;
  const year = d.getUTCFullYear();
  return year < 2050 ? der(0x17, Buffer.from(`${two(year % 100)}${rest}`, 'ascii')) : der(0x18, Buffer.from(`${year}${rest}`, 'ascii'));
}

const OID_ECDSA_SHA256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]; // 1.2.840.10045.4.3.2
const OID_COMMON_NAME = [0x55, 0x04, 0x03]; // 2.5.4.3
const OID_ALT_NAME = [0x55, 0x1d, 0x11]; // 2.5.29.17

const NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

// The name as an entry of "subject alternative names": an IPv4 address, or a DNS name.
function altName(name) {
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (ip) {
    const parts = ip.slice(1).map(Number);
    if (parts.some((n) => n > 255)) fail('USAGE', `"${name}" is not an address`);
    return der(0x87, Buffer.from(parts));
  }
  return der(0x82, Buffer.from(name, 'ascii'));
}

const pem = (label, bytes) => `-----BEGIN ${label}-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

// Makes a key and a self-signed certificate for `name`.
//   { name, days, now } -> { cert (PEM), key (PEM), fingerprint (64 hex letters), notAfter }
export function makeCertificate({ name, days = 365, now }) {
  if (typeof name !== 'string' || !NAME.test(name)) fail('USAGE', 'a certificate is made for the name or the address the server is reached at: letters, digits, dots and dashes');
  if (!Number.isSafeInteger(now)) fail('USAGE', 'a certificate is made with the time handed in');
  if (!Number.isSafeInteger(days) || days < 1 || days > 3650) fail('USAGE', 'a certificate is good for 1 to 3650 days');
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x01;
  const algorithm = seq(oid(OID_ECDSA_SHA256));
  const who = seq(set(seq(oid(OID_COMMON_NAME), utf8(name))));
  // A minute of room backwards, for a client whose clock is a little behind.
  const notBefore = now - 60000;
  const notAfter = now + days * 24 * 60 * 60 * 1000;
  const extensions = explicit(3, seq(seq(oid(OID_ALT_NAME), octets(seq(altName(name))))));
  const tbs = seq(explicit(0, integer([2])), integer(serial), algorithm, who, seq(time(notBefore), time(notAfter)), who, publicKey.export({ type: 'spki', format: 'der' }), extensions);
  const signature = sign('sha256', tbs, privateKey);
  const cert = seq(tbs, algorithm, bits(signature));
  return {
    cert: pem('CERTIFICATE', cert),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    fingerprint: createHash('sha256').update(cert).digest('hex'),
    notAfter,
  };
}

// The fingerprint of a certificate in PEM form, as a client pins it.
export function fingerprintOf(certPem) {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(String(certPem));
  if (!m) fail('USAGE', 'this is not a certificate in PEM form');
  return createHash('sha256').update(Buffer.from(m[1].replace(/\s+/g, ''), 'base64')).digest('hex');
}
