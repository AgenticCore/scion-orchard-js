// The workspace per builder: drafts and the memory of AI actors. This file only reads: the door writes the records
// (door/workspace.mjs).
//
// An ENTRY is a draft or a memory entry. It belongs to exactly one builder: the person of the
// key that signed its first record (for the key of an AI actor: the builder behind it). The
// same actor definition run for two builders gives two workspaces that share nothing: not an
// entry, not a list, and not even a stored content (see "the text" below).
//
// The records of the log "workspace" (each the signed request itself, truth/ledger.mjs):
//   workspace-save     { kind, content, name, actor, sources }   a new entry; its id is the
//                      id of this record. kind: 'draft' | 'memory'; content: the 33-byte id of
//                      its text; name: a short word or null; actor: the name of the AI actor
//                      whose memory it is (needed for a memory entry; null for a draft). What
//                      the key of an AI actor saves is always a memory entry of that actor
//   workspace-edit     { entry, content, sources }   a new version of its text
//   workspace-delete   { entry, why }      the builder deletes it: it goes to hidden
//   workspace-expire   { entries }         entries whose keeping time ended go to hidden
//   workspace-restore  { entry }           the builder brings a hidden entry back
//   workspace-pin      { entry, on, why }  kept past its keeping time, with a reason; or not
//   workspace-use      { entry }           it was used: its keeping time starts again
//   workspace-handover { person, to, why } a recorded HR step: the workspace of a builder who
//                      left is opened to one other builder for the grace period
// (entry: a 33-byte record id; why: the 33-byte id of a typed reason, or null.)
//
// THE TEXT of an entry is a content of the store, with one line in front of it:
//   orchard-workspace 1 <kind> <person word> <32 hex letters made by chance>\n<the text>
// So the content of an entry is its own: it never has the id of a file of the store (hiding
// it never hides a file), and two builders who save the same words hold two contents. The
// door checks the line against the signer (packEntry, unpackEntry).
//
// THE LABEL: the tightest class among the sources the entry was made from. The list of
// sources is handed in by the caller that did the reading (the session of an AI actor, or
// the builder), kept in the record and shown. Nobody picks or lowers the class: it is worked
// out from the list here. An edit adds its sources to those the entry had: a source is
// never dropped. A source: { cls, store, content, path, change } (path and change: where the
// content stood in this store, when the caller said so and the door found it true).
//
// THE KEEPING TIME: "keep.days" of the rule book, counted from the last use.
// USE is what the records say: the save, an edit, a pin or its end, a restore and the record
// workspace-use (sent when an entry is loaded into a session). A plain read is not a use: an
// ask writes no record of the truth. The state of an entry at `now`, worked out when read and
// never written by a timer:
//   live      readable (to its builder, and to whom the read check opens it)
//   expired   its keeping time ended and no record says so yet: it reads as hidden already;
//             the command "workspace expire" writes the record
//   hidden    a record says so: deleted by its builder, or expired
// A pinned entry does not expire. Hidden is not purged: the text stays in the store until an
// admin hides its bytes (door/gray.mjs) and two admins purge them; until an admin did that,
// the builder can bring the entry back.
//
// Memory never flows into the knowledge base by itself: an entry is in no change, on no
// line, and so in no index of the graph. A fact worth sharing is proposed through the one
// door like every change.

import { fail } from '../base/errors.mjs';
import { ACTOR_NAME } from './actors.mjs';
import { SOURCE_CLASSES, isTighter } from './labels.mjs';
import { DAY_MS, isWord, ledgerMemory, safeId } from './ledger.mjs';
import { isPerson } from './people.mjs';
import { registerOf } from './registry.mjs';
import { cleanPath } from './rights.mjs';
import { rulesOf } from './rulebook.mjs';
import { graceDays } from './shares.mjs';

export const WORKSPACE_LOG = 'workspace';
export const WORKSPACE_FORMAT = 1;
export const ENTRY_KINDS = Object.freeze(['draft', 'memory']);
export const KEEP_RULE = 'keep.days';
export const KEEP_DAYS = 90;
export const WARN_DAYS = 7; // the notice before an entry expires
export const MAX_ENTRY_BYTES = 1024 * 1024;
export const MAX_ENTRY_SOURCES = 1000;
export const MAX_EXPIRE = 200; // entries in one record workspace-expire

const HEAD = 'orchard-workspace';
const SALT = /^[0-9a-f]{32}$/;

// ── The text of an entry ─────────────────────────────────────────────────────

// The bytes that are stored for an entry. salt: 32 hex letters made by chance by the caller.
export function packEntry({ kind, person, salt, text }) {
  if (!ENTRY_KINDS.includes(kind)) fail('USAGE', `an entry of a workspace is one of: ${ENTRY_KINDS.join(', ')}`);
  if (!isPerson(person)) fail('USAGE', 'an entry of a workspace names the person word of its builder');
  if (typeof salt !== 'string' || !SALT.test(salt)) fail('USAGE', 'an entry of a workspace carries 32 hex letters made by chance');
  const body = typeof text === 'string' ? Buffer.from(text, 'utf8') : Buffer.from(text);
  return Buffer.concat([Buffer.from(`${HEAD} ${WORKSPACE_FORMAT} ${kind} ${person} ${salt}\n`, 'utf8'), body]);
}

