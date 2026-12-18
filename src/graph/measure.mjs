// The measuring of the graph against gold projects.
//
// A GOLD PROJECT is a small project written by hand, with the answer beside it: a folder
// with the files of the project and one file gold.json:
//
//   { "format": 1,
//     "name": "login-app",
//     "about": "…",
//     "must":    [ { "from": "PATH::NAME", "to": "PATH::NAME", "kind": "calls", "rule": "js-call-scope" }, … ],
//     "mustNot": [ { "from": "PATH::NAME", "to": "PATH::NAME", "kind": "requests" }, … ] }
//
//   PATH::NAME  a piece by its place: the path of its file in the project and its qualified
//               name in that file (as `orchard node match` takes it); PATH alone is the file.
//   must        EVERY link the graph must find in the project, each with the rule that must
//               find it. The 'contains' links (a file contains its pieces) are not listed:
//               the build makes them, they are not resolved.
//   mustNot     links that must NOT be found, whatever rule would make them (`rule` may be
//               left out; with a rule, only that rule is forbidden to make it).
//   questions   (may be left out) searches whose answer is known:
//                 [ { "q": "login token", "loose": true, "find": ["server/auth.js::login", "server/token.js"], "within": 5 }, … ]
//               q the words, as `orchard search` takes them; loose (default false) as
//               `search --loose`; find the places (PATH::NAME, or PATH for a file) that must
//               come back; within (may be left out) the first so many rows they must stand in
//               (without it: anywhere in the first QUESTION_ROWS rows).
//
// THE NUMBERS OF THE QUESTIONS (only when a gold file holds some): asked, allFound (the
// questions that found all their places), found = allFound / asked and recall = places
// found / places wanted, in whole percent, rounded down; and each question that missed with
// the places it missed. A place of a question that is no piece of the graph is listed under
// "unknown" like the ends of a link. A question asks the graph of the scratch store with
// the options of `orchard search`, as its own key: everything of that store is readable.
//
//   measureGold(folder, temp, { now, thresholds }) -> the result of every gold project of
//       a folder (the folder itself when it holds gold.json, else each folder in it that
//       does), their sum per rule, and the verdict against the thresholds
//   measureProject(folder, temp, { now }) -> the result of one gold project
//   goldProjects(folder), readGold(folder), readThresholds(file)
//
// HOW A PROJECT IS MEASURED. Its files (not gold.json) are copied into the temp folder that
// was handed in, read from there into a scratch store of that temp folder through the real
// readFolder, with a key that is made for this one run and kept nowhere; the graph of the
// scratch store is built by the real build; its links are compared with gold.json. Nothing
// is written into the gold project, and nothing outside the temp folder.
//
// THE NUMBERS, per rule:
//   found      links the rule made
//   right      of those, the links that gold.json lists under `must` with this kind and rule
//   precision  right / found, in whole percent, rounded down ("-" when the rule made none)
//   wanted     links gold.json lists for the rule
//   hit        of those, the links the rule made
//   recall     hit / wanted, in whole percent, rounded down ("-" when none is wanted)
// A link that was found and is not in `must` is WRONG (gold.json lists every link): it is
// shown as "extra". A forbidden link that was found is shown as "forbidden" and fails the
// measure whatever the thresholds say.
//
// UNRESOLVED. What was not resolved is not guessed and is counted: the refs of the files
// that named nothing the graph knows (graph/links.mjs: explainFile) and the channel points
// that found no other end (graph/channels.mjs: explainChannels).
//
// THE THRESHOLDS (thresholds.json beside the gold projects):
//   { "format": 1, "rules": { "js-import": { "precision": 100, "recall": 100 }, … } }
// The sum of all gold projects must reach them, per rule. They may only go up: a number in
// that file is never lowered, and when the measure is above a threshold the result says so,
// so that the threshold can be raised by hand. A rule that the file names and that no gold
// project measured fails too (a rule cannot lose its gold).
// The questions have a threshold of the same kind, beside the rules (it may be left out):
//   "questions": { "found": 100, "recall": 100 }
// The questions of all gold projects together must reach it; it may only go up too, the
// result says when the measure is above it, and when the file names it while no gold project
// holds a question, that fails as well.

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { generateKey } from '../truth/keys.mjs';
import { initStore } from '../truth/store.mjs';
import { readFolder } from '../work/read.mjs';
import './build.mjs';
import { searchNodes } from './ask.mjs';
import { explainChannels } from './channels.mjs';
import { graphOf } from './graph.mjs';
import { explainFile } from './links.mjs';

