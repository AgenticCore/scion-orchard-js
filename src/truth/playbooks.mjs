// PLAYBOOKS. This file reads and judges; the door
// writes the records (door/playbooks.mjs). The team places are in truth/places.mjs.
//
// A PLAYBOOK IS NOT A BOOK. It is one builder's way of doing their work, phase by phase: a
// folder in the Playbook store that holds the phases, the team that works with that builder,
// and the exact versions of its Plugins. Nothing in it is a text to be read through.
//
// ── THE PLAYBOOK STORE ───────────────────────────────────────────────────────
// A store of class `internal` that the list of stores names with the kind `playbooks`
// (truth/company.mjs). isPlaybookStore says yes when the list of the home store says so, or
// when the store names itself so in its own list (`store add` with its own folder), which is
// what makes it known also when it is opened alone. A clone or a link, which hold no ledger
// log, read the kind their server told them (truth/stores.mjs, serverKind). Everything about a Playbook is judged IN
// THE PLAYBOOK STORE ITSELF: its key register, its builders and tree, its AI actors, its
// access rules. Nothing of it is copied into another store.
//
// ── THE LAYOUT OF A PLAYBOOK FOLDER ──────────────────────────────────────────
//
//   <name>/                    the folder is named as the Playbook; it stands in no other
//                              Playbook folder and holds none
//     PLAYBOOK.md              the keys at the top (between two "---" lines):
//                                name         the same word as the folder
//                                title        a few words
//                                description  what it is for (optional)
//                                goal         what is true when the work is done (optional)
//                                builder      the team place of the builder whose Playbook it is
//                                plugins      a list of "name@1.0.0": each Plugin with its ONE
//                                             exact version
//                                phases       the list of the phases, in the order of the work
//                                from         "name@3": the Playbook and the version this one
//                                             was started from (optional)
//     team.md                  the team places: one "## place" section each, with the lines
//                                - kind: builder | actor
//                                - persona: a word (researcher, video-editor, …)
//                                - of: [[place]]     an actor place: the builder place whose
//                                                    builder the actor works for
//                                - does: a sentence (optional)
//     phases/<phase>.md        one file per phase, named as the phase. Keys at the top:
//                                phase        the same word as the file (optional)
//                                accountable  ONE builder place
//                                after        the phases this one waits for (default: the
//                                             phase before it in the list)
//                                read-only    true: in this phase no tool marked "changes"
//                                output       what the phase hands on (a sentence)
//                                done-when    when the phase is done (a sentence)
//                              and one "## piece" section per piece of work, with the lines
//                                - actor: [[place]]      the AI actor place that does the heavy
//                                                        part (optional: a builder's own piece)
//                                - builder: [[place]]    the allotted builder (always)
//                                - after: [[piece]], [[phase/piece]]   what it depends on
//                                - done when: a sentence
//                                - does: a sentence (optional)
//     anything else            further files of the builder (templates, examples): kept, not
//                              judged
//
// A name in a section is written as [[name]] so that the graph finds it (the reader of
// Markdown reports [[…]] and nothing else of a line; graph/playbook-nodes.mjs). This file
// reads both "[[name]]" and "name".
//
// ── THE BLOCKING RULES (checkPlaybookChange, at the door) ────────
// A change in the Playbook store that touches a Playbook folder is refused unless the folder
// is right AFTER the change. Each refusal names its rule and the next step:
//   PLAYBOOK_NESTED          a Playbook put inside another
//   PLAYBOOK_PLUGIN_VERSION  a Plugin with no exact version
//   PLAYBOOK_PHASE_CYCLE     the phases wait for each other in a circle
//   PLAYBOOK_ACCOUNTABLE     a phase with no accountable builder, or with two
//   PLAYBOOK_PIECE_BUILDER   a piece of AI work with no allotted builder
//   PLAYBOOK_PIECE           a piece that names a place or a piece that is not there, pieces
//                            that depend on each other in a circle, an actor place of another
//                            builder than the allotted one
//   PLAYBOOK_PLACE           a team place that is not a builder place or an actor place, an
//                            actor place with no builder place behind it
//   PLAYBOOK_FORMAT          the files cannot be read as a Playbook (no keys, another name
//                            than the folder, a phase with no file, …)
// The refusal is an error of the code REFUSAL (PLAYBOOK_RULE, base/errors.mjs) with detail
// { rule, playbook, next }.
//
// ── THE RECORDS of the log "playbooks" (each the signed request itself) ──────
//   playbook-publish          { name, change, folder, from, why }
//        a version: the files of the folder at exactly that change. The first publish makes
//        the Playbook, and its signer is its owner. A version never changes: the record
//        names a change, and a change never changes.
//   playbook-reviewer-add     { name, person, key, why }     by the owner
//   playbook-reviewer-remove  { name, person, why }          by the owner or any admin
//   playbook-owner-set        { name, to, route, up, why }   a hand-over that waits: an
//        approval record of the kind "playbook-owner". route 'owner': the owner hands over,
//        the named person decides. route 'manager': the manager of the owner names a new
//        owner; `up` is the person one step above that manager, and both `up` and the named
//        person must say yes.
//   approval-decide           { log: 'playbooks', approval, answer, why }   door/approvals.mjs
//   playbook-retire           { name, back, why }            retired, or brought back
//   place-fill, place-clear   truth/places.mjs
//
// ── WHO THE OWNER IS ──────────────────────────────────
// The records say who the owner was made (the first publisher, then every hand-over that got
// its yes). Who the owner IS is worked out when it is asked, like the holder of an item
// (truth/items.mjs, holderOf), and never written by a timer:
//   - the recorded owner, while they are a builder who is switched on and may read the
//     folder of the Playbook;
//   - else their manager (the top of the tree for a builder with no manager), when that
//     person is a builder who is switched on and may read the folder: via 'manager';
//   - else nobody: the Playbook has no owner. It is still read, run and derived from, its
//     reviewers still publish, an admin still removes a reviewer; nobody adds one.
// "May read" is asked of the one read check (door/reading.mjs, couldRead), which the door
// hands in (setPlaybookReader): this layer cannot import the door.
//
// WHAT THE RUNS READ:
//   playbookOf(store, name, now)          one Playbook: owner, reviewers, retired, versions
//   versionOf(store, name, n?)            one published version { n, change, folder, by, at,
//                                         record }; without n the newest
//   definitionOf(store, name, n?)         what that version says: { def, problems }
//   definitionAt(store, change, folder)   the same for any change
//   def.phases (in order), piecesOf(def), phaseOf(def, name), pieceOf(def, id),
//   placeOf(def, name), def.plugins, pluginEntries(store, def)

