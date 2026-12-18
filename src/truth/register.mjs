// THE REGISTER OF SKILLS, CONNECTORS AND PLUGINS, its reviewers, the picks of the Directors
// and the deny list.
// This file only reads and judges: the door writes the records (door/register.mjs).
//
// ONE REGISTER. What is not in it does not run and does not load. An entry is one exact
// version of a Skill, a Connector or a Plugin:
//   skill      a folder with SKILL.md (instructions, scripts, resources)
//   connector  a definition CONNECTOR.md that lists its tools, each marked "reads" or
//              "changes"; other files may stand beside it
//   plugin     PLUGIN.md, which bundles members: Skills and Connectors, each by its name and
//              its exact version. A Plugin is ONE entry with one version and one hash.
//
// THE CONTENT OF AN ENTRY IS KEPT ONCE, BY ITS HASH. The files of an entry are
// contents of the store (each kept once, whatever entry names it). The entry itself is its
// MANIFEST, one more content, in the fixed encoding:
//   encode(['orchard-register-entry', 1, kind, name, version,
//           [[path, content id (33 bytes)], …]     sorted by path
//           [[tool, 'reads' | 'changes'], …]       sorted by tool (a Connector; else [])
//           [entry id (33 bytes), …]])             sorted (a Plugin; else [])
// The content id of the manifest is THE HASH the entry is pinned to: it covers
// the kind, the name, the version, every path and every byte of every file, every tool with
// its mark, and for a Plugin the exact entries it bundles (each of which is pinned the same
// way). A member is named by its entry id: a Skill used by two Plugins is stored once, and
// both point to it (reuse by pointing, never by copying).
//
// The top of a definition file is a block of keys between two "---" lines:
//   SKILL.md      name, version, description
//   CONNECTOR.md  name, version, description, tools: a list of "tool: reads" / "tool: changes"
//   PLUGIN.md     name, version, description, skills: a list of "name@version",
//                 connectors: a list of "name@version"
// readTop / definitionOf read it (a small reader of its own: the truth layer cannot import
// the readers of the graph, which read the same block for the graph).
//
// The records of the log "register" (each the signed request itself, truth/ledger.mjs):
//   register-propose { kind, name, version, content, tools, members, wrote, fix, why }
//        content: the content id of the manifest; tools: [[tool, mark]]; members: [entry ids];
//        wrote: [person words] the builders who wrote the entry; fix: true for a security fix
//   approval-decide  { log: 'register', approval: the entry, answer, why }   one reviewer's
//        signature ("yes") or refusal ("no", with a reason): door/approvals.mjs
//   register-remove  { entry, why }      taken out of the register (never erased)
//   register-pick    { entry, on, why }  a Director gives (on: true) or takes away (false)
//        an entry for the AI actors under them
//   reviewer-give, reviewer-take { key, why, event }   the reviewer role of a key; the key
//        event is written in the same step (truth/registry.mjs judges it)
// The records of the log "deny" (a list of its own, it only grows):
//   deny-block { entry, why }            one person blocks one exact version, at once
//   deny-lift  { block, why }            two different people lift a block; the block stays
//
// THE REVIEW. An entry enters only with the signatures of TWO DIFFERENT
// PEOPLE of the pool of reviewers. Orchard counts people, not keys; never the proposer (for
// an AI actor: the builder behind it), never a builder who wrote the entry; each signs with
// a key that holds the role "reviewer" at that moment. Orchard assigns nobody: the entry is
// an approval record of the kind "register-entry" on the board of every reviewer who may
// sign it. With fewer than two reviewers in the pool no entry enters; what is in the
// register keeps running. One "no" with a reason refuses the entry: a new proposal is a new
// record. A new version is a new entry with its own review.
//
// THE PICK. The Director of a builder is the builder at the top of their part
// of the tree (worked out: truth/people.mjs, wordOf). An AI actor may use only what its
// builder's Director picked, and a Director picks only what is in the register: so a pick
// can only narrow. A picked Plugin carries its members. (With no pick, an
// actor may use nothing.)
//
// usable(store, actorKey, entry, now): THE ONE QUESTION asked before every load and every
// tool call (the session). Its contract stands above the function.

import { decode, encode } from '../base/enc.mjs';
import { hasher, idFromRaw, idOf, idToBytes, isId } from '../base/hash.mjs';
import { fail } from '../base/errors.mjs';
import { actorFault, actorOf, actorsOf } from './actors.mjs';
import { registerSubject } from './approvals.mjs';
import { grayOf } from './gray.mjs';
import { addWorkingDays, ledgerMemory, safeId } from './ledger.mjs';
import { builderOf, isPerson, topOf, wordOf } from './people.mjs';
import { REVIEWER_ROLE, registerOf } from './registry.mjs';
import { rulesOf } from './rulebook.mjs';

