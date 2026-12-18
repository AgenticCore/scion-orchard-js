// All data about one person: the state of the log "persons", the one
// function that shows a person, what a report counts, and what a forgetting hides. This
// file only reads and judges. The door writes the records (door/persons.mjs).
//
// The records of the log "persons" (each the signed request itself, truth/ledger.mjs):
//   person-report        { person, why }    HR or the owner is about to run a report about
//                        someone else: the recorded HR process
//   person-report-ask    { person }         a builder who is switched off asks for the report
//                        about themselves, signed with their own key: they can read nothing
//                        any more, so HR or the owner runs it (person-report) and hands it
//                        to them ("about themselves at any time")
//   person-forget        { person, why }    asks for a switched-off builder to be forgotten;
//                        it is the ask of an approval of the kind "person-forget"
//   approval-decide      (door/approvals.mjs) { log: 'persons', approval, answer, why }
//   person-forget-early  { request, why }   the owner's order: carry it out before the grace
//                        period of the leaver's workspace has ended
//   person-forgotten     { request, home, person, contents }   an admin carried it out in
//                        this store. request: the id of the approved request; home: the id of
//                        the store that holds it; person: the person word in THIS store;
//                        contents: the ids of the contents that were hidden for it
// (person: a person word; why: the 33-byte id of the typed reason; request, home: 33-byte
// record ids; contents: a list of 33-byte content ids.)
//
// Nothing of a person is kept here: no name, no count, no list. A report is worked out when
// it is asked for and is not stored. A forgetting changes no signed record and no log row:
// it hides contents with the built hide (door/gray.mjs) and adds ONE record that says so.
//
// THE ONE FUNCTION THAT SHOWS A PERSON:
//   showPerson(store, person) -> the text a command prints for a person word: the person
//                                word itself; for a forgotten person "<key id> (name removed)"
//   personShown(store, person) -> { person, forgotten, key, text }   the same, in parts
// Every command that prints who did something hands the person word through it (key list,
// builder list, builder show, blame, history, history summary, change show, file list, the
// Files space, the report). A person is forgotten in a store when that store holds their
// record person-forgotten, or when another open store of the same company holds one for a
// person who has a key with the same key id (a person is matched across stores by key id).
//
// A PERSON ACROSS STORES: personAcross(from, person, to) -> the person word in the store
// `to` of whoever holds, there, a key with the id of one of this person's keys in `from`.

import { decode } from '../base/enc.mjs';
import { idOf } from '../base/hash.mjs';
import { registerSubject } from './approvals.mjs';
import { NAME_REMOVED, cardOf } from './card.mjs';
import { handedIn } from './company.mjs';
import { show } from './gate.mjs';
import { grayOf } from './gray.mjs';
import { allMatches, importRecords } from './imports.mjs';
import { itemsFor } from './items.mjs';
import { DAY_MS, ledgerMemory, safeId } from './ledger.mjs';
import { HR_RIGHT, isPerson, ownerPersonOf, peopleState } from './people.mjs';
import { registerOf } from './registry.mjs';
import { covers, rightsOf, rightsSet } from './rights.mjs';
import { allShares, graceDays } from './shares.mjs';
import { entriesOf } from './workspace.mjs';

export const PERSONS_LOG = 'persons';
export const PERSONS_FORMAT = 1;
export const REPORT_WINDOW_MS = 15 * 60 * 1000; // how long a recorded HR process opens the report it names
export const MAX_FORGET_CONTENTS = 1000;
export const KEPT_AS_WRITTEN = 'kept as written';
// The honest sentence. The report prints it.
export const HONEST = "Orchard shows where a person's data is and can forget a person's name and private material. It does not promise to meet any privacy law. Ask the company's lawyer before promising anything to a person or a customer.";
// What stays and what is kept, as the report says them.
export const STAYS = Object.freeze([
  'Signed records and log rows never change: who signed a change stays, as a key id.',
  `Imported Git history keeps its old authors' names and e-mail addresses as written (${KEPT_AS_WRITTEN}); they cannot be removed without breaking the history.`,
  'A label typed for a key ("key add --name") and a person word are part of signed key records and stay; a real name belongs into the person card only.',
  'A name written by hand inside a note or a file is not found by this report; it goes only when that content is hidden.',
]);


