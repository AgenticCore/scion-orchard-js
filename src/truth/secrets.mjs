// Secrets in what is being stored: finding them, masking only their value, and
// sealing the real value for the admins.
//
// The scanner is our own. It judges the VALUE, never the line: a placeholder word elsewhere
// on a line hides nothing, and a look-alike (a variable name, "changeme", an environment
// reference) is not a secret. It never puts a value into a message, an error or a log: a
// finding says which rule, which line, which bytes, and nothing else.
//
// A value that is found is replaced by the fixed text MASK. The file is stored with the
// mask; the real value is sealed for the admins (seal.mjs), or kept nowhere when no admin
// has a vault key. Masking is the same every time, so a file that still holds the secret
// on disk masks to the same stored bytes again and is not seen as changed.

//
// Version 2 (2026-11-21, before any store was in use):
// findings that overlap are joined, not dropped; more key shapes; text in UTF-16 is read;
// the owner can accept a look-alike by its fingerprint.
//
// What the scanner cannot know, said plainly: a password made of letters only, or a pass
// phrase with spaces, looks like a name or a sentence and is not found. A line of a
// ".pgpass" file has no mark that says "password". These are limits, not promises.

import { transcode } from 'node:buffer';
import { keyedMark } from '../base/hash.mjs';

export const SCANNER_FORMAT = 3;
export const MASK = '**MASKED**';
const TEXT_PROBE = 8192;
const MAX_VALUE = 4096;
// How much of one part of a long content is looked at again together with the next part.
// A secret-looking value that is longer than this and crosses the cut between two parts is
// not found (a private key block is carried whole, see carryOf). 64 KiB is far more than
// any token or key in use.
const WINDOW_OVERLAP = 65536;