export const REGISTER_FORMAT = 1;
export const REGISTER_LOG = 'register';
export const DENY_LOG = 'deny';
export const ENTRY_KINDS = Object.freeze(['skill', 'connector', 'plugin']);
export const MARKS = Object.freeze(['reads', 'changes']);
export const DEFINITION_FILE = Object.freeze({ skill: 'SKILL.md', connector: 'CONNECTOR.md', plugin: 'PLUGIN.md' });
export const ENTRY_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const ENTRY_VERSION = /^[0-9][0-9a-z.-]{0,39}$/;
export const TOOL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_FILES = 500;
export const MAX_TOOLS = 200;
export const MAX_MEMBERS = 100;
export const MAX_WROTE = 20;
export const MAX_DEFINITION_BYTES = 256 * 1024;
const MANIFEST_WORD = 'orchard-register-entry';

// The settings of the register: [default, lowest, highest]. A rule book value that is
// missing or out of range gives the default.
export const REGISTER_RULES = Object.freeze({
  'register.reviewers_min': [3, 2, 50],
  'register.review_days': [5, 1, 90],
  'register.fix_days': [1, 1, 30],
});
export const ADMINS_GIVE_RULE = 'register.admins_give';

export function registerSetting(store, name) {
  const [byDefault, low, high] = REGISTER_RULES[name];
  const v = rulesOf(store)[name];
  return Number.isSafeInteger(v) && v >= low && v <= high ? v : byDefault;
}

export const adminsMayGive = (store) => rulesOf(store)[ADMINS_GIVE_RULE] === true;


const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ── The top of a definition file ─────────────────────────────────────────────

const plain = (text) => {
  const t = String(text).trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) return t.slice(1, -1);
  return t;
};

// The keys at the top of a definition file: Map key -> text | [text]. null when the file
// has no block of keys (no "---" first line, or no second "---" line), or a line of the
// block is neither a key nor an item of a list.
export function readTop(text) {
  if (typeof text !== 'string') return null;
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  if (lines[0].trim() !== '---') return null;
  let end = -1;
  for (let i = 1; i < lines.length && i <= 1000; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const keys = new Map();
  let list = null;
  for (let i = 1; i < end; i += 1) {
    const raw = lines[i];
    const t = raw.trim();
    if (!t || t.startsWith('#')) continue;
    const item = /^\s*-\s+(.*)$/.exec(raw);
    if (item) {
      if (!list) return null;
      list.push(plain(item[1]));
      continue;
    }
    const m = /^([A-Za-z][A-Za-z0-9_-]{0,39}):\s*(.*)$/.exec(raw);
    if (!m) return null;
    const value = m[2].trim();
    if (value === '') {
      list = [];
      keys.set(m[1], list);
    } else if (value.startsWith('[') && value.endsWith(']')) {
      list = null;
      keys.set(m[1], value.slice(1, -1).split(',').map(plain).filter(Boolean));
    } else {
      list = null;
      keys.set(m[1], plain(value));
    }
  }
  return keys;
}

const listOf = (keys, name) => {
  const v = keys.get(name);
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
};

// What a definition file says: { name, version, tools: [{ name, mark | null }], members:
// [{ kind, name, version }] }. Refuses (USAGE) a file that is not a definition of the kind.
export function definitionOf(kind, text) {
  const file = DEFINITION_FILE[kind];
  if (!file) fail('USAGE', `an entry of the register is one of: ${ENTRY_KINDS.join(', ')}`);
  const keys = readTop(text);
  if (!keys) fail('USAGE', `${file} starts with a block of keys between two "---" lines (name, version, …), one "key: value" on each line`);
  const name = keys.get('name');
  const version = keys.get('version');
  if (typeof name !== 'string' || !ENTRY_NAME.test(name)) fail('USAGE', `${file} names the ${kind} with the key "name": small letters, digits and dashes, at most 40`);
  if (typeof version !== 'string' || !ENTRY_VERSION.test(version)) fail('USAGE', `${file} gives the exact version with the key "version", such as 1.0.0`);
  const tools = [];
  const members = [];
  if (kind === 'connector') {
    for (const line of listOf(keys, 'tools')) {
      const at = line.indexOf(':');
      const tool = (at < 0 ? line : line.slice(0, at)).trim();
      const mark = at < 0 ? null : line.slice(at + 1).trim();
      if (!TOOL_NAME.test(tool)) fail('USAGE', `"${tool.slice(0, 60)}" is not the name of a tool: small letters, digits, dot, dash or underscore`);
      if (tools.some((t) => t.name === tool)) fail('USAGE', `the tool "${tool}" stands twice in ${file}`);
      tools.push({ name: tool, mark: MARKS.includes(mark) ? mark : null });
    }
  }
  if (kind === 'plugin') {
    for (const [key, memberKind] of [['skills', 'skill'], ['connectors', 'connector']]) {
      for (const line of listOf(keys, key)) {
        const at = line.lastIndexOf('@');
        const member = at < 0 ? line.trim() : line.slice(0, at).trim();
        const v = at < 0 ? '' : line.slice(at + 1).trim();
        if (!ENTRY_NAME.test(member) || !ENTRY_VERSION.test(v)) fail('USAGE', `a member of a Plugin is named with its exact version, as name@1.0.0; "${line.slice(0, 60)}" is not`);
        if (members.some((x) => x.kind === memberKind && x.name === member)) fail('USAGE', `the ${memberKind} "${member}" stands twice in ${file}`);
        members.push({ kind: memberKind, name: member, version: v });
      }
    }
  }
  return { name, version, tools, members };
}

// ── The manifest: the one content an entry is pinned to ──────────────────────

// files: [{ path, id }]; tools: [{ name, mark }]; members: [entry ids]. Returns the bytes.
export function manifestBytes({ kind, name, version, files, tools = [], members = [] }) {
  if (!ENTRY_KINDS.includes(kind) || !ENTRY_NAME.test(name) || !ENTRY_VERSION.test(version)) fail('USAGE', 'an entry of the register has a kind, a name (small letters, digits, dashes) and an exact version');
  const f = [...files].sort((a, b) => byText(a.path, b.path)).map((x) => [x.path, idToBytes(x.id, 'content')]);
  const t = [...tools].sort((a, b) => byText(a.name, b.name)).map((x) => [x.name, x.mark]);
  const m = [...new Set(members)].sort().map((id) => idToBytes(id, 'record'));
  return encode([MANIFEST_WORD, REGISTER_FORMAT, kind, name, version, f, t, m]);
}

// The hash an entry is pinned to: the content id of its manifest.
export const entryHash = (bytes) => idOf('content', bytes);

// Reads a manifest. Returns { kind, name, version, files, tools, members } or null when the
// bytes are no manifest in its one strict form.
export function readManifest(bytes) {
  let v;
  try {
    v = decode(bytes);
  } catch {
    return null;
  }
  if (!Array.isArray(v) || v.length !== 8 || v[0] !== MANIFEST_WORD || v[1] !== REGISTER_FORMAT) return null;
  const [, , kind, name, version, f, t, m] = v;
  if (!ENTRY_KINDS.includes(kind) || typeof name !== 'string' || !ENTRY_NAME.test(name) || typeof version !== 'string' || !ENTRY_VERSION.test(version)) return null;
  if (!Array.isArray(f) || !Array.isArray(t) || !Array.isArray(m) || f.length > MAX_FILES || t.length > MAX_TOOLS || m.length > MAX_MEMBERS) return null;
  const files = [];
  for (const row of f) {
    const id = Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' ? safeId(row[1], 'content') : null;
    if (!id) return null;
    files.push({ path: row[0], id });
  }
  const tools = [];
  for (const row of t) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !TOOL_NAME.test(row[0]) || !MARKS.includes(row[1])) return null;
    tools.push({ name: row[0], mark: row[1] });
  }
  const members = [];
  for (const b of m) {
    const id = safeId(b, 'record');
    if (!id) return null;
    members.push(id);
  }
  const out = { kind, name, version, files, tools, members };
  // One strict form: the same manifest written again gives the same bytes.
  let again;
  try {
    again = manifestBytes(out);
  } catch {
    return null;
  }
  return Buffer.compare(again, Buffer.from(bytes)) === 0 ? out : null;
}