// Reads the stored bytes of an entry: { format, kind, person, salt, text } or null when they
// are not the bytes of an entry.
export function unpackEntry(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const end = buf.indexOf(10);
  if (end < 0 || end > 200) return null;
  const parts = buf.subarray(0, end).toString('utf8').split(' ');
  if (parts.length !== 5 || parts[0] !== HEAD || parts[1] !== String(WORKSPACE_FORMAT)) return null;
  if (!ENTRY_KINDS.includes(parts[2]) || !isPerson(parts[3]) || !SALT.test(parts[4])) return null;
  return { format: WORKSPACE_FORMAT, kind: parts[2], person: parts[3], salt: parts[4], text: buf.subarray(end + 1) };
}

// ── Sources and the label ────────────────────────────────────────────────────

const sourceKey = (s) => `${s.cls}:${s.store}:${s.content}:${s.path || ''}`;

// One source as a record holds it: [cls, store (33 bytes), content (33 bytes), path | null,
// change (33 bytes) | null]. Returns { cls, store, content, path, change } or null.
export function sourceOf(raw) {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 5) return null;
  if (!SOURCE_CLASSES.includes(raw[0])) return null;
  const store = safeId(raw[1], 'record');
  const content = safeId(raw[2], 'content');
  if (!store || !content) return null;
  const hasPath = raw[3] !== null && raw[3] !== undefined;
  const path = hasPath ? cleanPath(raw[3]) : null;
  const hasChange = raw[4] !== null && raw[4] !== undefined;
  const change = hasChange ? safeId(raw[4], 'change') : null;
  if ((hasPath && !path) || (hasChange && !change) || hasPath !== hasChange) return null;
  return { cls: raw[0], store, content, path, change };
}

// The sources of a record, without doubles; null when one of them is not a source, when
// there are too many, or when one store is given two classes.
export function sourcesOf(list) {
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list) || list.length > MAX_ENTRY_SOURCES) return null;
  const out = new Map();
  const classOf = new Map();
  for (const raw of list) {
    const s = sourceOf(raw);
    if (!s) return null;
    if (classOf.has(s.store) && classOf.get(s.store) !== s.cls) return null;
    classOf.set(s.store, s.cls);
    if (!out.has(sourceKey(s))) out.set(sourceKey(s), s);
  }
  return [...out.values()];
}

// The class of a label: the tightest class of the sources, or null with no source.
export function classOfSources(sources) {
  let cls = null;
  for (const s of sources) if (cls === null || isTighter(s.cls, cls)) cls = s.cls;
  return cls;
}

// ── The fold ─────────────────────────────────────────────────────────────────

const fresh = () => ({ entries: new Map(), byContent: new Map(), handovers: [] });

function addSources(en, list) {
  const have = new Set(en.sources.map(sourceKey));
  for (const s of sourcesOf(list) || []) {
    if (have.has(sourceKey(s))) continue;
    have.add(sourceKey(s));
    en.sources.push(s);
  }
}

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'workspace-save') {
    const content = safeId(p.content, 'content');
    if (!content || !ENTRY_KINDS.includes(p.kind) || s.byContent.has(content)) return;
    const actor = typeof p.actor === 'string' && ACTOR_NAME.test(p.actor) ? p.actor : null;
    if (p.kind === 'memory' && !actor) return;
    const en = { id: e.id, kind: p.kind, key: e.who, name: isWord(p.name) ? p.name : null, actor, versions: [{ content, at: e.time, key: e.who }], sources: [], at: e.time, used: e.time, pin: null, hidden: null };
    addSources(en, p.sources);
    s.entries.set(e.id, en);
    s.byContent.set(content, e.id);
    return;
  }
  if (e.kind === 'workspace-expire') {
    for (const raw of Array.isArray(p.entries) ? p.entries : []) {
      const en = s.entries.get(safeId(raw, 'record'));
      if (en && !en.hidden) en.hidden = { at: e.time, how: 'expired', key: e.who, why: null };
    }
    return;
  }
  if (e.kind === 'workspace-handover') {
    if (isPerson(p.person) && isPerson(p.to) && p.person !== p.to) s.handovers.push({ id: e.id, person: p.person, to: p.to, at: e.time, key: e.who, why: safeId(p.why, 'content') });
    return;
  }
  const en = s.entries.get(safeId(p.entry, 'record'));
  if (!en) return;
  if (e.kind === 'workspace-edit') {
    const content = safeId(p.content, 'content');
    if (!content || en.hidden || s.byContent.has(content)) return;
    en.versions.push({ content, at: e.time, key: e.who });
    s.byContent.set(content, en.id);
    addSources(en, p.sources);
    en.used = e.time;
  } else if (e.kind === 'workspace-delete') {
    if (!en.hidden) en.hidden = { at: e.time, how: 'deleted', key: e.who, why: safeId(p.why, 'content') };
  } else if (e.kind === 'workspace-restore') {
    en.hidden = null;
    en.used = e.time;
  } else if (e.kind === 'workspace-pin') {
    if (en.hidden) return;
    en.pin = p.on === true ? { at: e.time, key: e.who, why: safeId(p.why, 'content') } : null;
    en.used = e.time;
  } else if (e.kind === 'workspace-use') {
    if (!en.hidden) en.used = e.time;
  }
}

