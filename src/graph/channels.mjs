// Links across layers: an HTTP call to its route, a route to its handler, SQL
// to its table, an event that is emitted to its listeners, a key that is written to its
// readers, the order of middleware.
//
//   resolveChannels(view, changedPaths) -> [link]            what graph/build.mjs calls
//   explainChannels(view, paths)        -> { links, unmatched }
//                                          the same links, and the count of the channel
//                                          points of those files that found no other end
//                                          (graph/measure.mjs prints them)
//   CHANNEL_SCORES                      the score of each rule
//
// ── THE CONTRACT WITH THE BUILD ──────────────────────────────────────────────
//
//   view          the view of the line at its head (graph/graph.mjs). Nodes, names,
//                 readings and view.refPaths are complete.
//   changedPaths  [path]: files of the line whose links across layers must be worked out again
//
//   Returns EVERY link across layers that has at least one end in a node of one of the
//   changed paths, in both directions, and no other link:
//     { kind, from, to, how: 'inferred', score, evidence: [{ path, line }], rule }
//
// ── THE RULES (all how: 'inferred') ──────────────────────────────────────────
//
//   rule               kind         from -> to                              score
//   http-route-match   requests     the piece of an http-call -> the piece    90
//                                   of a route with the same method and the
//                                   same path, part for part
//   http-route-param   requests     the same, where a part of the ROUTE is    75
//                                   a parameter (":id", "{id}", "<id>",
//                                   "<int:id>"): it stands for any one part
//                                   of the call; or the route takes every
//                                   method (ALL)
//   route-handler      handles      the piece of a route -> the piece its     95
//                                   handler name stands for in the file of
//                                   the route (graph/links.mjs: the same
//                                   file first, then what it imports)
//   sql-table-match    queries      the piece a table is read or written      85
//                                   in -> the piece of the CREATE TABLE of
//                                   that name (letter case not counted)
//   event-name-match   emits        the piece that emits an event -> the      60
//                                   piece that listens to the same name
//   key-name-match     writes-key   the piece that writes a key -> the        60
//                                   piece that reads the same key of a
//                                   store of the same name (localStorage to
//                                   localStorage, cache to cache)
//   middleware-order   runs-before  a piece of middleware -> the piece of     70
//                                   each route the same server of the same
//                                   file takes after it (JavaScript: the
//                                   routes written below it; Python: every
//                                   route of that server, and never for
//                                   after_request or teardown_request)
//
// THE SCORES. A constant per rule. Each was measured on small hand-written gold projects
// (`orchard graph measure FOLDER`): no rule made a wrong link there, so the measure
// alone would say 100 for all of them. Two small projects cannot carry that, so a score is
// the measured precision cut down to what the kind of evidence can carry: a name that is
// resolved through the scope of a file (95), an address written out in full on both ends
// (90), a table name (85), an address with a parameter (75), an order read off one file
// (70), a bare name shared by two places that may be two different buses or stores (60).
// A score may be raised when a larger gold project shows it; the file thresholds.json of a folder of gold projects
// holds the precision and the recall each rule must keep.
//
// AN EVENT AND A KEY HAVE NO NODE. So "emits" goes from the emitter to each listener, and
// "writes-key" from the writer to each reader. The kinds 'listens' and 'reads-key' of the
// design are not made: they would be the same links the other way round.
//
// THE RULE THAT KEEPS A BUILD FROM NOTHING EQUAL TO THE STEP-BY-STEP ONE: whether a link
// between two nodes is there, and what it says, depends ONLY on the readings of the two
// files it joins (and, for a handler and a piece of middleware, on the nodes that carry
// its name). So: every route that fits a call gets a link (never "the best one"), and a
// middleware-order link is made only to the routes of the file that says the order: the
// order of two pieces of middleware that both stand in OTHER files is not a link (neither
// end would be in the file that says it, and the build could not take it away again).
//
// WHAT IS NOT MATCHED, ON PURPOSE:
//   - a route under a prefix that another file gives it (`app.use('/api', router)`,
//     a blueprint with url_prefix): the two addresses are not the same text;
//   - a route with a wildcard ("*"), a path made of parts that are put together;
//   - a part of a CALL that is filled in ("/users/{id}" from a template) against a route
//     part that is written out ("/users/me"): only a parameter of the route stands for
//     any part;
//   - a table name with a schema against one without ("public.users" and "users");
//   - a key of two stores with different names, an event by anything but its name;
//   - the middleware a route names for itself between its path and its handler.
//
// HOW THE OTHER END IS FOUND without reading the whole project: view.refPaths(name) gives
// the files that hold a ref with that name. Only for an address with a parameter are the
// files that hold a route (or an http-call) at all read, once per call.
//
// It is a pure function of the view: no time, no order of arrival, nothing kept between
// two calls.

import { scopeOf } from './links.mjs';
import { lastSegment } from './reader/tokens.mjs';

export const CHANNEL_SCORES = Object.freeze({
  'http-route-match': 90,
  'http-route-param': 75,
  'route-handler': 95,
  'sql-table-match': 85,
  'event-name-match': 60,
  'key-name-match': 60,
  'middleware-order': 70,
});

