// The change that broke something, found by halving the history ("bisect").
//
//   start --good A --bad B   the first-parent history from B back to A (A not counted) is
//                            the list of candidates; the middle one is checked out
//   good [C] / bad [C]       the version checked out (or C) works / is broken; the next
//                            middle is checked out, until one change is left: the first bad one
//   skip [C]                 this version cannot be told; another near the middle is taken
//   reset                    the folder goes back to the version it held before "start"
//   status                   where the search stands
//
// Each step checks the next candidate out into the working folder (checkout.mjs; it refuses
// when you changed files there). With 1,000 changes it takes at most 11 steps (the halving
// of 1,000 needs 10).
//
// The state is private to the folder: a small JSON file, <folder>/.orchard/bisect.json. It
// writes no record.

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { checkout } from './checkout.mjs';
import { loadState, stateFileOf } from './folder-state.mjs';

const FILE = 'bisect.json';
const MAX_CHAIN = 10000000;

const fileOf = (root) => path.join(root, '.orchard', FILE);

function load(root, storeId) {
  let v;
  try {
    v = JSON.parse(fs.readFileSync(fileOf(root), 'utf8'));
  } catch {
    return null;
  }
  if (!v || v.store !== storeId || !Array.isArray(v.chain)) return null;
  return v;
}

function save(root, v) {
  const file = fileOf(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(v)}\n`);
  fs.renameSync(tmp, file);
}

// The candidates still open: indices of the chain between the newest known good and the
// oldest known bad (chain[0] is the bad change given at the start, newest first).
function open(v) {
  const out = [];
  for (let i = v.badAt + 1; i < v.goodAt; i++) out.push(i);
  return out;
}

function view(v, extra = {}) {
  const left = open(v).filter((i) => !v.skipped.includes(v.chain[i]));
  return {
    good: v.good,
    bad: v.chain[v.badAt],
    current: v.current,
    steps: v.steps,
    left: open(v).length,
    // About how many more steps: the halving of what is left.
    more: left.length ? Math.ceil(Math.log2(left.length + 1)) : 0,
    skipped: v.skipped.length,
    found: v.found || null,
    among: v.among || null,
    ...extra,
  };
}

// The next version to look at, or the answer.
function step(store, root, v) {
  const cands = open(v);
  if (!cands.length) {
    v.found = v.chain[v.badAt];
    v.current = null;
    save(root, v);
    return view(v, { done: true });
  }
  const free = cands.filter((i) => !v.skipped.includes(v.chain[i]));
  if (!free.length) {
    // Only versions that could not be told are left: the first bad one is among them, or
    // it is the oldest known bad one.
    v.among = [...cands.map((i) => v.chain[i]), v.chain[v.badAt]];
    v.current = null;
    save(root, v);
    return view(v, { done: true });
  }
  const mid = Math.floor((v.badAt + v.goodAt) / 2);
  let pick = free[0];
  for (const i of free) if (Math.abs(i - mid) < Math.abs(pick - mid)) pick = i;
  const change = v.chain[pick];
  const done = checkout(store, root, { at: change });
  v.current = change;
  v.steps += 1;
  save(root, v);
  return view(v, { written: done.written, removed: done.removed });
}

// good, bad: change ids (the caller resolves what a person typed).
export function bisectStart(store, folder, { good, bad }) {
  const root = path.resolve(folder);
  if (load(root, store.id)) fail('EXISTS', 'a search is under way in this folder; end it first: orchard bisect reset');
  if (!store.change(good) || !store.change(bad)) fail('UNKNOWN', 'the good and the bad version must be changes of this store');
  if (good === bad) fail('USAGE', 'the good and the bad version are the same change');
  const chain = [];
  let reached = false;
  for (let cur = bad; cur; ) {
    if (cur === good) {
      reached = true;
      break;
    }
    chain.push(cur);
    if (chain.length > MAX_CHAIN) fail('TOO_BIG', 'the history between the two versions is too long');
    const c = store.change(cur);
    cur = c ? c.parents[0] || null : null;
  }
  if (!reached) fail('USAGE', `${good} is not in the history of ${bad} (its first parents); the good version must be older than the bad one, on the same line`);
  const state = loadState(stateFileOf(root), store.id);
  const v = { store: store.id, good, chain, badAt: 0, goodAt: chain.length, skipped: [], current: null, steps: 0, before: { line: state.line, base: state.base }, found: null, among: null };
  save(root, v);
  return step(store, root, v);
}

// word: 'good' | 'bad' | 'skip'. change: a change id, or null for the one checked out.
export function bisectMark(store, folder, word, change = null) {
  const root = path.resolve(folder);
  const v = load(root, store.id);
  if (!v) fail('USAGE', 'no search is under way in this folder; start one: orchard bisect start --good A --bad B');
  if (v.found || v.among) fail('STALE', 'the search is over; end it with: orchard bisect reset');
  const id = change || v.current;
  if (!id) fail('USAGE', 'no version is checked out by the search; name one');
  const at = v.chain.indexOf(id);
  if (at < 0) fail('USAGE', `${id} is not one of the versions of this search`);
  if (word === 'skip') {
    if (!v.skipped.includes(id)) v.skipped.push(id);
  } else if (word === 'good') {
    if (at <= v.badAt) fail('USAGE', `${id} is a bad version or newer than one; a good version is older than every bad one`);
    if (at < v.goodAt) v.goodAt = at;
  } else if (word === 'bad') {
    if (at >= v.goodAt) fail('USAGE', `${id} is a good version or older than one; a bad version is newer than every good one`);
    if (at > v.badAt) v.badAt = at;
  } else fail('USAGE', 'a version is marked good, bad or skip');
  return step(store, root, v);
}

export function bisectStatus(store, folder) {
  const root = path.resolve(folder);
  const v = load(root, store.id);
  if (!v) return { running: false };
  return { running: true, ...view(v) };
}

// Back to the version the folder held before the search; the state of the search goes.
export function bisectReset(store, folder) {
  const root = path.resolve(folder);
  const v = load(root, store.id);
  if (!v) fail('USAGE', 'no search is under way in this folder');
  const back = v.before && v.before.base && store.change(v.before.base) ? v.before.base : null;
  const done = back ? checkout(store, root, { at: back }) : null;
  fs.rmSync(fileOf(root), { force: true });
  return { back, found: v.found || null, among: v.among || null, steps: v.steps, written: done ? done.written : 0, removed: done ? done.removed : 0 };
}