export const GOLD_FILE = 'gold.json';
export const GOLD_FORMAT = 1;
export const THRESHOLDS_FILE = 'thresholds.json';
export const THRESHOLDS_FORMAT = 1;

const LIST_MAX = 200;
export const QUESTIONS_MAX = 200; // questions of one gold file
export const QUESTION_ROWS = 500; // rows one question looks at (the largest limit of a search)
// The gate of a question: the scratch store is the measure's own, read by the key made for
// this one run, and every other number of the measure is read from its graph directly too.
const OPEN_GATE = Object.freeze({ nodes: (list) => list, path: () => true, paths: (list) => list });
// The line of the scratch store the project is read to: a side line of the key that reads.
// (A guarded line such as main would hold the change for the vote of a second person.)
const LINE = 'gold';

function readJson(file, what) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    fail('UNKNOWN', `there is no ${what} at ${file}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    return fail('USAGE', `${file} is not readable as JSON (${err.message})`);
  }
}

// "src/auth.js::User.login" -> { path, qual }; "src/auth.js" -> the file.
function placeOf(text, file) {
  if (typeof text !== 'string' || text === '') fail('USAGE', `${file}: a link names its ends as PATH::NAME`);
  const cut = text.indexOf('::');
  return cut < 0 ? { path: text, qual: '' } : { path: text.slice(0, cut), qual: text.slice(cut + 2) };
}

const placeText = (p) => (p.qual ? `${p.path}::${p.qual}` : p.path);
const pairKey = (l) => `${placeText(l.from)}\n${l.kind}\n${placeText(l.to)}`;
const linkKey = (l) => `${pairKey(l)}\n${l.rule}`;
const shown = (l) => ({ from: placeText(l.from), to: placeText(l.to), kind: l.kind, rule: l.rule || null });
const percent = (part, whole) => (whole > 0 ? Math.floor((part * 100) / whole) : null);

// The questions of a gold file: [] when it has none.
function questionsOf(items, file) {
  if (items === undefined || items === null) return [];
  if (!Array.isArray(items)) fail('USAGE', `${file}: "questions" is a list of { "q": "the words", "loose": true or false, "find": ["PATH::NAME", …], "within": N }`);
  if (items.length > QUESTIONS_MAX) fail('USAGE', `${file}: give at most ${QUESTIONS_MAX} questions in one gold file`);
  return items.map((item, k) => {
    const which = `question ${k + 1}`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('USAGE', `${file}: ${which} is { "q": "the words", "loose": true or false, "find": ["PATH::NAME", …], "within": N }`);
    const q = typeof item.q === 'string' ? item.q.trim() : '';
    if (!q || q.length > 4096) fail('USAGE', `${file}: ${which} needs "q", the words of the search (at most 4096 characters)`);
    if (item.loose !== undefined && typeof item.loose !== 'boolean') fail('USAGE', `${file}: ${which}: "loose" is true or false (true: any of the words may match, as search --loose)`);
    if (!Array.isArray(item.find) || !item.find.length || item.find.length > LIST_MAX) fail('USAGE', `${file}: ${which} needs "find", a list of 1 to ${LIST_MAX} places (PATH::NAME, or PATH for a file) that the search must bring back`);
    const find = [];
    for (const p of item.find) {
      const text = placeText(placeOf(p, file));
      if (!find.includes(text)) find.push(text);
    }
    if (item.within !== undefined && !(Number.isSafeInteger(item.within) && item.within >= 1 && item.within <= QUESTION_ROWS)) fail('USAGE', `${file}: ${which}: "within" is a whole number from 1 to ${QUESTION_ROWS}: the places must come back within the first so many rows`);
    return { q, loose: item.loose === true, find, within: item.within === undefined ? null : item.within };
  });
}

export function readGold(folder) {
  const file = path.join(folder, GOLD_FILE);
  const gold = readJson(file, 'gold file');
  if (!gold || typeof gold !== 'object' || gold.format !== GOLD_FORMAT) fail('BAD_FORMAT', `${file} is not a gold file of format ${GOLD_FORMAT}`);
  const questions = questionsOf(gold.questions, file);
  const list = (items, needRule) => {
    if (!Array.isArray(items)) fail('USAGE', `${file}: "must" and "mustNot" are lists`);
    return items.map((item) => {
      if (!item || typeof item !== 'object' || typeof item.kind !== 'string') fail('USAGE', `${file}: a link is { from, to, kind, rule }`);
      if (needRule && typeof item.rule !== 'string') fail('USAGE', `${file}: a link that must be found names the rule that must find it`);
      return { from: placeOf(item.from, file), to: placeOf(item.to, file), kind: item.kind, rule: typeof item.rule === 'string' ? item.rule : null };
    });
  };
  return { name: typeof gold.name === 'string' ? gold.name : path.basename(folder), must: list(gold.must || [], true), mustNot: list(gold.mustNot || [], false), questions };
}

// The gold projects of a folder: the folder itself, or the folders in it that hold gold.json.
export function goldProjects(folder) {
  let names;
  try {
    names = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    fail('UNKNOWN', `there is no folder ${folder}`);
  }
  if (names.some((e) => e.isFile() && e.name === GOLD_FILE)) return [folder];
  const out = [];
  for (const e of names) if (e.isDirectory() && fs.existsSync(path.join(folder, e.name, GOLD_FILE))) out.push(path.join(folder, e.name));
  if (!out.length) fail('UNKNOWN', `${folder} holds no gold project: neither ${GOLD_FILE} nor a folder with one`);
  return out.sort();
}

// -> { rules: Map rule -> { precision, recall }, questions: { found, recall } | null }
export function readThresholdsFile(file) {
  const t = readJson(file, 'thresholds file');
  if (!t || typeof t !== 'object' || t.format !== THRESHOLDS_FORMAT || !t.rules || typeof t.rules !== 'object') fail('BAD_FORMAT', `${file} is not a thresholds file of format ${THRESHOLDS_FORMAT}`);
  const ok = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 100;
  const rules = new Map();
  for (const [rule, v] of Object.entries(t.rules)) {
    if (!v || !ok(v.precision) || !ok(v.recall)) fail('USAGE', `${file}: the rule "${rule}" needs a precision and a recall, each a whole number from 0 to 100`);
    rules.set(rule, { precision: v.precision, recall: v.recall });
  }
  let questions = null;
  if (t.questions !== undefined) {
    const v = t.questions;
    if (!v || typeof v !== 'object' || !ok(v.found) || !ok(v.recall)) fail('USAGE', `${file}: "questions" needs "found" (the share of the questions that found all their places) and "recall" (the share of the places found), each a whole number from 0 to 100`);
    questions = { found: v.found, recall: v.recall };
  }
  return { rules, questions };
}

export function readThresholds(file) {
  return readThresholdsFile(file).rules;
}

// Copies the files of a project into a new folder, without its gold file.
function copyProject(from, to) {
  const walk = (dirFrom, dirTo, top) => {
    fs.mkdirSync(dirTo, { recursive: true });
    for (const e of fs.readdirSync(dirFrom, { withFileTypes: true })) {
      if (top && e.name === GOLD_FILE) continue;
      const a = path.join(dirFrom, e.name);
      const b = path.join(dirTo, e.name);
      if (e.isDirectory()) walk(a, b, false);
      else if (e.isFile()) fs.copyFileSync(a, b);
    }
  };
  walk(from, to, true);
}

function emptyFolder(dir, what) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) fail('EXISTS', `${what} ${dir} is not empty; the measure works in a new or empty folder`);
  fs.mkdirSync(dir, { recursive: true });
}

// Measures one gold project. `temp`: a new or empty folder of its own.
export function measureProject(folder, temp, opts = {}) {
  if (!Number.isSafeInteger(opts.now)) fail('USAGE', 'a measure needs the time of its run');
  const gold = readGold(folder);
  emptyFolder(temp, 'the temp folder');
  const project = path.join(temp, 'project');
  copyProject(folder, project);
  const { signer } = generateKey();
  const store = initStore(path.join(temp, 'store'), { name: 'gold measure', cls: 'code', owner: signer.publicKey, time: opts.now });
  try {
    const report = readFolder(store, project, { signer, ref: LINE, reason: 'a gold project is read to be measured', now: opts.now, gitignore: false });
    if (report.held.length || report.skipped.length) {
      const first = report.held[0] || report.skipped[0];
      fail('USAGE', `the gold project ${gold.name} was not read whole: ${first.path} (${first.why}). A gold project holds only plain files the store takes`);
    }
    if (report.state !== 'landed') fail('FAULT', `the gold project ${gold.name} did not land in its scratch store (${report.state})`);
    const view = graphOf(store, LINE);
    const files = view.files();

    // What the graph found.
    const found = new Map(); // linkKey -> link
    const unresolved = {};
    let nodes = 0;
    const tally = (into, counts) => {
      for (const [k, n] of Object.entries(counts)) if (n) into[k] = (into[k] || 0) + n;
    };
    for (const file of files) {
      const inFile = view.inFile(file);
      nodes += inFile.length;
      for (const node of inFile) {
        for (const l of view.out(node.id)) {
          if (l.rule === 'contains') continue;
          const to = view.node(l.to);
          if (!to) continue;
          const link = { from: { path: node.path, qual: node.qual }, to: { path: to.path, qual: to.qual }, kind: l.kind, rule: l.rule, how: l.how, score: l.score };
          found.set(linkKey(link), link);
        }
      }
      const reading = view.reading(file);
      if (reading) tally(unresolved, explainFile(view, file, reading).unresolved);
    }
    const unmatched = {};
    tally(unmatched, explainChannels(view, files).unmatched);

    // Against the gold.
    const rules = new Map();
    const ruleOf = (name) => {
      if (!rules.has(name)) rules.set(name, { rule: name, how: null, score: null, found: 0, right: 0, wanted: 0, hit: 0 });
      return rules.get(name);
    };
    const wanted = new Map(gold.must.map((l) => [linkKey(l), l]));
    const unknown = [];
    for (const l of [...gold.must, ...gold.mustNot]) {
      for (const p of [l.from, l.to]) if (view.idAt(p.path, p.qual) === null && !unknown.includes(placeText(p))) unknown.push(placeText(p));
    }
    const missing = [];
    for (const [key, l] of wanted) {
      const r = ruleOf(l.rule);
      r.wanted += 1;
      if (found.has(key)) r.hit += 1;
      else missing.push(shown(l));
    }
    const extra = [];
    for (const [key, l] of found) {
      const r = ruleOf(l.rule);
      r.how = l.how;
      r.score = l.score;
      r.found += 1;
      if (wanted.has(key)) r.right += 1;
      else extra.push(shown(l));
    }
    const forbidden = [];
    for (const no of gold.mustNot) {
      for (const l of found.values()) if (pairKey(l) === pairKey(no) && (no.rule === null || no.rule === l.rule)) forbidden.push(shown(l));
    }

    // The questions: the real search, as `orchard search` asks it.
    for (const qn of gold.questions) {
      for (const p of qn.find) {
        const at = placeOf(p, GOLD_FILE);
        if (view.idAt(at.path, at.qual) === null && !unknown.includes(p)) unknown.push(p);
      }
    }
    const questions = gold.questions.map((qn) => askQuestion(view, qn));
    return {
      name: gold.name,
      files: files.length,
      nodes,
      links: found.size,
      rules: [...rules.values()].sort((a, b) => (a.rule < b.rule ? -1 : 1)).map((r) => ({ ...r, precision: percent(r.right, r.found), recall: percent(r.hit, r.wanted) })),
      missing: missing.slice(0, LIST_MAX),
      extra: extra.slice(0, LIST_MAX),
      forbidden: forbidden.slice(0, LIST_MAX),
      unknown: unknown.slice(0, LIST_MAX),
      unresolved,
      unmatched,
      ...(questions.length ? { questions: questionSum(questions), asked: questions } : {}),
    };
  } finally {
    store.close();
  }
}

// One question of a gold file, asked of the graph of the scratch store with the options of
// `orchard search` (byWords, byText, and loose when the question is loose).
//   -> { q, loose, within, find, found: [place], missing: [place], rows: { place: row number
//        (1 = the first row) }, stopped, words, ok }
function askQuestion(view, qn) {
  const got = searchNodes(view, OPEN_GATE, { q: qn.q, limit: qn.within || QUESTION_ROWS, byWords: true, byText: true, lazyPlaces: true, ...(qn.loose ? { loose: true } : {}) });
  const rowOf = new Map();
  got.rows.forEach((r, k) => {
    const place = r.node.qual ? `${r.node.path}::${r.node.qual}` : r.node.path;
    if (!rowOf.has(place)) rowOf.set(place, k + 1);
  });
  const found = qn.find.filter((p) => rowOf.has(p));
  const missing = qn.find.filter((p) => !rowOf.has(p));
  const rows = {};
  for (const p of found) rows[p] = rowOf.get(p);
  return { q: qn.q, loose: qn.loose, within: qn.within, find: qn.find, found, missing, rows, stopped: got.stopped === true, words: got.words, ok: missing.length === 0 };
}

// The numbers of a list of asked questions: how many found all their places, and the recall
// of the places (whole percent, rounded down; null when there is nothing to count).
function questionSum(asked) {
  const s = { asked: asked.length, allFound: 0, wanted: 0, hit: 0 };
  for (const a of asked) {
    if (a.ok) s.allFound += 1;
    s.wanted += a.find.length;
    s.hit += a.found.length;
  }
  return { ...s, found: percent(s.allFound, s.asked), recall: percent(s.hit, s.wanted) };
}

// Measures every gold project of a folder, sums the rules, and judges the sum.
//   opts.thresholds   the thresholds file (default: thresholds.json in the folder, or beside
//                     it when the folder is one gold project; none there: nothing is judged)
export function measureGold(folder, temp, opts = {}) {
  const dirs = goldProjects(folder);
  emptyFolder(temp, 'the temp folder');
  const projects = dirs.map((dir, k) => measureProject(dir, path.join(temp, `p${k + 1}`), { now: opts.now }));

  const sum = new Map();
  for (const p of projects) {
    for (const r of p.rules) {
      const s = sum.get(r.rule) || { rule: r.rule, how: null, score: null, found: 0, right: 0, wanted: 0, hit: 0 };
      s.how = s.how || r.how;
      s.score = s.score === null ? r.score : s.score;
      for (const k of ['found', 'right', 'wanted', 'hit']) s[k] += r[k];
      sum.set(r.rule, s);
    }
  }
  const rules = [...sum.values()].sort((a, b) => (a.rule < b.rule ? -1 : 1)).map((r) => ({ ...r, precision: percent(r.right, r.found), recall: percent(r.hit, r.wanted) }));

  let file = opts.thresholds || null;
  if (!file) {
    const single = dirs.length === 1 && dirs[0] === folder;
    const guess = path.join(single ? path.dirname(folder) : folder, THRESHOLDS_FILE);
    if (fs.existsSync(guess)) file = guess;
  }
  const below = [];
  const above = [];
  const notJudged = [];
  // The questions of all gold projects together (none: nothing of this is in the result).
  const allAsked = projects.flatMap((p) => p.asked || []);
  const questions = allAsked.length ? questionSum(allAsked) : null;
  const questionsBelow = [];
  const questionsAbove = [];
  let questionsJudged = false;
  if (file) {
    const both = readThresholdsFile(file);
    const thresholds = both.rules;
    if (both.questions) {
      questionsJudged = true;
      const whole = dirs.length > 1 || dirs[0] !== folder || Boolean(opts.thresholds);
      for (const what of ['found', 'recall']) {
        const got = questions ? questions[what] : null;
        if (got === null) {
          // No question was asked: the whole set must hold questions once the file names a threshold.
          if (whole) questionsBelow.push({ what, have: null, need: both.questions[what] });
        } else if (got < both.questions[what]) questionsBelow.push({ what, have: got, need: both.questions[what] });
        else if (got > both.questions[what]) questionsAbove.push({ what, have: got, need: both.questions[what] });
      }
    }
    const whole = dirs.length > 1 || dirs[0] !== folder || Boolean(opts.thresholds);
    for (const [rule, need] of thresholds) {
      const have = rules.find((r) => r.rule === rule);
      if (!have) {
        // One project alone need not hold every rule; the whole set must.
        if (whole) below.push({ rule, what: 'measured', have: null, need: null });
        continue;
      }
      for (const what of ['precision', 'recall']) {
        const got = have[what];
        if (got === null) {
          if (whole) below.push({ rule, what, have: null, need: need[what] });
        } else if (got < need[what]) below.push({ rule, what, have: got, need: need[what] });
        else if (got > need[what]) above.push({ rule, what, have: got, need: need[what] });
      }
    }
    for (const r of rules) if (!thresholds.has(r.rule)) notJudged.push(r.rule);
  }
  const forbidden = projects.reduce((n, p) => n + p.forbidden.length, 0);
  // A gold set without questions and a thresholds file without them: the result of before.
  const asked = questions || questionsJudged ? { questions: { ...(questions || { asked: 0, allFound: 0, wanted: 0, hit: 0, found: null, recall: null }), judged: questionsJudged, below: questionsBelow, above: questionsAbove } } : {};
  return { folder, thresholds: file, projects, rules, below, above, notJudged, forbidden, ...asked, ok: forbidden === 0 && below.length === 0 && questionsBelow.length === 0 };
}