import { fail } from '../base/errors.mjs';
import { registerSubject } from './approvals.mjs';
import { memberOf } from './company.mjs';
import { grayOf } from './gray.mjs';
import { ledgerMemory, safeId } from './ledger.mjs';
import { builderOf, managerOf, ownerPersonOf, peopleState } from './people.mjs';
import { ENTRY_NAME, ENTRY_VERSION, entryNamed, readTop } from './register.mjs';
import { registerOf } from './registry.mjs';
import { listOf, serverKind } from './stores.mjs';

export const PLAYBOOKS_FORMAT = 1;
export const PLAYBOOKS_LOG = 'playbooks';
export const PLAYBOOK_FILE = 'PLAYBOOK.md';
export const TEAM_FILE = 'team.md';
export const PHASES_DIR = 'phases';
export const PLAYBOOK_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const PART_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const PLACE_KINDS = Object.freeze(['builder', 'actor']);
export const MAX_PHASES = 50;
export const MAX_PLACES = 50;
export const MAX_PIECES = 400;
export const MAX_PLUGINS = 50;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_FOLDER = 400;
export const OWNER_KIND = 'playbook-owner';
export const ROUTES = Object.freeze(['owner', 'manager']);
// The code of a refusal of a blocking rule (see the header).
export const REFUSAL = 'PLAYBOOK_RULE';

export const isPlaybookName = (v) => typeof v === 'string' && PLAYBOOK_NAME.test(v);

// ── The Playbook store ───────────────────────────────────────────────────────

export function isPlaybookStore(store) {
  // A clone and a link hold no ledger log: they read what their server told them (
  // truth/stores.mjs, serverKind). A link holds no record at all, so nothing else is asked.
  if (store.replica) {
    const told = serverKind(store);
    if (told !== undefined) return told === 'playbooks';
    if (store.link) return false;
  }
  const row = memberOf(store);
  if (row && row.kind === 'playbooks') return true;
  const own = listOf(store)[0];
  return Boolean(own && own.home && !own.implicit && own.kind === 'playbooks');
}

// ── Reading the files of a Playbook folder ───────────────────────────────────

const unwrap = (text) =>
  String(text)
    .replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1')
    .trim();

// A value as a list of names: a list of the keys, or names with commas between them.
function namesIn(v) {
  if (v === undefined || v === null) return [];
  const items = Array.isArray(v) ? v : String(v).split(',');
  return items.map((x) => unwrap(x)).filter(Boolean);
}

const textIn = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 2000) : null);

// The "## name" sections under the block of keys, each with its "- key: value" lines.
// Returns [{ name, line, keys: Map }]. A fenced block of code is skipped.
export function sectionsOf(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r?\n/);
  let i = 0;
  if (lines.length && lines[0].trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].trim() !== '---') i += 1;
    i += 1;
  }
  const out = [];
  let cur = null;
  let fence = null;
  for (; i < lines.length; i += 1) {
    const raw = lines[i];
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const h = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(raw);
    if (h) {
      if (h[1].length === 2) {
        cur = { name: unwrap(h[2]), line: i + 1, keys: new Map() };
        out.push(cur);
      } else if (h[1].length === 1) cur = null;
      continue;
    }
    if (!cur) continue;
    const item = /^\s*[-*+]\s+([A-Za-z][A-Za-z -]{0,29}):\s*(.*)$/.exec(raw);
    if (!item) continue;
    const key = item[1].trim().toLowerCase().replace(/\s+/g, '-');
    if (!cur.keys.has(key)) cur.keys.set(key, item[2].trim());
  }
  return out;
}

// The first circle in a set of "waits for" lines, as the list of names, or null.
function circleIn(names, afterOf) {
  const state = new Map(); // name -> 1 on the way, 2 done
  const way = [];
  const walk = (name) => {
    if (state.get(name) === 2) return null;
    if (state.get(name) === 1) return [...way.slice(way.indexOf(name)), name];
    state.set(name, 1);
    way.push(name);
    for (const next of afterOf(name)) {
      if (!names.includes(next)) continue;
      const hit = walk(next);
      if (hit) return hit;
    }
    way.pop();
    state.set(name, 2);
    return null;
  };
  for (const name of names) {
    const hit = walk(name);
    if (hit) return hit;
  }
  return null;
}

