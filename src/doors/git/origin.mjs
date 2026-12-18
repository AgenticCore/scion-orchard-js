// The Git head of an imported change ("githead", format 1).
//
// A change that came from a Git commit keeps what is needed to give that commit again,
// byte for byte, so that its id is the same on export:
//   - the object format of the repository it came from ("sha1" or "sha256");
//   - the exact bytes of the commit after its tree and parent lines: author, committer,
//     time zones, every other header (encoding, gpgsig, mergetag), and the message;
//   - the files of its tree whose Git mode is not one of the four usual ones (an old
//     "100664"): path and mode text. (The usual modes are worked out from the file itself.)
// The tree line and the parent lines are not kept: they are worked out from the files and
// the parents of the change. So a Git commit id is a pure function of the store.
//
// It is stored as content (extra "g" of the change), like a reason: it can be hidden, and
// it is scanned for secrets before it is stored. A commit whose message holds a secret
// keeps no Git head at all: its change is one that was made here, with a plain reason, and
// its commit id is another one on export (the import says so).
//
//   encode([ 1, format, rest, modes ])      modes: [[path, mode text]], sorted by path

import { decode, encode } from '../../base/enc.mjs';
import { fail } from '../../base/errors.mjs';

export const GITHEAD_FORMAT = 1;
export const GIT_FORMATS = Object.freeze(['sha1', 'sha256']);
const MODE = /^[0-7]{5,7}$/;

export function encodeGitHead({ format = 'sha1', rest, modes = [] }) {
  if (!GIT_FORMATS.includes(format)) fail('USAGE', `unknown Git object format: ${String(format).slice(0, 20)}`);
  if (!(rest instanceof Uint8Array)) fail('USAGE', 'a Git head keeps the bytes of the commit after its tree and parent lines');
  const list = [...modes].map(([path, mode]) => [String(path), String(mode)]).sort((a, b) => Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8')));
  for (const [, mode] of list) if (!MODE.test(mode)) fail('USAGE', 'a Git mode is five to seven octal digits');
  return encode([GITHEAD_FORMAT, format, Buffer.from(rest), list]);
}

// THE TAG OBJECT OF AN ANNOTATED TAG ("gittag", format 1). An imported annotated tag keeps
// its Git tag object byte for byte, so that it goes out again as the same tag object with the
// same id, as the Git head of a commit does. It is kept as a content (the field "object" of
// the record named-import, door/named.mjs): it is scanned for secrets before it is stored and
// it can be hidden. Only the first line of a tag object is not kept ("object <id>"): it is
// the id of what the tag points to, worked out on export. A tag of a tag is kept as a chain.
//
//   encode([ 1, format, [rest, …] ])   rest: the bytes of one tag object after its first
//                                       line; the first is the tag on the commit, each next
//                                       one the tag on the one before it (the last is the
//                                       one the name points to)
export const GITTAG_FORMAT = 1;

export function encodeGitTag({ format = 'sha1', chain }) {
  if (!GIT_FORMATS.includes(format)) fail('USAGE', `unknown Git object format: ${String(format).slice(0, 20)}`);
  if (!Array.isArray(chain) || !chain.length || chain.some((r) => !(r instanceof Uint8Array))) fail('USAGE', 'a kept Git tag is one or more tag objects without their first line');
  return encode([GITTAG_FORMAT, format, chain.map((r) => Buffer.from(r))]);
}

export function decodeGitTag(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    fail('DAMAGED', 'the kept Git tag object of a named version is not readable');
  }
  if (!Array.isArray(v) || v.length !== 3 || !Number.isSafeInteger(v[0]) || !Array.isArray(v[2]) || !v[2].length || v[2].some((r) => !(r instanceof Uint8Array))) fail('DAMAGED', 'the kept Git tag object of a named version is not readable');
  if (v[0] > GITTAG_FORMAT) fail('BAD_FORMAT', `the kept Git tag object of a named version has format ${v[0]}`);
  if (!GIT_FORMATS.includes(v[1])) fail('DAMAGED', 'the kept Git tag object of a named version names an unknown object format');
  return { format: v[1], chain: v[2].map((r) => Buffer.from(r)) };
}

// The tag objects of a kept chain, on the commit `commitSha`: [{ sha, body }], the tag on the
// commit first, the one the name points to last. gitId: (type, body, format) -> id.
export function tagObjectsOf(kept, commitSha, gitId) {
  const out = [];
  let target = commitSha;
  for (const rest of kept.chain) {
    const body = Buffer.concat([Buffer.from(`object ${target}\n`, 'latin1'), rest]);
    target = gitId('tag', body, kept.format);
    out.push({ sha: target, body });
  }
  return out;
}

export function decodeGitHead(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    fail('DAMAGED', 'the Git head of a change is not readable');
  }
  if (!Array.isArray(v) || v.length !== 4 || !Number.isSafeInteger(v[0]) || !(v[2] instanceof Uint8Array) || !Array.isArray(v[3])) fail('DAMAGED', 'the Git head of a change is not readable');
  if (v[0] > GITHEAD_FORMAT) fail('BAD_FORMAT', `the Git head of a change has format ${v[0]}`);
  if (!GIT_FORMATS.includes(v[1])) fail('DAMAGED', 'the Git head of a change names an unknown object format');
  const modes = v[3].map((row) => {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || typeof row[1] !== 'string' || !MODE.test(row[1])) fail('DAMAGED', 'the Git head of a change lists a file mode that is not readable');
    return [row[0], row[1]];
  });
  return { format: v[1], rest: Buffer.from(v[2]), modes };
}
