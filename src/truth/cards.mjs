// Feature cards and release cards.
// This file only reads and judges: the door writes the records (door/cards.mjs).
//
// Marketing and sales learn the product from CARDS, never from the code store. A card is a
// record of the log "cards" of THE PRODUCT STORE (kind `product`, class `internal`: nothing
// of it ever leaves). Its title and its words are contents of that store, named by id.
//
//   a FEATURE CARD   the product in plain words. Written by whoever may write the product
//                    store. A new record with the same name is its next version; the last
//                    one holds, the older ones stay readable.
//   a RELEASE CARD   what is in a release, with its status (shipped, behind a switch,
//                    planned) and a public mark. It is written or approved by a person with
//                    CODE RIGHTS (below). A draft (by a person without them, or by an AI
//                    actor from the titles of tickets and changes) is no card yet: it waits
//                    as an approval record of the kind "release-card", and until a person
//                    with code rights has reviewed it, it keeps THE LABEL OF ITS SOURCES:
//                    it is shown only to who may read every one of them.
//
// The records (each the signed request itself, truth/ledger.mjs):
//   card-add          { name, title, text }
//   releasecard-add   { name, title, text, status }            by a person with code rights
//   releasecard-draft { name, title, text, status, sources }   waits for the approval
//        sources: [[class, store id (33 bytes), 'item' | 'change', id (33 bytes)], …]: the
//        tickets and the changes whose TITLES the draft was made from. Never a file.
//   approval-decide   { log: 'cards', approval: the draft, answer, why }   door/approvals.mjs
//   releasecard-set   { name, status, public, why }            status and the public mark
// (name: a short word; title, text, why: the 33-byte id of a content; status: a word;
// public: true / false.)
//
// CODE RIGHTS. A key holds code rights when a code store of the same company (a member of
// the kind `code`, truth/company.mjs) knows that very key as a live key of a person whose
// builder is not switched off, and there the key holds the right "code" or a
// write right of the access rules covers some path. A code store that is not open beside
// the product store gives nobody code rights: then no release card is written or approved.
//
// WHAT COUNTS AS NOT PLAIN (plainFault; the words of every card, feature or release, and
// its title pass it at the door):
//   a secret      the secret scanner finds a value, or the text holds the mask of one
//   a file path   a drive or share path (C:\…, \\server\…), a path that starts with ./ ../
//                 ~/ or with / and has two parts, a word with a slash or backslash whose
//                 last part has a file ending (src/app/login.js), or a bare file name with
//                 the ending of a source or data file (server.py). A web address is no path.
//   code          (1) a fenced block (a line that starts with ``` or ~~~);
//                 (2) a name of the code in backticks (`likeThis`);
//                 (3) a tag (<div>, </p>);
//                 (4) a line that is a statement by one of OUR OWN PATTERNS below (an
//                     import, a declaration, a call that fills the line, an assignment
//                     that ends in ";", a bracket alone, SQL in capitals, a "$ " prompt);
//                 (5) lines that PARSE AS A STATEMENT of a language the readers know: the
//                     graph layer hands its readers in (door/cards.mjs, setStatementReader),
//                     and a line counts when a reader of a programming language finds a
//                     declaration or an import in it.
//   THE THRESHOLD (CODE_LIMITS; measured on
//   60 lines of plain card words and 60 lines of code in eight languages):
//     own      1   one line that an own pattern takes refuses the card. Measured: 0 of the
//                  60 plain lines, 46 of the 60 code lines.
//     reader   2   lines that only a reader takes refuse the card from the second on.
//                  Measured: handed every line, the readers took 5 of the 60 plain lines
//                  (such as "Note: the old reports stay until June.", which reads as a
//                  declaration). So a line that ends like a sentence (. ! ?) is not handed
//                  to them: then 0 of the 60 plain lines and 35 of the 60 code lines;
//                  together with the own patterns 57 of 60 (not taken: "package main",
//                  "puts total", "end"). Two lines, not one, because the sample is small.
//   The numbers are a floor: they may only be made stricter (fewer lines needed).

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { registerSubject } from './approvals.mjs';
import { membersOf, storeById } from './company.mjs';
import { grayOf } from './gray.mjs';
import { SOURCE_CLASSES, isTighter } from './labels.mjs';
import { ledgerMemory, safeId } from './ledger.mjs';
import { builderOfKey } from './people.mjs';
import { registerOf } from './registry.mjs';
import { CODE_RIGHT } from './reviews.mjs';
import { holderOf, mayWritePath, rightsSet } from './rights.mjs';
import { MASK, scanSecrets } from './secrets.mjs';

