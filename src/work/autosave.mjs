// AUTOMATIC SAVES: the changed files of a working folder are
// saved to a SIDE LINE OF THAT FOLDER, so that no edit is lost and no save lands on a line
// other people work on.
//
//   autosaveLine(person, name)            -> "auto/<person word>/<the folder's short name>"
//   autosaveIsOn(folder), switchAutosave(folder, on)      the switch of one folder
//   autosave(store, folder, { signer, now, adopt? })      one save -> its report
//
// THE RULES.
//   - THROUGH THE ONE DOOR. A save is a normal read of the folder (work/read.mjs: readFolder,
//     which offers the change to the door: every check of the door runs, a secret is masked
//     or held, a path the key may not write is held). Nothing is written past the door.
//   - ITS OWN SIDE LINE. The line is named from the person word of the key that saves and
//     the short name the person gave the folder ("orchard folder add NAME"). The names of
//     the folders of one store on one computer are different (work/folders.mjs), so two
//     working folders of one builder never save onto the same side line. A folder with no
//     short name is not saved: it is named first. When the side line of that name is there
//     already and this folder never saved to it (a folder of the same builder on another
//     computer carries the same short name, or this folder lost its state), the save is
//     refused: the person gives the folder another name, or says plainly that this folder
//     takes the line over (adopt).
//   - THE FOLDER KEEPS FOLLOWING ITS OWN LINE. The save has a state file of its own
//     (<folder>/.orchard/autosave-state), so what the folder was built on, and what it
//     will offer to its line, is not touched; the line the folder is listed with is put
//     back after the save. The first save starts the side line at the change the folder
//     was built on (it is a branch of the folder's line and holds only what differs).
//   - A SAVE REACHES ANOTHER LINE ONLY WITH A PERSON'S REASON. Nothing here offers a save
//     to any line but the side line. To bring saved work to a line, a person reads the
//     folder to that line or offers the side line to it, with their reason: a normal change.
//   - Only a person's own key saves here. The key of an AI actor has its own side line
//     ("actor/<person word>/<actor name>") and is refused here.
//   - A read-only view and a folder whose checkout was cut short are not saved.
//   - No timer: a save is one command that ends. The switch only says whether the folder
//     wants saves ("orchard autosave on"); "orchard autosave now" saves when it is on.

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { checkRefName, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { loadState, stateFileOf } from './folder-state.mjs';
import { folderAt, noteFolder } from './folders.mjs';
import { readFolder } from './read.mjs';

export const AUTOSAVE_PREFIX = 'auto';
export const AUTOSAVE_STATE = 'autosave-state';
export const AUTOSAVE_SWITCH = 'autosave.json';
export const AUTOSAVE_FORMAT = 1;

export function autosaveLine(person, name) {
  if (typeof person !== 'string' || !person || typeof name !== 'string' || !name) fail('USAGE', 'a side line for automatic saves is named from a person word and the short name of a folder');
  return checkRefName(`${AUTOSAVE_PREFIX}/${person}/${name}`);
}

const switchFile = (folder) => path.join(path.resolve(folder), '.orchard', AUTOSAVE_SWITCH);

export function autosaveIsOn(folder) {
  try {
    const v = JSON.parse(fs.readFileSync(switchFile(folder), 'utf8'));
    return Boolean(v && v.format === AUTOSAVE_FORMAT && v.on === true);
  } catch {
    return false; // no file, or not readable: off
  }
}

export function switchAutosave(folder, on) {
  const file = switchFile(folder);
  if (!fs.existsSync(path.resolve(folder))) fail('UNKNOWN', `there is no folder ${path.resolve(folder)}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ format: AUTOSAVE_FORMAT, on: Boolean(on) }, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return { on: Boolean(on) };
}

// One save of one working folder. opts: { signer, now, adopt }.
// -> { line, folderName, state ('landed' | 'nothing-to-do' | what the door answered), changes:
//      [change ids], added, changed, deleted, held, skipped, startedAt (the change the side
//      line was started at by this save, or null) }
export function autosave(store, folder, opts = {}) {
  const root = path.resolve(folder);
  const { signer, now } = opts;
  if (!signer) fail('USAGE', 'an automatic save is signed by the key of the person whose folder it is');
  if (!Number.isSafeInteger(now)) fail('USAGE', 'a save needs the time of its change');
  const who = registerOf(store).live(signer.keyId);
  if (who.kind === 'actor') fail('NOT_ALLOWED', 'the key of an AI actor saves to the side line of the actor, not to the automatic saves of a builder\'s folder');
  if (who.kind !== 'person' || !who.person) fail('NOT_ALLOWED', 'an automatic save is made with the own key of a person');
  const listed = folderAt(store, root);
  if (!listed) fail('USAGE', `this working folder has no short name yet, and its side line is named after it; name it first: orchard folder add NAME ${root}`);
  if (listed.readOnly) fail('NOT_ALLOWED', `"${listed.name}" is a read-only view; nothing is saved from it`);
  const own = loadState(stateFileOf(root), store.id);
  if (own.readOnly) fail('NOT_ALLOWED', `${root} is a read-only view; nothing is saved from it`);
  if (own.pending) fail('DIRTY', `a checkout of ${root} was cut short; run the checkout again, then save`);
  const line = autosaveLine(who.person, listed.name);
  const stateFile = path.join(root, '.orchard', AUTOSAVE_STATE);
  const mine = loadState(stateFile, store.id);
  const savedHere = mine.known && mine.line === line;
  const there = readRef(store, line);
  const exists = Boolean(there && there.target);
  let startedAt = null;
  if (!savedHere) {
    if (exists && opts.adopt !== true) {
      fail('EXISTS', `the side line "${line}" is there already and this folder never saved to it: another working folder of yours carries the short name "${listed.name}" (on another computer), or this folder lost its state. Two folders never save onto one side line. Give this folder another short name (orchard folder remove ${listed.name}, then orchard folder add OTHER-NAME), or let this folder take the line over: orchard autosave now --adopt`, { line });
    }
    if (!exists && !mine.known && own.known && own.base && store.change(own.base)) {
      // The first save: the side line starts at the change the folder was built on. The
      // save gets a copy of what the folder remembers, in a file of its own.
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.copyFileSync(stateFileOf(root), stateFile);
      startedAt = own.base;
    } else if (!exists && mine.known && mine.base && store.change(mine.base)) startedAt = mine.base;
  }
  let report;
  try {
    report = readFolder(store, root, {
      signer,
      ref: line,
      reason: `Automatic save of the working folder "${listed.name}"`,
      now,
      stateFile,
      // A folder that takes a line over is the new truth of that line.
      replace: !savedHere && exists,
    });
  } finally {
    // The read noted the side line as the line of the folder. The folder follows its own.
    noteFolder(store, root, { line: listed.line });
  }
  return {
    line,
    folderName: listed.name,
    state: report.state,
    changes: report.changes.map((c) => c.change).filter(Boolean),
    added: report.counts.added,
    changed: report.counts.changed,
    deleted: report.counts.deleted,
    held: report.held.map((h) => ({ path: h.path, why: h.why })),
    skipped: report.skipped.map((s) => ({ path: s.path, why: s.why })),
    startedAt: report.changes.length ? startedAt : null,
  };
}