const stateOf = ledgerMemory(WORKSPACE_LOG, fresh, apply);

// ── The view of an entry at `now` ────────────────────────────────────────────

export function keepDays(store) {
  const v = rulesOf(store)[KEEP_RULE];
  return Number.isSafeInteger(v) && v > 0 ? v : KEEP_DAYS;
}

// view = { id, kind, owner, key, actor, name, content, versions: [{ content, at, by }],
//          sources: [{ cls, store, content, path, change }], label: class | null, at, used,
//          pinned: { at, by, why } | null, expires: ms | null, warnFrom: ms | null,
//          state: 'live' | 'expired' | 'hidden', hidden: { at, how, by, why } | null }
// owner, by: person words. how: 'deleted' | 'expired'.
function viewOf(look, en) {
  const { register, now, keep } = look;
  const expires = en.pin ? null : en.used + keep * DAY_MS;
  let state = 'live';
  let hidden = null;
  if (en.hidden) {
    state = 'hidden';
    hidden = { at: en.hidden.at, how: en.hidden.how, by: register.personOf(en.hidden.key), why: en.hidden.why };
  } else if (expires !== null && Number.isSafeInteger(now) && now >= expires) {
    state = 'expired';
    hidden = { at: expires, how: 'expired', by: null, why: null };
  }
  return {
    id: en.id,
    kind: en.kind,
    owner: register.personOf(en.key),
    key: en.key,
    actor: en.actor,
    name: en.name,
    content: en.versions[en.versions.length - 1].content,
    versions: en.versions.map((v) => ({ content: v.content, at: v.at, by: register.personOf(v.key) })),
    sources: en.sources.map((s) => ({ ...s })),
    label: classOfSources(en.sources),
    at: en.at,
    used: en.used,
    pinned: en.pin ? { at: en.pin.at, by: register.personOf(en.pin.key), why: en.pin.why } : null,
    expires,
    warnFrom: expires === null ? null : expires - WARN_DAYS * DAY_MS,
    state,
    hidden,
  };
}

const lookOf = (store, now) => ({ register: registerOf(store), now, keep: keepDays(store) });

export function entryOf(store, id, now) {
  const en = typeof id === 'string' ? stateOf(store).entries.get(id) : null;
  return en ? viewOf(lookOf(store, now), en) : null;
}

// Every entry of the store, oldest first.
export function allEntries(store, now) {
  const look = lookOf(store, now);
  return [...stateOf(store).entries.values()].map((en) => viewOf(look, en));
}

// The entries of one builder (by their person word), oldest first.
export function entriesOf(store, person, now) {
  if (typeof person !== 'string' || !person) return [];
  const look = lookOf(store, now);
  const out = [];
  for (const en of stateOf(store).entries.values()) if (look.register.personOf(en.key) === person) out.push(viewOf(look, en));
  return out;
}

// The id of the entry this content is a version of, or null. (Every version counts, also an
// old one: the text of an entry is read through the workspace and in no other way.)
export function entryOfContent(store, contentId) {
  if (typeof contentId !== 'string' || store.records.head(WORKSPACE_LOG).seq === 0) return null;
  return stateOf(store).byContent.get(contentId) || null;
}

// Has this store any entry at all? (So that a read rule costs nothing in a store without.)
export const hasWorkspace = (store) => store.records.head(WORKSPACE_LOG).seq > 0;

// The point of the one read check for an entry. Its kind is "item", so that a named share
// can name it (truth/shares.mjs: a share names folders, files and items by id); "part" says
// that it is an entry of a workspace and no item of the board.
export function entryPoint(v) {
  return { kind: 'item', id: v.id, part: 'workspace', owner: v.owner };
}

// ── Hand-overs ─────────────────────────────────

// Every hand-over, oldest first: { id, person, to, at, until, by, why, live }.
export function handoversOf(store, now) {
  const register = registerOf(store);
  const grace = graceDays(store) * DAY_MS;
  return stateOf(store).handovers.map((h) => ({ id: h.id, person: h.person, to: h.to, at: h.at, until: h.at + grace, by: register.personOf(h.key), why: h.why, live: Number.isSafeInteger(now) && now >= h.at && now < h.at + grace }));
}

// The hand-over that opens the workspace of `person` to `to` now, or null.
export function handoverFor(store, person, to, now) {
  if (!hasWorkspace(store) || typeof person !== 'string' || typeof to !== 'string') return null;
  return handoversOf(store, now).find((h) => h.live && h.person === person && h.to === to) || null;
}
