// Windows only: who may read a private key file.
//
// On Linux and macOS a file has a mode, and loadKeyFile (truth/keys.mjs) refuses a key file
// that others can read. A Windows file has no mode: who may read it is in its access list.
// The system's own tools read and set that list (icacls, whoami); no part of Node does. So
// this one file starts those two programs, and nothing else of the program starts any.
// (That is why it is a file of its own: the layering test gives this one file, and no
// other, the right to start a program.)
//
//   keyFileReaders(file)   the others who may read the file: [] when it is safe
//   lockKeyFile(file)      takes every inherited right away and gives the file to its
//                          owner alone (used when a key file is made)
//
// What counts as safe: the access list allows reading only to the user who runs the
// program, to the system itself (SYSTEM) and to the Administrators of this computer (an
// administrator of the machine can read every file anyway). Users and groups are compared
// by their security id, never by their name, because names differ from language to
// language. The tools are started by their full path in the Windows folder, never found
// through PATH, so another program of the same name is never asked.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail } from '../base/errors.mjs';

// Security ids that may read a key file besides the user:
//   SY / S-1-5-18   : NT AUTHORITY\SYSTEM
//   BA / S-1-5-32-544: BUILTIN\Administrators
// Both appear as either the full SID string or the two-letter short form in
// SDDL output, so both representations are stored here.
const ALWAYS_FINE = new Set(['SY', 'S-1-5-18', 'BA', 'S-1-5-32-544']);

// SDDL rights strings that grant read access to a file's bytes.
//   GA: Generic All     GR: Generic Read
//   FA: File All        FR: File Read
//   CC: "read data" (create-child is overloaded for files as "read data")
const READ_WORDS = ['GA', 'GR', 'FA', 'FR', 'CC'];

// Raw access-mask bits that imply read access.
//   0x00000001: FILE_READ_DATA
//   0x10000000: GENERIC_ALL
//   0x80000000: GENERIC_READ
const READ_BITS = 0x1 | 0x10000000 | 0x80000000;

const tool = (systemRoot, name) => path.join(systemRoot || 'C:\\Windows', 'System32', name);
const run = (systemRoot, name, args) => execFileSync(tool(systemRoot, name), args, { encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true });

let mySid = null;

// Clears the cached user SID so the next call to userSid() fetches it again.
// Intended for tests that need to exercise different SID values in the same
// process without restarting Node.
export function clearUserSidCache() {
  mySid = null;
}

// The security id of the user who runs this program.
function userSid(systemRoot) {
  if (mySid) return mySid;
  let text;
  try {
    text = run(systemRoot, 'whoami.exe', ['/user', '/fo', 'csv', '/nh']).toString('utf8');
  } catch {
    fail('KEY_UNSAFE', 'the program could not ask Windows who runs it (whoami.exe did not answer), so it cannot tell who else may read your key file. Nothing was signed');
  }
  const m = /"(S-1-[0-9-]+)"/.exec(text);
  if (!m) fail('KEY_UNSAFE', 'the program could not read who runs it from the answer of whoami.exe, so it cannot tell who else may read your key file. Nothing was signed');
  mySid = m[1];
  return mySid;
}

// The access list of a file in its text form (SDDL), as icacls saves it.
function accessListOf(file, systemRoot) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-acl-'));
  const out = path.join(dir, 'acl.txt');
  try {
    try {
      run(systemRoot, 'icacls.exe', [file, '/save', out, '/q']);
    } catch {
      fail('KEY_UNSAFE', `the program could not read who may read the key file ${file} (icacls.exe did not answer). Nothing was signed`);
    }
    let raw;
    try {
      raw = fs.readFileSync(out);
    } catch {
      fail('KEY_UNSAFE', `the program could not read who may read the key file ${file}. Nothing was signed`);
    }
    // icacls writes UTF-16 text: the file name on one line, the access list on the next.
    const text = raw.toString(raw[1] === 0 ? 'utf16le' : 'utf8');
    const m = /D:[^\r\n]*/.exec(text);
    if (!m) fail('KEY_UNSAFE', `the access list of the key file ${file} could not be read. Nothing was signed`);
    return m[0];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Does an entry of the access list give the right to read the bytes?
function lets(rights) {
  if (/^0x[0-9a-f]+$/i.test(rights)) return (Number.parseInt(rights.slice(2), 16) & READ_BITS) !== 0;
  for (let i = 0; i < rights.length; i += 2) if (READ_WORDS.includes(rights.slice(i, i + 2).toUpperCase())) return true;
  return false;
}

// The security ids, other than the user, the system and the Administrators, that may read
// the file. [] when only those may.
//   opts.systemRoot  the Windows folder (the program is handed it; default C:\Windows)
export function keyFileReaders(file, opts = {}) {
  const me = userSid(opts.systemRoot);
  const list = accessListOf(file, opts.systemRoot);
  const others = new Set();
  // Each entry: (type;flags;rights;object;inherited object;who)
  for (const m of list.matchAll(/\(([^;()]*);([^;()]*);([^;()]*);[^;()]*;[^;()]*;([^;()]*)\)/g)) {
    const [, type, flags, rights, who] = m;
    if (type !== 'A') continue; // a "deny" entry takes rights away; it never gives one
    if ((flags.match(/../g) || []).includes('IO')) continue; // "inherit only": for what is made inside, not for this file
    if (who === me || ALWAYS_FINE.has(who)) continue;
    if (lets(rights)) others.add(who);
  }
  return [...others].sort();
}

// Gives the file to the user alone: the inherited rights are taken away, and the user gets
// full rights. Used when a key file is made, so that it is safe from its first moment on.
export function lockKeyFile(file, opts = {}) {
  const me = userSid(opts.systemRoot);
  try {
    run(opts.systemRoot, 'icacls.exe', [file, '/inheritance:r', '/grant:r', `*${me}:F`, '/q']);
  } catch {
    fail('KEY_UNSAFE', `the program could not make the key file ${file} readable by you alone (icacls.exe did not answer). Do it by hand: icacls "${file}" /inheritance:r /grant:r "%USERNAME%:F"`);
  }
  const left = keyFileReaders(file, opts);
  if (left.length) fail('KEY_UNSAFE', `the key file ${file} can still be read by others (${left.join(', ')}). Do it by hand: icacls "${file}" /inheritance:r /grant:r "%USERNAME%:F"`);
}

// Refuses a key file that others may read. A no-op on Linux and macOS (the mode check of
// loadKeyFile does it there).
export function checkKeyFileAcl(file, opts = {}) {
  if (process.platform !== 'win32') return;
  const others = keyFileReaders(file, opts);
  if (others.length) {
    fail('KEY_UNSAFE', `the key file ${file} can be read by other users of this computer (${others.join(', ')}). Make it yours alone: icacls "${file}" /inheritance:r /grant:r "%USERNAME%:F"`);
  }
}