export const CARDS_FORMAT = 1;
export const CARDS_LOG = 'cards';
export const CARD_NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const STATUSES = Object.freeze(['shipped', 'switch', 'planned']);
export const STATUS_WORDS = Object.freeze({ shipped: 'shipped', switch: 'behind a switch', planned: 'planned' });
export const SOURCE_KINDS = Object.freeze(['item', 'change']);
export const MAX_SOURCES = 200;
export const TITLE_MAX = 120;
export const TEXT_MAX = 8000;
export const CODE_LIMITS = Object.freeze({ own: 1, reader: 2 });

// The points of the one read check. A card is read like a file of the folder "cards" of
// the product store: a right on the whole store or on that folder opens it.
export const featurePoint = (name) => ({ kind: 'file', id: `cards/feature/${name}` });
export const releasePoint = (name) => ({ kind: 'file', id: `cards/release/${name}` });
export const draftPoint = (name) => ({ kind: 'file', id: `cards/draft/${name}` });

// ── Plain words ──────────────────────────────────────────────────────────────

const FILE_ENDINGS = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'go', 'java', 'cs', 'rs', 'rb', 'php', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'json', 'yaml', 'yml', 'toml', 'xml', 'ini', 'env', 'lock', 'html', 'htm', 'css', 'scss', 'sql', 'sh', 'ps1', 'bat', 'md', 'txt', 'csv', 'log', 'cfg', 'conf', 'proto', 'gradle']);
// Names of products that look like a file name.
const NOT_FILES = new Set(['node.js', 'vue.js', 'next.js', 'nuxt.js', 'react.js', 'three.js', 'd3.js', 'express.js', 'ember.js', 'backbone.js', 'asp.net']);
const ENDING = /\.([A-Za-z0-9]{1,8})$/;

