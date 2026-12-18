// Ignore rules: what a read of a folder leaves out.
//
// The rules are those of Git's ignore files, so a read skips what Git skips:
//   - one pattern per line; an empty line or a line that starts with "#" is no pattern;
//   - "!" in front takes a path back in; a later pattern wins over an earlier one;
//   - "/" in front, or anywhere inside, ties the pattern to the folder of its ignore file;
//     without one it names a file or folder at any depth below;
//   - "/" at the end matches folders only;
//   - "*" is any run of characters but "/"; "?" is one; "[a-z]" is one of a set;
//     "**/" in front is "in any folder"; "/**" at the end is "everything inside";
//     "/**/" is "any folders, or none, in between";
//   - what lies inside an ignored folder cannot be taken back in.
// Read in every folder: ".gitignore", then ".orchardignore" (so it wins); and once, with the
// lowest rank, ".git/info/exclude". Git's own files for one machine (the excludes file of the user)
// are not read, and letter case always counts: a read gives the same answer on every machine.

import fs from 'node:fs';
import path from 'node:path';

export const IGNORE_FILES = Object.freeze(['.gitignore', '.orchardignore']);

function escapeRe(ch) {
  return /[\\^$.*+?()[\]{}|/]/.test(ch) ? `\\${ch}` : ch;
}

// The named sets Git knows inside square brackets, such as [[:digit:]].
const CLASSES = {
  alnum: 'A-Za-z0-9',
  alpha: 'A-Za-z',
  blank: ' \\t',
  cntrl: '\\x00-\\x1f\\x7f',
  digit: '0-9',
  graph: '\\x21-\\x7e',
  lower: 'a-z',
  print: '\\x20-\\x7e',
  punct: '!-\\/:-@\\[-`{-~',
  space: ' \\t\\n\\v\\f\\r',
  upper: 'A-Z',
  xdigit: '0-9A-Fa-f',
};

// Reads the set that starts at pattern[at] === "[". Returns { re, end } (end: the place after
// the closing "]"), or null when there is no closing bracket.
function bracket(pattern, at) {
  const n = pattern.length;
  let j = at + 1;
  let negate = false;
  if (pattern[j] === '!' || pattern[j] === '^') {
    negate = true;
    j += 1;
  }
  let body = '';
  let first = true;
  for (; j < n; first = false) {
    const ch = pattern[j];
    if (ch === ']' && !first) return { re: `(?!/)[${negate ? '^' : ''}${body}]`, end: j + 1 };
    if (ch === '[' && pattern[j + 1] === ':') {
      const close = pattern.indexOf(':]', j + 2);
      const name = close > 0 ? pattern.slice(j + 2, close) : '';
      if (CLASSES[name]) {
        body += CLASSES[name];
        j = close + 2;
        continue;
      }
    }
    if (ch === '\\' && j + 1 < n) {
      body += `\\${pattern[j + 1]}`.replace(/\\([A-Za-z0-9])/, '$1'); // an escaped character stands for itself
      j += 2;
      continue;
    }
    body += /[\\\]^[]/.test(ch) ? `\\${ch}` : ch; // "-" keeps its meaning as a range
    j += 1;
  }
  return null;
}