// What a Playbook folder says. folder: its path in the store. files: Map of the path inside
// the folder ("PLAYBOOK.md", "team.md", "phases/research.md") -> its text, or null for a file
// that is there and cannot be read (hidden, not text, too large).
// Returns { def, problems: [{ rule, message, next }] }; def is null when PLAYBOOK.md gives
// no name. The first problem is the one the door refuses with.
export function parsePlaybook(folder, files) {
  const problems = [];
  const bad = (rule, message, next) => {
    problems.push({ rule, message, next });
  };
  const base = folder.slice(folder.lastIndexOf('/') + 1);
  const topText = files.get(PLAYBOOK_FILE);
  if (typeof topText !== 'string') {
    bad('PLAYBOOK_FORMAT', `${folder}/${PLAYBOOK_FILE} ${files.has(PLAYBOOK_FILE) ? 'cannot be read as text' : 'is not there'}`, `write ${PLAYBOOK_FILE} with its keys at the top`);
    return { def: null, problems };
  }
  const keys = readTop(topText);
  if (!keys) {
    bad('PLAYBOOK_FORMAT', `${folder}/${PLAYBOOK_FILE} does not start with a block of keys between two "---" lines`, 'start the file with "---", then name, title, builder, plugins and phases, one "key: value" on each line, then "---"');
    return { def: null, problems };
  }
  const name = keys.get('name');
  if (!isPlaybookName(name)) {
    bad('PLAYBOOK_FORMAT', `${folder}/${PLAYBOOK_FILE} names the Playbook with the key "name": small letters, digits and dashes, at most 40`, 'give the key "name" the same word as the folder');
    return { def: null, problems };
  }
  if (name !== base) bad('PLAYBOOK_FORMAT', `the Playbook "${name}" stands in the folder "${base || '(the top of the store)'}"; a Playbook folder is named as its Playbook`, `rename the folder to "${name}", or the key "name" to "${base}"`);

  // The Plugins, each with its one exact version.
  const plugins = [];
  const pluginLines = namesIn(keys.get('plugins'));
  if (pluginLines.length > MAX_PLUGINS) bad('PLAYBOOK_FORMAT', `the Playbook "${name}" names ${pluginLines.length} Plugins; the limit is ${MAX_PLUGINS}`, 'name fewer Plugins');
  for (const line of pluginLines.slice(0, MAX_PLUGINS)) {
    const at = line.lastIndexOf('@');
    const plugin = (at < 0 ? line : line.slice(0, at)).trim();
    const version = at < 0 ? '' : line.slice(at + 1).trim();
    if (!ENTRY_NAME.test(plugin)) {
      bad('PLAYBOOK_FORMAT', `"${line.slice(0, 60)}" under "plugins" is not the name of a Plugin`, 'write each Plugin as name@1.0.0');
      continue;
    }
    if (!ENTRY_VERSION.test(version)) {
      bad('PLAYBOOK_PLUGIN_VERSION', `the Playbook "${name}" names the Plugin "${plugin}" with no exact version${version ? ` ("${version.slice(0, 40)}" is not one)` : ''}`, `write it as ${plugin}@1.0.0, with the one version the Playbook uses (orchard register list shows the versions)`);
      continue;
    }
    if (plugins.some((p) => p.name === plugin)) {
      bad('PLAYBOOK_PLUGIN_VERSION', `the Playbook "${name}" names the Plugin "${plugin}" twice; a Playbook uses one exact version of a Plugin`, 'keep one line for it');
      continue;
    }
    plugins.push({ name: plugin, version });
  }

  // The team places.
  const places = [];
  const teamText = files.get(TEAM_FILE);
  if (typeof teamText !== 'string') bad('PLAYBOOK_FORMAT', `${folder}/${TEAM_FILE} ${files.has(TEAM_FILE) ? 'cannot be read as text' : 'is not there'}`, `write ${TEAM_FILE} with one "## place" section for each team place`);
  else {
    for (const s of sectionsOf(teamText).slice(0, MAX_PLACES + 1)) {
      if (places.length >= MAX_PLACES) {
        bad('PLAYBOOK_FORMAT', `the Playbook "${name}" has more than ${MAX_PLACES} team places`, 'name fewer places');
        break;
      }
      if (!PART_NAME.test(s.name)) {
        bad('PLAYBOOK_PLACE', `"${s.name.slice(0, 60)}" (${TEAM_FILE}, line ${s.line}) is not the name of a team place: small letters, digits and dashes`, 'name the place with a short word, such as "## researcher"');
        continue;
      }
      if (places.some((p) => p.name === s.name)) {
        bad('PLAYBOOK_PLACE', `the team place "${s.name}" stands twice in ${TEAM_FILE}`, 'keep one section for it');
        continue;
      }
      const kind = unwrap(s.keys.get('kind') || '');
      if (!PLACE_KINDS.includes(kind)) {
        bad('PLAYBOOK_PLACE', `the team place "${s.name}" does not say whether a builder or an AI actor fills it`, 'add the line "- kind: builder" or "- kind: actor"');
        continue;
      }
      const persona = unwrap(s.keys.get('persona') || '');
      if (!PART_NAME.test(persona)) bad('PLAYBOOK_PLACE', `the team place "${s.name}" names no persona`, 'add the line "- persona: WORD", the kind of team member (researcher, video-editor, …)');
      const of = kind === 'actor' ? unwrap(s.keys.get('of') || '') || null : null;
      places.push({ name: s.name, kind, persona: PART_NAME.test(persona) ? persona : null, of, does: textIn(s.keys.get('does')), line: s.line });
    }
    for (const p of places) {
      if (p.kind !== 'actor') continue;
      const behind = places.find((x) => x.name === p.of);
      if (!p.of) bad('PLAYBOOK_PLACE', `the AI actor place "${p.name}" does not say which builder its actor works for`, 'add the line "- of: [[PLACE]]" with the builder place behind it');
      else if (!behind || behind.kind !== 'builder') bad('PLAYBOOK_PLACE', `the AI actor place "${p.name}" names "${p.of.slice(0, 60)}" as the builder behind it, and that is no builder place of ${TEAM_FILE}`, 'name a builder place under "- of:"');
    }
  }
  const placeNamed = (word) => places.find((p) => p.name === word) || null;

  const builder = unwrap(keys.get('builder') || '');
  const mine = placeNamed(builder);
  if (!builder) bad('PLAYBOOK_FORMAT', `the Playbook "${name}" does not name the place of the builder whose Playbook it is`, 'add the key "builder" with a builder place of team.md');
  else if (typeof teamText === 'string' && (!mine || mine.kind !== 'builder')) bad('PLAYBOOK_PLACE', `the key "builder" of the Playbook "${name}" names "${builder.slice(0, 60)}", and that is no builder place of ${TEAM_FILE}`, 'name a builder place');

  // The phases, in the order of the list.
  const listed = [];
  for (const word of namesIn(keys.get('phases'))) {
    if (!PART_NAME.test(word)) bad('PLAYBOOK_FORMAT', `"${word.slice(0, 60)}" under "phases" is not the name of a phase: small letters, digits and dashes`, 'name each phase with a short word');
    else if (listed.includes(word)) bad('PLAYBOOK_FORMAT', `the phase "${word}" stands twice in the list of phases`, 'keep it once');
    else listed.push(word);
  }
  if (!listed.length) bad('PLAYBOOK_FORMAT', `the Playbook "${name}" lists no phase`, 'add the key "phases" with the phases in the order of the work');
  if (listed.length > MAX_PHASES) bad('PLAYBOOK_FORMAT', `the Playbook "${name}" lists ${listed.length} phases; the limit is ${MAX_PHASES}`, 'list fewer phases');
  for (const rel of files.keys()) {
    if (!rel.startsWith(`${PHASES_DIR}/`) || !rel.endsWith('.md') || rel.indexOf('/', PHASES_DIR.length + 1) >= 0) continue;
    const word = rel.slice(PHASES_DIR.length + 1, -3);
    if (!listed.includes(word)) bad('PLAYBOOK_FORMAT', `the file ${folder}/${rel} is not a phase of the list in ${PLAYBOOK_FILE}`, `add "${word}" to the key "phases", or take the file out of the folder ${PHASES_DIR}`);
  }

  const phases = [];
  let pieceCount = 0;
  listed.slice(0, MAX_PHASES).forEach((word, index) => {
    const rel = `${PHASES_DIR}/${word}.md`;
    const text = files.get(rel);
    const phase = { name: word, path: `${folder}/${rel}`, index, after: index ? [listed[index - 1]] : [], accountable: null, readOnly: false, output: null, doneWhen: null, pieces: [] };
    phases.push(phase);
    if (typeof text !== 'string') {
      bad('PLAYBOOK_FORMAT', `the phase "${word}" has no file ${folder}/${rel}${files.has(rel) ? ' that can be read as text' : ''}`, `write ${rel}: one file per phase`);
      return;
    }
    const k = readTop(text);
    if (!k) {
      bad('PLAYBOOK_FORMAT', `${folder}/${rel} does not start with a block of keys between two "---" lines`, 'start the file with "---", then accountable, output and done-when, then "---"');
      return;
    }
    const said = k.get('phase');
    if (said !== undefined && unwrap(said) !== word) bad('PLAYBOOK_FORMAT', `${folder}/${rel} says it is the phase "${String(said).slice(0, 60)}"; a phase file is named as its phase`, `rename the file, or write "phase: ${word}"`);
    if (k.has('after')) phase.after = [...new Set(namesIn(k.get('after')))];
    for (const other of phase.after) if (!listed.includes(other)) bad('PLAYBOOK_FORMAT', `the phase "${word}" waits for "${other.slice(0, 60)}", and that is no phase of the list`, 'name a phase of the key "phases" under "after"');
    const who = namesIn(k.get('accountable'));
    if (who.length !== 1) bad('PLAYBOOK_ACCOUNTABLE', `the phase "${word}" has ${who.length ? `${who.length} accountable builders (${who.join(', ').slice(0, 120)})` : 'no accountable builder'}; every phase has exactly one`, 'write "accountable: PLACE" with one builder place of team.md');
    else {
      const place = placeNamed(who[0]);
      if (typeof teamText === 'string' && !place) bad('PLAYBOOK_ACCOUNTABLE', `the phase "${word}" names "${who[0].slice(0, 60)}" as accountable, and that is no team place of ${TEAM_FILE}`, 'name a builder place');
      else if (place && place.kind !== 'builder') bad('PLAYBOOK_ACCOUNTABLE', `the phase "${word}" names the AI actor place "${who[0]}" as accountable; an AI actor is never accountable`, 'name the builder place behind it');
      else phase.accountable = who[0];
    }
    phase.readOnly = String(k.get('read-only') ?? '').toLowerCase() === 'true';
    phase.output = textIn(k.get('output'));
    phase.doneWhen = textIn(k.get('done-when'));
    if (!phase.doneWhen) bad('PLAYBOOK_FORMAT', `the phase "${word}" does not say when it is done`, 'add the key "done-when" with one sentence');
    for (const s of sectionsOf(text)) {
      pieceCount += 1;
      if (pieceCount > MAX_PIECES) {
        if (pieceCount === MAX_PIECES + 1) bad('PLAYBOOK_FORMAT', `the Playbook "${name}" has more than ${MAX_PIECES} pieces of work`, 'name fewer pieces');
        continue;
      }
      if (!PART_NAME.test(s.name)) {
        bad('PLAYBOOK_PIECE', `"${s.name.slice(0, 60)}" (${rel}, line ${s.line}) is not the name of a piece of work: small letters, digits and dashes`, 'name the piece with a short word, such as "## find-trends"');
        continue;
      }
      if (phase.pieces.some((p) => p.name === s.name)) {
        bad('PLAYBOOK_PIECE', `the piece "${s.name}" stands twice in the phase "${word}"`, 'keep one section for it');
        continue;
      }
      const actor = unwrap(s.keys.get('actor') || '') || null;
      const allotted = unwrap(s.keys.get('builder') || '') || null;
      const after = [...new Set(namesIn(s.keys.get('after')).map((x) => (x.includes('/') || x.includes('#') ? x.replace('#', '/') : `${word}/${x}`)))];
      const piece = { id: `${word}/${s.name}`, name: s.name, phase: word, actor, builder: allotted, after, doneWhen: textIn(s.keys.get('done-when')), does: textIn(s.keys.get('does')), line: s.line };
      phase.pieces.push(piece);
      if (!allotted) bad(actor ? 'PLAYBOOK_PIECE_BUILDER' : 'PLAYBOOK_PIECE', actor ? `the piece "${piece.id}" is the work of the AI actor place "${actor}" and has no allotted builder; an AI actor never works without a builder who carries the name` : `the piece "${piece.id}" does not say who does it`, 'add the line "- builder: [[PLACE]]" with a builder place of team.md');
      const bp = allotted ? placeNamed(allotted) : null;
      if (allotted && typeof teamText === 'string' && (!bp || bp.kind !== 'builder')) bad('PLAYBOOK_PIECE', `the piece "${piece.id}" names "${allotted.slice(0, 60)}" as its builder, and that is no builder place of ${TEAM_FILE}`, 'name a builder place');
      const ap = actor ? placeNamed(actor) : null;
      if (actor && typeof teamText === 'string' && (!ap || ap.kind !== 'actor')) bad('PLAYBOOK_PIECE', `the piece "${piece.id}" names "${actor.slice(0, 60)}" as its AI actor, and that is no AI actor place of ${TEAM_FILE}`, 'name an AI actor place');
      else if (ap && bp && bp.kind === 'builder' && ap.of && ap.of !== allotted) bad('PLAYBOOK_PIECE', `the piece "${piece.id}" is allotted to the builder place "${allotted}", and its AI actor place "${actor}" works for "${ap.of}"; the actor of a piece is an actor of its allotted builder`, `name the place "${ap.of}" as the builder of the piece, or an actor place of "${allotted}"`);
      if (!piece.doneWhen) bad('PLAYBOOK_PIECE', `the piece "${piece.id}" does not say when it is done`, 'add the line "- done when: …" with one sentence');
    }
  });

  // No circle in the order of the phases, and none between the pieces.
  const circle = circleIn(listed, (word) => (phases.find((p) => p.name === word) || { after: [] }).after);
  if (circle) bad('PLAYBOOK_PHASE_CYCLE', `the phases of the Playbook "${name}" wait for each other in a circle: ${circle.join(' -> ')}`, 'take one of these "after" lines out, so that one phase comes first');
  else {
    for (const phase of phases) {
      for (const other of phase.after) {
        const at = listed.indexOf(other);
        if (at > phase.index) bad('PLAYBOOK_FORMAT', `the phase "${phase.name}" waits for "${other}", which stands after it in the list of phases`, 'list the phases in the order of the work');
      }
    }
  }
  const all = phases.flatMap((p) => p.pieces);
  const byId = new Map(all.map((p) => [p.id, p]));
  for (const piece of all) {
    for (const dep of piece.after) {
      const other = byId.get(dep);
      if (!other) bad('PLAYBOOK_PIECE', `the piece "${piece.id}" depends on "${dep.slice(0, 80)}", and there is no such piece`, 'name a piece of this phase as [[piece]], or of another phase as [[phase/piece]]');
      else if (listed.indexOf(other.phase) > listed.indexOf(piece.phase)) bad('PLAYBOOK_PIECE', `the piece "${piece.id}" depends on "${dep}", a piece of a later phase`, 'a piece depends on pieces of its own phase or of an earlier one');
    }
  }
  const pieceCircle = circleIn([...byId.keys()], (id) => byId.get(id).after);
  if (pieceCircle) bad('PLAYBOOK_PIECE', `pieces of the Playbook "${name}" depend on each other in a circle: ${pieceCircle.join(' -> ')}`, 'take one of these "after" lines out');

  let from = null;
  const fromText = keys.get('from');
  if (fromText !== undefined) {
    const m = /^([a-z0-9][a-z0-9-]{0,39})@([1-9][0-9]{0,8})$/.exec(unwrap(fromText));
    if (!m) bad('PLAYBOOK_FORMAT', `the key "from" of the Playbook "${name}" is not "name@3": the Playbook and the number of the version it was started from`, 'write it as orchard playbook derive wrote it, or take the key out');
    else from = { name: m[1], n: Number(m[2]) };
  }

  const def = {
    name,
    folder,
    title: textIn(keys.get('title')) || name,
    description: textIn(keys.get('description')),
    goal: textIn(keys.get('goal')),
    builder: builder || null,
    plugins,
    phases,
    places,
    from,
  };
  return { def, problems };
}

