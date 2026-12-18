// The checks of the door. Every change is checked here before it lands or is held, and a
// held change is checked again before it lands. A check that fails is a refusal: an error
// with a code and a next step. Nothing is stored.
//
//   NO_CHANGE     the change touches no file
//   NO_REASON     no reason at all            NEEDS_REASON  the reason is too short
//   TOO_BIG       too many files, a file or the reason above its limit
//   BAD_PATH      a path that cannot be stored, or that cannot be applied to the files there
//   NOT_ALLOWED   the rules of the store do not let this person write there
//   SECRET        a file, the reason, a path, a tag or a label holds a secret that was not
//                 masked on the way in
//   NOT_LOCAL     a content the change names is not in the store
//   CAS           the line moved since the change was made
//   USAGE         the change names a kind of landing the door does not know
//   NOT_ALLOWED   (also) the change says it is a revert and is not a clean one
//   NOT_ALLOWED   (also) the change names a content that its key has not sent and may not
//                 read (proof of possession, door/intake.mjs)

import { decode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { checkLock } from '../truth/assets.mjs';
import { encodeChange } from '../truth/change.mjs';
import { isTighter, readLabel, releaseOf, releaseRight } from '../truth/labels.mjs';
import { readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { LANDING_KINDS } from '../truth/reviews.mjs';
import { isGuarded } from '../truth/rulebook.mjs';
import { inspectSecrets, isText, scanSecrets } from '../truth/secrets.mjs';
import { grayOf } from '../truth/gray.mjs';
import { hasMarks, holdsHiddenText, isHiddenPath } from '../truth/marks.mjs';
import { checkPlaybookChange } from '../truth/playbooks.mjs';
import { keepStaged, knownTo, markScanned, scanOptions, scanStored, storedHoldsHidden, wasScanned } from './intake.mjs';
import { changeOpenTo } from '../truth/lines.mjs';
import { checkWrite, openReader } from './reading.mjs';

// The right of the Git door. (Written out here: door/imports.mjs, which holds DOOR_GIT,
// cannot be imported here without a loop of imports.)
const DOOR_GIT = 'door-git';

const DIR = 4; // the mode of a folder in a folder listing (truth/tree.mjs)
const WHOLE = 4 * 1024 * 1024;

// Names no common system can hold as a file name (Windows device names, with or without an
// ending; Windows takes the small raised digits ¹ ² ³ for digits too).
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

// Names that a common file system takes for ".git" or ".orchard", the folders of the
// tools. A file written under such a name would land inside the tool's own folder (and
// could change what the tool does). They are refused whatever the rules of the store say.
//   - Windows gives every folder a second, short name: "GIT~1" is ".git", "ORCHAR~1" is
//     ".orchard". It drops dots and spaces at the end of a name, and reads "name:stream"
//     as the file "name".
//   - macOS (HFS+) drops some characters that cannot be seen, wherever they stand in a name.
const UNSEEN = /[‌-‏‪-‮⁪-⁯﻿]/g;
function readAsToolFolder(part) {
  let name = part.replace(UNSEEN, '').toLowerCase();
  if (name.includes(':')) name = name.slice(0, name.indexOf(':'));
  name = name.replace(/[. ]+$/, '');
  return name === '.git' || name === '.orchard' || /^(git|orchar)~[0-9]+$/.test(name);
}

// Why a path cannot be stored in this store, or null.
export function pathProblem(path, portable) {
  const parts = path.split('/');
  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === '.git' || low === '.orchard') return `"${path}" lies inside "${part}", which belongs to the tools, not to the project`;
    if (readAsToolFolder(part)) return `"${path}" has the name "${part.replace(UNSEEN, '?')}", which Windows or macOS reads as ".git" or ".orchard", the folders of the tools`;
    if (!portable) continue;
    if (/[\x00-\x1f\x7f]/.test(part)) return `"${path}" has a control character in a name`;
    if (/[\\:*?"<>|]/.test(part)) return `"${path}" has a character (one of \\ : * ? " < > |) that Windows cannot hold in a file name`;
    if (RESERVED.test(part)) return `"${path}" uses the name "${part}", which Windows keeps for devices`;
    if (/[. ]$/.test(part)) return `"${path}" has a name that ends in a dot or a space`;
    if (part !== part.normalize('NFC')) return `"${path}" is not in the usual Unicode form (NFC); macOS and Linux would treat it as another name`;
  }
  return null;
}

// Does the path lie at or below the path start? fold: upper and lower case are the same.
function starts(path, prefix, fold = false) {
  if (prefix === '') return true;
  const p = fold ? path.toLowerCase() : path;
  const q = fold ? prefix.toLowerCase() : prefix;
  return p === q || p.startsWith(q.endsWith('/') ? q : `${q}/`);
}

// Does the rule book deny this path to everybody? (Compared without letter case.)
export function pathDenied(rules, path) {
  return rules['paths.deny'].some((p) => starts(path, p, true));
}

// May this person write this path? rules.policy: [{ who, allow, deny }].
// fold: the store holds no two paths that differ only in letter case, so path starts are
// compared without it. A "deny" is always compared without it: it must not be passed by
// writing "Secrets/" for "secrets/".
export function policyAllows(policy, person, path, fold = true) {
  if (!policy.length) return true;
  const mine = policy.filter((e) => e.who === '*' || e.who === person);
  if (!mine.length) return false; // a policy exists and no entry names this person: no
  if (mine.some((e) => e.deny.some((p) => starts(path, p, true)))) return false;
  return mine.some((e) => e.allow.some((p) => starts(path, p, fold)));
}

// Two names that differ only in upper and lower case cannot both be kept on Windows and
// macOS. This looks at every part of every new path: against the other new paths, and
// against the names that are stored in the same folder. Only the folders the change
// touches are opened.
function caseClash(store, base, packet) {
  const spelled = new Map(); // lower-case path start -> its one spelling in this change
  const deleted = new Set(packet.entries.filter((e) => !e.hash).map((e) => e.path));
  const folders = new Map(); // listing id -> Map(lower-case name -> [names])
  const names = (id) => {
    let m = folders.get(id);
    if (!m) {
      m = new Map();
      for (const name of store.trees.load(id).keys()) {
        const low = name.toLowerCase();
        if (!m.has(low)) m.set(low, []);
        m.get(low).push(name);
      }
      folders.set(id, m);
    }
    return m;
  };
  for (const e of packet.entries) {
    if (!e.hash) continue;
    const parts = e.path.split('/');
    let at = '';
    let dir = base; // the stored listing of the folder we are in, while there is one
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      at = at ? `${at}/${part}` : part;
      const low = at.toLowerCase();
      const have = spelled.get(low);
      if (have !== undefined && have !== at) return `"${e.path}" and "${have}" differ only in upper and lower case; Windows and macOS cannot hold both`;
      spelled.set(low, at);
      if (dir) {
        for (const other of names(dir).get(part.toLowerCase()) || []) {
          if (other === part) continue;
          const otherPath = at.slice(0, at.length - part.length) + other;
          // The stored name is no clash when this change takes it away: the file itself,
          // or (a folder that only changes the case of its name) every file below it.
          // (Fixed: a folder could not be renamed so.)
          const stored = store.trees.load(dir).get(other);
          let gone = deleted.has(otherPath);
          if (!gone && stored && stored.mode === DIR) {
            gone = true;
            for (const f of store.trees.list(base, otherPath)) {
              if (!deleted.has(f.path)) {
                gone = false;
                break;
              }
            }
          }
          if (!gone) return `"${e.path}" and the stored "${otherPath}" differ only in upper and lower case; Windows and macOS cannot hold both`;
        }
        const entry = store.trees.load(dir).get(part);
        dir = entry && entry.mode === DIR ? entry.hash : null;
      }
    }
  }
  return null;
}

// May this key build on the change? A change the store does not hold is left to the looks
// that follow (they say "there is no change"); one that stands only on the private line of
// another person is not there for this key either (door/lines.mjs changeOpenTo).
function changeOpen(store, who, now, id) {
  if (!store.change(id)) return true;
  return changeOpenTo(store, openReader(store, who, now).may, id);
}

// Checks one packet. who: the register entry of the signer. Throws the refusal, or returns
// { deletesMany } (what the door needs to know for its own decision).
//   opts.allowStale: a plain change may be built on an older change of its line (the door
//   then puts it onto the line as it is now, see rebase.mjs). A revert and a break-glass
//   change must always be built on the line as it is.
export function checkPacket(store, packet, who, rules, now, opts = {}) {
  // The form of the change record itself (tags, rename records, the kind of landing …).
  const { m: more, ...extraOfChange } = packet.extra;
  encodeChange({ parents: packet.base ? [packet.base, ...(more || [])] : [], author: packet.author, time: now, reason: packet.reason, entries: packet.entries, extra: extraOfChange });
  // The other parents of a merge: only a change that came from Git has them (it carries
  // its Git head), and each is a change this store holds. (That none of them is the change
  // it is built on is part of the form of a change record, looked at just above.)
  if (more !== undefined) {
    if (!packet.extra.g || !packet.base) fail('USAGE', 'only a merge that was imported from Git names other parents; it is built on a change, and carries its Git head');
    // (A parent on the private line of another person is answered as one that is not there:
    // see changeOpen below.)
    for (const id of more) if (!store.change(id) || !changeOpen(store, who, now, id)) fail('UNKNOWN', `the merge names the parent ${id}, which is not in this store`);
  }

  // A change that STARTS A LINE that is not there yet, at a change the store holds (a
  // proposal onto a new line): it names no file of its own, and the new line holds every
  // file of that change. So every one of those files is judged below as if the change named
  // it: who may write it, the rule book, the locks.
  const startRef = packet.entries.length === 0 && packet.base !== null && !packet.extra.g ? readRef(store, packet.ref) : null;
  const startsLine = packet.entries.length === 0 && packet.base !== null && !packet.extra.g && !(startRef && startRef.target);
  if (packet.entries.length === 0 && !packet.extra.g && !startsLine) fail('NO_CHANGE', startRef ? `the change was made to start the line "${packet.ref}", and that line is there now; it names no file. Offer the work again onto the line as it is now (orchard propose --from LINE --to ${packet.ref})` : 'the change touches no file');
  if (packet.entries.length > rules['limits.entries']) fail('TOO_BIG', `the change touches ${packet.entries.length} files; the limit is ${rules['limits.entries']}`);
  const scan = scanOptions(store, rules);

  // What was hidden or purged is not brought back by naming it in a new change.
  for (const id of [packet.reason, packet.extra.g, ...packet.entries.map((e) => e.hash)]) {
    if (id && grayOf(store, id)) fail('HIDDEN_CONTENT', 'the change names a content that was hidden or purged in this store; it is not taken in again');
  }

  // The reason.
  const reasonSize = store.content.sizeOf(packet.reason);
  if (reasonSize === null) fail('NOT_LOCAL', 'the reason of the change is not in the store');
  if (reasonSize > rules['limits.reason_bytes']) fail('TOO_BIG', `the reason has ${reasonSize} bytes; the limit is ${rules['limits.reason_bytes']}`);
  const reason = store.content.get(packet.reason);
  if (!isText(reason)) fail('NO_REASON', 'the reason must be text');
  const words = reason.toString('utf8').trim();
  if (words.length === 0) fail('NO_REASON', 'every change needs a reason');
  if ([...words].length < rules['reason.min_chars']) fail('NEEDS_REASON', `the reason is shorter than ${rules['reason.min_chars']} characters; say why the change is made`);
  needScanned(store, packet.reason, 'the reason', scan);

  // Everything of the change that is kept as plain words in the records: the paths, the
  // tags, the label, the rename records and the links. A secret in one of them would be
  // readable in the records for ever, so it is refused. (Looked at before any message
  // repeats a path.)
  const plain = [packet.ref];
  for (const e of packet.entries) plain.push(e.path);
  for (const k of ['t', 'r', 'l', 'c', 'k']) if (packet.extra[k] !== undefined) plain.push(...[packet.extra[k]].flat(3));
  const inWords = scanSecrets(Buffer.from(plain.join('\n'), 'utf8'), { ...scan, force: true });
  if (inWords.length) fail('SECRET', `the name of the line, a path, a tag, a label, a rename record or a link of the change holds a secret (${inWords[0].rule}); take it out and offer the change again`);
  // The same words must not repeat what was hidden: a row of a log is never taken away.
  if (hasMarks(store) && holdsHiddenText(store, Buffer.from(plain.join('\n'), 'utf8'), undefined, true)) fail('HIDDEN_CONTENT', 'the name of the line, a path, a tag, a label, a rename record or a link of the change holds text that was hidden in this store; take it out and offer the change again');

  // The label: what the change was made from. A change made from tighter material
  // than this store holds is not saved here, unless a person with the right released it.
  if (packet.extra.c !== undefined) {
    const label = readLabel(packet.extra.c);
    const mine = store.genesis.cls;
    if (label.sources.some((s) => s.store === store.id && s.cls !== mine)) fail('NOT_ALLOWED', `the label names this store as "${label.sources.find((s) => s.store === store.id).cls}", and it is a store of class "${mine}"`);
    if (isTighter(label.cls, mine) && !releaseOf(store, packet.id)) {
      const tight = label.sources.filter((s) => s.cls === label.cls);
      const right = releaseRight(label.cls);
      const holders = [...registerOf(store).holders(right)].sort();
      fail('NOT_ALLOWED', `this change was made from ${label.cls} material (${tight.length} of its ${label.sources.length} source${label.sources.length === 1 ? '' : 's'}; one of them: content ${tight[0].content} of the store ${tight[0].store}). This is a store of class "${mine}", which is looser, so the change is not saved here. It can be released for this store, on purpose and with a typed reason, by a person who holds the right "${right}" here: ${holders.length ? holders.join(', ') : 'nobody holds it yet; the owner, or two admins, can give it'}`);
    }
  }

  // The paths, and who may write them.
  const person = who.person;
  const portable = rules['paths.portable'];
  // A change that stands only on the private line of another person (a shelf, an automatic
  // save, the line of an AI actor) cannot be built on, by a new line or by a change: for this
  // key it is not there, and it is answered in the very words of a change the store does not
  // hold (the look below, rootOf, says the same for a missing one).
  if (packet.base && !changeOpen(store, who, now, packet.base)) fail('UNKNOWN', `there is no change ${packet.base}`);
  const base = packet.base ? store.rootOf(packet.base) : null;
  // (The files a new line starts with are stored already: their paths were judged then.)
  const judged = startsLine ? [...store.trees.list(base)] : packet.entries;
  for (const e of judged) {
    if (e.hash && !startsLine) {
      const why = pathProblem(e.path, portable);
      if (why) fail('BAD_PATH', portable ? `${why}. (The owner can set "paths.portable" to false in the rule book to keep such paths exactly.)` : why);
    }
    if (pathDenied(rules, e.path)) fail('NOT_ALLOWED', `nobody may write "${e.path}": the rule book denies that path`);
    if (!policyAllows(rules.policy, person, e.path, portable)) fail('NOT_ALLOWED', `the rules of this store do not let ${person || 'this key'} write "${e.path}"`);
    // The access rights (door/rights.mjs): both must say yes.
    checkWrite(store, who, e.path, now);
    // The edit lock of a design asset (truth/assets.mjs): a second writer is refused.
    checkLock(store, who, e.path, now);
  }
  if (portable) {
    const clash = caseClash(store, base, packet);
    if (clash) fail('BAD_PATH', clash);
  }

  // The contents.
  const limit = rules['limits.file_bytes'];
  for (const e of packet.entries) {
    if (!e.hash) continue;
    const size = store.content.sizeOf(e.hash);
    if (size === null) fail('NOT_LOCAL', `the content of "${e.path}" is not in the store; store it first`);
    if (size > limit) fail('TOO_BIG', `"${e.path}" has ${size} bytes; the limit of this store is ${limit}`);
    needScanned(store, e.hash, `"${e.path}"`, scan, e.path);
  }
  if (packet.extra.g) {
    // A Git head is given to a change only by the Git door: an import of a Git history or a
    // push through the Git gateway, both run by a key that holds the right door-git, in the
    // form the Git door keeps. Sent by any other key it would make a change that claims to
    // be a Git commit it never was; and a head that is not in that form would stop
    // "git map" and every Git bundle of the store.
    if (!who.rights.includes(DOOR_GIT)) fail('NOT_ALLOWED', `only a key that holds the right "${DOOR_GIT}" brings in a change with a Git head (orchard git import, or a push through orchard git serve)`);
    // The head of the Git commit a change was imported from is content like any other.
    const size = store.content.sizeOf(packet.extra.g);
    if (size === null) fail('NOT_LOCAL', 'the Git head of the change is not in the store');
    if (size > rules['limits.reason_bytes']) fail('TOO_BIG', `the Git head of the change has ${size} bytes; the limit is ${rules['limits.reason_bytes']}`);
    needScanned(store, packet.extra.g, 'the Git head of the change', scan);
    if (!isGitHeadForm(store.content.get(packet.extra.g))) fail('USAGE', 'the Git head of the change is not in the form the Git door keeps; a change with a Git head comes only from orchard git import, or from a push through orchard git serve');
  }

  // PROOF OF POSSESSION (knowing a hash is never enough; door/intake.mjs). That a
  // content is in the store is not enough to name it: the key that offers the change must
  // have sent its bytes itself (staged), or have vouched for it at a place it may read.
  // Otherwise a writer of one folder names the content of a file he may not read at a path
  // he may write, and reads it there. (Found by the cross-check.) Looked at: the reason,
  // every file version the change names, its Git head. Not looked at: what the change keeps
  // from what it is built on, and a version that stands at the very same path there (a
  // change of its mode only). The owner's key is judged like any other.
  // When the derived store was deleted, nothing is remembered: a change that waited is
  // refused here when it is checked again; the person reads the folder in again.
  keepStaged(store);
  const unsent = 'this change names a content that you have not sent and may not read';
  if (!knownTo(store, who, packet.reason)) fail('NOT_ALLOWED', `${unsent}: its reason. Type the reason again with your own key`);
  for (const e of packet.entries) {
    if (!e.hash || knownTo(store, who, e.hash)) continue;
    const there = base ? store.trees.get(base, e.path) : null;
    if (there && there.hash === e.hash) continue;
    fail('NOT_ALLOWED', `${unsent}: "${e.path}". Read the file in from your own folder (orchard read), or take it from a change and a path you may read`);
  }
  if (packet.extra.g && !knownTo(store, who, packet.extra.g)) fail('NOT_ALLOWED', `${unsent}: its Git head`);

  // The blocking rules of a Playbook (truth/playbooks.mjs): in the Playbook
  // store, a Playbook folder the change touches must be right after the change.
  checkPlaybookChange(store, base, packet.entries);

  // Can it land at all? The entries must apply to what the change was built on; and a change
  // of a special kind must be built on the line as it is now.
  const head = readRef(store, packet.ref);
  const stale = (head ? head.target : null) !== packet.base;
  if (stale && !(opts.allowStale && packet.extra.k === undefined)) fail('CAS', `the line "${packet.ref}" moved since this change was made; read the line again and offer the change on its new head`);
  const after = store.trees.apply(base, packet.entries);

  // The kind of landing the change names must be one the door knows, and it must be true.
  const kind = packet.extra.k;
  if (kind !== undefined && !LANDING_KINDS.includes(kind)) fail('USAGE', `the door knows no kind of landing "${kind}"; the kinds are: ${LANDING_KINDS.join(', ')}`);
  let revertsTo = null;
  if (kind === 'revert') {
    revertsTo = cleanRevertTo(store, packet.base, after);
    if (!revertsTo) fail('NOT_ALLOWED', 'this change is marked as a revert, and it does not bring back exactly an earlier state of this line; offer it as a plain change');
  }

  // Does it delete a large share of a guarded line?
  let deletesMany = false;
  const percent = rules['guard.shrink_percent'];
  if (percent > 0 && base && isGuarded(rules, packet.ref)) {
    const had = store.trees.count(base);
    const left = store.trees.count(after);
    deletesMany = had >= 10 && (had - left) * 100 > had * percent;
  }
  return { deletesMany, revertsTo };
}

// The checks of a change that was put onto a newer head of its line (rebase.mjs): what
// depends on the files that are there now. Throws BAD_PATH, or returns { deletesMany }.
export function checkOnto(store, head, entries, ref, rules) {
  const root = store.rootOf(head);
  if (rules['paths.portable']) {
    const clash = caseClash(store, root, { entries });
    if (clash) fail('BAD_PATH', clash);
  }
  const after = store.trees.apply(root, entries);
  let deletesMany = false;
  const percent = rules['guard.shrink_percent'];
  if (percent > 0 && isGuarded(rules, ref)) {
    const had = store.trees.count(root);
    const left = store.trees.count(after);
    deletesMany = had >= 10 && (had - left) * 100 > had * percent;
  }
  return { deletesMany };
}

// A clean revert: after the change, the files of the line are exactly what they were at an
// earlier change of this line. So every byte of it was on the line before. The door can
// check this by itself (folder listings with the same content have the same id).
// Returns the id of that earlier change (the nearest one), or null.
const REVERT_REACH = 1000; // how many changes back an earlier state is looked for
export function cleanRevertTo(store, head, rootAfter) {
  if (!head) return null;
  let cur = store.change(head).parents[0] || null;
  for (let steps = 0; cur && steps < REVERT_REACH; steps++) {
    if (store.rootOf(cur) === rootAfter) return cur;
    cur = store.change(cur).parents[0] || null;
  }
  return null;
}

// A content that enters a change must have been looked at by the secret scanner.
// The intake remembers what it scanned (and masked). What it does not remember is scanned
// here; a secret found now is a refusal, because here its value can no longer be masked.
// path: where the content is meant to stand. At a path where hidden content stood, the
// look for hidden text is stricter (truth/marks.mjs), so it is made for that path every
// time, whatever is remembered of the content.
function needScanned(store, id, what, scan, path) {
  const known = wasScanned(store, id);
  const atHiddenPath = typeof path === 'string' && isHiddenPath(store, path);
  if (known && !atHiddenPath) return;
  const size = store.content.sizeOf(id);
  if (size === null) return;
  if (!known) {
    const found = size < WHOLE ? inspectSecrets(store.content.get(id), scan).findings : scanStored(store, id, scan);
    if (found.length) fail('SECRET', `${what} holds a secret (${found[0].rule}${found[0].line && size < WHOLE ? `, line ${found[0].line}` : ''}) that was not masked; store it through the door's intake`);
  }
  if (hasMarks(store) && storedHoldsHidden(store, id, path)) fail('HIDDEN_CONTENT', `${what} holds text that was hidden in this store; it is not taken in again`);
  if (!known) markScanned(store, id, size);
}

// True when the bytes have the form of a Git head as the Git door keeps it (format 1:
// [1, 'sha1' | 'sha256', the bytes of the commit after its tree and parent lines,
// [[path, mode]]]), with an author line and a committer line. (The door cannot import the
// Git door, which stands above it; the form is looked at here.)
function isGitHeadForm(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    return false;
  }
  if (!Array.isArray(v) || v.length !== 4 || v[0] !== 1 || (v[1] !== 'sha1' && v[1] !== 'sha256') || !(v[2] instanceof Uint8Array) || !Array.isArray(v[3])) return false;
  if (!v[3].every((row) => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && typeof row[1] === 'string' && /^[0-7]{5,7}$/.test(row[1]))) return false;
  const head = Buffer.from(v[2]).toString('latin1').split('\n\n')[0].split('\n');
  return head.some((line) => line.startsWith('author ')) && head.some((line) => line.startsWith('committer '));
}