// The manifest of an entry as the store holds it now, checked against its hash: null when
// the content is gone or hidden, or its bytes no longer hash to the id.
export function manifestOf(store, contentId) {
  if (!isId(contentId, 'content') || grayOf(store, contentId)) return null;
  const size = store.content.sizeOf(contentId);
  if (size === null || size > 4 * 1024 * 1024) return null;
  let bytes;
  try {
    bytes = store.content.get(contentId);
  } catch {
    return null;
  }
  if (!bytes || entryHash(bytes) !== contentId) return null;
  return readManifest(bytes);
}

// Do the bytes the store holds for this file still hash to its id? Read part by part and
// hashed here (a damaged copy, one that cannot be read, a hidden one: no).
function fileIntact(store, id) {
  if (!isId(id, 'content') || grayOf(store, id)) return false;
  const h = hasher('content');
  try {
    if (store.content.read(id, (part) => h.update(part)) === null) return false;
  } catch {
    return false;
  }
  return idFromRaw('content', h.digest()) === id;
}

// THE HASH OF AN ENTRY, WORKED OUT NOW FROM THE CONTENT THE STORE HOLDS ("a Plugin
// whose content does not match its hash is not loaded at the start of a session"). The
// server does not wait for a caller to send a hash: it reads the manifest and every file of
// the entry, hashes each, builds the manifest again from what it read and hashes that. For
// a Plugin every member is worked out the same way first. Returns the content id (f_…), or
// null when something of the entry cannot be read, is hidden, or no longer hashes to its
// id. What an actor is handed of an entry is this content (register.file), so an entry
// whose worked-out hash equals its pinned hash is, byte for byte, what was reviewed. A copy
// of a Plugin on a builder's machine is never loaded by the server; where an agent loads
// such a copy itself, its helper program sends the hash of that copy (session.check
// { hash }), and that is compared too.
export function contentHashOf(store, entryId, depth = 0) {
  const e = entryOf(store, entryId);
  const m = e ? manifestOf(store, e.hash) : null;
  if (!m || depth > 2) return null;
  for (const f of m.files) if (!fileIntact(store, f.id)) return null;
  for (const id of m.members) {
    const member = entryOf(store, id);
    if (!member || contentHashOf(store, id, depth + 1) !== member.hash) return null;
  }
  try {
    return entryHash(manifestBytes(m));
  } catch {
    return null;
  }
}