const EVIDENCE_MAX = 3;
const RUNS_AFTER = /\b(?:after_request|after_app_request|teardown_request|teardown_appcontext)\b/;

// "POST /api/users/:id" -> { method: 'POST', parts: ['', 'api', 'users', ':id'] }
function addressOf(name) {
  const cut = name.indexOf(' ');
  if (cut <= 0) return null;
  return { method: name.slice(0, cut).toUpperCase(), parts: name.slice(cut + 1).split('/') };
}

const isParameter = (part) => /^:[A-Za-z_]\w*$/.test(part) || /^\{[^{}/]+\}$/.test(part) || /^<[^<>/]+>$/.test(part);

function hasParameter(name) {
  const a = addressOf(name);
  return Boolean(a) && (a.method === 'ALL' || a.parts.some(isParameter));
}

// Does a call fit a route? -> 'http-route-match' | 'http-route-param' | null
function fit(callName, routeName) {
  const call = addressOf(callName);
  const route = addressOf(routeName);
  if (!call || !route || call.parts.length !== route.parts.length) return null;
  let wide = false;
  if (call.method !== route.method) {
    if (route.method !== 'ALL') return null;
    wide = true;
  }
  for (let k = 0; k < route.parts.length; k++) {
    if (isParameter(route.parts[k])) {
      if (call.parts[k] === '') return null;
      wide = true;
    } else if (route.parts[k] !== call.parts[k]) return null;
  }
  return wide ? 'http-route-param' : 'http-route-match';
}

// The store a key is read from or written to: the last part of its receiver, in lower case.
const storeOf = (ref) => (lastSegment(ref.on) || '').toLowerCase();

