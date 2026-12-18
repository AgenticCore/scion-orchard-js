// The commands of the working folders:
//   folder add, folder list, folder remove
// and "checkout --read-only" (the row "checkout" of commands.mjs).
//
// The list of the working folders is a setting of this computer (work/folders.mjs). None of
// this signs anything and none of it needs an admin key: the rows have key: false. A
// folder that edits a line is refused when another folder of this computer edits that line
// already; the refusal names it and offers a new line or a read-only view.

import path from 'node:path';
import { fail } from '../../base/errors.mjs';
import { namedOf } from '../../truth/named.mjs';
import { readRef } from '../../truth/refs.mjs';
import { checkout } from '../../work/checkout.mjs';
import { addFolder, checkNewFolder, endFolder, folderList } from '../../work/folders.mjs';
import { WHO, YES, arg, opt } from './kit.mjs';

const isLineOf = (store, word) => {
  try {
    const r = readRef(store, word);
    return Boolean(r && r.target);
  } catch {
    return false;
  }
};

export const ROWS = [
  {
    name: 'folder add',
    group: 'work',
    summary: 'Open one more working folder of this store, on its own line (or as a read-only view), and give it a short name. A second folder on a line that another folder on this computer edits is refused.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    folder: true,
    folderFrom: 'path',
    args: [arg('name', 'a short name for the folder: small letters, digits, ".", "_" or "-" (it is shown in the history of the changes made there)'), arg('path', 'the new folder (default: the working folder, --folder or the current folder)', { need: false })],
    options: [opt('at', 'text', 'the line the folder follows (default: main); with --read-only also a named version or a change id'), opt('read-only', 'flag', 'a view to read only: nothing can be read from it into the store; any number of folders may hold one')],
    run(input, env) {
      const folder = input.path ? path.resolve(env.cwd, input.path) : env.folder;
      const at = input.at || 'main';
      const readOnly = Boolean(input['read-only']);
      if (!readOnly && !isLineOf(env.store, at)) fail('USAGE', `"${String(at).slice(0, 80)}" is not a line of this store${namedOf(env.store, at) || /^c_[0-9a-f]{64}$/.test(at) ? ' (a folder that edits follows a line; for a named version or a past point open a read-only view: --read-only)' : ''}`);
      const line = isLineOf(env.store, at) ? at : null;
      // Everything is asked first; only then is anything written.
      checkNewFolder(env.store, folder, { name: input.name, line, readOnly });
      const written = checkout(env.store, folder, { at, readOnly });
      const entry = addFolder(env.store, folder, { name: input.name, line, readOnly, at: readOnly ? at : null });
      return { name: entry.name, folder: entry.path, line: entry.line, readOnly: entry.readOnly, at: entry.at, change: written.change, written: written.written, unchanged: written.unchanged };
    },
    text: (d) => [`The working folder "${d.name}" is ${d.folder}.`, d.readOnly ? `It is a read-only view of ${d.at} (change ${d.change}); nothing is read from it into the store.` : `It follows the line "${d.line}" and is at change ${d.change}.`, `${d.written} files written, ${d.unchanged} unchanged.`].join('\n'),
  },
  {
    name: 'folder list',
    group: 'work',
    summary: 'See every working folder of this store on this computer and the line each one follows, so you can see why a line is taken.',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      const { folders, gone } = folderList(env.store);
      return { folders: folders.map((e) => ({ ...e })), gone: gone.map((e) => ({ name: e.name, folder: e.path, line: e.line })) };
    },
    text: (d) => {
      const lines = d.folders.length ? d.folders.map((e) => `${e.name.padEnd(16)} ${e.readOnly ? `read-only view of ${e.at || e.line || '?'}` : `edits "${e.line}"`}   ${e.path}`) : ['No working folder of this store is listed on this computer (orchard folder add NAME).'];
      for (const g of d.gone) lines.push(`Gone from the disk, taken off the list: ${g.name} (${g.folder}); its line is free.`);
      return lines.join('\n');
    },
  },
  {
    name: 'folder remove',
    group: 'work',
    summary: 'End a working folder and free its line. It lists the files that were never saved first, and removes the folder only when asked plainly (--yes).',
    who: WHO.anyone,
    store: 'read',
    key: false,
    args: [arg('name', 'the short name of the folder (orchard folder list)')],
    options: [YES],
    run(input, env) {
      return endFolder(env.store, input.name, { yes: Boolean(input.yes) });
    },
    text: (d) => {
      if (d.gone) return `The folder "${d.name}" was gone from the disk already; it is off the list, and its line is free.`;
      const lines = [];
      if (d.unsaved.length) {
        lines.push(`${d.unsaved.length} file${d.unsaved.length === 1 ? ' was' : 's were'} never saved into the store${d.removed ? ' and are gone with the folder' : ''}:`);
        for (const p of d.unsaved.slice(0, 200)) lines.push(`  ${p}`);
        if (d.unsaved.length > 200) lines.push(`  … and ${d.unsaved.length - 200} more`);
      } else lines.push('Every file of the folder is saved in the store.');
      if (!d.removed) lines.push(`Nothing was removed. To remove the folder ${d.folder} and free its line: orchard folder remove ${d.name} --yes`);
      else lines.push(`The folder "${d.name}" is off the list; ${d.line ? `the line "${d.line}" is free for another folder` : 'it held a read-only view'}.${d.deleted ? ` ${d.folder} was deleted.` : ''}${d.notDeleted ? ` Note: ${d.notDeleted}.` : ''}`);
      return lines.join('\n');
    },
  },
];