// ── The fold of the log "register" ───────────────────────────────────────────

const fresh = () => ({ entries: new Map(), byName: new Map(), picks: [], roles: [] });

const nameKey = (kind, name) => `${kind}:${name}`;

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'register-propose') {
    const content = safeId(p.content, 'content');
    if (!content || !ENTRY_KINDS.includes(p.kind) || typeof p.name !== 'string' || !ENTRY_NAME.test(p.name) || typeof p.version !== 'string' || !ENTRY_VERSION.test(p.version)) return;
    const tools = (Array.isArray(p.tools) ? p.tools : []).filter((t) => Array.isArray(t) && typeof t[0] === 'string' && MARKS.includes(t[1])).map((t) => ({ name: t[0], mark: t[1] }));
    const members = (Array.isArray(p.members) ? p.members : []).map((b) => safeId(b, 'record')).filter(Boolean);
    const wrote = (Array.isArray(p.wrote) ? p.wrote : []).filter(isPerson);
    s.entries.set(e.id, { id: e.id, seq: e.seq, kind: p.kind, name: p.name, version: p.version, content, tools, members, wrote, fix: p.fix === true, by: e.who, at: e.time, why: safeId(p.why, 'content'), signs: [], no: null, removed: null });
    const key = nameKey(p.kind, p.name);
    s.byName.set(key, [...(s.byName.get(key) || []), e.id]);
  } else if (e.kind === 'approval-decide') {
    const x = s.entries.get(safeId(p.approval, 'record'));
    if (!x || x.no || x.removed) return;
    const sign = { key: e.who, at: e.time, why: safeId(p.why, 'content'), record: e.id };
    if (p.answer === 'yes') x.signs.push(sign);
    else if (p.answer === 'no') x.no = sign;
  } else if (e.kind === 'register-remove') {
    const x = s.entries.get(safeId(p.entry, 'record'));
    if (x && !x.removed) x.removed = { key: e.who, at: e.time, why: safeId(p.why, 'content'), record: e.id };
  } else if (e.kind === 'register-pick') {
    const entry = safeId(p.entry, 'record');
    if (entry && typeof p.on === 'boolean') s.picks.push({ entry, on: p.on, key: e.who, at: e.time, why: safeId(p.why, 'content'), record: e.id });
  } else if (e.kind === 'reviewer-give' || e.kind === 'reviewer-take') {
    const key = safeId(p.key, 'key');
    if (key) s.roles.push({ what: e.kind === 'reviewer-give' ? 'give' : 'take', key, by: [...e.by], at: e.time, why: safeId(p.why, 'content'), record: e.id });
  }
}

const stateOf = ledgerMemory(REGISTER_LOG, fresh, apply);

// ── The fold of the log "deny" ───────────────────────────────────────────────

const freshDeny = () => ({ blocks: new Map(), byEntry: new Map(), lines: [] });

function applyDeny(s, e) {
  const p = e.payload;
  if (e.kind === 'deny-block') {
    const entry = safeId(p.entry, 'record');
    if (!entry) return;
    const b = { id: e.id, entry, key: e.who, at: e.time, why: safeId(p.why, 'content'), lift: null };
    s.blocks.set(e.id, b);
    s.byEntry.set(entry, [...(s.byEntry.get(entry) || []), b]);
    s.lines.push({ what: 'block', id: e.id });
  } else if (e.kind === 'deny-lift') {
    const b = s.blocks.get(safeId(p.block, 'record'));
    if (!b || b.lift) return;
    b.lift = { id: e.id, keys: [...e.by], at: e.time, why: safeId(p.why, 'content') };
    s.lines.push({ what: 'lift', id: e.id, block: b.id });
  }
}

const denyOf = ledgerMemory(DENY_LOG, freshDeny, applyDeny);

// ── The pool of reviewers ────────────────────────────────────────────────────

// The persons who hold the reviewer role now, through a live key of their own, sorted.
export function poolOf(store) {
  return [...registerOf(store).personsWith((k) => k.roles.includes(REVIEWER_ROLE))].sort();
}

// { have, want, low: below the number wanted, stopped: fewer than two (no entry enters) }
export function poolState(store) {
  const have = poolOf(store).length;
  const want = registerSetting(store, 'register.reviewers_min');
  return { have, want, low: have < want, stopped: have < 2 };
}

