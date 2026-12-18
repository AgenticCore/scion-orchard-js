// Paths of files inside a store.
//
// A path is text with "/" between its parts, on every platform. The store keeps a path
// exactly as it was given (so that a Git history comes out again with the same ids);
// what a platform cannot write to disk is reported by the working copy, never changed silently.

import { fail } from './errors.mjs';

export const MAX_PATH_BYTES = 4096;

// The rules every stored path keeps. Returns the parts.
export function splitPath(path) {
  if (typeof path !== 'string' || path.length === 0) fail('BAD_PATH', 'a path must be text and not empty');
  if (!path.isWellFormed()) fail('BAD_PATH', 'a path must be well-formed text');
  if (Buffer.byteLength(path, 'utf8') > MAX_PATH_BYTES) fail('BAD_PATH', `a path may have at most ${MAX_PATH_BYTES} bytes`);
  if (path.includes('\0')) fail('BAD_PATH', 'a path may not hold a zero byte');
  const parts = path.split('/');
  for (const part of parts) {
    if (part === '') fail('BAD_PATH', `the path "${path}" has an empty part (a leading, trailing or double "/")`);
    if (part === '.' || part === '..') fail('BAD_PATH', `the path "${path}" has a "." or ".." part`);
  }
  return parts;
}

export function isPath(path) {
  try {
    splitPath(path);
    return true;
  } catch {
    return false;
  }
}

// Sorts text the way the stores sort keys: by UTF-8 bytes.
export function byBytes(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

// Joins path segments into a valid store path using "/" as the separator.
// Each segment must be a non-empty string that contains no "/". Throws BAD_PATH
// if any segment is ".", ".." or empty.
export function joinPath(...parts) {
  if (parts.length === 0) fail('BAD_PATH', 'joinPath requires at least one part');
  for (const p of parts) {
    if (typeof p !== 'string' || p.length === 0) fail('BAD_PATH', 'each part of joinPath must be a non-empty string');
    if (p === '.' || p === '..') fail('BAD_PATH', `joinPath part "${p}" is not allowed`);
    if (p.includes('/')) fail('BAD_PATH', `joinPath part "${p}" contains "/"; pass the parts separately`);
  }
  return parts.join('/');
}

// Returns the parent directory of a path (the part before the last "/"),
// or null for a top-level path that has no parent.
// The path is not validated; call splitPath first when it comes from the outside.
export function parentPath(path) {
  const i = typeof path === 'string' ? path.lastIndexOf('/') : -1;
  return i < 0 ? null : path.slice(0, i);
}

// Returns the file extension of a path (including the leading "."),
// or "" when the last segment has no ".".
// Examples: "src/base/enc.mjs" -> ".mjs"; "Makefile" -> ""; ".gitignore" -> "".
export function extOf(path) {
  const seg = typeof path === 'string' ? path.slice(path.lastIndexOf('/') + 1) : '';
  const dot = seg.indexOf('.', 1); // start at 1 so ".gitignore" gives ""
  return dot < 0 ? '' : seg.slice(dot);
}

// Returns the last segment of a path (the filename, with any extension).
// The path is not validated; call splitPath first when it comes from the outside.
// Examples: "src/base/enc.mjs" -> "enc.mjs"; "Makefile" -> "Makefile".
export function basenameOf(path) {
  if (typeof path !== 'string') return '';
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

// Returns the path with its extension replaced by `ext`, or stripped when `ext`
// is "" or omitted. The path is not validated; call splitPath first for untrusted input.
// Examples:
//   withExtension("src/base/enc.mjs", ".ts")  -> "src/base/enc.ts"
//   withExtension("src/base/enc.mjs", "")     -> "src/base/enc"
//   withExtension("Makefile", ".bak")          -> "Makefile.bak"
export function withExtension(path, ext = '') {
  if (typeof path !== 'string') return path;
  const old = extOf(path);
  const stem = old ? path.slice(0, path.length - old.length) : path;
  return ext ? `${stem}${ext}` : stem;
}

// Returns the longest shared prefix of two paths, as a path string.
// The prefix is always a complete segment (never a mid-segment match).
// Returns "" when there is no shared directory.
// Examples:
//   commonPrefix("src/base/enc.mjs", "src/base/paths.mjs") -> "src/base"
//   commonPrefix("src/foo.mjs", "docs/bar.md")             -> ""
//   commonPrefix("src/a", "src/a")                         -> "src/a"
export function commonPrefix(pathA, pathB) {
  const a = typeof pathA === 'string' ? pathA.split('/') : [];
  const b = typeof pathB === 'string' ? pathB.split('/') : [];
  const len = Math.min(a.length, b.length);
  let shared = 0;
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) break;
    shared = i + 1;
  }
  // A full file match (shared === a.length === b.length) returns the path itself.
  // A partial match returns only the shared directory segments.
  if (shared === a.length && shared === b.length) return pathA;
  return a.slice(0, shared).join('/');
}

// Returns `target` expressed relative to `base` using ".." steps, so that
// joining the directory that contains `base` with the result gives `target`.
// `base` is treated as a file path: its last segment (the file name) is dropped
// before computing the relative path. Both must be valid store paths.
// Returns `target` unchanged when `base` is "".
// Examples:
//   relativeTo("src/base/enc.mjs", "src/front/cli.mjs") -> "../base/enc.mjs"
//   relativeTo("src/base/enc.mjs", "src/front")         -> "base/enc.mjs"
//   relativeTo("src/a", "src/a")                        -> "a"
export function relativeTo(target, base) {
  if (!base) return typeof target === 'string' ? target : '';
  const tParts = typeof target === 'string' ? target.split('/') : [];
  const bParts = typeof base === 'string' ? base.split('/') : [];
  // Drop the last segment of base (a file path, not a directory).
  const bDir = bParts.slice(0, -1);
  let shared = 0;
  const len = Math.min(tParts.length, bDir.length);
  for (let i = 0; i < len; i++) {
    if (tParts[i] !== bDir[i]) break;
    shared++;
  }
  const ups = bDir.length - shared;
  const down = tParts.slice(shared);
  return [...Array(ups).fill('..'), ...down].join('/') || '.';
}