// ── The fold ─────────────────────────────────────────────────────────────────

const fresh = () => ({ reports: [], asks: [], requests: new Map(), done: new Map() });

function apply(s, e) {
  const p = e.payload;
  switch (e.kind) {
    case 'person-report-ask':
      if (isPerson(p.person)) s.asks.push({ id: e.id, person: p.person, key: e.who, at: e.time });
      return;
    case 'person-report':
      if (isPerson(p.person)) s.reports.push({ id: e.id, person: p.person, key: e.who, at: e.time, why: safeId(p.why, 'content') });
      return;
    case 'person-forget':
      if (isPerson(p.person)) s.requests.set(e.id, { id: e.id, person: p.person, key: e.who, asked: e.time, why: safeId(p.why, 'content'), state: 'open', decided: null, early: null, done: null });
      return;
    case 'approval-decide': {
      const r = s.requests.get(safeId(p.approval, 'record'));
      if (!r || r.state !== 'open') return;
      r.state = p.answer === 'yes' ? 'yes' : 'no';
      r.decided = { key: e.who, at: e.time, answer: r.state, why: safeId(p.why, 'content') };
      return;
    }
    case 'person-forget-early': {
      const r = s.requests.get(safeId(p.request, 'record'));
      if (r && !r.early) r.early = { id: e.id, key: e.who, at: e.time, why: safeId(p.why, 'content') };
      return;
    }
    case 'person-forgotten': {
      const request = safeId(p.request, 'record');
      if (!request || !isPerson(p.person) || s.done.has(p.person)) return;
      const contents = Array.isArray(p.contents) ? p.contents.map((c) => safeId(c, 'content')).filter(Boolean) : [];
      const done = { id: e.id, request, home: safeId(p.home, 'record'), person: p.person, key: e.who, at: e.time, contents };
      s.done.set(p.person, done);
      const r = s.requests.get(request);
      if (r && !r.done) r.done = { id: e.id, key: e.who, at: e.time };
      return;
    }
    default:
  }
}

const stateOf = ledgerMemory(PERSONS_LOG, fresh, apply);

// ── A person and their keys ──────────────────────────────────────────────────

// Every key of the register with this person word, also a revoked one: [key row].
export function keysOfPerson(store, person) {
  return registerOf(store)
    .list()
    .filter((k) => k.person === person)
    .sort((a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : 1) : a.kind === 'person' ? -1 : b.kind === 'person' ? 1 : a.kind < b.kind ? -1 : 1));
}

export function personAcross(from, person, to) {
  if (from === to) return person;
  const ids = new Set(keysOfPerson(from, person).map((k) => k.id));
  if (!ids.size) return null;
  const there = registerOf(to).list().filter((k) => ids.has(k.id));
  const own = there.find((k) => k.kind === 'person') || there[0];
  return own ? own.person : null;
}

// ── Forgotten, and the one function that shows a person ──────────────────────

export function forgottenOf(store, person) {
  return stateOf(store).done.get(person) || null;
}

export function isForgotten(store, person) {
  if (typeof person !== 'string' || !person) return false;
  if (stateOf(store).done.has(person)) return true;
  const all = handedIn(store);
  if (all.length < 2) return false;
  let mine = null;
  for (const other of all) {
    if (other === store) continue;
    const done = stateOf(other).done;
    if (!done.size) continue;
    mine ||= new Set(keysOfPerson(store, person).map((k) => k.id));
    if (!mine.size) return false;
    for (const k of registerOf(other).list()) if (mine.has(k.id) && done.has(k.person)) return true;
  }
  return false;
}