export const phaseOf = (def, name) => (def ? def.phases.find((p) => p.name === name) || null : null);
export const piecesOf = (def) => (def ? def.phases.flatMap((p) => p.pieces) : []);
export const pieceOf = (def, id) => piecesOf(def).find((p) => p.id === id) || null;
export const placeOf = (def, name) => (def ? def.places.find((p) => p.name === name) || null : null);
// The pieces that depend on this piece, directly.
export const dependentsOf = (def, id) => piecesOf(def).filter((p) => p.after.includes(id));

// The entries of the register of THIS store that the Plugins of a Playbook name:
// [{ name, version, entry: id | null, state | null }]. (A Plugin that is not in the register
// does not load: truth/register.mjs. The door does not refuse a Playbook for it: the run
// asks `usable` before every load.)
export function pluginEntries(store, def) {
  return (def ? def.plugins : []).map((p) => {
    const e = entryNamed(store, 'plugin', p.name, p.version);
    return { name: p.name, version: p.version, entry: e ? e.id : null, state: e ? e.state : null };
  });
}

// ── The files of a folder in the store ───────────────────────────────────────

const wanted = (rel) => rel === PLAYBOOK_FILE || rel === TEAM_FILE || (rel.startsWith(`${PHASES_DIR}/`) && rel.endsWith('.md'));