// Every giving and taking of the role, oldest first: { what: 'give' | 'take', key, person,
// by: [person words], at, why, record }.
export function reviewerEvents(store) {
  const register = registerOf(store);
  return stateOf(store).roles.map((r) => ({ what: r.what, key: r.key, person: register.personOf(r.key), by: [...new Set(r.by.map((k) => register.personOf(k)).filter(Boolean))], at: r.at, why: r.why, record: r.record }));
}

// ── Entries ──────────────────────────────────────────────────────────────────

// An entry as it is handed out. Its state:
//   waiting   proposed; fewer than two different people signed it
//   in        two different reviewers signed its exact version: it is in the register
//   refused   a reviewer said no
//   removed   taken out (a waiting one: taken back by its proposer)
function shown(store, x) {
  const register = registerOf(store);
  const key = register.get(x.by);
  const proposer = key ? key.person : null;
  const signs = [];
  for (const g of x.signs) {
    const person = register.personOf(g.key);
    if (!person || signs.some((y) => y.person === person)) continue;
    signs.push({ person, key: g.key, at: g.at, why: g.why, record: g.record });
  }
  const withPerson = (g) => (g ? { person: register.personOf(g.key), key: g.key, at: g.at, why: g.why, record: g.record } : null);
  const enough = signs.length >= 2;
  let state = 'waiting';
  if (enough) state = 'in';
  else if (x.no) state = 'refused';
  if (x.removed) state = 'removed';
  return {
    id: x.id,
    kind: x.kind,
    name: x.name,
    version: x.version,
    hash: x.content,
    tools: x.tools.map((t) => ({ ...t })),
    members: [...x.members],
    wrote: [...x.wrote],
    fix: x.fix,
    by: x.by,
    proposer,
    actor: key && key.kind === 'actor' ? x.by : null,
    at: x.at,
    why: x.why,
    signs: enough ? signs.slice(0, 2) : signs,
    refused: enough ? null : withPerson(x.no),
    removed: withPerson(x.removed),
    state,
    since: enough ? signs[1].at : null,
  };
}

export function entryOf(store, id) {
  const x = typeof id === 'string' ? stateOf(store).entries.get(id) : null;
  return x ? shown(store, x) : null;
}

// Every entry, oldest first.
export function entriesOf(store) {
  return [...stateOf(store).entries.values()].map((x) => shown(store, x));
}

// Every version of one thing (the same kind and name), oldest first.
export function versionsOf(store, kind, name) {
  const s = stateOf(store);
  return (s.byName.get(nameKey(kind, name)) || []).map((id) => shown(store, s.entries.get(id)));
}

// The entry of this kind, name and version that stands (waiting or in): the newest such
// proposal; or null. kind may be null: then any kind with that name.
export function entryNamed(store, kind, name, version) {
  const kinds = kind ? [kind] : ENTRY_KINDS;
  let best = null;
  for (const k of kinds) {
    for (const e of versionsOf(store, k, name)) {
      if (e.version !== version || e.state === 'removed' || e.state === 'refused') continue;
      if (!best || (e.state === 'in' && best.state !== 'in') || (e.state === best.state && e.at >= best.at)) best = e;
    }
  }
  return best;
}

export const toolOf = (entry, tool) => (entry && Array.isArray(entry.tools) ? entry.tools.find((t) => t.name === tool) || null : null);

// ── The deny list ────────────────────────────────────────────────────────────

function blockOut(store, b) {
  const register = registerOf(store);
  return {
    id: b.id,
    entry: b.entry,
    by: register.personOf(b.key),
    key: b.key,
    at: b.at,
    why: b.why,
    lift: b.lift ? { id: b.lift.id, by: [...new Set(b.lift.keys.map((k) => register.personOf(k)).filter(Boolean))], keys: [...b.lift.keys], at: b.lift.at, why: b.lift.why } : null,
  };
}

// The block that stands on this exact entry now, or null.
export function blockOf(store, entryId) {
  const list = denyOf(store).byEntry.get(entryId) || [];
  const b = list.find((x) => !x.lift);
  return b ? blockOut(store, b) : null;
}

export function blockById(store, id) {
  const b = typeof id === 'string' ? denyOf(store).blocks.get(id) : null;
  return b ? blockOut(store, b) : null;
}

// Every block of one entry, lifted or not, oldest first.
export function blocksOfEntry(store, entryId) {
  return (denyOf(store).byEntry.get(entryId) || []).map((b) => blockOut(store, b));
}

// The whole list, line by line as it grew: { what: 'block' | 'lift', id, at, block }.
export function denyLines(store) {
  const s = denyOf(store);
  return s.lines.map((l) => {
    const b = blockOut(store, s.blocks.get(l.what === 'block' ? l.id : l.block));
    return { what: l.what, id: l.id, at: l.what === 'block' ? b.at : b.lift.at, block: b };
  });
}

// The blocks on OTHER versions of the same thing: what the reviewers of a new version are
// shown.
export function blocksOfOthers(store, entry) {
  const out = [];
  for (const v of versionsOf(store, entry.kind, entry.name)) {
    if (v.id === entry.id) continue;
    for (const b of blocksOfEntry(store, v.id)) out.push({ ...b, version: v.version });
  }
  return out;
}