// How a forgotten person is shown: the key id (their own first key) and "name removed".
export function removedText(store, person) {
  const first = keysOfPerson(store, person)[0];
  return first ? `${first.id} (${NAME_REMOVED})` : NAME_REMOVED;
}

export function personShown(store, person) {
  if (typeof person !== 'string' || !person) return { person: null, forgotten: false, key: null, text: '?' };
  if (!isForgotten(store, person)) return { person, forgotten: false, key: null, text: person };
  const first = keysOfPerson(store, person)[0];
  return { person, forgotten: true, key: first ? first.id : null, text: removedText(store, person) };
}

export const showPerson = (store, person) => personShown(store, person).text;

// The label of a key as a command shows it: the words "name removed" for a key of a
// forgotten person (the label itself stays in its signed key record).
export const showKeyName = (store, key) => (key && isForgotten(store, key.person) ? NAME_REMOVED : key ? key.name : '?');

// The person a hidden content was hidden for by a forgetting, or null. (For the purge: a hold
// that names this builder keeps the sealed copies.)
export function forgottenOwnerOf(store, content) {
  for (const d of stateOf(store).done.values()) if (d.contents.includes(content)) return d.person;
  return null;
}

// ── Reports about someone else (the recorded HR process) ─────────────────────

// [{ id, person, by, key, at, why }] oldest first.
export function reportsAbout(store, person) {
  const register = registerOf(store);
  return stateOf(store)
    .reports.filter((r) => r.person === person)
    .map((r) => ({ id: r.id, person: r.person, by: register.personOf(r.key), key: r.key, at: r.at, why: r.why }));
}

// The signed requests of switched-off builders for their own report (the
// record person-report-ask), oldest first: [{ id, person, key, at, answered }]. answered:
// the recorded HR step (person-report) about that person that came after it, or null. An
// ask with no answer is open: HR or the owner runs the report and hands it to the person.
export function reportAsks(store, person = null) {
  const s = stateOf(store);
  return s.asks
    .filter((a) => person === null || a.person === person)
    .map((a) => {
      const done = s.reports.find((r) => r.person === a.person && r.at >= a.at);
      return { id: a.id, person: a.person, key: a.key, at: a.at, answered: done ? done.id : null };
    });
}

export function reportRecord(store, id) {
  const r = typeof id === 'string' ? stateOf(store).reports.find((x) => x.id === id) : null;
  return r ? { id: r.id, person: r.person, by: registerOf(store).personOf(r.key), key: r.key, at: r.at, why: r.why } : null;
}

// ── Requests to forget: one kind of approval ─────────────────────────────────

// A second person decides: the owner, or HR when the owner asked.
function approvalOfRequest(store, r) {
  const register = registerOf(store);
  const owner = ownerPersonOf(store);
  const by = register.personOf(r.key);
  const ownerAsked = r.key === register.owner || by === owner;
  let deciders = [];
  if (r.state === 'open') deciders = ownerAsked ? [...register.holders(HR_RIGHT)].filter((p) => p !== by && p !== r.person).sort() : owner ? [owner] : [];
  return {
    id: r.id,
    kind: 'person-forget',
    log: PERSONS_LOG,
    subject: { id: r.id, version: null },
    title: 'forget a builder who left',
    about: r.person,
    asked: r.asked,
    by,
    byKey: r.key,
    deciders,
    right: ownerAsked && r.state === 'open' ? HR_RIGHT : null,
    state: r.state,
    decided: r.decided ? { by: register.personOf(r.decided.key), key: r.decided.key, at: r.decided.at, answer: r.decided.answer, why: r.decided.why } : null,
    due: null,
    why: r.why,
    ownerAsked,
    early: r.early ? { id: r.early.id, by: register.personOf(r.early.key), at: r.early.at } : null,
    done: r.done ? { id: r.done.id, by: register.personOf(r.done.key), at: r.done.at } : null,
  };
}

