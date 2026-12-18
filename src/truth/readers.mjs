// Who can read what, and why. This file only reads; it
// hands out person words, ids and words of the program, never content.
//
//   readersOf(store, point, now, howRead)
//       -> [{ person, reason, via, share }] every builder who can read the point (an item,
//          a folder or a file) at now, with ONE reason for each. howRead is the one read check
//          of the door (door/reading.mjs), handed in: this file is below the door.
//   workReaders(store, person, now)
//       -> [{ reader, way, ref, what }] who reads the work of one builder, and by which way:
//          their teams, the items in their chain, the shares they gave, the rights for named
//          readers, a recorded HR process. The review of the readers (truth/cycles.mjs) keeps
//          or removes these.
//   noticeOf(store, person, now)
//       -> the plain notice for staff: every way in which their work can be read, and by whom
//
// The reasons (the "via" of the read check):
//   team         a team the reader is in holds it
//   item         an item given to the reader or returned by them (the giver, the receiver;
//                a builder in the chain reads the title and the state only: "item (title)")
//   share        a share by name
//   right        a right to read a folder or the store
//   hr           a recorded HR process (the right hr, the owner, the manager line on HR facts)
//   label        a label
//   own          it is the reader's own
//   role         the owner, an admin or the auditor by their role (logs, never content)
//   registered   the store has no rights yet: every registered key reads it

import { chainPeople, itemsFor } from './items.mjs';
import { HR_RIGHT, builderOf, builders, isPerson, ownerPersonOf, teamMembers, upLine } from './people.mjs';
import { registerOf } from './registry.mjs';
import { rightsOf } from './rights.mjs';
import { sharesBy } from './shares.mjs';

const REASONS = Object.freeze({ team: 'team', item: 'item', 'item-chain': 'item', share: 'share', right: 'right', hr: 'hr', line: 'hr', label: 'label', own: 'own', role: 'role', registered: 'registered' });

export const reasonOf = (via) => REASONS[via] || String(via || '-');

// Every person who could be a reader: the builders who are switched on; while there is no
// builder record yet, every person of the key register.
function candidates(store) {
  const list = builders(store).filter((b) => !b.off).map((b) => b.person);
  if (list.length) return [...new Set(list)].sort();
  return [...registerOf(store).personsWith(() => true)].sort();
}

export function readersOf(store, point, now, howRead) {
  const out = [];
  for (const person of candidates(store)) {
    let r = howRead(store, person, point.kind === 'item' ? { ...point, part: 'words' } : point, now);
    let titleOnly = false;
    if (!r.via && point.kind === 'item') {
      r = howRead(store, person, { ...point, part: 'title' }, now);
      titleOnly = Boolean(r.via);
    }
    if (!r.via) continue;
    out.push({ person, reason: reasonOf(r.via), via: r.via, share: r.share || null, titleOnly });
  }
  return out;
}

export function workReaders(store, person, now) {
  const out = [];
  const seen = new Set();
  const add = (reader, way, ref, what) => {
    if (!isPerson(reader) || reader === person) return;
    const k = `${reader}|${way}|${ref}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ reader, way, ref, what });
  };
  const b = builderOf(store, person);
  for (const team of b ? b.teams : []) for (const m of teamMembers(store, team)) add(m, 'team', team, `what the team ${team} holds`);
  for (const v of itemsFor(store, person, now)) {
    if (v.giver !== person) add(v.giver, 'item', v.id, 'an item they gave, and its result');
    if (v.receiver !== person) add(v.receiver, 'item', v.id, 'an item given to them');
    for (const p of chainPeople(store, v.id, now)) add(p, 'item', v.id, 'the title and the state of an item in their chain');
  }
  for (const s of sharesBy(store, person, now)) if (s.state !== 'ended') add(s.to, 'share', s.id, 'what was shared with them by name');
  for (const r of rightsOf(store)) if (r.whom === 'person' && r.mode !== 'none') add(r.name, 'right', r.id, r.folder ? `the folder ${r.folder}` : 'the whole store');
  const register = registerOf(store);
  for (const h of register.holders(HR_RIGHT)) add(h, 'hr', person, 'HR facts and the person card (the right hr)');
  for (const m of upLine(store, person).line) add(m, 'hr', person, 'HR facts and the person card (the manager line)');
  const owner = ownerPersonOf(store);
  if (owner) add(owner, 'hr', person, 'HR facts and the person card (the owner)');
  return out;
}

// The plain notice for staff: every way of reading the work of this builder.
export function noticeOf(store, person, now) {
  const b = builderOf(store, person);
  const line = upLine(store, person);
  const teams = (b ? b.teams : []).map((team) => ({ team, members: teamMembers(store, team).filter((m) => m !== person) }));
  const shares = sharesBy(store, person, now).filter((s) => s.state !== 'ended').map((s) => ({ share: s.id, to: s.to, points: s.points.map((p) => ({ kind: p.kind, id: p.id })), until: s.until }));
  const rights = rightsOf(store).filter((r) => r.mode !== 'none').map((r) => ({ right: r.id, whom: r.whom, name: r.name, folder: r.folder, mode: r.mode }));
  const register = registerOf(store);
  const hr = [...register.holders(HR_RIGHT)].sort();
  const lines = [
    'Who can read your work in this store, and why. Nobody else reads it.',
    teams.length ? `Your teams: ${teams.map((t) => `${t.team} (${t.members.length ? t.members.join(', ') : 'only you'})`).join('; ')}. Everyone in a team reads what that team holds.` : 'You are in no team: nobody reads your work through a team.',
    line.line.length ? `Your manager line: ${line.line.join(' > ')}. They read the title and the state of the items in your chain, never their content; the one who gave you an item reads it and its result.${line.broken ? ' Your line is broken (a manager is missing or switched off): it gives nobody above the break any extra reading.' : ''}` : 'You report to nobody: nobody reads your items through a manager line.',
    shares.length ? `Your shares: ${shares.map((s) => `${s.to} reads ${s.points.map((p) => (p.kind === 'item' ? `an item (${p.id})` : p.kind === 'folder' ? `${p.id}/` : p.id)).join(', ')}`).join('; ')}. A share ends on its end date.` : 'You shared nothing by name.',
    rights.length ? `Rights of this store: ${rights.map((r) => `${r.whom === 'all' ? 'every builder' : `${r.whom} ${r.name}`} may ${r.mode} ${r.folder ? `${r.folder}/` : 'the whole store'}`).join('; ')}.` : 'No right to read a folder was set: every registered key reads the files of the store.',
    `HR processes: your drafts, personal notes and anything about you are read only through a recorded HR process: by ${hr.length ? `the holders of the right hr (${hr.join(', ')}), ` : ''}the owner, and your managers above you for your HR facts and your person card. Each such read is written in the access log.`,
    'The owner, the admins and the auditor read the logs of the store, never your content by their role. Something marked restricted is read only by those it was shared with by name.',
  ];
  return { person, teams, line: { line: [...line.line], broken: Boolean(line.broken) }, shares, rights, hr, says: lines };
}