// ── The review as an approval record ─────────────────────────────────────────

// Who may sign this entry now: the pool, without the proposer (for an AI actor: its
// builder), the builders who wrote it, and those who signed already.
export function signersOf(store, entry) {
  const not = new Set([entry.proposer, ...entry.wrote, ...entry.signs.map((g) => g.person)]);
  return poolOf(store).filter((p) => !not.has(p));
}

function approvalOfEntry(store, e) {
  const state = { waiting: 'open', in: 'yes', refused: 'no', removed: 'stopped' }[e.state];
  const last = e.state === 'in' ? e.signs[1] : e.state === 'refused' ? e.refused : null;
  const days = registerSetting(store, e.fix ? 'register.fix_days' : 'register.review_days');
  const blocked = blocksOfOthers(store, e).length > 0;
  return {
    id: e.id,
    kind: 'register-entry',
    log: REGISTER_LOG,
    subject: { id: e.id, version: e.hash },
    title: `review a ${e.kind} for the register${e.fix ? ' (a security fix)' : ''}${blocked ? ' (another version of it is blocked)' : ''}`,
    about: null,
    asked: e.at,
    by: e.proposer,
    deciders: e.state === 'waiting' ? signersOf(store, e) : [],
    right: null,
    state,
    decided: last ? { by: last.person, key: last.key, at: last.at, answer: state, why: last.why } : null,
    due: addWorkingDays(e.at, days),
    signed: e.signs.length,
  };
}

registerSubject('register-entry', {
  log: REGISTER_LOG,
  open: (store) => entriesOf(store).filter((e) => e.state === 'waiting').map((e) => approvalOfEntry(store, e)),
  get: (store, id) => {
    const e = entryOf(store, id);
    return e ? approvalOfEntry(store, e) : null;
  },
  // The checks of one signature (door/approvals.mjs calls this inside approval-decide).
  decide(ctx, a, answer) {
    const e = entryOf(ctx.store, a.id);
    if (!ctx.who.roles.includes(REVIEWER_ROLE)) fail('NOT_ALLOWED', 'an entry of the register is signed with a key that holds the reviewer role now; this key does not hold it (it was never given, or it was taken away)');
    const pool = poolState(ctx.store);
    const alerts = pool.low ? [{ kind: 'reviewers-low', to: ['owner', 'admins'], have: pool.have, want: pool.want }] : [];
    if (answer === 'yes') {
      if (pool.stopped) fail('NOT_ALLOWED', 'the pool holds fewer than two reviewers: no new entry and no new version enters the register until the owner names another reviewer');
      if (blockOf(ctx.store, e.id)) fail('NOT_ALLOWED', 'this exact version is on the deny list; a blocked version does not enter the register');
      if (!manifestOf(ctx.store, e.hash)) fail('NOT_ALLOWED', 'the content of this entry no longer matches its hash (it is gone, hidden or damaged); it is proposed again');
      for (const id of e.members) {
        const m = entryOf(ctx.store, id);
        if (!m || m.state !== 'in') fail('NOT_ALLOWED', `a Plugin with a member that was not reviewed is refused: ${m ? `the ${m.kind} "${m.name}" ${m.version}` : id} is not in the register; review its members first`);
        if (blockOf(ctx.store, id)) fail('NOT_ALLOWED', `a Plugin that holds a blocked entry does not enter: the ${m.kind} "${m.name}" ${m.version} is on the deny list`);
      }
    }
    return { about: { entry: e.id, answer, signed: e.signs.length + (answer === 'yes' ? 1 : 0) }, alerts };
  },
});

// ── The picks of the Directors ───────────────────────────────────────────────

// The Director of a builder: the builder at the top of their part of the tree, themselves
// when they are one (and the top of the tree for itself). null when the line is broken.
export function directorOf(store, person) {
  const seen = new Set();
  let cur = person;
  while (typeof cur === 'string' && cur && !seen.has(cur)) {
    seen.add(cur);
    if (wordOf(store, cur) === 'director') return cur;
    const b = builderOf(store, cur);
    if (!b || b.off) return null;
    // (A person with no builder record, while the store has none at all, stands under the top.)
    cur = b.manager ?? topOf(store);
  }
  return null;
}

// What each Director picked: Map person word -> Map entry id -> { on, at, record }. The
// last word of a Director about an entry holds.
function picksNow(store) {
  const register = registerOf(store);
  const out = new Map();
  for (const p of stateOf(store).picks) {
    const person = register.personOf(p.key);
    if (!person) continue;
    if (!out.has(person)) out.set(person, new Map());
    out.get(person).set(p.entry, { on: p.on, at: p.at, record: p.record });
  }
  return out;
}

// The entries this Director picked (and did not take away since), as ids.
export function pickedBy(store, director) {
  const mine = picksNow(store).get(director);
  return mine ? [...mine].filter(([, v]) => v.on).map(([id]) => id) : [];
}