export function forgetRequests(store) {
  return [...stateOf(store).requests.values()].map((r) => approvalOfRequest(store, r));
}

export function forgetRequest(store, id) {
  const r = typeof id === 'string' ? stateOf(store).requests.get(id) : null;
  return r ? approvalOfRequest(store, r) : null;
}

// The request for this person that is open, or approved and not carried out yet; or null.
export function standingRequest(store, person) {
  for (const r of stateOf(store).requests.values()) if (r.person === person && (r.state === 'open' || (r.state === 'yes' && !r.done))) return approvalOfRequest(store, r);
  return null;
}

registerSubject('person-forget', {
  log: PERSONS_LOG,
  open: (store) => forgetRequests(store).filter((a) => a.state === 'open'),
  get: (store, id) => forgetRequest(store, id),
  // door/approvals.mjs has checked who may decide (whyNotDecide: never the asker, never the
  // key of an AI actor; only the owner, or a holder of the right hr when the owner asked).
  decide(ctx, a, answer) {
    return {
      about: { builder: a.about, asker: a.by, decider: ctx.who.person, answer, request: a.id },
      alerts: answer === 'yes' ? [{ kind: 'person-forget-approved', to: ['owner', 'auditor', 'admins'], builder: a.about, request: a.id }] : [],
    };
  },
});

// When the grace period of the leaver's workspace ends: null while the builder
// is switched on.
export function graceEndOf(store, person) {
  const b = peopleState(store).builders.get(person);
  if (!b || !b.off || !Number.isSafeInteger(b.offAt)) return null;
  return b.offAt + graceDays(store) * DAY_MS;
}

// May the forgetting of this request be carried out in this store now?
// Returns { home, request (the approval view), person (the word in THIS store), graceEnd,
// early } or { no: [code, sentence] }.
export function forgetReady(store, requestId, now) {
  const home = [store, ...handedIn(store).filter((s) => s !== store)].find((s) => stateOf(s).requests.has(requestId));
  if (!home) return { no: ['UNKNOWN', `there is no request to forget ${requestId} in a store that is open here; open the home store of the company as well (--with FOLDER)`] };
  const a = forgetRequest(home, requestId);
  if (a.state === 'open') return { no: ['NOT_ALLOWED', 'this request to forget was not decided yet: a second person decides it first (orchard approval decide)'] };
  if (a.state !== 'yes') return { no: ['NOT_ALLOWED', 'this request to forget was refused; nothing is carried out'] };
  const person = personAcross(home, a.about, store);
  if (!person) return { no: ['UNKNOWN', 'this store knows no key of that builder; there is nothing of them to forget here'] };
  if (stateOf(store).done.has(person)) return { no: ['STALE', 'this builder was forgotten in this store already'] };
  const hb = peopleState(home).builders.get(a.about);
  if (!hb || !hb.off) return { no: ['NOT_ALLOWED', 'only a builder who is switched off can be forgotten'] };
  if (home !== store) {
    const here = peopleState(store).builders.get(person);
    if (here && !here.off) return { no: ['NOT_ALLOWED', 'this builder is still switched on in this store; switch them off here first (orchard builder off)'] };
  }
  const graceEnd = graceEndOf(home, a.about);
  if (!a.early && (graceEnd === null || now < graceEnd)) {
    return { no: ['NOT_ALLOWED', `the grace period of the leaver's workspace ends on ${graceEnd === null ? 'a day that is not known' : new Date(graceEnd).toISOString().slice(0, 10)}; a forgetting is carried out after it, or earlier on the owner's order (orchard person forget-early)`] };
  }
  return { home, request: a, person, graceEnd, early: Boolean(a.early) };
}

// ── One walk over the changes of a store ─────────────────────────────────────