// root: a folder listing of the store (store.rootOf(change), or the listing after a change).
function filesUnder(store, root, folder) {
  const files = new Map();
  if (!root) return files;
  let seen = 0;
  for (const f of store.trees.list(root, folder)) {
    seen += 1;
    if (seen > 20000) break;
    const rel = f.path.slice(folder.length + 1);
    if (!wanted(rel)) continue;
    let text = null;
    const size = store.content.sizeOf(f.hash);
    if (size !== null && size <= MAX_FILE_BYTES && !grayOf(store, f.hash)) {
      const bytes = store.content.get(f.hash);
      if (bytes && !Buffer.from(bytes).includes(0)) text = Buffer.from(bytes).toString('utf8');
    }
    files.set(rel, text);
  }
  return files;
}

function definitionUnder(store, root, folder) {
  return parsePlaybook(folder, filesUnder(store, root, folder));
}

const goodFolder = (folder) => typeof folder === 'string' && folder.length > 0 && folder.length <= MAX_FOLDER && !folder.startsWith('/') && !folder.endsWith('/') && !folder.split('/').some((part) => !part || part === '.' || part === '..');
export const isPlaybookFolder = goodFolder;

// What the folder says at exactly this change: { def, problems }.
export function definitionAt(store, change, folder) {
  if (!goodFolder(folder)) fail('USAGE', 'the folder of a Playbook is a path in the store, such as video-editor');
  if (!store.change(change)) fail('UNKNOWN', `there is no change ${change} in this store`);
  return definitionUnder(store, store.rootOf(change), folder);
}

