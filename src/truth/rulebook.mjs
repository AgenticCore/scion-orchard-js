// The rule book: the owner's signed settings of one store.
// This file only reads and judges. A new version is written by the door.
//
// The rule book is the log "rulebook". Each row is one signed version ("rulebook", format 1):
//   encode([1, rules, time, signatures, keysSeq])
// What is signed: encode(['rulebook', store id, chain of the log before this row, keysSeq, rules, time]).
// Only the owner signs it. A change of the rule book is never automatic.
//
// A version holds only the settings that differ from the defaults below. Every setting has a
// check; a value outside its range, or a setting nobody knows, is refused. Each area adds
// the settings it needs to RULES.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { headMemory } from './log-cache.mjs';
import { SPARE_KEY_RIGHT, goodSigners, registerOf } from './registry.mjs';
import { MACHINE_CHECKED } from './reviews.mjs';

export const RULEBOOK_FORMAT = 1;

const whole = (min, max) => (v) => Number.isSafeInteger(v) && v >= min && v <= max;
const words = (re, max = 200) => (v) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && re.test(x)) && new Set(v).size === v.length;
const HANDLE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const LINE = /^[A-Za-z0-9][A-Za-z0-9._/*-]{0,199}$/;
const DAY = 86400000;

// A path start as it is compared with stored paths: "docs" or "docs/". One that could never
// match a stored path (it starts with "/", or holds an empty part, "." or "..") is refused,
// so that a rule that protects nothing is not taken for one that does.
const pathStart = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 400 && !v.includes('\0') && v.replace(/\/$/, '').split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const PREFIX = { test: pathStart };
const ANY_PREFIX = { test: (v) => v === '' || pathStart(v) }; // in a policy, the empty path start means "everywhere"
const FINGERPRINT = /^[0-9a-f]{64}$/;
const yesNo = (v) => v === true || v === false;
// Who reviews a kind in the owner's place: "kind=person", one per kind.
const NAMED_REVIEW = /^(readers|trusted|public|holds)=[a-z0-9][a-z0-9._-]{0,39}$/;
const namedReviewers = (v) => words(NAMED_REVIEW, 4)(v) && new Set(v.map((x) => x.split('=')[0])).size === v.length;
const oneOf = (...list) => (v) => list.includes(v);
// Who may write where: [{ who: a person or "*", allow: [path starts], deny: [path starts] }]
const policy = (v) =>
  Array.isArray(v) &&
  v.length <= 500 &&
  v.every((e) => e && typeof e === 'object' && Object.keys(e).every((k) => ['who', 'allow', 'deny'].includes(k)) && (e.who === '*' || HANDLE.test(e.who)) && words(ANY_PREFIX)(e.allow || []) && words(PREFIX)(e.deny || []));

// setting -> [default, check, what it means]
export const RULES = {
  'votes.required': [2, whole(1, 20), 'how many different persons must say yes before a held change lands'],
  'votes.deadline_ms': [DAY, whole(60000, 90 * DAY), 'how long a round of voting stays open'],
  'lines.guarded': [['main'], words(LINE, 50), 'the lines a change reaches only through the rules of this store ("release/*" covers a whole group)'],
  trusted: [[], words(HANDLE), 'persons whose changes land without votes, where the store allows that'],
  'reason.min_chars': [8, whole(1, 1000), 'the shortest reason a change may give'],
  'paths.portable': [true, yesNo, 'refuse paths that Windows, macOS or Linux cannot hold (set to false to keep the paths of an imported Git history exactly)'],
  'paths.deny': [[], words(PREFIX), 'path starts nobody may write to'],
  policy: [[], policy, 'who may write where; when the list is not empty, a person no entry names may write nowhere'],
  'limits.entries': [100000, whole(1, 10000000), 'the largest number of files one change may touch'],
  'limits.file_bytes': [2147483648, whole(1, 1099511627776), 'the largest file that is stored; a larger one is held and reported'],
  'limits.reason_bytes': [65536, whole(100, 1048576), 'the longest reason'],
  'secrets.mode': ['mask', oneOf('mask', 'hold'), 'what happens to a file with a secret in it: its value is masked, or the whole file is held'],
  'secrets.accepted': [[], words(FINGERPRINT, 5000), 'look-alikes the owner accepted as not secret, each by its fingerprint (never by its value); the scanner leaves them as they are'],
  'guard.shrink_percent': [50, whole(0, 100), 'a change that deletes more than this share of the files of a guarded line always waits for votes (0 = off)'],
  'undo.per_hour': [5, whole(0, 1000), 'how many undos and redos an hour may see before each further one needs the owner\'s signature'],
  // Landing rules by store.
  'code.approvals': [1, whole(1, 20), 'code store: how many other persons with the code right must approve a change before it reaches a guarded line'],
  'land.machine_checked': [[], (v) => words(/^[a-z-]{1,40}$/, 20)(v) && v.every((k) => MACHINE_CHECKED.includes(k)),'code store: the kinds of change the door checks by itself and lands without a second person ("revert": a change that brings back exactly an earlier state of the line)'],
  'review.window_days': [5, whole(1, 5), 'how many working days another person has to review a change that landed without votes'],
  'breakglass.min_chars': [20, whole(8, 1000), 'the shortest typed reason of a break-glass landing'],
  'release.min_chars': [20, whole(8, 1000), 'the shortest typed reason of a release: of a change that was made from tighter material than this store holds'],
  // The public release path. Off until the owner turns it on.
  'publish.on': [false, yesNo, 'the public release path: when it is on, one exact version of an item that two different people released for publishing may leave through the CI door. While it is off, nothing made from notes or internal content leaves (releases and approvals are still written down)'],
  'publish.third_for': [[], words(/^[a-z][a-z0-9-]{0,29}$/, 50), 'the kinds of item (words, such as "press" or "legal") that need a third approver before they are public'],
  // The boundary. An add-on door (the data door, the outside AI door, the outside
  // tool door) gets its name here when it is added to the program; until then it cannot be opened.
  'doors.on': [['ci', 'git'], words(/^(ai|ci|git)$/, 10), 'the outside doors that are open; a door that is not listed sends nothing. What leaves through a door is still decided by the outbound check: only a code store, only to a key that holds the right "door-<name>"'],
  // Caches and seeds.
  'cache.hidden_list_max_age_minutes': [10, whole(1, 1440), 'how old the signed hidden list of a cache or a seed may be; a cache or a seed with an older list serves nothing'],
  // The design asset store.
  'graph.max_file_bytes': [2097152, whole(1024, 1073741824), 'the largest file, in bytes, whose inside the knowledge graph reads (functions, keys, headings); a larger file is one node'],
  // AI actors.
  'actors.grant_minutes': [60, whole(5, 1440), 'how many minutes a grant of a builder to their AI actor stands at most; it ends by itself after that time'],
  'register.reviewers_min': [3, whole(2, 50), 'the smallest number of reviewers of the register the owner wants; below it the owner and the admins are warned (with fewer than two, no new entry enters; approved entries keep running)'],
  'register.review_days': [5, whole(1, 90), 'the target time, in days, for the review of a new entry of the register'],
  'register.fix_days': [1, whole(1, 30), 'the shorter target time, in days, for the review of a security fix of an entry of the register'],
  'register.admins_give': [false, yesNo, 'whether two admins may give the reviewer role of the register; when off, only the owner gives it. One admin or the owner always takes it away at once'],
  // The own tools of an AI agent (running a command, editing a file: what is not in the
  // register). The words are the short names the agent reports them by (session event
  // pre-tool --own NAME). Read by door/sessions.mjs (OWN_RULE).
  'actors.own_tools': [[], words(/^[a-z0-9][a-z0-9._-]{0,63}$/, 200), 'the own tools of an AI agent (not in the register, such as shell or edit) that may run, by their short names; empty = every own tool may run and is recorded; a name not on a list that is not empty is refused'],
  'actors.offers': [3, whole(1, 20), 'how many changes an AI actor may offer for the same piece of work before the door refuses further offers; its builder may lower the number for their own actor, or allow one more offer with a reason'],
  'assets.lock_minutes': [480, whole(5, 10080), 'how many minutes an edit lock of a design asset stands at most; it ends by itself after that time'],
  'shares.grace_days': [30, whole(7, 60), 'the grace period of a share whose giver moved or left: it keeps working this many days and ends unless someone confirms it'],
  'keep.days': [90, whole(30, 180), 'the keeping time of drafts and AI memory, in days from their last use; then they go to hidden'],
  'reviews.months': [6, whole(1, 12), 'how often, in months, each manager reviews who can read the work of the builders who report to them, and the owner what is public'],
  'reviews.powerful_months': [3, whole(1, 6), 'how often, in months, the owner reviews the admins, the auditor, the trusted sources and the open holds'],
  'reviews.window_days': [14, whole(7, 30), 'how many days a regular review stays open before it is late'],
  'reviews.pause_day': [28, whole(15, 60), 'the day of an open review of a trusted source on which its no-vote right is paused until someone keeps it'],
  'reviews.named': [[], namedReviewers, 'who reviews a kind in the owner\'s place, as "kind=person" (kinds: readers for the top of the tree, trusted, public, holds; never the admins or the auditor), at most one per kind'],
  'auditor.second': ['', (v) => v === '' || (typeof v === 'string' && HANDLE.test(v)), 'the second person named to review: where the owner is the auditor, this person reviews the owner\'s acts and the place of the auditor ("" = nobody named)'],
};

// The class of a store (code, internal, notes) is shown with the rules as "store.class". It
// is not a setting: it is written into the first record of the store when the store is
// made, and nothing changes it (a store of class notes or internal can never be
// re-marked code; this build allows no re-marking in any direction).
export const CLASS_RULE = 'store.class';

export function defaults() {
  const out = {};
  for (const [name, [value]] of Object.entries(RULES)) out[name] = structuredClone(value);
  return out;
}

// Checks a set of changed settings. Returns them in their one form (sorted lists).
export function cleanRules(changes) {
  if (changes === null || typeof changes !== 'object' || Array.isArray(changes)) fail('USAGE', 'the rule book is a list of settings');
  const out = {};
  for (const name of Object.keys(changes).sort()) {
    if (name === CLASS_RULE || name === 'class') fail('NOT_ALLOWED', 'the class of a store (code, internal or notes) is set when the store is made and is never changed: what was marked notes or internal must never become something that may leave. Make a new store of the class you need');
    const rule = RULES[name];
    if (!rule) fail('USAGE', `the rule book has no setting "${name}"`);
    const value = changes[name];
    if (!rule[1](value)) fail('USAGE', `the value of "${name}" is not allowed: ${rule[2]}`);
    if (name === 'policy') out[name] = value.map((e) => ({ who: e.who, allow: [...(e.allow || [])].sort(), deny: [...(e.deny || [])].sort() }));
    else out[name] = Array.isArray(value) ? [...value].sort() : value;
  }
  return out;
}

// keysSeq: how many events the key register had when the version was signed. It says which
// key was the owner then, so an old version can be checked again after a hand-over.
export function signedRules(storeId, prevChain, keysSeq, rules, time) {
  return encode(['rulebook', idToBytes(storeId, 'record'), Buffer.from(prevChain), keysSeq, rules, time]);
}

export function encodeRules({ rules, time, signatures, keysSeq }) {
  return encode([RULEBOOK_FORMAT, rules, time, signatures.map(([id, sig]) => [idToBytes(id, 'key'), Buffer.from(sig)]), keysSeq]);
}

export function decodeRules(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 5) fail('DAMAGED', 'a rule book version is not readable');
  if (v[0] > RULEBOOK_FORMAT) fail('BAD_FORMAT', `the rule book has format ${v[0]}`);
  return { rules: v[1], time: v[2], signatures: v[3].map(([id, sig]) => [idFromBytes(id, 'key'), sig]), keysSeq: v[4] };
}

// Reads the whole rule book and checks every version again: its settings, and the signature
// of the key that was the owner when it was signed. A version that does not check makes the
// rule book DAMAGED; it is never applied.
export function checkedRules(store) {
  const rules = defaults();
  let prev = Buffer.alloc(32);
  for (const row of store.records.range('rulebook', 0, 100000)) {
    try {
      const v = decodeRules(row.body);
      if (!encode(cleanRules(v.rules)).equals(encode(v.rules))) fail('DAMAGED', 'its settings are not in their one form');
      const register = registerOf(store, v.keysSeq);
      const signers = goodSigners(register, signedRules(store.id, prev, v.keysSeq, v.rules, v.time), v.signatures);
      if (!signers.includes(register.owner)) fail('DAMAGED', 'it is not signed by the owner of its time');
      Object.assign(rules, v.rules);
    } catch (err) {
      fail('DAMAGED', `version ${row.seq} of the rule book does not check: ${err.message}`);
    }
    prev = row.chain;
  }
  rules[CLASS_RULE] = store.genesis.cls;
  // The same object is handed to every asker: no asker may change what the next one gets,
  // at any depth (the deny list inside an entry of the policy as well).
  const freeze = (value) => {
    if (value && typeof value === 'object') {
      for (const inner of Object.values(value)) freeze(inner);
      Object.freeze(value);
    }
    return value;
  };
  return freeze(rules);
}

// The rules in force: the defaults, with every signed version applied in order. They are
// read again whenever the rule book has a new version; what is remembered between is kept
// where no other code can change it (see log-cache.mjs).
export const rulesOf = headMemory('rulebook', checkedRules);

// Judges a new version: the owner's signature, and every setting in range. Returns the clean settings.
export function judgeRules(store, changes, time, signatures, keysSeq) {
  const rules = cleanRules(changes);
  if (keysSeq !== store.records.head('keys').seq) fail('BAD_SIGNATURE', 'the key register changed since this version of the rule book was signed; sign it again');
  const register = registerOf(store);
  const signers = goodSigners(register, signedRules(store.id, store.records.head('rulebook').chain, keysSeq, rules, time), signatures);
  if (!signers.includes(register.owner)) fail('NEVER_AUTOMATIC', 'the rule book changes only with the owner\'s signature');
  // The spare owner key never signs the rule book, not even beside the owner.
  // (A revoked owner key is refused above already: goodSigners takes live keys only.)
  if (signers.some((id) => register.get(id).rights.includes(SPARE_KEY_RIGHT))) fail('NOT_ALLOWED', 'the spare owner key never signs the rule book');
  return rules;
}

// True when a line name is one of the guarded lines ("release/*" covers "release/1.2").
// Letter case does not count: "Main" is as guarded as "main".
export function isGuarded(rules, ref) {
  const name = ref.toLowerCase();
  return rules['lines.guarded'].some((g) => (g.endsWith('/*') ? name.startsWith(g.slice(0, -1).toLowerCase()) : g.toLowerCase() === name));
}