function eachChange(store, each) {
  for (let after = 0; ; ) {
    const rows = store.records.range('changes', after, 500);
    if (!rows.length) return;
    for (const row of rows) {
      after = row.seq;
      const c = store.change(row.key);
      if (c) each(c);
    }
  }
}

// The old Git author of an imported change, as written ("Name <mail>"), or null. (The same
// reading as work/history.mjs gitAuthorOf, which this layer may not import.)
function oldAuthorOf(store, c) {
  if (!c.extra || !c.extra.g) return null;
  const s = show(store, c.extra.g);
  if (s.state !== 'ok' || !s.bytes) return null;
  let v;
  try {
    v = decode(s.bytes);
  } catch {
    return null;
  }
  if (!Array.isArray(v) || !(v[2] instanceof Uint8Array)) return null;
  for (const line of Buffer.from(v[2]).toString('utf8').split('\n')) {
    if (line === '') break;
    const m = /^author (.*) \d+ [+-]\d{4}$/.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

const lower = (t) => String(t || '').trim().toLowerCase();

// Does an old Git name, as written, carry the name or the e-mail address of this card?
function carries(author, card) {
  const m = /^(.*?)\s*<([^>]*)>\s*$/.exec(author);
  const name = lower(m ? m[1] : author);
  const mail = lower(m ? m[2] : '');
  return Boolean((card.name && name && name === lower(card.name)) || (card.email && mail && mail === lower(card.email)));
}

// ── Personal notes ───────────────────────────────────────────────────────────

// The personal notes of a builder in a store of the class "notes": the files that only a
// right named for this one person covers (no right of a team, of all or of another person
// reaches them) and whose every version was signed by a key of this person. A note a team
// can read is the team's knowledge and is not personal. A content that also stands at
// another path is left out: hiding it would hide that file too.
// Returns { files: number, contents: [content ids] }.
export function personalNotes(store, person) {
  const none = { files: 0, contents: [] };
  if (store.genesis.cls !== 'notes' || !rightsSet(store)) return none;
  const rights = rightsOf(store);
  const mine = rights.filter((r) => r.whom === 'person' && r.name === person);
  if (!mine.length) return none;
  const others = rights.filter((r) => !(r.whom === 'person' && r.name === person));
  const personal = (path) => mine.some((r) => covers(r.folder, path)) && !others.some((r) => covers(r.folder, path));
  const keys = new Set(keysOfPerson(store, person).map((k) => k.id));
  const files = new Map(); // path -> { ok, contents }
  const elsewhere = new Set();
  eachChange(store, (c) => {
    for (const e of c.entries) {
      if (!personal(e.path)) {
        if (e.hash) elsewhere.add(e.hash);
        continue;
      }
      let f = files.get(e.path);
      if (!f) files.set(e.path, (f = { ok: true, contents: new Set() }));
      if (!keys.has(c.author)) f.ok = false;
      if (e.hash) f.contents.add(e.hash);
    }
  });
  const contents = new Set();
  let count = 0;
  for (const f of files.values()) {
    if (!f.ok) {
      for (const id of f.contents) elsewhere.add(id);
      continue;
    }
    count += 1;
    for (const id of f.contents) contents.add(id);
  }
  return { files: count, contents: [...contents].filter((id) => !elsewhere.has(id)).sort() };
}

// ── What a forgetting hides in one store ───────────────────────

// { card, drafts, memory, notes, all, todo }: content ids. all: every one of them, without
// doubles; todo: those whose plain bytes are still in the store (not hidden yet).
export function forgetContents(store, person, now) {
  const b = peopleState(store).builders.get(person);
  const card = b && b.card ? b.card : null;
  const drafts = new Set();
  const memory = new Set();
  for (const en of entriesOf(store, person, now)) for (const v of en.versions) (en.kind === 'memory' ? memory : drafts).add(v.content);
  const notes = personalNotes(store, person).contents;
  const all = [...new Set([...(card ? [card] : []), ...drafts, ...memory, ...notes])];
  const todo = all.filter((id) => !grayOf(store, id) && store.content.state(id) === 'present');
  return { card, drafts: [...drafts].sort(), memory: [...memory].sort(), notes, all, todo };
}

// ── The report of one store: places and counts, never content ──

// Returns plain data: no name, no title, no path, no text of anything.
export function reportOf(store, person, now) {
  const register = registerOf(store);
  const keys = keysOfPerson(store, person);
  const keyIds = new Set(keys.map((k) => k.id));
  const b = peopleState(store).builders.get(person) || null;
  const state = peopleState(store);
  const card = b && b.card ? cardOf(store, b.card) : null;
  // Old Git names that match: by a match record of the importer or an admin (confirmed or
  // still open), or because the old name carries the name or the address of the person card.
  const matched = new Set(allMatches(store).filter((m) => m.person === person && (m.state === 'confirmed' || m.state === 'open')).map((m) => m.author));
  const imports = importRecords(store);
  const lookOld = imports.length > 0 && (matched.size > 0 || Boolean(card && card.state === 'shown'));
  const oldNames = new Set();
  const seenOld = new Map(); // the old name as written -> does it match
  let signed = 0;
  let importedChanges = 0;
  const wrote = new Set();
  eachChange(store, (c) => {
    if (keyIds.has(c.author)) {
      signed += 1;
      if (store.genesis.cls === 'notes') for (const e of c.entries) wrote.add(e.path);
    }
    if (!lookOld) return;
    const author = oldAuthorOf(store, c);
    if (!author) return;
    let hit = seenOld.get(author);
    if (hit === undefined) {
      const id = idOf('content', Buffer.from(author, 'utf8'));
      hit = matched.has(id) || Boolean(card && card.state === 'shown' && carries(author, card));
      seenOld.set(author, hit);
      if (hit) oldNames.add(id);
    }
    if (hit) importedChanges += 1;
  });
  const entries = entriesOf(store, person, now);
  const items = itemsFor(store, person, now);
  const shares = allShares(store, now);
  const done = forgottenOf(store, person);
  const request = standingRequest(store, person);
  return {
    store: store.id,
    cls: store.genesis.cls,
    person,
    forgotten: isForgotten(store, person),
    keys: keys.map((k) => ({ key: k.id, kind: k.kind, state: k.revoked ? 'revoked' : 'live' })),
    builder: b ? { record: true, off: Boolean(b.off), since: b.since, fn: Boolean(b.fn), teams: b.teams.size, manager: Boolean(b.manager) } : { record: false, off: false, since: 0, fn: false, teams: 0, manager: false },
    card: !b || !b.card ? { state: 'none', content: null } : { state: card.state === 'shown' ? 'kept' : card.state, content: b.card },
    hr: { events: state.events.filter((e) => e.person === person).length, facts: state.facts.filter((f) => f.person === person).length },
    changes: { signed },
    items: { given: items.filter((i) => i.giver === person).length, received: items.filter((i) => i.receiver === person).length },
    shares: { given: shares.filter((v) => v.giver === person || v.holder === person).length, received: shares.filter((v) => v.to === person).length },
    workspace: { drafts: entries.filter((e) => e.kind === 'draft').length, memory: entries.filter((e) => e.kind === 'memory').length },
    notes: { wrote: wrote.size, personal: personalNotes(store, person).files },
    access: { rows: store.records.find('access', person).length },
    imported: { imports: imports.length, names: oldNames.size + [...matched].filter((id) => !oldNames.has(id)).length, changes: importedChanges, says: KEPT_AS_WRITTEN },
    reports: stateOf(store).reports.filter((r) => r.person === person).length,
    forget: done ? { state: 'carried-out', at: done.at, by: register.personOf(done.key), hidden: done.contents.length } : request ? { state: request.state === 'open' ? 'asked' : 'approved', at: request.asked, by: request.by, hidden: 0 } : null,
  };
}