// The folders above a path (nearest first) that hold a PLAYBOOK.md in this listing.
function playbooksAbove(store, root, path) {
  const out = [];
  const parts = path.split('/');
  for (let n = parts.length - 1; n >= 0; n -= 1) {
    const dir = parts.slice(0, n).join('/');
    const e = store.trees.get(root, dir ? `${dir}/${PLAYBOOK_FILE}` : PLAYBOOK_FILE);
    if (e && e.mode !== 'dir') out.push(dir);
  }
  return out;
}

const refuse = (folder, p) => fail(REFUSAL, `${p.rule}: ${p.message}. Next step: ${p.next}.`, { rule: p.rule, playbook: folder, next: p.next });

// THE CHECK AT THE DOOR of the Playbook store (door/checks.mjs calls it for every change,
// after the contents of the change were looked at). base: the folder listing the change is
// built on; entries: the entries of the change. It judges every Playbook folder the change
// touches as it is AFTER the change. In a store that is no Playbook store it does nothing.
export function checkPlaybookChange(store, base, entries) {
  if (!isPlaybookStore(store)) return;
  const after = store.trees.apply(base, entries);
  if (!after) return;
  const folders = new Set();
  for (const e of entries) {
    const above = playbooksAbove(store, after, e.path);
    if (!above.length) continue;
    if (above.length > 1) refuse(above[0], { rule: 'PLAYBOOK_NESTED', message: `the Playbook folder "${above[0]}" stands inside the Playbook folder "${above[1] || '(the top of the store)'}"; a Playbook is never put inside another`, next: `move "${above[0]}" out, beside "${above[1] || 'the other'}"; a Playbook that starts from another one names it with the key "from" (orchard playbook derive)` });
    if (above[0] === '') refuse('', { rule: 'PLAYBOOK_FORMAT', message: `${PLAYBOOK_FILE} stands at the top of the store; a Playbook is a folder with the name of the Playbook`, next: `move the files into a folder, such as video-editor/${PLAYBOOK_FILE}` });
    folders.add(above[0]);
  }
  for (const folder of [...folders].sort()) {
    let seen = 0;
    for (const f of store.trees.list(after, folder)) {
      seen += 1;
      if (seen > 20000) break;
      if (f.path !== `${folder}/${PLAYBOOK_FILE}` && f.path.endsWith(`/${PLAYBOOK_FILE}`)) {
        const inner = f.path.slice(0, -PLAYBOOK_FILE.length - 1);
        refuse(inner, { rule: 'PLAYBOOK_NESTED', message: `the Playbook folder "${inner}" stands inside the Playbook folder "${folder}"; a Playbook is never put inside another`, next: `move "${inner}" out, beside "${folder}"; a Playbook that starts from another one names it with the key "from" (orchard playbook derive)` });
      }
    }
    const { problems } = definitionUnder(store, after, folder);
    if (problems.length) refuse(folder, problems[0]);
  }
}

// ── The state of the log ─────────────────────────────────────────────────────


const rawOf = ledgerMemory(PLAYBOOKS_LOG, () => ({ entries: [] }), (raw, e) => {
  if (!e.kind.startsWith('playbook-') && e.kind !== 'approval-decide') return;
  raw.entries.push({ id: e.id, kind: e.kind, payload: e.payload, who: e.who, time: e.time });
});