// Is this word (no blanks) a file path?
export function isPathWord(raw) {
  const word = String(raw).replace(/^[("'[{<]+/, '').replace(/[)"'\]}>,;:!?]+$/, '').replace(/\.+$/, '');
  if (word.length < 3) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word) || /^(www\.|mailto:)/i.test(word)) return false;
  if (/^[^\s@/\\]+@[^\s@/\\]+\.[a-z]{2,}$/i.test(word)) return false;
  if (/^[A-Za-z]:[\\/]/.test(word) || word.startsWith('\\\\')) return true;
  if (/^(\.{1,2}|~)[\\/][^\\/]/.test(word)) return true;
  const parts = word.split(/[\\/]/);
  if (parts.length >= 3 && parts[0] === '' && parts.slice(1).every((p) => /^[\w.@+-]+$/.test(p))) return true;
  const last = parts[parts.length - 1];
  const ending = ENDING.exec(last);
  if (parts.length >= 2) {
    if (word.includes('\\') && parts.every((p) => /^[\w.@+ -]+$/.test(p))) return true;
    return Boolean(ending) && /[A-Za-z]/.test(ending[1]) && parts.slice(0, -1).every((p) => p === '' || /^[\w.@+-]+$/.test(p));
  }
  if (!ending || !FILE_ENDINGS.has(ending[1].toLowerCase())) return false;
  if (NOT_FILES.has(last.toLowerCase())) return false;
  return /^[\w.@+-]+$/.test(last) && last.length - ending[0].length >= 1;
}

const OWN_PATTERNS = [
  /^(import|from)\s+[\w.{}*,\s$]+\s+(from|import)\s+['"\w.]/,
  /^import\s+['"][^'"]+['"];?$/,
  /^(const|let|var)\s+[\w$]+\s*=\s*requ[i]re\(/,
  /^#\s*include\s*[<"]/,
  /^(using|package|namespace|use)\s+[\w.:\\]+;$/,
  /^(export\s+)?(default\s+)?(async\s+)?function\*?\s+[\w$]+\s*\(/,
  /^(export\s+)?(const|let|var)\s+[\w$[{][^=]{0,80}=[^=]/,
  /^(export\s+)?(abstract\s+)?(class|interface|struct|enum|trait|impl)\s+[\w$<>]+[^.!?]*[{:(]\s*$/,
  /^(public|private|protected|internal|static|final|abstract|async|override)\s+[\w<>[\],.\s]+\s*[({=;]/,
  /^(def|fn|func|sub|proc)\s+[\w$.]+\s*[(<]/,
  /^(pub\s+)?(fn|struct|enum|mod|use)\s+[\w:]+/,
  /^(if|for|foreach|while|switch|catch|elif)\s*\(.*\)\s*[{:]?$/,
  /^(if|elif|for|while|with|try|except|else)\b[^.!?]*:$/,
  /^(return|throw|raise|yield|await)\b.*;$/,
  /^[\w$.[\]'"]+\s*(=|\+=|-=|\*=|:=)\s*[^=].*;$/,
  /^[\w$.[\]]+\s*(\+=|-=|\*=|\/=|:=)\s*\S+/,
  /^[\w$]+(\.[\w$]+)*!?\([^)]*\)\s*;?$/,
  /=>\s*[{(\w$'"`[]/,
  /^[{}[\]()]+[;,]?$/,
  /^(try|else|do|finally)\s*\{$/,
  /^\}\s*(else|catch|finally)\b.*\{$/,
  /^(SELECT\s.+\sFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(TABLE|INDEX|VIEW)|ALTER\s+TABLE|DROP\s+TABLE)\b/,
  /^\$\s+[\w./-]+/,
  /^"[\w$-]+"\s*:\s*.+,?$/,
  /^@[\w.]+(\(.*\))?$/,
  /^(\/\/|\/\*|\*\/|#!)/,
  /^<\?(php|xml)\b/,
];

const SENTENCE_END = /[.!?…]["')\]]?\s*$/;

// Is this line a statement by one of our own patterns?
export function isOwnStatement(line) {
  const t = String(line).trim();
  if (t.length < 1 || t.length > 2000) return false;
  return OWN_PATTERNS.some((re) => re.test(t));
}

// Why these words are not plain, or null when they are.
//   text     the words
//   reader   (line) -> true when the line parses as a statement of a language the readers
//            know; or null when no reader was handed in (the own patterns then judge alone)
// Returns { what: 'secret' | 'path' | 'code', why, line } (line: 1-based).
export function plainFault(text, reader = null) {
  const words = String(text ?? '');
  if (words.includes(MASK) || scanSecrets(Buffer.from(words, 'utf8'), { force: true }).length) return { what: 'secret', why: 'it holds a secret', line: 0 };
  const lines = words.split(/\r?\n/);
  let read = 0;
  let firstRead = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const n = i + 1;
    if (!line.trim()) continue;
    if (/^\s*(```|~~~)/.test(line)) return { what: 'code', why: 'it holds a fenced block of code', line: n };
    if (/`[^`\n]+`/.test(line)) return { what: 'code', why: 'it names a piece of the code in backticks', line: n };
    if (/<\/?[A-Za-z][\w:-]*(\s[^<>]*)?\/?>/.test(line)) return { what: 'code', why: 'it holds a tag', line: n };
    for (const word of line.split(/\s+/)) if (word && isPathWord(word)) return { what: 'path', why: 'it holds a file path', line: n };
    if (isOwnStatement(line)) return { what: 'code', why: 'it holds a line of code', line: n };
    // (A line that ends like a sentence is not handed to the readers: measured, the readers
    // take "Note: the old reports stay until June." for a declaration, and code does not
    // end in a full stop, a question mark or an exclamation mark.)
    if (reader && line.length <= 2000 && !SENTENCE_END.test(line)) {
      let hit = false;
      try {
        hit = reader(line) === true;
      } catch {
        hit = false;
      }
      if (hit) {
        read += 1;
        if (!firstRead) firstRead = n;
        if (read >= CODE_LIMITS.reader) return { what: 'code', why: `it holds ${read} lines that read as code`, line: firstRead };
      }
    }
  }
  return null;
}

// ── Code rights ──────────────────────────────────────────────────────────────

// The code stores of the company this store is in, open in this process, not archived.
export function codeStoresOf(store) {
  return membersOf(store).filter((m) => m.kind === 'code' && m.cls === 'code' && !m.archived).map((m) => m.store);
}

// Does this key hold code rights? { ok, store: the id of the code store, why }
export function codeRightOf(store, keyId) {
  const stores = codeStoresOf(store);
  if (!stores.length) return { ok: false, store: null, why: 'no code store of this company is open here: give its folder (the home store with --store, the product store with --with)' };
  for (const c of stores) {
    const k = registerOf(c).get(keyId);
    if (!k || k.revoked || k.kind !== 'person') continue;
    const b = builderOfKey(c, keyId);
    if (b && b.off) continue;
    if (k.rights.includes(CODE_RIGHT)) return { ok: true, store: c.id, why: null };
    if (rightsSet(c) && mayWritePath(c, holderOf(c, k.person), '')) return { ok: true, store: c.id, why: null };
  }
  return { ok: false, store: null, why: 'this key holds no code rights: in the code store of the company it is no live key of a person with the right "code" or a write right' };
}

// The persons of this store who hold code rights now, sorted.
export function codePeople(store) {
  if (!codeStoresOf(store).length) return [];
  const out = new Set();
  for (const k of registerOf(store).list()) {
    if (k.revoked || k.kind !== 'person' || out.has(k.person)) continue;
    if (codeRightOf(store, k.id).ok) out.add(k.person);
  }
  return [...out].sort();
}

// ── Sources of a draft ───────────────────────────────────────────────────────

// One source as a record holds it, or null: { cls, store, kind, id }.
export function sourceOf(raw) {
  if (!Array.isArray(raw) || raw.length !== 4 || !SOURCE_CLASSES.includes(raw[0]) || !SOURCE_KINDS.includes(raw[2])) return null;
  const store = safeId(raw[1], 'record');
  const id = safeId(raw[3], raw[2] === 'item' ? 'record' : 'change');
  return store && id ? { cls: raw[0], store, kind: raw[2], id } : null;
}

// The sources of a record without doubles; null when one is no source, when there are too
// many, or when one store is given two classes.
export function sourcesOf(list) {
  if (list === null || list === undefined) return [];
  if (!Array.isArray(list) || list.length > MAX_SOURCES) return null;
  const out = new Map();
  const classOf = new Map();
  for (const raw of list) {
    const s = sourceOf(raw);
    if (!s) return null;
    if (classOf.has(s.store) && classOf.get(s.store) !== s.cls) return null;
    classOf.set(s.store, s.cls);
    out.set(`${s.store}:${s.kind}:${s.id}`, s);
  }
  return [...out.values()];
}

// The class of a label: the tightest class of the sources, or null with none (never
// chosen).
export function labelOf(sources) {
  let cls = null;
  for (const s of sources) if (cls === null || isTighter(s.cls, cls)) cls = s.cls;
  return cls;
}

// The open store a source is in, or null when it is not open beside this one.
export const sourceStore = (store, s) => (s.store === store.id ? store : storeById(store, s.store));

// ── The fold ─────────────────────────────────────────────────────────────────

// draftContent: content id -> the drafts whose title or words it is; cardContent: the
// contents that are the title or the words of a card (feature, or release approved).
const fresh = () => ({ features: new Map(), releases: new Map(), versions: new Map(), draftContent: new Map(), cardContent: new Set() });

const nameOf = (v) => (typeof v === 'string' && CARD_NAME.test(v) ? v : null);

function releaseOf(s, name) {
  if (!s.releases.has(name)) s.releases.set(name, { name, versions: [] });
  return s.releases.get(name);
}

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'card-add') {
    const name = nameOf(p.name);
    const title = safeId(p.title, 'content');
    const text = safeId(p.text, 'content');
    if (!name || !title || !text) return;
    if (!s.features.has(name)) s.features.set(name, { name, versions: [] });
    s.features.get(name).versions.push({ id: e.id, name, title, text, by: e.who, at: e.time });
    s.cardContent.add(title).add(text);
  } else if (e.kind === 'releasecard-add' || e.kind === 'releasecard-draft') {
    const name = nameOf(p.name);
    const title = safeId(p.title, 'content');
    const text = safeId(p.text, 'content');
    if (!name || !title || !text || !STATUSES.includes(p.status)) return;
    const draft = e.kind === 'releasecard-draft';
    const v = { id: e.id, name, title, text, status: p.status, public: false, by: e.who, at: e.time, draft, sources: draft ? sourcesOf(p.sources) || [] : [], state: draft ? 'waiting' : 'approved', decided: null, sets: [] };
    releaseOf(s, name).versions.push(v);
    s.versions.set(e.id, v);
    if (draft) for (const c of [title, text]) s.draftContent.set(c, [...(s.draftContent.get(c) || []), v]);
    else s.cardContent.add(title).add(text);
  } else if (e.kind === 'approval-decide') {
    const v = s.versions.get(safeId(p.approval, 'record'));
    if (!v || v.state !== 'waiting') return;
    v.state = p.answer === 'yes' ? 'approved' : 'refused';
    v.decided = { key: e.who, at: e.time, why: safeId(p.why, 'content'), record: e.id };
    if (v.state === 'approved') s.cardContent.add(v.title).add(v.text);
  } else if (e.kind === 'releasecard-set') {
    const r = s.releases.get(nameOf(p.name));
    const cur = r ? currentOf(r) : null;
    if (!cur) return;
    const set = { id: e.id, by: e.who, at: e.time, status: STATUSES.includes(p.status) ? p.status : null, public: typeof p.public === 'boolean' ? p.public : null, why: safeId(p.why, 'content') };
    if (set.status) cur.status = set.status;
    if (set.public !== null) cur.public = set.public;
    cur.sets.push(set);
  }
}

// The card of a name: its newest approved version (approved last counts as newest).
function currentOf(r) {
  let best = null;
  for (const v of r.versions) {
    if (v.state !== 'approved') continue;
    const when = v.decided ? v.decided.at : v.at;
    if (!best || when >= best.when) best = { v, when };
  }
  return best ? best.v : null;
}

const stateOf = ledgerMemory(CARDS_LOG, fresh, apply);

// ── Reading ──────────────────────────────────────────────────────────────────

function featureOut(store, f) {
  const register = registerOf(store);
  const v = f.versions[f.versions.length - 1];
  return { name: f.name, id: v.id, title: v.title, text: v.text, by: register.personOf(v.by), key: v.by, at: v.at, first: f.versions[0].at, versions: f.versions.length };
}

export function featureCards(store) {
  return [...stateOf(store).features.values()].map((f) => featureOut(store, f)).sort((a, b) => (a.name < b.name ? -1 : 1));
}

export function featureCard(store, name) {
  const f = typeof name === 'string' ? stateOf(store).features.get(name) : null;
  return f ? featureOut(store, f) : null;
}

// Every version of one feature card, oldest first.
export function featureVersions(store, name) {
  const register = registerOf(store);
  const f = typeof name === 'string' ? stateOf(store).features.get(name) : null;
  return f ? f.versions.map((v) => ({ ...v, by: register.personOf(v.by), key: v.by })) : [];
}

// One version of a release card as it is handed out.
//   state   'approved' (a card), 'waiting' (a draft), 'refused'
//   label   the class of its sources while it waits or was refused; null once a person with
//           code rights wrote or approved it (it is then a card of the product store)
function versionOut(store, v) {
  const register = registerOf(store);
  const key = register.get(v.by);
  const reviewed = v.state === 'approved';
  return {
    id: v.id,
    name: v.name,
    title: v.title,
    text: v.text,
    status: v.status,
    public: v.public,
    by: register.personOf(v.by),
    key: v.by,
    actor: Boolean(key && key.kind === 'actor'),
    at: v.at,
    draft: v.draft,
    state: v.state,
    sources: v.sources.map((x) => ({ ...x })),
    label: reviewed ? null : labelOf(v.sources),
    madeFrom: labelOf(v.sources),
    approved: reviewed ? (v.decided ? { by: register.personOf(v.decided.key), key: v.decided.key, at: v.decided.at, record: v.decided.record } : { by: register.personOf(v.by), key: v.by, at: v.at, record: v.id }) : null,
    refused: v.state === 'refused' && v.decided ? { by: register.personOf(v.decided.key), key: v.decided.key, at: v.decided.at, why: v.decided.why, record: v.decided.record } : null,
    sets: v.sets.map((x) => ({ id: x.id, by: register.personOf(x.by), at: x.at, status: x.status, public: x.public, why: x.why })),
  };
}

// The release cards: the card of each name (its newest approved version), by name.
export function releaseCards(store) {
  const out = [];
  for (const r of stateOf(store).releases.values()) {
    const cur = currentOf(r);
    if (cur) out.push(versionOut(store, cur));
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

export function releaseCard(store, name) {
  const r = typeof name === 'string' ? stateOf(store).releases.get(name) : null;
  const cur = r ? currentOf(r) : null;
  return cur ? versionOut(store, cur) : null;
}

// The drafts that wait (state 'waiting'), oldest first; with all: also the refused ones.
export function releaseDrafts(store, all = false) {
  const out = [];
  for (const v of stateOf(store).versions.values()) if (v.draft && (v.state === 'waiting' || (all && v.state === 'refused'))) out.push(versionOut(store, v));
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

// One version by the id of its record, or null.
export function releaseVersion(store, id) {
  const v = isId(id, 'record') ? stateOf(store).versions.get(id) : null;
  return v ? versionOut(store, v) : null;
}

// Every version of one release card, oldest first.
export function releaseVersions(store, name) {
  const r = typeof name === 'string' ? stateOf(store).releases.get(name) : null;
  return r ? r.versions.map((v) => versionOut(store, v)) : [];
}

// The drafts (waiting or refused) whose title or words this content is; none when the same
// content is also the title or the words of a card.
export function draftsOfContent(store, contentId) {
  const s = stateOf(store);
  const list = s.draftContent.get(contentId);
  if (!list || s.cardContent.has(contentId)) return [];
  return list.filter((v) => v.state !== 'approved').map((v) => versionOut(store, v));
}

export const hasCards = (store) => {
  const s = stateOf(store);
  return s.features.size > 0 || s.releases.size > 0;
};

// ── The approval of a draft (one kind of approval record) ────────────────────

function approvalOfDraft(store, v) {
  const out = versionOut(store, v);
  const state = { waiting: 'open', approved: 'yes', refused: 'no' }[v.state];
  const decided = v.decided ? { by: registerOf(store).personOf(v.decided.key), key: v.decided.key, at: v.decided.at, answer: state, why: v.decided.why } : null;
  return {
    id: v.id,
    kind: 'release-card',
    log: CARDS_LOG,
    subject: { id: v.id, version: v.text },
    title: out.actor ? 'review the draft of a release card by an AI actor' : 'review the draft of a release card',
    about: null,
    asked: v.at,
    by: out.by,
    deciders: v.state === 'waiting' ? codePeople(store) : [],
    right: null,
    state,
    decided,
    due: null,
    // The builder behind an AI actor reviews what their own actor drafted: that is the
    // person's check. A person never approves a draft they wrote themselves.
    selfDecide: out.actor,
    name: v.name,
  };
}

registerSubject('release-card', {
  log: CARDS_LOG,
  open: (store) => [...stateOf(store).versions.values()].filter((v) => v.draft && v.state === 'waiting').map((v) => approvalOfDraft(store, v)),
  get: (store, id) => {
    const v = typeof id === 'string' ? stateOf(store).versions.get(id) : null;
    return v && v.draft ? approvalOfDraft(store, v) : null;
  },
  // The check of one decision (door/approvals.mjs has checked that the key is among the
  // deciders; the code rights are asked again here, at the moment of the signature).
  decide(ctx, a, answer) {
    const right = codeRightOf(ctx.store, ctx.who.id);
    if (!right.ok) fail('NOT_ALLOWED', `a release card is approved or refused by a person with code rights; ${right.why}`);
    const v = stateOf(ctx.store).versions.get(a.id);
    if (answer === 'yes' && v && (grayOf(ctx.store, v.text) || grayOf(ctx.store, v.title))) fail('HIDDEN_CONTENT', 'the words of this draft were hidden in this store; it cannot become a card');
    return { about: { card: a.id, name: v ? v.name : null, answer, code: right.store } };
  },
});