// The picked Plugins of this Director that bundle this entry, as ids, in the order picked.
function pluginsOver(store, director, entryId) {
  return pickedBy(store, director).filter((id) => {
    const e = entryOf(store, id);
    return Boolean(e && e.kind === 'plugin' && e.members.includes(entryId));
  });
}

// Is this entry picked for the actors of this builder: by itself, or through a picked
// Plugin that bundles it? Returns the id of the picked entry, or null.
// A MEMBER REACHED ONLY THROUGH A PICKED PLUGIN IS USABLE ONLY WHILE THAT PLUGIN IS USABLE
// (a Plugin stops as a whole): a Plugin that is blocked, that holds a blocked or
// changed member, or whose content no longer matches its hash carries nothing. So a Plugin
// counts here only while `usable` says yes for it (asked with no actor: the pick is the
// question of this function).
export function pickFor(store, person, entryId) {
  const director = directorOf(store, person);
  if (!director) return null;
  if (pickedBy(store, director).includes(entryId)) return entryId;
  for (const id of pluginsOver(store, director, entryId)) if (usable(store, null, id, 0).ok) return id;
  return null;
}

// Why the picked Plugins that bundle this entry do not carry it: the answer of `usable` for
// the first of them that stopped, or null when no picked Plugin bundles it.
function stoppedOver(store, person, entryId) {
  const director = directorOf(store, person);
  if (!director) return null;
  for (const id of pluginsOver(store, director, entryId)) {
    const r = usable(store, null, id, 0);
    if (!r.ok) return r;
  }
  return null;
}

// ── Who uses this? ──────────────────────────────────────────────

// The users of one entry, from the records:
//   plugins   the Plugins that bundle it and stand (waiting or in)
//   actors    the AI actors that may use it: { actor, name, person, via: the picked entry }
//   pickers   the Directors who picked it itself
export function usersOf(store, entryId) {
  const plugins = entriesOf(store).filter((e) => e.kind === 'plugin' && (e.state === 'in' || e.state === 'waiting') && e.members.includes(entryId));
  const actors = [];
  for (const a of actorsOf(store)) {
    if (a.off || a.revoked || !a.person) continue;
    const via = pickFor(store, a.person, entryId);
    if (via) actors.push({ actor: a.id, name: a.name, person: a.person, via });
  }
  const pickers = [...picksNow(store)].filter(([, m]) => m.get(entryId) && m.get(entryId).on).map(([person]) => person).sort();
  return { plugins, actors, pickers };
}

// The older versions that an entry which is in the register follows: the entries of the
// same kind and name that entered before it and were not removed.
export function olderOf(store, entry) {
  if (!entry || entry.state !== 'in') return [];
  return versionsOf(store, entry.kind, entry.name).filter((v) => v.id !== entry.id && v.state === 'in' && (v.since < entry.since || (v.since === entry.since && v.at < entry.at)));
}

// Who is told that a newer version entered: the builders whose AI actors
// may use an older version, and the proposers of the Plugins that bundle one. Sorted
// person words.
export function toldAbout(store, entry) {
  const out = new Set();
  for (const old of olderOf(store, entry)) {
    const u = usersOf(store, old.id);
    for (const a of u.actors) out.add(a.person);
    for (const p of u.plugins) if (p.proposer) out.add(p.proposer);
  }
  return [...out].sort();
}

