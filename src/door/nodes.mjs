// The door of the graph: the one act of a person's correction, and
// the asks that read the state of the graph on the server.
//
//   node-match { a, b, same, why }     a person says that two pieces are the same one, or are
//                                      not (truth/nodes.mjs says what a place is). Signed by a
//                                      builder with their own key who may write BOTH files;
//                                      never by the key of an AI actor or a machine.
//
//   nodes.corrections { path? }        the corrections in force; a correction is shown only
//                                      when the asker may read both of its files
//   graph.status { line? }             where the index of a line stands, and how big the
//                                      graph is against the truth
//   graph.build { line?, rebuild? }    brings the index of a line up to its head; with
//                                      rebuild (the owner or an admin) it is built from nothing
//
// The numbers of graph.status and graph.build count the whole store. What an asker may not
// read is never counted for them, so both are answered only to a key that reads the store
// as a whole (wholeStore below), and only for a line the asker may read (readableLine).
//
// THE GRAPH BEHIND THE DOOR. The layer `graph` stands above the door, so no file of the
// door can import it. The build of the graph hands itself in when it is loaded
// (graph/build.mjs calls setGraphServer), and every ask that reads the graph takes it from
// graphServer(): { graphOf, pointOf, buildGraph, graphStatus }. The asks of the knowledge base
// (door/knowledge.mjs) get the graph the same way. A process that answers asks without the
// command table imports src/graph/build.mjs once.

import { fail } from '../base/errors.mjs';
import { corrections, placeKey, placeProblem } from '../truth/nodes.mjs';
import { checkRefName } from '../truth/refs.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { plainWords } from './door.mjs';
import { checkWrite } from './reading.mjs';

// ── the graph, handed in by the layer above ──────────────────────────────────

let server = null;

// Called once by graph/build.mjs. api: { graphOf, pointOf, buildGraph, graphStatus }.
export function setGraphServer(api) {
  for (const name of ['graphOf', 'pointOf', 'buildGraph', 'graphStatus']) {
    if (!api || typeof api[name] !== 'function') fail('FAULT', `the graph hands in "${name}"`);
  }
  server = Object.freeze({ ...api });
}

// The graph of this process when it is loaded, else null. For a part of the door that must
// tell the graph something and must not fail when no graph is loaded: a hide tells it to
// drop what was read from the hidden content at once.
export function graphIfLoaded() {
  return server;
}

// The graph of this process, or a refusal that says what is missing.
export function graphServer() {
  if (!server) fail('FAULT', 'the build of the graph is not loaded in this program (src/graph/build.mjs is imported by whatever answers asks about the graph)');
  return server;
}

// ── the correction ───────────────────────────────────────────────────────────

function placeOf(ctx, value, what) {
  const problem = placeProblem(value);
  if (problem) fail('USAGE', `${what}: ${problem}`);
  const [path, qual] = value;
  plainWords(path, `the path of ${what}`, ctx.store);
  if (qual) plainWords(qual, `the name of ${what}`, ctx.store);
  // A correction moves the identity of a piece of a file: it is for a person who may write
  // that file.
  checkWrite(ctx.store, ctx.who, path, ctx.now);
  return { path, qual };
}

defineAct('node-match', {
  log: 'nodes',
  fields: ['a', 'b', 'same', 'why'],
  by: 'builder',
  run(ctx) {
    const a = placeOf(ctx, ctx.payload.a, 'the first piece');
    const b = placeOf(ctx, ctx.payload.b, 'the second piece');
    if (placeKey(a.path, a.qual) === placeKey(b.path, b.qual)) fail('USAGE', 'the two pieces are one place; name the place the piece was at and the place it is at now');
    if (typeof ctx.payload.same !== 'boolean') fail('USAGE', 'a correction says whether the two pieces are the same one (true) or are not (false)');
    ctx.contentId(ctx.payload.why, 'the reason of the correction');
    return { result: { a, b, same: ctx.payload.same } };
  },
});

// ── the asks ─────────────────────────────────────────────────────────────────

const lineOf = (args) => {
  const line = args.line === undefined || args.line === null ? 'main' : args.line;
  return checkRefName(line);
};

// The line is judged before anything of it is said: a private line of another person
// (door/lines.mjs) is a line that is not there, and a change id is no line. (The same
// judgment as lineFor of graph/graph.mjs, which the door cannot import.)
function readableLine(ctx, args) {
  const line = lineOf(args);
  if (/^c_[0-9a-f]{64}$/.test(line) || !ctx.may({ kind: 'line', id: line })) fail('UNKNOWN', `there is no line named "${line}"`);
  return line;
}

// "Reads the store as a whole": the same judgment as for the records of a clone
// (door/remote.mjs wholeStore). The point of the store alone is not enough: it is read by
// every key that holds any right in the store, also a right on one folder, and the numbers
// below count every file. So the whole store is asked of the one read check as a content
// with no folder, which only a right on the whole store opens. (The admin side, the owner,
// an admin and the auditor, reaches these numbers by its role, as it reaches the records.)
const isAdminSide = (who) => who.kind === 'person' && (who.roles.includes('owner') || who.roles.includes('admin') || who.roles.includes('auditor'));
function wholeStore(ctx) {
  ctx.read({ kind: 'store', id: ctx.store.id });
  if (isAdminSide(ctx.who)) return;
  if (!ctx.may({ kind: 'content', id: ctx.store.id })) fail('NOT_ALLOWED', `the key "${ctx.who.name}" may read a part of this store, not the whole; the state of the graph counts every file of the store. Ask the graph about your own folders instead (orchard search --under FOLDER)`);
}

defineAsk('nodes.corrections', {
  run(ctx, args) {
    const only = typeof args.path === 'string' && args.path ? args.path : null;
    const found = corrections(ctx.store).filter((c) => !only || c.a.path === only || c.b.path === only);
    // The one read check, before anything is counted: a correction names two files.
    const paths = [...new Set(found.flatMap((c) => [c.a.path, c.b.path]))];
    const mine = new Set(ctx.filter(paths.map((path) => ({ kind: 'file', id: path, pathOnly: true }))).map((p) => p.id));
    const rows = found
      .filter((c) => mine.has(c.a.path) && mine.has(c.b.path))
      .map((c) => ({ id: c.id, a: c.a, b: c.b, same: c.same, person: ctx.register.personOf(c.who), at: c.at }));
    return { rows };
  },
});

defineAsk('graph.status', {
  run(ctx, args) {
    wholeStore(ctx);
    const line = readableLine(ctx, args);
    return graphServer().graphStatus(ctx.store, line);
  },
});

defineAsk('graph.build', {
  by: 'person',
  run(ctx, args) {
    const rebuild = args.rebuild === true;
    wholeStore(ctx);
    const line = readableLine(ctx, args);
    if (rebuild && ctx.who.id !== ctx.register.owner && !ctx.who.roles.includes('admin')) fail('NOT_ALLOWED', 'the graph is built again from nothing by the owner or an admin');
    const helpers = args.helpers;
    if (helpers !== undefined && helpers !== null && !(Number.isSafeInteger(helpers) && helpers >= 0 && helpers <= 32)) fail('USAGE', '--helpers is a whole number from 0 to 32 (0: no helpers)');
    return graphServer().buildGraph(ctx.store, line, { rebuild, helpers: helpers === null ? undefined : helpers });
  },
});