// One pattern as a regular expression over a path relative to the folder of the ignore file.
function patternToRe(pattern, anchored) {
  let re = '';
  let i = 0;
  const n = pattern.length;
  while (i < n) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        const before = i === 0 || pattern[i - 1] === '/';
        const after = pattern[i + 2];
        if (before && after === '/') {
          re += '(?:[^/]+/)*'; // "**/": any folders, or none
          i += 3;
          continue;
        }
        if (before && after === undefined) {
          re += '.*'; // "/**" at the end: everything inside
          i += 2;
          continue;
        }
        re += '[^/]*'; // "**" elsewhere is "*"
        i += 2;
        continue;
      }
      re += '[^/]*';
      i += 1;
    } else if (ch === '?') {
      re += '[^/]';
      i += 1;
    } else if (ch === '[') {
      const set = bracket(pattern, i);
      if (!set) {
        re += '\\['; // no closing bracket: a plain "["
        i += 1;
      } else {
        re += set.re;
        i = set.end;
      }
    } else if (ch === '\\' && i + 1 < n) {
      re += escapeRe(pattern[i + 1]);
      i += 2;
    } else {
      re += escapeRe(ch);
      i += 1;
    }
  }
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}$`, 's');
}

// The patterns of one ignore file. file: its path (for messages); dir: the folder it rules,
// relative to the root that is read, "" for the root itself.
// Returns [{ re, negate, dirOnly, dir, file, line, pattern }].
export function parseIgnore(text, file, dir = '') {
  const rules = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    let line = lines[n];
    if (line === '' || line.startsWith('#')) continue;
    // Spaces at the end do not count, unless a backslash keeps them.
    // (Only spaces: Git keeps a tab at the end as part of the name.)
    line = line.replace(/(?<!\\) +$/, '').replace(/\\( )$/, '$1');
    if (line === '') continue;
    let negate = false;
    if (line.startsWith('!')) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.replace(/\/+$/, '');
    }
    if (line === '') continue;
    const anchored = line.includes('/');
    const body = line.startsWith('/') ? line.slice(1) : line;
    if (body === '') continue;
    rules.push({ re: patternToRe(body, anchored), negate, dirOnly, dir, file, line: n + 1, pattern: lines[n] });
  }
  return rules;
}

// Decides for one path. rules: every pattern that rules over it, weakest first (the root's
// files before the files of deeper folders; ".gitignore" before ".orchardignore").
// rel: the path relative to the root that is read. Returns the pattern that decides it
// (a rule object, to say why), or null when the path is not ignored.
export function ignoredBy(rules, rel, isDir) {
  const r = decidingRule(rules, rel, isDir);
  return r && !r.negate ? r : null;
}

// The pattern that decides a path, also when it takes the path back in ("!"), or null.
function decidingRule(rules, rel, isDir) {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i];
    if (r.dirOnly && !isDir) continue;
    const local = r.dir === '' ? rel : rel.startsWith(`${r.dir}/`) ? rel.slice(r.dir.length + 1) : null;
    if (local === null) continue;
    if (r.re.test(local)) return r;
  }
  return null;
}

// Returns true when the path `rel` (relative to `root`, with "/" separators)
// would be skipped by a read of `root`. A simple boolean alternative to
// `whyIgnored` for call sites that only need the yes/no answer.
// Accepts the same `opts` as `whyIgnored` (gitignore, isDir).
export function isIgnored(root, rel, opts = {}) {
  return whyIgnored(root, rel, opts).ignored;
}

// Which rule made the reading skip a path ("skipped show"), as
// "git check-ignore -v" says it: the ignore file, the line and the pattern that decided.
// The rules are read as a read of the folder reads them (read.mjs walk): ".git/info/exclude"
// first, then in each folder from the root down ".gitignore" and ".orchardignore"; what lies
// inside an ignored folder is ignored by the rule of that folder.
//   root  the working folder; rel: the path in it, with "/"
//   opts.gitignore  false: ".gitignore" files do not count (as "orchard read --no-gitignore")
//   opts.isDir      whether the path is a folder (default: looked at on disk)
// Returns { path, ignored, file, line, pattern, folder } (folder: the ignored folder it lies
// in, when it is not the path itself), or { path, ignored: false, takenBack?: { file, line,
// pattern } } when a "!" pattern took it back in, or { path, ignored: true, tool: true } for
// the folders of the tools (".git", ".orchard"), which are never read.
export function whyIgnored(root, rel, opts = {}) {
  const useGitignore = opts.gitignore !== false;
  const parts = String(rel).replaceAll('\\', '/').split('/').filter((p) => p !== '' && p !== '.');
  const clean = parts.join('/');
  if (!parts.length) return { path: '', ignored: false };
  if (['.git', '.orchard'].includes(parts[0].toLowerCase())) return { path: clean, ignored: true, tool: true, file: null, line: null, pattern: parts[0], folder: parts.length > 1 ? parts[0] : null };
  const own = (dirFull, dirRel) => {
    const out = [];
    for (const name of IGNORE_FILES) {
      if (name === '.gitignore' && !useGitignore) continue;
      const file = path.join(dirFull, name);
      let stat;
      try {
        stat = fs.lstatSync(file);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      try {
        out.push(...parseIgnore(fs.readFileSync(file, 'utf8'), dirRel ? `${dirRel}/${name}` : name, dirRel));
      } catch {
        // not readable: as a read of the folder, it does not count
      }
    }
    return out;
  };
  let rules = [];
  if (useGitignore) {
    try {
      rules = parseIgnore(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), '.git/info/exclude', '');
    } catch {
      rules = [];
    }
  }
  for (let i = 0; i < parts.length; i++) {
    const dirRel = parts.slice(0, i).join('/');
    rules = [...rules, ...own(path.join(root, ...parts.slice(0, i)), dirRel)];
    const sub = parts.slice(0, i + 1).join('/');
    const last = i === parts.length - 1;
    let isDir = true;
    if (last) {
      if (typeof opts.isDir === 'boolean') isDir = opts.isDir;
      else {
        try {
          isDir = fs.lstatSync(path.join(root, ...parts)).isDirectory();
        } catch {
          isDir = false;
        }
      }
    }
    const r = decidingRule(rules, sub, isDir);
    if (r && !r.negate) return { path: clean, ignored: true, file: r.file, line: r.line, pattern: r.pattern, folder: last ? null : sub };
    if (last) return r ? { path: clean, ignored: false, takenBack: { file: r.file, line: r.line, pattern: r.pattern } } : { path: clean, ignored: false };
  }
  return { path: clean, ignored: false };
}