// ── usable: the one question before every load and every call ────────────────
//
//   usable(store, actorKey, entry, now) -> answer
//
//   actorKey  the key id (y_…) of the AI actor that wants to load or call; null asks about
//             the entry alone (the pick is then not judged).
//   entry     the entry id (r_…), or { id } or { kind?, name, version }, each with an
//             optional `hash`: the content id (f_…) of the manifest of what the caller is
//             ABOUT TO LOAD (entryHash(manifestBytes(…)) of the files it holds). With a
//             hash, it must equal the pinned one.
//   now       the time, handed in.
//
//   answer when it may be used:
//     { ok: true, entry: { id, kind, name, version, hash, tools: [{ name, mark }], members: [ids] }, via }
//         via: the id of the picked entry it is reached through (itself or a Plugin), or
//         null when no actor was named
//   answer when it may not:
//     { ok: false, why, says, entry, stopped, block, ask }
//         why      'not-in-register'  unknown, or removed
//                  'blocked'          it, or for a Plugin one of its members, is on the deny list
//                  'not-reviewed'     it, or for a Plugin one of its members, lacks its two reviewers
//                  'hash-changed'     the content no longer matches the pinned hash (of the
//                                     entry or of a member): it stops until reviewed again
//                  'no-actor'         the key is no AI actor that can act now
//                  'not-picked'       the Director of the actor's builder did not pick it
//         says     one sentence for the builder
//         entry    the id of the entry asked for, or null when it is unknown
//         stopped  the id of the entry that stopped it (itself or a member), or null
//         block    { id, by, at, why: content id of the reason } for 'blocked', else null
//         ask      [person words] whom to ask
//   A member that is picked only through a Plugin stops with that Plugin: when the Plugin
//   is blocked, not reviewed or changed (itself or one of its other members), the member is
//   answered with the reason of the Plugin, and `stopped` names what stopped the Plugin.
//   The deny list always wins: 'blocked' is answered before every other reason but
//   'not-in-register' for an id the register never saw. It never throws for bad input.
export function usable(store, actorKey, entry, now) {
  const no = (why, says, more = {}) => ({ ok: false, why, says, entry: null, stopped: null, block: null, ask: [], ...more });
  const want = typeof entry === 'string' ? { id: entry } : entry && typeof entry === 'object' ? entry : {};
  let e = null;
  if (typeof want.id === 'string') e = entryOf(store, want.id);
  else if (typeof want.name === 'string' && typeof want.version === 'string') e = entryNamed(store, ENTRY_KINDS.includes(want.kind) ? want.kind : null, want.name, want.version);
  if (!e) return no('not-in-register', 'this is not in the register of Skills, Connectors and Plugins: it does not run and does not load');
  const label = (x) => `the ${x.kind} "${x.name}" ${x.version}`;
  const admins = () => [...registerOf(store).admins()].sort();
  const here = { entry: e.id };
  const blockedBy = (x) => {
    const b = blockOf(store, x.id);
    return b ? no('blocked', `${label(x)} is on the deny list${x.id === e.id ? '' : `, and ${label(e)} holds it`}: it does not run`, { ...here, stopped: x.id, block: { id: b.id, by: b.by, at: b.at, why: b.why }, ask: b.by ? [b.by] : admins() }) : null;
  };
  // 1. The deny list always wins: the entry itself, then every member of a Plugin.
  const members = e.members.map((id) => entryOf(store, id));
  const own = blockedBy(e);
  if (own) return own;
  for (const m of members) {
    const hit = m ? blockedBy(m) : null;
    if (hit) return hit;
  }
  // 2. In the register, with its two reviewers.
  if (e.state === 'removed') return no('not-in-register', `${label(e)} was taken out of the register`, { ...here, stopped: e.id, ask: admins() });
  if (e.state !== 'in') return no('not-reviewed', `${label(e)} is not in the register: ${e.state === 'refused' ? 'a reviewer refused it' : `it has ${e.signs.length} of its 2 reviewers`}`, { ...here, stopped: e.id, ask: poolOf(store) });
  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    if (!m || m.state !== 'in') return no('not-reviewed', `${label(e)} holds a member that is not in the register (${m ? label(m) : e.members[i]}): a Plugin stops as a whole`, { ...here, stopped: m ? m.id : null, ask: poolOf(store) });
  }
  // 3. The content still is what was reviewed.
  if (want.hash !== undefined && want.hash !== null && want.hash !== e.hash) return no('hash-changed', `what is about to be loaded is not ${label(e)} as it was reviewed: its content does not match the pinned hash`, { ...here, stopped: e.id, ask: poolOf(store) });
  for (const x of [e, ...members]) {
    const m = manifestOf(store, x.hash);
    const same = m && m.kind === x.kind && m.name === x.name && m.version === x.version && m.files.every((f) => store.content.has(f.id) && !grayOf(store, f.id));
    if (!same) return no('hash-changed', `the content of ${label(x)} no longer matches its hash${x.id === e.id ? '' : `, so ${label(e)} stops as a whole`}: it stops until it is reviewed again`, { ...here, stopped: x.id, ask: poolOf(store) });
  }
  const out = { id: e.id, kind: e.kind, name: e.name, version: e.version, hash: e.hash, tools: e.tools, members: e.members };
  if (actorKey === null || actorKey === undefined) return { ok: true, entry: out, via: null };
  // 4. The actor, and the pick of its builder's Director.
  const fault = typeof actorKey === 'string' ? actorFault(store, actorKey) : 'an AI actor is named by its key id';
  if (fault) return no('no-actor', fault, here);
  const a = actorOf(store, actorKey);
  const director = directorOf(store, a.person);
  const via = pickFor(store, a.person, e.id);
  if (!via) {
    // Picked only through a Plugin that stopped (blocked, a blocked or changed member, its
    // content changed): the member stops with it, for the reason the Plugin stopped.
    const plugin = stoppedOver(store, a.person, e.id);
    if (plugin) return no(plugin.why, `${label(e)} was picked only as a member of a Plugin, and that Plugin stopped as a whole: ${plugin.says}`, { ...here, stopped: plugin.stopped || plugin.entry, block: plugin.block, ask: plugin.ask });
  }
  if (!via) return no('not-picked',`${label(e)} was not picked for the AI actors of this part of the tree; its Director picks from the register`, { ...here, stopped: e.id, ask: director ? [director] : [] });
  // (now: nothing of this judgment depends on the time today; the grant of the actor is
  // judged by the session and the read rule "actor-grant".)
  void now;
  return { ok: true, entry: out, via };
}