export function explainChannels(view, paths) {
  const changed = new Set(Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []);
  const unmatched = { 'http-call': 0, sql: 0, 'event-emit': 0, 'key-read': 0, handler: 0, middleware: 0 };
  const made = new Map();

  // a, b: { path, qual }; evidence: [{ path, line }]
  const add = (kind, a, b, rule, evidence) => {
    if (!changed.has(a.path) && !changed.has(b.path)) return;
    const from = view.idAt(a.path, a.qual) || view.idAt(a.path, '');
    const to = view.idAt(b.path, b.qual) || view.idAt(b.path, '');
    if (!from || !to || from === to) return;
    const key = `${kind}\n${from}\n${to}\n${rule}`;
    let link = made.get(key);
    if (!link) {
      link = { kind, from, to, how: 'inferred', score: CHANNEL_SCORES[rule], evidence: [], rule };
      made.set(key, link);
    }
    for (const e of evidence) {
      if (link.evidence.length >= EVIDENCE_MAX) break;
      if (!link.evidence.some((x) => x.path === e.path && x.line === e.line)) link.evidence.push({ path: e.path, line: e.line });
    }
  };
  const end = (path, ref) => ({ path, qual: ref.from });
  const at = (path, ref) => ({ path, line: ref.line });

  // Every ref of one kind in the files that hold a ref with this name.
  const refsNamed = (name, kind) => {
    const out = [];
    for (const path of view.refPaths(name)) {
      const reading = view.reading(path);
      if (!reading) continue;
      for (const ref of reading.refs) if (ref.kind === kind) out.push({ path, ref });
    }
    return out;
  };
  // Every ref of one kind in the whole line: read once, and only when an address with a
  // parameter needs it.
  const allOf = (kind) => {
    const out = [];
    for (const path of view.refPaths(`#${kind}`)) {
      const reading = view.reading(path);
      if (!reading) continue;
      for (const ref of reading.refs) if (ref.kind === kind) out.push({ path, ref });
    }
    return out;
  };
  let wideRoutes = null;
  let everyCall = null;

  const callToRoutes = (path, call) => {
    const seen = new Set();
    let n = 0;
    const tryRoute = (other) => {
      const mark = `${other.path}\n${other.ref.from}\n${other.ref.name}`;
      if (seen.has(mark)) return;
      seen.add(mark);
      const rule = fit(call.name, other.ref.name);
      if (!rule) return;
      n += 1;
      add('requests', end(path, call), end(other.path, other.ref), rule, [at(path, call), at(other.path, other.ref)]);
    };
    for (const other of refsNamed(call.name, 'route')) tryRoute(other);
    if (!wideRoutes) wideRoutes = allOf('route').filter((x) => hasParameter(x.ref.name));
    for (const other of wideRoutes) tryRoute(other);
    if (n === 0) unmatched['http-call'] += 1;
  };

  const routeToCalls = (path, route) => {
    const seen = new Set();
    const tryCall = (other) => {
      const mark = `${other.path}\n${other.ref.from}\n${other.ref.name}\n${other.ref.line}`;
      if (seen.has(mark)) return;
      seen.add(mark);
      const rule = fit(other.ref.name, route.name);
      if (rule) add('requests', end(other.path, other.ref), end(path, route), rule, [at(other.path, other.ref), at(path, route)]);
    };
    for (const other of refsNamed(route.name, 'http-call')) tryCall(other);
    if (hasParameter(route.name)) {
      if (!everyCall) everyCall = allOf('http-call');
      for (const other of everyCall) tryCall(other);
    }
  };

  // The handler of each route of a file, and the middleware that runs before its routes.
  const handlersAndOrder = (path, reading, count) => {
    const routes = reading.refs.filter((r) => r.kind === 'route');
    const wares = reading.refs.filter((r) => r.kind === 'middleware');
    if (!routes.some((r) => r.as) && !wares.length) return;
    const scope = scopeOf(view, path, reading);
    for (const route of routes) {
      if (!route.as) continue;
      const handler = scope.resolve(route.as, route.from);
      if (handler) add('handles', end(path, route), { path: handler.path, qual: handler.qual }, 'route-handler', [at(path, route), { path: handler.path, line: handler.line }]);
      else if (count) unmatched.handler += 1;
    }
    const everyRoute = reading.language === 'python';
    for (const ware of wares) {
      if (ware.name === '(inline)' || RUNS_AFTER.test(ware.text || '')) continue;
      const piece = scope.resolve(ware.name, '');
      if (!piece) {
        if (count) unmatched.middleware += 1;
        continue;
      }
      for (const route of routes) {
        if ((route.on || '') !== (ware.on || '')) continue;
        if (!everyRoute && route.line <= ware.line) continue;
        add('runs-before', { path: piece.path, qual: piece.qual }, end(path, route), 'middleware-order', [at(path, ware), at(path, route)]);
      }
    }
  };

  const pair = (path, ref, otherKind, same) => {
    const out = [];
    for (const other of refsNamed(ref.name, otherKind)) if (same(other.ref)) out.push(other);
    return out;
  };

  for (const path of changed) {
    const reading = view.reading(path);
    if (!reading || reading.state !== 'read') continue;
    for (const ref of reading.refs) {
      if (ref.kind === 'http-call') callToRoutes(path, ref);
      else if (ref.kind === 'route') routeToCalls(path, ref);
      else if (ref.kind === 'sql') {
        const low = ref.name.toLowerCase();
        const tables = pair(path, ref, 'table', (o) => o.name.toLowerCase() === low);
        for (const o of tables) add('queries', end(path, ref), end(o.path, o.ref), 'sql-table-match', [at(path, ref), at(o.path, o.ref)]);
        if (!tables.length) unmatched.sql += 1;
      } else if (ref.kind === 'table') {
        const low = ref.name.toLowerCase();
        for (const o of pair(path, ref, 'sql', (x) => x.name.toLowerCase() === low)) add('queries', end(o.path, o.ref), end(path, ref), 'sql-table-match', [at(o.path, o.ref), at(path, ref)]);
      } else if (ref.kind === 'event-emit') {
        const listeners = pair(path, ref, 'event-on', (o) => o.name === ref.name);
        for (const o of listeners) add('emits', end(path, ref), end(o.path, o.ref), 'event-name-match', [at(path, ref), at(o.path, o.ref)]);
        if (!listeners.length) unmatched['event-emit'] += 1;
      } else if (ref.kind === 'event-on') {
        for (const o of pair(path, ref, 'event-emit', (x) => x.name === ref.name)) add('emits', end(o.path, o.ref), end(path, ref), 'event-name-match', [at(o.path, o.ref), at(path, ref)]);
      } else if (ref.kind === 'key-write') {
        const store = storeOf(ref);
        for (const o of pair(path, ref, 'key-read', (x) => x.name === ref.name && storeOf(x) === store)) add('writes-key', end(path, ref), end(o.path, o.ref), 'key-name-match', [at(path, ref), at(o.path, o.ref)]);
      } else if (ref.kind === 'key-read') {
        const store = storeOf(ref);
        const writers = pair(path, ref, 'key-write', (x) => x.name === ref.name && storeOf(x) === store);
        for (const o of writers) add('writes-key', end(o.path, o.ref), end(path, ref), 'key-name-match', [at(o.path, o.ref), at(path, ref)]);
        if (!writers.length) unmatched['key-read'] += 1;
      }
    }
    handlersAndOrder(path, reading, true);
  }

  // A file that did not change, and that names a piece of a changed file as the handler of
  // a route or as middleware: its links to that piece are worked out again too.
  const routeFiles = new Set(view.refPaths('#route'));
  const wareFiles = new Set(view.refPaths('#middleware'));
  if (routeFiles.size || wareFiles.size) {
    const naming = new Set();
    for (const path of changed) {
      const reading = view.reading(path);
      if (!reading || reading.state !== 'read') continue;
      const names = new Set();
      for (const piece of reading.pieces) if (piece.kind !== 'file' && piece.parent === null) names.add(piece.name);
      for (const name of names) {
        for (const other of view.refPaths(name)) if (!changed.has(other) && (routeFiles.has(other) || wareFiles.has(other))) naming.add(other);
      }
    }
    for (const path of [...naming].sort()) {
      const reading = view.reading(path);
      if (reading && reading.state === 'read') handlersAndOrder(path, reading, false);
    }
  }

  return { links: [...made.values()], unmatched };
}

export function resolveChannels(view, changedPaths) {
  return explainChannels(view, changedPaths).links;
}