function fold(entries, register) {
  const playbooks = new Map(); // name -> the Playbook
  const handovers = new Map(); // id of the ask -> the hand-over
  const stopOthers = (name, but, e) => {
    for (const h of handovers.values()) {
      if (h.playbook !== name || h.id === but || h.state !== 'open') continue;
      h.state = 'stopped';
      h.decided = { key: e.who, at: e.time, answer: 'no', why: null };
    }
  };
  for (const e of entries) {
    const p = e.payload;
    const person = register.personOf(e.who);
    if (e.kind === 'approval-decide') {
      const h = handovers.get(safeId(p.approval, 'record'));
      if (!h || h.state !== 'open' || !person) continue;
      const pb = playbooks.get(h.playbook);
      if (p.answer !== 'yes') {
        h.state = 'no';
        h.decided = { key: e.who, at: e.time, answer: 'no', why: safeId(p.why, 'content') };
        if (pb) pb.events.push({ what: 'owner-refused', at: e.time, by: person, to: h.to, record: h.id });
        continue;
      }
      if (!h.needs.includes(person) || h.yes.some((y) => y.person === person)) continue;
      h.yes.push({ person, key: e.who, at: e.time, record: e.id });
      if (h.needs.some((n) => !h.yes.some((y) => y.person === n))) continue;
      h.state = 'yes';
      h.decided = { key: e.who, at: e.time, answer: 'yes', why: safeId(p.why, 'content') };
      if (pb) {
        pb.events.push({ what: 'owner-handed', at: e.time, from: pb.owner, to: h.to, by: h.by, route: h.route, approved: h.yes.map((y) => y.person), why: h.why, record: h.id });
        pb.owner = h.to;
        pb.ownerSince = e.time;
      }
      stopOthers(h.playbook, h.id, e);
      continue;
    }
    if (!isPlaybookName(p.name)) continue;
    let pb = playbooks.get(p.name);
    if (e.kind === 'playbook-publish') {
      const change = safeId(p.change, 'change');
      if (!change || !goodFolder(p.folder) || !person) continue;
      if (!pb) {
        pb = { name: p.name, folder: p.folder, owner: person, ownerSince: e.time, created: e.time, reviewers: new Map(), retired: null, versions: [], from: null, events: [] };
        playbooks.set(p.name, pb);
        if (typeof p.from === 'string') {
          const m = /^([a-z0-9][a-z0-9-]{0,39})@([1-9][0-9]{0,8})$/.exec(p.from);
          if (m) pb.from = { name: m[1], n: Number(m[2]) };
        }
        pb.events.push({ what: 'owner-first', at: e.time, to: person, by: person, record: e.id });
      }
      if (pb.versions.some((v) => v.change === change && v.folder === p.folder)) continue;
      pb.folder = p.folder;
      const v = { n: pb.versions.length + 1, change, folder: p.folder, by: person, key: e.who, at: e.time, record: e.id, why: safeId(p.why, 'content') };
      pb.versions.push(v);
      pb.events.push({ what: 'published', at: e.time, by: person, n: v.n, change, record: e.id });
      continue;
    }
    if (!pb) continue;
    if (e.kind === 'playbook-reviewer-add') {
      const key = safeId(p.key, 'key');
      const who = key ? register.personOf(key) : typeof p.person === 'string' ? p.person : null;
      if (!who || pb.reviewers.has(who)) continue;
      pb.reviewers.set(who, { person: who, by: person, at: e.time, record: e.id });
      pb.events.push({ what: 'reviewer-added', at: e.time, by: person, person: who, record: e.id });
    } else if (e.kind === 'playbook-reviewer-remove') {
      if (typeof p.person !== 'string' || !pb.reviewers.has(p.person)) continue;
      pb.reviewers.delete(p.person);
      pb.events.push({ what: 'reviewer-removed', at: e.time, by: person, person: p.person, why: safeId(p.why, 'content'), record: e.id });
    } else if (e.kind === 'playbook-owner-set') {
      if (typeof p.to !== 'string' || !ROUTES.includes(p.route) || !person) continue;
      const up = p.route === 'manager' && typeof p.up === 'string' ? p.up : null;
      stopOthers(p.name, e.id, e);
      handovers.set(e.id, { id: e.id, playbook: p.name, to: p.to, route: p.route, up, by: person, byKey: e.who, asked: e.time, why: safeId(p.why, 'content'), needs: up && up !== p.to ? [p.to, up] : [p.to], yes: [], state: 'open', decided: null });
      pb.events.push({ what: 'owner-proposed', at: e.time, by: person, to: p.to, route: p.route, record: e.id });
    } else if (e.kind === 'playbook-retire') {
      const back = p.back === true;
      if (back === !pb.retired) continue;
      pb.retired = back ? null : { by: person, at: e.time, why: safeId(p.why, 'content'), record: e.id };
      pb.events.push({ what: back ? 'brought-back' : 'retired', at: e.time, by: person, owner: pb.owner, why: safeId(p.why, 'content'), record: e.id });
    }
  }
  return { playbooks, handovers };
}

const built = new WeakMap();
function stateOf(store) {
  const raw = rawOf(store);
  const register = registerOf(store);
  const m = built.get(raw);
  if (m && m.n === raw.entries.length && m.register === register) return m.state;
  const state = fold(raw.entries, register);
  built.set(raw, { n: raw.entries.length, register, state });
  return state;
}

// ── Who the owner is ─────────────────────────────────────────────────────────

let reader = null;
// The door hands in "could this person read this folder of this store now?" (couldRead).
export function setPlaybookReader(fn) {
  if (typeof fn !== 'function') fail('FAULT', 'the reader of the Playbooks is a function');
  reader = fn;
}

// a person who can own a Playbook: a builder who is switched on, with a live key
// of their own, who may read the folder of the Playbook. Returns null, or why not (a word).
export function whyNotOwner(store, person, folder, now) {
  if (typeof person !== 'string' || !person) return 'no-person';
  const b = builderOf(store, person);
  if (!b) return 'no-builder';
  if (b.off) return 'switched-off';
  if (!registerOf(store).personsWith(() => true).has(person)) return 'no-key';
  if (reader && !reader(store, person, folder, now)) return 'cannot-read';
  return null;
}

// The manager who stands behind an owner: their manager, and for a builder with no manager
// the owner of the store (as for an item: truth/items.mjs).
export function managerBehind(store, person) {
  if (typeof person !== 'string') return null;
  const up = managerOf(store, person) ?? ownerPersonOf(store);
  return up && up !== person ? up : null;
}

function ownerV(store, pb, now) {
  const recorded = pb.owner;
  const why = whyNotOwner(store, recorded, pb.folder, now);
  if (!why) return { person: recorded, via: 'record', recorded, why: null, manager: managerBehind(store, recorded), since: pb.ownerSince };
  const up = managerBehind(store, recorded);
  const raw = peopleState(store).builders.get(recorded);
  const since = raw && Number.isSafeInteger(raw.offAt) ? raw.offAt : null;
  if (up && !whyNotOwner(store, up, pb.folder, now)) return { person: up, via: 'manager', recorded, why, manager: up, since };
  return { person: null, via: null, recorded, why, manager: up, since };
}

function viewOf(store, pb, now) {
  const o = ownerV(store, pb, now);
  const events = pb.events.map((e) => ({ ...e, approved: e.approved ? [...e.approved] : undefined }));
  if (o.via !== 'record') events.push({ what: o.person ? 'owner-taken-over' : 'owner-none', at: o.since, from: o.recorded, to: o.person, why: o.why });
  return {
    name: pb.name,
    folder: pb.folder,
    owner: o.person,
    ownerVia: o.via,
    ownerWhy: o.why,
    ownerSince: o.since,
    recordedOwner: o.recorded,
    manager: o.manager,
    reviewers: [...pb.reviewers.values()].map((r) => ({ ...r })).sort((a, b) => (a.person < b.person ? -1 : 1)),
    retired: pb.retired ? { ...pb.retired } : null,
    versions: pb.versions.map((v) => ({ ...v })),
    newest: pb.versions.length,
    from: pb.from ? { ...pb.from } : null,
    created: pb.created,
    events,
  };
}