// Words that are plainly not a secret when they are the whole value.
// (A word that only STARTS like a placeholder is not one: "abc" followed by a real token,
// or "Your-" followed by one, is a secret. So "abc" may be followed by "def…" or digits
// only, and "your" by words only.)
const PLACEHOLDER = /^(?:x+|\*+|\.+|-+|_+|0+|1234\w*|abc(?:def\w*|\d*)|changeme|change[-_]?it|example\w*|sample\w*|dummy\w*|test\w*|fake\w*|placeholder|your(?:[-_][A-Za-z]+)*|(?:replace|insert|change|put|enter|add)[-_](?:me|it|key|here|this|your)[\w-]*|my[-_]?(?:password|secret|token|key)|password|passwd|secret|token|none|null|nil|undefined|true|false|todo|tbd|redacted|masked|hidden|\*\*masked\*\*)$/i;
// A value that only points at where the secret really is: a variable, a template, a call.
// (A "$" is such a pointer only in front of a name or a bracket: a password hash that
// starts with "$2b$" is a value.)
const REFERENCE = /^(?:\$[A-Za-z_{(]|\{\{|<|%[A-Za-z_])|^(?:process\.env\.\w+|os\.environ\b.*|[A-Za-z_][\w.]*\(.*)$/;
// A value made of letters and name separators only is a word or a name, not a secret.
const WORD = /^[A-Za-z_.\-/]+$/;

function entropy(s) {
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

// THE SHAPE OF A SECRET. Two faults were met, one after the other, and the rules below
// answer both. First (a real project of 23,000 files): 452 values were masked by the rule
// for a secret-sounding name, not one of them was a secret, and stored source code was
// changed. Then, after a first repair that only allowed "the signs a key has": real
// passwords with a colon, a semicolon, a bracket or letters of another language were no
// longer masked at all. So the rule is now made of two halves:
//
//   A VALUE IN QUOTES is a value somebody typed. Any sign may stand in it. It is a secret
//   unless it is plainly one of the things below that are NOT secrets.
//   A VALUE WITHOUT QUOTES may be a piece of code. It must also be made of the signs a key
//   or a password has (letters, digits and a few signs; one colon when digits stand in
//   front of it, as in a token "123456:AAH…").
//
// NOT a secret, with or without quotes: a version ("^0.1.5-rc.2"); a path or a file name
// ("/api/v2/token", "~/.ssh/id", "../keys/app.pem", "unused.p8"); an address without a
// password ("https://example.com/a"); a word of a package tool with a colon
// ("workspace:*"); an address for mail; a NAME: words joined by "-", "_" or ".", each of
// them letters with at most four digits ("X-Auth-Token-V2", "my-app-tls-2024",
// "oauth2-client-credentials"); a template ("${…}", "{{…}}"); and a value that already
// holds the mask.
const SECRET_SIGNS = /^[A-Za-z0-9_\-+/=.~!@#^*$%]+$/;
const DIGITS_THEN_COLON = /^([A-Za-z0-9_-]*\d[A-Za-z0-9_-]*):([^:]+)$/;
const CODED_OR_COMPARED = /%[0-9A-Fa-f]{2}|&&/;
const COMPARISON = /^[=!]=/;
const TEMPLATE = /\$\{|\{\{|\}\}|\{[a-z_]+\}/;
// More things that are plainly not secrets: a date with or without a time
// ("2026-11-01T00:00:00Z"), a host with its port ("localhost:3080"), and the name of a
// type with a size ("uint32[8]").
const DATE_TIME = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const HOST_PORT = /^[A-Za-z][\w.-]*:\d{1,5}$/;
const SIZED_TYPE = /^[A-Za-z_]\w*(?:\[\d*\])+$/;
// Text in another language is stored as bytes above 127. A value that is mostly such bytes,
// or that holds them and no digit, is a word or a sentence of that language, not a secret.
// (A password with a few such letters and digits, "Pässwört12345", stays a secret.)
const isForeignText = (value) => {
  let high = 0;
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) > 127) high += 1;
  return high > 0 && (high * 2 > value.length || !/[0-9]/.test(value));
};
// An address that carries a user name and a password ("scheme://user:password…", where
// what follows the second colon is not the port of a host) is a secret as a whole.
const ADDRESS_WITH_PASSWORD = /^[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,200}:(?!\d{1,5}(?:[/?#]|$))[^\s/]/i;
const ADDRESS = /^[a-z][a-z0-9+.-]{1,20}:\/\//i;
const PACKAGE_WORD = /^(?:workspace|npm|file|link|catalog|portal|patch|git|github|gitlab|bitbucket|jsr|node|data|mailto|tel|urn):/i;
// A version or a range of versions: 1.2.3, ^0.1.5-rc.2, ~2.0, >=1.4. What follows the
// number is short and starts as a version's tail does ("-rc.2", "-beta", "+build5"): a
// token glued behind a number ("v1.0-9f8e7d6c…") is not a version.
const VERSION = /^[\^~<>=v]{0,2}\d+\.\d+(?:\.\d+)?(?:[-+](?:rc|alpha|beta|dev|pre|next|canary|nightly|snapshot|build|\d)[\w.]{0,12})?$/i;
// A path: it starts as a path does (a slash, a tilde, dots, a drive letter) and holds
// only what a path holds. A place inside the file may follow a "#".
const PATH = /^(?:~?\/|\.{1,2}[\\/]|[A-Za-z]:[\\/])[\w.@~\-\\/]*(?:#[\w-]*)?$/;
// The name of a file: an ending that files really have. (An ending is checked against a
// list, because a key with a dot in it, such as "Kx8+Qz/Yw3.Vb9", also "ends in a dot and
// letters".)
const FILE_ENDING = new Set('pem key pub p8 p12 pfx crt cer der jks json jsonc yaml yml toml ini env txt md js mjs cjs ts mts tsx jsx py rb go rs java kt cs c h cpp sh ps1 bat cmd xml html htm css scss sql db sqlite log cfg conf properties lock zip gz tar tgz png jpg jpeg gif svg ico pdf csv tsv'.split(' '));
const FILE_NAME = /^(?:[\w.@~+-]+\/)*[\w@~+-][\w.@~+-]*\.([a-z][a-z0-9]{0,6})(?:#[\w-]*)?$/;
const isFileName = (value) => {
  const m = FILE_NAME.exec(value);
  return m !== null && FILE_ENDING.has(m[1]);
};
// An address for mail: the last part is letters only, and the part before the "@" is not a
// mix of capitals, small letters and digits (such a mix is a key with an "@" in it).
const MAIL = /^([\w.+-]+)@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}$/;
const isMail = (value) => {
  const m = MAIL.exec(value);
  return m !== null && !(/[a-z]/.test(m[1]) && /[A-Z]/.test(m[1]) && /[0-9]/.test(m[1]));
};
// A name: at least two words joined by "-", "_" or "."; each word is letters with at most
// four digits behind them and at most three letters after those ("V2", "oauth2", "e2e",
// "sha512"), or a small number with letters ("2xl", "2024"). A word longer than 20 letters
// is not a word of a name.
const NAME_PART = /^(?:[A-Za-z]{1,20}\d{0,4}[A-Za-z]{0,3}|\d{1,4}[A-Za-z]{0,6})$/;
const isName = (value) => {
  const parts = value.split(/[-_.]/);
  // A name starts with a letter ("1.2.3-Summer2024" is a password glued behind a number).
  return parts.length >= 2 && /^[A-Za-z]/.test(parts[0]) && parts.every((p) => NAME_PART.test(p));
};

// True when a value assigned to a secret-sounding name really looks like a secret.
// `quoted`: the value stood in quotes.
// `password`: the name in front is a word for a password ("password", "passwd", "pwd").
// Behind such a name, words joined by signs WITH a digit are a password a person made up
// ("Winter_2025", "Summer2024-Trial-Xy9"), not the name of a thing.
function looksSecret(value, quoted, password = false) {
  if (value.length < 8 || value.length > MAX_VALUE) return false;
  if (value.includes(MASK)) return false; // masked already: a second look finds nothing new
  if (PLACEHOLDER.test(value) || REFERENCE.test(value) || WORD.test(value)) return false;
  if (/^(.)\1+$/.test(value)) return false;
  // A sentence, not a secret. (Only the plain blanks count: a letter of another language is
  // stored as several bytes, and one of them can look like a blank.)
  if (/[ \t\r\n\f\v]/.test(value)) return false;
  if (!ADDRESS_WITH_PASSWORD.test(value)) {
    if (!quoted) {
      const colon = DIGITS_THEN_COLON.exec(value);
      const signs = colon ? colon[1] + colon[2] : value;
      if (!SECRET_SIGNS.test(signs) || CODED_OR_COMPARED.test(value) || COMPARISON.test(value)) return false;
    }
    if (TEMPLATE.test(value) || ADDRESS.test(value) || PACKAGE_WORD.test(value)) return false;
    if (VERSION.test(value) || PATH.test(value) || isFileName(value) || isMail(value)) return false;
    if (isName(value) && !(password && /[0-9]/.test(value))) return false;
    if (DATE_TIME.test(value) || HOST_PORT.test(value) || SIZED_TYPE.test(value) || isForeignText(value)) return false;
  }
  // Without a digit it is words joined by signs ("machine-secret", "token-secret!"), unless
  // small letters, capital letters and a sign all stand in it.
  if (!/[0-9]/.test(value) && !(/[a-z]/.test(value) && /[A-Z]/.test(value) && /[^A-Za-z0-9]/.test(value))) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
  const h = entropy(value);
  // Small and capital letters with digits ("Summer2024") are a password even when short.
  return (h >= 3 && (classes >= 2 || value.length >= 20)) || (h >= 2.5 && classes >= 3);
}

// A VALUE WITHOUT QUOTES THAT IS PLAINLY CODE is not a secret (found on the program's own
// source: `const authors = [...r.facts.authors].sort();` and `const SQL_TOKEN = /[A-Za-z_]…/g;`
// came back masked). Four shapes, each judged by the value and by what stands right behind
// it on its line, never by a word elsewhere on the line:
//   an index or the inside of an array   the value holds a "[" and the next sign is the "]"
//                                        that closes it: `items[idx2]`, `[...r.facts.authors]`
//   an array or an object                the value starts with "[" or "{" and its line closes it
//   a regular expression                 the value starts with "/" and the line goes on as
//                                        one regular expression (closed by "/", its flags,
//                                        then the end, a space or one of ; , . ) ) that holds
//                                        a sign only such an expression has: [ \ ^ $ * ? | (
//   a call                               a name with "(" right behind it: `sha256.digest(x)`
//   a path to a field                    names joined by dots: `settings.windows.pin`
// The value without quotes is taken WHOLE, up to the next space, quote, comma or bracket. (A
// value that was cut short, so that no "(" stood right behind it any more, had the front
// part of a call masked and its last letter left standing.)
// A value in quotes is never judged here: a text in quotes is a value, not code. What stays
// a finding, said plainly: a bare name with digits (a token set to a name such as someVar1)
// cannot be told from a password written without quotes (such as Summer2024), so it is
// still masked. (The examples are written in words here on purpose: written as code, this
// very comment would be masked by the rule it describes.)
// A name that holds the word AUTHOR or AUTHORS (the e-mail of a Git author, a list of
// authors) names a person, not a secret. Names with AUTHORIZATION or AUTH_TOKEN are still
// looked at. (Again in words, not as code, so that this comment is not masked.)
// In an address, what stands between a ":" and a later "@" is a password only when it is
// not the port of the host followed by the rest of the address ("host:8443?mail=a@b").
// (Digits alone before the "@" are a password made of digits: "admin:98765@host".)
const PORT = /^\d{1,5}[/?#]/;
// The name and its value stand on one line: the sign between them may have spaces and tabs
// around it, never the end of a line (in a settings file a name with nothing behind it was
// taking the NAME on the next line for its value, and that name was masked).
const LINE_LOOK = 2000;
const REGEX_LITERAL = /^\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[dgimsuvy]{0,8}(?:$|[\s;,.)])/;
const REGEX_SIGN = /[[\\^$*?|(]/;
const CALL = /^[A-Za-z_$][\w$.]*\(/;
// Names joined by dots, with the sign "!" that some languages put behind a name: a path to
// a field, never a value that was typed in.
// (Each part of such a path is a short name. A token with dots in it, such as
// "hvs.CAESIGh3bXlTZWNyZXQ…", has a long part, or digits between its letters, and is not
// a path to a field.)
const DOTTED_NAME = /^!?[A-Za-z_$][\w$]*(?:!?\.[A-Za-z_$][\w$]*)+!?$/;
const FIELD_PART = /^!?(?:[A-Za-z_$]{1,24}\d{0,3}[A-Za-z_$]{0,24})!?$/;
const isFieldPath = (value) => DOTTED_NAME.test(value) && value.split('.').every((p) => p.length <= 40 && FIELD_PART.test(p));
// A name standing alone as the value, on a line that is plainly a line of a program (it
// ends with ";", or starts with a word only a program has, such as "const"): the value is
// a variable, not a secret. In a settings file a line has neither, so a short password
// written there without quotes is still a secret. (In words, not as code, so that this
// comment is not masked by the rule it describes.)
const NAME_ALONE = /^[A-Za-z_$][\w$]*$/;
const PROGRAM_LINE = /^(?:(?:export\s+)?(?:const|let|var|function|class|default)\b|return\b|if\b|else\b|for\b|while\b|def\b|public\b|private\b|protected\b|static\b|final\b|this\.|self\.)/;
function plainlyCode(value, text, start) {
  if (text[start + value.length] === ']' && value.includes('[')) return true;
  const eol = text.indexOf('\n', start);
  const tail = text.slice(start, Math.min(eol < 0 ? text.length : eol, start + LINE_LOOK)).replace(/\r$/, '');
  if (value[0] === '[' && tail.includes(']')) return true;
  if (value[0] === '{' && value[1] !== '{' && tail.includes('}')) return true;
  if (value[0] === '/' && tail.length < LINE_LOOK && REGEX_SIGN.test(tail) && REGEX_LITERAL.test(tail)) return true;
  if (isFieldPath(value)) return true;
  if (NAME_ALONE.test(value)) {
    const from = Math.max(text.lastIndexOf('\n', start) + 1, start - LINE_LOOK);
    const line = (text.slice(from, start) + tail).trim();
    if (line.endsWith(';') || PROGRAM_LINE.test(line)) return true;
  }
  return CALL.test(tail);
}

// The name in front of the value says what the value is. A name that goes on with one of
// these words names a PLACE or a KIND, not the secret itself: tokenUrl, TOKEN_PATH,
// secret_file, passwordHint, AUTH_MODE, apiKeyEnv, token_checksum, TOKEN_STORAGE_KEY.
const NOT_THE_SECRET = /(?:ur[il]|path|file|filename|dir|folder|name|type|kind|mode|header|prefix|suffix|field|env|label|class|hint|length|size|count|expir(?:y|es|ed|ation)(?:at|in)?|ttl|timeout|algorithm|strategy|provider|endpoint|scope|storage[-_]?key|regex|pattern|format|version|commit|checksum|digest|enabled|required|date|time|timestamp|(?:ed|es)[-_]?(?:at|on|in))(?:[-_]?v?\d{0,3})$/i;

// A private key block, found by walking the text (a pattern that looks for the END of
// every BEGIN took time that grew with the square of the text when the END was missing).
// The finding is what stands between the BEGIN line and its END line.
const KEY_BEGIN = /-----BEGIN ((?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?)-----/g;
function findPrivateKeys(text) {
  const out = [];
  const noEnd = new Set();
  KEY_BEGIN.lastIndex = 0;
  for (let m = KEY_BEGIN.exec(text); m !== null; m = KEY_BEGIN.exec(text)) {
    if (noEnd.has(m[1])) continue;
    const from = m.index + m[0].length;
    const end = text.indexOf(`-----END ${m[1]}-----`, from);
    if (end < 0) {
      noEnd.add(m[1]);
      continue;
    }
    if (end - from >= 20) {
      out.push({ start: from, end });
      KEY_BEGIN.lastIndex = end;
    }
  }
  return out;
}

// What stands behind "Bearer" or "Basic" in a header: a token, when it has letters and
// digits and is not a placeholder or a name.
const bearerLooksSecret = (v) => /[0-9]/.test(v) && /[A-Za-z]/.test(v) && !v.includes(MASK) && !PLACEHOLDER.test(v) && !isName(v) && !isFileName(v);

// Each rule: a name, a pattern with the "g" flag, which group holds the value, and an
// optional extra test of the value: test(value, { text, start, group, match }), with the
// whole text, where the value starts in it, which group of the pattern held it, and the
// whole match. The pattern must match the same bytes every time. A rule with `find`
// instead of a pattern walks the text itself and gives [{ start, end }].
export const RULES = [
  { name: 'private-key', find: findPrivateKeys },
  { name: 'aws-access-key', re: /\b((?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16})\b/g, group: 1 },
  { name: 'aws-secret-key', re: /aws_?secret_?(?:access_?)?key["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi, group: 1 },
  { name: 'github-token', re: /\b((?:gh[pousr]_[A-Za-z0-9]{36,255})|(?:github_pat_[A-Za-z0-9_]{60,255}))\b/g, group: 1 },
  { name: 'slack-token', re: /\b(xox[abprs]-[A-Za-z0-9-]{10,250})\b/g, group: 1 },
  { name: 'stripe-key', re: /\b((?:sk|rk)_live_[0-9A-Za-z]{20,250})\b/g, group: 1 },
  { name: 'google-api-key', re: /\b(AIza[0-9A-Za-z_-]{35})(?![0-9A-Za-z_-])/g, group: 1 },
  { name: 'jwt', re: /\b(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g, group: 1 },
  { name: 'ai-api-key', re: /\b(sk-(?:proj-|ant-|svcacct-)?[A-Za-z0-9_-]{32,255})(?![A-Za-z0-9_-])/g, group: 1 },
  { name: 'azure-key', re: /\b(?:AccountKey|SharedAccessKey|SharedSecretValue)\s*=\s*([A-Za-z0-9+/]{40,200}={0,2})/g, group: 1 },
  { name: 'putty-private-key', re: /Private-Lines: \d+\r?\n((?:[A-Za-z0-9+/=]{1,80}\r?\n){1,200})/g, group: 1 },
  { name: 'url-password', re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"]{1,200}:([^\s@/'"]{3,200})@[^\s/'"]/gi, group: 1, test: (v) => !PLACEHOLDER.test(v) && !REFERENCE.test(v) && !PORT.test(v) },
  {
    name: 'assigned-secret',
    // Group 1 is what the name goes on with ("Url" of tokenUrl). Groups 2 and 3 are a value
    // in quotes. Group 4 is a value without quotes: it ends at a space, a quote, a comma, a
    // bracket, an "&" (the next part of an address) or a letter of another language, and
    // only that one can be code.
    re: /(?:pass(?:word|wd)?|pwd|secret|token(?!iz)|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|auth(?!ors?(?![a-z])))([\w-]{0,40})["']?\]?[ \t]*(?::=|=>|[:=])[ \t]*(?:"([^"\n]{8,4096})"|'([^'\n]{8,4096})'|([^\s"',;()\]&\x80-\xff]{8,4096})(?![^\s"',;()\]&\x80-\xff]|\())/gi,
    group: [2, 3, 4],
    test: (value, at) => !NOT_THE_SECRET.test(at.match[1]) && looksSecret(value, at.group !== 4, /^(?:pass|pwd)/i.test(at.match[0])) && !(at.group === 4 && plainlyCode(value, at.text, at.start)),
  },
  { name: 'bearer-token', re: /\b(?:Bearer|Basic)[ \t]+([A-Za-z0-9._~+/=-]{20,4096})(?![A-Za-z0-9._~+/=-])/g, group: 1, test: bearerLooksSecret },
];

// True when the bytes are text this scanner reads (no zero byte near the start).
export function isText(bytes) {
  return bytes.subarray(0, TEXT_PROBE).indexOf(0) < 0;
}

// The fingerprint of a value in one store: a keyed mark, in hex. It lets the owner accept a
// look-alike (the rule book setting "secrets.accepted") without the value being written
// anywhere. It is worked out by the person who has the value; the scanner never reports it.
export function secretFingerprint(storeId, value) {
  return keyedMark(Buffer.from(`secret-ok:${storeId}`, 'utf8'), value).toString('hex');
}

// Finds the secrets in a text. Returns [{ rule, start, end, line }] with byte offsets of the
// VALUE in `bytes`, sorted, never overlapping. No finding ever holds the value itself.
//   opts.accepted + opts.storeId   fingerprints of look-alikes the owner accepted
//   opts.force                     scan also when the bytes do not look like text
export function scanSecrets(bytes, opts = {}) {
  if (!opts.force && !isText(bytes)) return [];
  // One character per byte, so that positions in the text are positions in the bytes.
  const text = bytes.toString('latin1');
  const found = [];
  for (const rule of RULES) {
    if (rule.find) {
      for (const f of rule.find(text)) found.push({ rule: rule.name, start: f.start, end: f.end });
      continue;
    }
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      const groups = Array.isArray(rule.group) ? rule.group : [rule.group];
      const g = groups.find((n) => m[n] !== undefined);
      if (g === undefined) continue;
      const value = m[g];
      const start = m.index + m[0].lastIndexOf(value);
      if (rule.test && !rule.test(value, { text, start, group: g, match: m })) continue;
      found.push({ rule: rule.name, start, end: start + value.length });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = [];
  for (const f of found) {
    const last = out[out.length - 1];
    if (last && f.start < last.end) {
      // Two findings that overlap are one value to mask: from the first start to the last end.
      if (f.end > last.end) last.end = f.end;
      continue;
    }
    out.push(f);
  }
  if (opts.accepted && opts.accepted.size && opts.storeId) {
    out = out.filter((f) => !opts.accepted.has(secretFingerprint(opts.storeId, bytes.subarray(f.start, f.end))));
  }
  let line = 1;
  let at = 0;
  for (const f of out) {
    for (; at < f.start; at++) if (bytes[at] === 10) line += 1;
    f.line = line;
  }
  return out;
}

// Replaces every found value by MASK. Returns { bytes, values }: the masked bytes, and the
// real values in the order of the findings (to be sealed at once and then forgotten).
export function maskSecrets(bytes, findings) {
  if (!findings.length) return { bytes, values: [] };
  const parts = [];
  const values = [];
  const mask = Buffer.from(MASK, 'latin1');
  let at = 0;
  for (const f of findings) {
    parts.push(bytes.subarray(at, f.start), mask);
    values.push(Buffer.from(bytes.subarray(f.start, f.end)));
    at = f.end;
  }
  parts.push(bytes.subarray(at));
  return { bytes: Buffer.concat(parts), values };
}

// ── Text in other forms ─────────────────────────────────────────────────────
// Windows tools often write text as UTF-16 (two bytes per letter, after a two-byte mark).
// Such a file is full of zero bytes and would pass as "not text". It is read here as what
// it is: scanned as text, and masked without losing its form.

// The form of a text and how many bytes its mark takes: { form, skip }.
// UTF-16 is known by its two-byte mark, or, without one, by its look: every second byte zero.
function formOf(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe && !(bytes.length >= 4 && bytes[2] === 0 && bytes[3] === 0)) return { form: 'utf16le', skip: 2 };
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { form: 'utf16be', skip: 2 };
  if (isText(bytes)) return { form: 'plain', skip: 0 };
  const n = Math.min(bytes.length, TEXT_PROBE) & ~1;
  if (n >= 16) {
    let even = 0;
    let odd = 0;
    for (let i = 0; i < n; i += 2) {
      if (bytes[i] === 0) even += 1;
      if (bytes[i + 1] === 0) odd += 1;
    }
    const pairs = n / 2;
    if (odd > pairs * 0.4 && even < pairs * 0.05) return { form: 'utf16le', skip: 0 };
    if (even > pairs * 0.4 && odd < pairs * 0.05) return { form: 'utf16be', skip: 0 };
  }
  return { form: null, skip: 0 };
}

// 'plain' (one byte per letter, or UTF-8), 'utf16le', 'utf16be', or null (not text).
export function textForm(bytes) {
  return formOf(bytes).form;
}

function utf16ToUtf8(body, form) {
  const even = body.subarray(0, body.length - (body.length % 2));
  const le = form === 'utf16be' ? Buffer.from(even).swap16() : even;
  return transcode(le, 'utf16le', 'utf8');
}

function utf8ToUtf16(view, form) {
  const le = transcode(view, 'utf8', 'utf16le');
  return form === 'utf16be' ? Buffer.from(le).swap16() : le;
}

// Looks at the bytes of one whole content, in whatever text form it is.
// Returns { form, findings, mask() }: mask() gives { bytes, values } with the masked content
// in the same form as it came, and the real values (as UTF-8) in the order of the findings.
export function inspectSecrets(bytes, opts = {}) {
  const { form, skip } = formOf(bytes);
  if (form === null) return { form, findings: [], mask: () => ({ bytes, values: [] }) };
  const plain = () => {
    const findings = scanSecrets(bytes, { ...opts, force: true });
    return { form: 'plain', findings, mask: () => maskSecrets(bytes, findings) };
  };
  if (form === 'plain') return plain();
  const view = utf16ToUtf8(bytes.subarray(skip), form);
  const findings = scanSecrets(view, { ...opts, force: true });
  if (!findings.length) {
    // Fixed: two bytes in front of an ordinary text made it
    // "UTF-16", and nothing was found in it. A text that only wears the mark is read as the
    // plain text it is.
    const asPlain = plain();
    if (asPlain.findings.length) return asPlain;
  }
  return {
    form,
    findings,
    mask: () => {
      const m = maskSecrets(view, findings);
      const tail = (bytes.length - skip) % 2 ? bytes.subarray(bytes.length - 1) : Buffer.alloc(0); // a stray last byte is kept
      return { bytes: Buffer.concat([bytes.subarray(0, skip), utf8ToUtf16(m.bytes, form), tail]), values: m.values };
    },
  };
}

// How much of a window is carried into the next one. A private key block that is still
// open at the end of the window (its BEGIN line is there, its END line is not) is carried
// whole, so a block that crosses the cut between two parts is found, however long it is
// (up to MAX_BLOCK).
const MAX_BLOCK = 1024 * 1024;
const BEGIN_MARK = Buffer.from('-----BEGIN ');
const END_MARK = Buffer.from('-----END ');
function carryOf(window) {
  let keep = Math.max(0, window.length - WINDOW_OVERLAP);
  const begin = window.lastIndexOf(BEGIN_MARK);
  if (begin >= 0 && begin < keep && window.length - begin <= MAX_BLOCK && window.indexOf(END_MARK, begin) < 0 && window.subarray(begin, begin + 60).includes('PRIVATE KEY')) keep = begin;
  return Buffer.from(window.subarray(keep));
}

// Scans a long content part by part, without holding it in memory. push(part) gives the
// findings in that part (also those that reach over from the part before). The form of the
// text is decided by the first part.
export function streamScanner(opts = {}) {
  let form;
  let carry = Buffer.alloc(0);
  let rawCarry = Buffer.alloc(0);
  let odd = Buffer.alloc(0);
  const scanWindow = (prev, bytes) => {
    const window = prev.length ? Buffer.concat([prev, bytes]) : bytes;
    return { found: scanSecrets(window, { ...opts, force: true }), carry: carryOf(window) };
  };
  return {
    get form() {
      return form;
    },
    push(part) {
      let body = part;
      if (form === undefined) {
        const f = formOf(part);
        form = f.form;
        body = part.subarray(f.skip);
      }
      if (form === null) return [];
      // The bytes as they are. (For UTF-16 too: a text that only wears the mark of UTF-16
      // is still read.)
      const raw = scanWindow(rawCarry, part);
      rawCarry = raw.carry;
      if (form === 'plain') return raw.found;
      const whole = odd.length ? Buffer.concat([odd, body]) : body;
      const even = whole.length - (whole.length % 2);
      odd = Buffer.from(whole.subarray(even));
      const view = scanWindow(carry, utf16ToUtf8(whole.subarray(0, even), form));
      carry = view.carry;
      return [...view.found, ...raw.found];
    },
  };
}
