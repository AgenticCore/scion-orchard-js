// LOCAL SEARCH: a plain search over the code files a machine already
// holds, for its person only. The knowledge base is on the server and every read of it is
// checked there; this is what a builder has with no network. It is partial by nature.
//
//   localSearchIsOn(keysDir)             is it switched on on this machine
//   switchLocalSearch(keysDir, on)       switch it on or off
//   holdsPath(path)                      would the search hold a file of this name
//   openLocalSearch({ store, who, keysDir }) -> search
//       search.query(text, { limit }) -> run
//           run.put(path, bytes)    look through one file. A NOTE IS REFUSED (NOT_ALLOWED).
//                                   -> true, or false for a file that is not text or too large
//           run.hits                [{ path, line, text }] in the order the files were put
//           run.files, run.leftOut  files looked through; hits past the limit
//   searchFolder({ store, who, keysDir, folder, text, limit, gitignore }) -> { hits, files,
//       notHeld, leftOut }           walks a working folder and puts every file it holds
//
// THE RULES, each kept by openLocalSearch or by put:
//   - OFF AT FIRST, switched on per machine. The switch is a small file in the KEY FOLDER
//     of the person (local-search.json), never in the store and never in a record: it does
//     not travel, and another person's key folder has its own.
//   - FOR ITS PERSON ONLY, AND NEVER FOR AN AI ACTOR: the asker is a live registered key of
//     the kind `person`. The key of an AI actor and of a machine is refused. (An AI actor
//     reads through the server, where the read is checked and logged with both names.)
//   - NO NOTES AND NO INTERNAL CONTENT: a store that is not of the class `code` is refused
//     as a whole, and inside a code store only a file whose name says it is code is held
//     (CODE_ENDINGS). A note (Markdown, plain text, a document) that is put in is refused.
//     The walk over a folder leaves such files out and counts them (notHeld).
//   - PLAIN: no index is kept and nothing is written but the switch. A file is read, looked
//     through line by line, and forgotten. Nothing is ranked: the hits come in the order of
//     the paths. No graph data is in it.
//   - What is found is told to the person at this machine only: nothing is sent anywhere
//     and nothing is logged on the server (the server never sees it).

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { viewOf } from '../door/local-view.mjs';
import { walk } from './read.mjs';

export const LOCAL_SEARCH_FILE = 'local-search.json';
export const LOCAL_SEARCH_FORMAT = 1;
export const LOCAL_FILE_MAX = 1024 * 1024;
export const LOCAL_HITS = 50;

// The endings of files that are code. Everything else is not held: a note never is.
export const CODE_ENDINGS = Object.freeze([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'go', 'java', 'cs', 'rs', 'rb', 'c', 'h', 'cc', 'cpp', 'hpp', 'kt', 'swift', 'php', 'sh', 'ps1', 'sql', 'html', 'htm', 'css', 'scss', 'vue', 'svelte', 'json', 'yaml', 'yml', 'toml',
]);
const NOTE_ENDINGS = new Set(['md', 'markdown', 'mdx', 'txt', 'text', 'rst', 'adoc', 'org', 'rtf', 'doc', 'docx', 'odt', 'pdf', 'note', 'notes']);

const endingOf = (file) => {
  const base = String(file).slice(String(file).replaceAll('\\', '/').lastIndexOf('/') + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1) : '';
};

export const holdsPath = (file) => CODE_ENDINGS.includes(endingOf(file));
const isNote = (file) => NOTE_ENDINGS.has(endingOf(file));

const switchFile = (keysDir) => {
  if (typeof keysDir !== 'string' || !keysDir) fail('USAGE', 'the local search is switched in the key folder of its person');
  return path.join(keysDir, LOCAL_SEARCH_FILE);
};

export function localSearchIsOn(keysDir) {
  try {
    const v = JSON.parse(fs.readFileSync(switchFile(keysDir), 'utf8'));
    return Boolean(v && v.format === LOCAL_SEARCH_FORMAT && v.on === true);
  } catch {
    return false; // no file, or not readable: off
  }
}

export function switchLocalSearch(keysDir, on) {
  const file = switchFile(keysDir);
  if (!fs.existsSync(keysDir)) fail('UNKNOWN', `there is no key folder ${keysDir}`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ format: LOCAL_SEARCH_FORMAT, on: Boolean(on) }, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return { on: Boolean(on) };
}

// who: the row of the asking key in the key register of the store (kind, person, revoked).
export function openLocalSearch({ store, who, keysDir }) {
  if (!who || typeof who.kind !== 'string' || who.revoked) fail('NOT_ALLOWED', 'the local search answers a live registered key of a person');
  if (who.kind === 'actor') fail('NOT_ALLOWED', 'the local search never answers the key of an AI actor; an AI actor reads through the server, where every read is checked and logged');
  if (who.kind !== 'person') fail('NOT_ALLOWED', 'the local search answers a person, with their own key; this is the key of a machine');
  if (!store || store.genesis.cls !== 'code') fail('NOT_ALLOWED', 'the local search holds code files only: this store is not of the class "code" (notes and internal content are read through the server)');
  if (!localSearchIsOn(keysDir)) fail('NOT_ALLOWED', 'the local search is switched off on this computer; switch it on with: orchard local on');
  return Object.freeze({
    query(text, opts = {}) {
      if (typeof text !== 'string' || !text.trim()) fail('USAGE', 'say what to search for');
      const want = text.trim().toLowerCase();
      const limit = Number.isSafeInteger(opts.limit) && opts.limit >= 1 ? Math.min(opts.limit, 1000) : LOCAL_HITS;
      const run = { hits: [], files: 0, leftOut: 0 };
      run.put = (file, bytes) => {
        if (typeof file !== 'string' || !file) fail('USAGE', 'a file is put in with its path');
        if (isNote(file)) fail('NOT_ALLOWED', `"${file}" is a note; the local search holds code files only, never a note`);
        if (!holdsPath(file)) fail('NOT_ALLOWED', `"${file}" is not a code file by its name; the local search holds code files only`);
        if (!(bytes instanceof Uint8Array) || bytes.length > LOCAL_FILE_MAX || bytes.subarray(0, 8192).includes(0)) return false;
        let content;
        try {
          content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          return false;
        }
        run.files += 1;
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          if (!lines[i].toLowerCase().includes(want)) continue;
          if (run.hits.length >= limit) run.leftOut += 1;
          else run.hits.push({ path: file, line: i + 1, text: lines[i].trim().slice(0, 200) });
        }
        return true;
      };
      return run;
    },
  });
}

// The search over one working folder: every code file the folder holds on this disk.
export function searchFolder({ store, who, keysDir, folder, text, limit, gitignore }) {
  const search = openLocalSearch({ store, who, keysDir });
  const run = search.query(text, { limit });
  let notHeld = 0;
  // A file the reader of this computer may not read is not searched and not counted.
  const view = viewOf(store);
  for (const item of walk(path.resolve(folder), gitignore !== false).items) {
    if (!view.sees(item.rel)) continue;
    if (item.kind !== 'file' || !holdsPath(item.rel) || Number(item.stat.size) > LOCAL_FILE_MAX) {
      notHeld += 1;
      continue;
    }
    let bytes;
    try {
      bytes = fs.readFileSync(item.full);
    } catch {
      notHeld += 1;
      continue;
    }
    if (!run.put(item.rel, bytes)) notHeld += 1;
  }
  return { hits: run.hits, files: run.files, notHeld, leftOut: run.leftOut };
}