export function playbooksOf(store, now) {
  return [...stateOf(store).playbooks.values()].map((pb) => viewOf(store, pb, now)).sort((a, b) => (a.name < b.name ? -1 : 1));
}

export function playbookOf(store, name, now) {
  const pb = typeof name === 'string' ? stateOf(store).playbooks.get(name) : null;
  return pb ? viewOf(store, pb, now) : null;
}

// The Playbook a published version of which stands in this folder, or null.
export function playbookAt(store, folder, now) {
  for (const pb of stateOf(store).playbooks.values()) if (pb.folder === folder || pb.versions.some((v) => v.folder === folder)) return viewOf(store, pb, now);
  return null;
}

// One published version; without n the newest. null when there is none.
export function versionOf(store, name, n = null) {
  const pb = typeof name === 'string' ? stateOf(store).playbooks.get(name) : null;
  if (!pb || !pb.versions.length) return null;
  const v = n === null || n === undefined ? pb.versions[pb.versions.length - 1] : pb.versions[n - 1];
  return v ? { ...v } : null;
}

export function versionByChange(store, name, change) {
  const pb = typeof name === 'string' ? stateOf(store).playbooks.get(name) : null;
  const v = pb ? pb.versions.find((x) => x.change === change) : null;
  return v ? { ...v } : null;
}

// What a published version says: { version, def, problems }, or null.
export function definitionOf(store, name, n = null) {
  const version = versionOf(store, name, n);
  if (!version) return null;
  const { def, problems } = definitionAt(store, version.change, version.folder);
  return { version, def, problems };
}

// Why this person may not publish a version of this Playbook now, or null. pb: a view of playbookOf.
export function whyNotPublish(pb, person) {
  if (pb.retired) return 'this Playbook is retired; its owner brings it back first (orchard playbook retire NAME --back)';
  if (pb.owner === person) return null;
  if (pb.reviewers.some((r) => r.person === person)) return null;
  return `a version of the Playbook "${pb.name}" is published by its owner${pb.owner ? ` (${pb.owner})` : ' (it has none now)'} or one of its reviewers${pb.reviewers.length ? ` (${pb.reviewers.map((r) => r.person).join(', ')})` : ''}`;
}

// The Playbooks that have no owner now, each with the manager it waits for (the
// list of gaps), and the retired ones.
export function ownerGaps(store, now) {
  return playbooksOf(store, now)
    .filter((pb) => !pb.owner)
    .map((pb) => ({ playbook: pb.name, was: pb.recordedOwner, why: pb.ownerWhy, manager: pb.manager, since: pb.ownerSince }));
}

// ── The hand-over as an approval record ───────────────────────

function approvalV(store, h) {
  const register = registerOf(store);
  const open = h.state === 'open';
  return {
    id: h.id,
    kind: OWNER_KIND,
    log: PLAYBOOKS_LOG,
    subject: { id: h.playbook, version: null },
    title: h.route === 'manager' ? 'name a new owner of a Playbook' : 'take over a Playbook',
    about: h.to,
    asked: h.asked,
    by: h.by,
    byKey: h.byKey,
    deciders: open ? h.needs.filter((n) => !h.yes.some((y) => y.person === n)).sort() : [],
    right: null,
    state: h.state,
    decided: h.decided ? { by: register.personOf(h.decided.key), key: h.decided.key, at: h.decided.at, answer: h.decided.answer, why: h.decided.why } : null,
    due: null,
    playbook: h.playbook,
    to: h.to,
    route: h.route,
    up: h.up,
    needs: [...h.needs],
    yes: h.yes.map((y) => y.person),
    why: h.why,
  };
}

export function handoversOf(store) {
  return [...stateOf(store).handovers.values()].map((h) => approvalV(store, h));
}

export function handoverOf(store, id) {
  const h = typeof id === 'string' ? stateOf(store).handovers.get(id) : null;
  return h ? approvalV(store, h) : null;
}

// Does the one who asked still stand where they stood? pb: a view.
export function whyNotAsker(store, pb, route, person) {
  if (route === 'owner') return pb.owner === person ? null : `"${person}" is not the owner of the Playbook "${pb.name}" (any more)`;
  if (pb.owner === person) return 'the owner hands a Playbook over themselves (the route "owner")';
  return managerBehind(store, pb.recordedOwner) === person ? null : `"${person}" is not the manager of the owner of the Playbook "${pb.name}" (any more)`;
}

registerSubject(OWNER_KIND, {
  log: PLAYBOOKS_LOG,
  open: (store) => handoversOf(store).filter((a) => a.state === 'open'),
  get: (store, id) => handoverOf(store, id),
  // The checks when a decision comes in (door/approvals.mjs has checked who may decide).
  // the row of the admin log names the old owner, the new owner, who approved
  // and the reason.
  decide(ctx, a, answer) {
    const pb = playbookOf(ctx.store, a.playbook, ctx.now);
    const about = { playbook: a.playbook, from: pb ? pb.recordedOwner : null, to: a.to, proposer: a.by, approver: ctx.who.person, approved: [...a.yes, ...(answer === 'yes' ? [ctx.who.person] : [])], answer, route: a.route, reason: a.why, handover: a.id };
    if (answer !== 'yes') return { about };
    if (!pb) fail('STALE', `there is no Playbook "${a.playbook}" any more`);
    const stale = whyNotAsker(ctx.store, pb, a.route, a.by);
    if (stale) fail('STALE', `this hand-over no longer counts: ${stale}`);
    const no = whyNotOwner(ctx.store, a.to, pb.folder, ctx.now);
    if (no) fail('STALE', `"${a.to}" can no longer own this Playbook (${no}): its owner is a builder who is switched on and may read the Playbook store`);
    const done = a.deciders.every((d) => d === ctx.who.person);
    return { about: { ...about, done }, alerts: done ? [{ kind: 'playbook-owner', to: ['owner', 'auditor'] }] : [] };
  },
});
