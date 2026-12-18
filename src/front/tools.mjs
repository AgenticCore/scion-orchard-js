// The tools of the AI tool server ("the same actions as
// tools for an AI agent, with a read-only mode").
//
// One table. Each tool has a name, a one-line description, a JSON schema of its input,
// whether it writes, and its run function. The list an AI tool sees (tools/list) is made from
// this table and from nothing else, and so is the check of the input of every call.
//
// The table holds: reading the store, asking the knowledge graph, and offering a change
// through the one door.
//
//   Graph tools (always there): search, explain, trace, context, affected, impact, note
//   links, note stale. Each is the ask of the command of the same name (front/commands/
//   knowledge.mjs, notes.mjs), sent with the key of the actor (ctx.link.graph), for this
//   store only. The files an answer names are noted as sources of the session.
//   Reading tools (always there): the lines and their heads, the history of a line, the files
//   at a version, one file at a version, what changed between two versions, the versions of
//   one file, the changes that wait for votes, the rules of the store.
//   Writing tools (only with the key of an AI actor, and not in read-only mode): offer a
//   change through the one door (door.propose), and take back a waiting change this actor
//   offered itself (door.withdraw).
//
// Nothing else writes. An AI actor never decides by a vote, never reviews, never releases
//, and this table does not even offer those. What the door does with
// them for the key of an actor: a review is refused (it is given by a person, with their
// own key); a vote is TAKEN, also on the actor's own change, and kept as advice that never
// counts (the rule: truth/proposals.mjs, tally; door/door.mjs, vote). So no
// change lands by an actor's vote.
// No undo, no hide, no key or rule change, no checkout into a folder, no export.
//
// Every answer is bounded in size: a list stops at a count and at a number of bytes and says
// how many more there are; a file is shown in a window of bytes, with a clear word when it was
// cut or is not text. Hidden content is the placeholder of the gate, never its bytes, and the
// id of a hidden content is not shown either: not in a list, and not in a conflict the door
// names in the answer of an offer (the side shows only its state).
//
// EVERY READ OF A TOOL GOES THROUGH THE ONE READ CHECK. A tool
// runs only inside the session of an AI actor (front/session.mjs), and what it reads it
// reads through the link of that session (ctx.link), which asks the server (the ask
// session.read, door/sessions.mjs): the grant of the actor, then the reach of the builder
// behind it, and each read a row of the access log with both names. No tool reads the store
// past that check:
//   ctx.link.read(point, …)   each point must be readable, else the call is refused
//   ctx.link.may(points)      which may be read, asked without a read: for what is counted
//   ctx.link.filter(points)   which may be read, each yes a logged read: for what is shown
// What the actor may not read is not there for it: not shown and not counted. A file that
// was read is noted as a source of the session (ctx.link.source), for the label of what the
// actor keeps in the workspace.
// Three tools came with the session: orchard_session (what the session was handed at its
// start), orchard_board (the board of the builder, read with the grant), and orchard_keep
// (what must be kept goes to the workspace of the builder).
//
// Each tool is also a tool of the Connector "orchard" that a company enters in the register
// (its reviewed definition): "writes: false" here is the mark "reads"
// there and "writes: true" the mark "changes". The session checks both against each other
// before every call; a tool that the reviewed definition does not hold, or holds with the
// other mark, does not run.

// The asks of the knowledge graph and of the notebook are defined where they are loaded.
import '../graph/knowledge.mjs';
import '../graph/notes.mjs';
import { fail } from '../base/errors.mjs';
import { idToBytes, isId } from '../base/hash.mjs';
import { splitPath } from '../base/paths.mjs';
import { propose, withdraw } from '../door/via.mjs';
import { stageBytes, stageReason } from '../door/intake.mjs';
import { makeRequest } from '../door/request.mjs';
import { CARD_PIECES_MAX, CARD_TEXT_MAX } from '../door/sessions.mjs';
import { COLUMNS, boardOf } from '../truth/board.mjs';
import { NAME_REMOVED } from '../truth/card.mjs';
import { show, stateOf } from '../truth/gate.mjs';
import { noticesOf } from '../truth/notices.mjs';
import { showKeyName, showPerson } from '../truth/persons.mjs';
import { encodePacket, openProposals, proposalOf } from '../truth/proposals.mjs';
import { changeOpenTo } from '../door/lines.mjs';
import { privateOwner } from '../truth/lines.mjs';
import { resolveAny } from '../truth/named.mjs';
import { checkRefName, listRefs, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { CLASS_RULE, RULES, isGuarded, rulesOf } from '../truth/rulebook.mjs';
import { changedBetween, history, versionsOf } from '../work/history.mjs';

// The bounds of every answer. An AI tool reads answers into a context of limited size, and a
// store can hold 300,000 files: nothing is handed out without a bound.
export const LIMITS = Object.freeze({
  listBytes: 256 * 1024, // the JSON of the rows of one list answer
  textChars: 1000, // a reason or a note inside a list
  fileBytes: 64 * 1024, // the window of a file, when the call does not say
  fileMost: 256 * 1024, // the largest window of a file
  offerFiles: 500, // files in one offer
  offerBytes: 8 * 1024 * 1024, // the bytes of all files of one offer
  listValues: 100, // values of one setting of the rule book that are shown
});
// As Git: a zero byte in the first 8000 bytes of a file means "not text".
const TEXT_PROBE = 8000;

const when = (ms) => (Number.isSafeInteger(ms) && ms >= 0 ? new Date(ms).toISOString() : null);

// A text inside a list is cut at a number of characters, and says so where it was cut.
export function cutText(text, most = LIMITS.textChars) {
  if (typeof text !== 'string') return null;
  if (text.length <= most) return text;
  let end = most;
  const c = text.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1; // never half of a character
  return `${text.slice(0, end)} [cut here: ${text.length - end} more characters]`;
}

// Who a key is, in the words of the register: its person (for an AI actor its builder, for a
// machine the person who answers for it), the name of the key, and its kind.
// A forgotten person shows as their key id and "name removed", and so does the label of
// their key (the one function that shows a person).
// removed: on a clone, the answer of the server about the persons of these keys (removedOf
// below): a clone holds no log of the forgettings, so the server is asked.
function whoOf(store, keyId, removed = null) {
  const k = keyId ? registerOf(store).get(keyId) : null;
  if (k && removed && Object.hasOwn(removed, k.person)) return { person: removed[k.person], key: NAME_REMOVED, kind: k.kind };
  return k ? { person: showPerson(store, k.person), key: showKeyName(store, k), kind: k.kind } : { key: keyId || null };
}

// For a clone: which persons of these keys show as "name removed", asked of the server in
// one ask. null on a store of this machine.
function removedOf(ctx, keyIds) {
  const register = registerOf(ctx.store);
  return ctx.link.removed(keyIds.map((id) => (id ? register.get(id)?.person : null)));
}

// The text of a content that is a reason or a note: through the gate (a hidden reason is the
// placeholder).
function textOf(store, id) {
  const shown = show(store, id);
  return shown.bytes ? shown.bytes.toString('utf8') : null;
}

// A content as a list shows it: its id, or, when an admin hid it, only that it was hidden.
function contentOf(store, entry) {
  if (!entry) return null;
  const state = stateOf(store, entry.hash);
  if (state === 'hidden' || state === 'purged') return { mode: entry.mode, state };
  if (state === 'ok') return { mode: entry.mode, content: entry.hash };
  // A clone is thin: a content that is not on this machine was not fetched yet (it is
  // fetched when the file is opened). It is not "missing".
  if (state === 'missing' && store.replica) return { mode: entry.mode, content: entry.hash, state: 'not fetched yet', note: 'this clone has not fetched the bytes yet; they are fetched when the file is opened (orchard_file)' };
  return { mode: entry.mode, content: entry.hash, state };
}

// Takes rows from `skip` on and stops at `limit` rows or at the byte bound, whichever comes
// first. Every row is counted, so the answer says how many there are; only the rows that are
// shown are worked out (map).
function page(rows, skip, limit, map) {
  const items = [];
  let total = 0;
  let bytes = 0;
  let full = false;
  for (const row of rows) {
    total += 1;
    if (total <= skip || full) continue;
    if (items.length >= limit) {
      full = true;
      continue;
    }
    const item = map(row);
    const size = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (bytes + size > LIMITS.listBytes && items.length > 0) {
      full = true;
      continue;
    }
    items.push(item);
    bytes += size;
  }
  const next = skip + items.length;
  return { total, skip, shown: items.length, ...(next < total ? { more: total - next, next_skip: next } : {}), items };
}

// ── The one read check ──────────────────────────────────────────────────────
// The points a tool reads (door/reading.mjs says what a point is).

const storePoint = (store) => ({ kind: 'store', id: store.id });
const filePoint = (path) => ({ kind: 'file', id: path });
// The paths of one row that are judged: a change or an offer of thousands of files is
// judged by its first ones.
const MAX_ROW_PATHS = 200;

// THE VERSION A TOOL IS GIVEN: a line name, a named version or a change id, the same three
// words the commands take (truth/named.mjs resolveAny). A private line of another person (a
// shelf, the side line of an AI actor or of an automation), and a change that stands only on
// such a line, are not there for this actor: answered just as a word that names nothing.
// The person is the builder behind the actor, as in the commands (front/commands/kit.mjs
// changeShown).
const CHANGE_WORD = /^c_[0-9a-f]{64}$/;
function versionOf(ctx, word) {
  const { store } = ctx;
  const notThere = () => fail('UNKNOWN', CHANGE_WORD.test(word) ? `there is no change ${word}` : `there is no line, named version or change "${String(word).slice(0, 80)}"`);
  const mine = (name) => {
    const owner = privateOwner(String(name));
    return owner === null || owner === ctx.person;
  };
  if (!mine(word)) notThere();
  const id = resolveAny(store, word);
  if (!changeOpenTo(store, (point) => mine(point.id), id)) notThere();
  return id;
}

// A page of rows of which each stands for one point (a file): the rows the actor may not
// read are taken out before anything is counted (asked without a read), and the rows that
// are shown are read (each a row of the access log).
function pageRead(ctx, rows, skip, limit, pointOf, map) {
  const all = [...rows];
  const yes = ctx.link.may(all.map(pointOf));
  const readable = all.filter((_, i) => yes[i]);
  const points = [];
  const out = page(readable, skip, limit, (row) => {
    points.push(pointOf(row));
    return map(row);
  });
  const read = ctx.link.filter(points);
  if (read.every(Boolean)) return out;
  // (A right that was taken away between the two looks: the row is not shown.)
  const items = out.items.filter((_, i) => read[i]);
  return { ...out, shown: items.length, items };
}

// ── The input of a call ─────────────────────────────────────────────────────
// The schema of each tool is the one the AI tool is shown, and the one every call is checked
// against: a small part of JSON schema (object, array, string, integer, boolean; required,
// enum, lengths, ranges; no field the tool does not name).

export function checkInput(schema, value, where = 'the input') {
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('USAGE', `${where} must be an object`);
    const props = schema.properties || {};
    for (const name of schema.required || []) if (value[name] === undefined) fail('USAGE', `${where} needs "${name}"`);
    for (const [name, inner] of Object.entries(value)) {
      if (!Object.hasOwn(props, name)) fail('USAGE', `${where} holds "${cutText(name, 40)}", which this tool does not take; it takes: ${Object.keys(props).join(', ') || 'nothing'}`);
      checkInput(props[name], inner, where === 'the input' ? name : `${where}.${name}`);
    }
    return;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) fail('USAGE', `${where} must be a list`);
    if (schema.minItems !== undefined && value.length < schema.minItems) fail('USAGE', `${where} needs at least ${schema.minItems} item${schema.minItems === 1 ? '' : 's'}`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail('TOO_BIG', `${where} has ${value.length} items; at most ${schema.maxItems} are taken in one call`);
    value.forEach((item, i) => checkInput(schema.items, item, `${where}[${i}]`));
    return;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') fail('USAGE', `${where} must be a text`);
    if (schema.minLength !== undefined && value.length < schema.minLength) fail('USAGE', `${where} must not be empty`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail('TOO_BIG', `${where} has ${value.length} characters; at most ${schema.maxLength} are taken`);
    if (schema.enum && !schema.enum.includes(value)) fail('USAGE', `${where} is one of: ${schema.enum.join(', ')}`);
    return;
  }
  if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value)) fail('USAGE', `${where} must be a whole number`);
    if ((schema.minimum !== undefined && value < schema.minimum) || (schema.maximum !== undefined && value > schema.maximum)) fail('USAGE', `${where} must be from ${schema.minimum} to ${schema.maximum}`);
    return;
  }
  if (schema.type === 'boolean') {
    if (value !== true && value !== false) fail('USAGE', `${where} must be true or false`);
    return;
  }
  fail('FAULT', `the schema of a tool names a type the check does not know: ${schema.type}`);
}

// ── Pieces of schema ────────────────────────────────────────────────────────

const AT = { type: 'string', minLength: 1, maxLength: 200, description: 'a line name such as "main", a named version such as "v1", or a change id (c_ and 64 hex characters); default "main"' };
const PATH = { type: 'string', minLength: 1, maxLength: 4096, description: 'a file path in the store, with "/" between folders, such as "src/app.mjs"' };
const SKIP = { type: 'integer', minimum: 0, maximum: 100000000, description: 'how many rows to leave out at the start (to see the next page: the "next_skip" of the answer before)' };
const limit = (most, deflt) => ({ type: 'integer', minimum: 1, maximum: most, description: `how many rows at most (default ${deflt}, at most ${most})` });
const object = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });

// ── The graph tools ─────────────────────────────────────────────────────────

const LINE = { type: 'string', minLength: 1, maxLength: 200, description: 'the line whose graph is asked, such as "main" (default "main"); the graph of a line is there after "orchard graph build"' };
const LENS = { type: 'string', minLength: 1, maxLength: 64, description: 'show only what the lens of this persona shows (a function word such as architect or developer); it never widens what may be read' };
const PIECE = { type: 'string', minLength: 1, maxLength: 4096, description: 'a piece: its id (n_ and hex characters), its place ("src/app.mjs::login", or the path alone for a file), or a name that exactly one readable piece carries' };
const UNDER = { type: 'string', minLength: 1, maxLength: 4096, description: 'only what stands under this folder, such as "src" or "docs/guides"' };
const NOT_UNDER = { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 4096 }, description: 'leave out what stands under these folders' };

// What every graph ask takes: the line, the lens, and "own" (this store only, so that every
// file the answer names is a file of this store and can be noted as a source).
const graphArgs = (a, more = {}) => ({ line: a.line || 'main', own: true, ...(a.lens ? { lens: a.lens } : {}), ...more });
const foldersIn = (a) => ({ ...(a.under ? { under: a.under } : {}), ...(a.not_under && a.not_under.length ? { notUnder: a.not_under } : {}) });
const numberIn = (a, name, out = name) => (a[name] !== undefined ? { [out]: a[name] } : {});

// The files a graph answer names (the keys "path" and "place" anywhere in it) are sources of
// the session, as a file read with orchard_file is: the answer shows their contracts, lines
// of their text or their bodies, and what the actor keeps of it carries their label.
// More files than were truly shown only make that label stricter.
const SOURCE_WALK = 20000; // values of one answer that are looked at
function noteSources(ctx, line, answer) {
  const { store } = ctx;
  const ref = readRef(store, line);
  if (!ref || !ref.target) return;
  const paths = new Set();
  let seen = 0;
  const walk = (v) => {
    if (v === null || typeof v !== 'object' || (seen += 1) > SOURCE_WALK) return;
    if (Array.isArray(v)) return v.forEach(walk);
    for (const [key, inner] of Object.entries(v)) {
      if ((key === 'path' || key === 'place') && typeof inner === 'string') paths.add(inner.split('::')[0]);
      else walk(inner);
    }
  };
  walk(answer);
  const root = store.rootOf(ref.target);
  for (const path of paths) {
    let e = null;
    try {
      e = store.trees.get(root, path);
    } catch {
      e = null;
    }
    if (e && e.hash && e.mode !== 'dir') ctx.link.source(path, e.hash, ref.target);
  }
}

// One graph tool: the ask, then the sources. shape: (the answer) -> { data, body? }.
function graphRun(ctx, q, args, shape = (d) => ({ data: d })) {
  const got = ctx.link.graph(q, args);
  noteSources(ctx, args.line, got);
  return shape(got);
}

// ── One file in a window of bytes ───────────────────────────────────────────

const STOP = Symbol('stop');

// The first bytes of a content (to tell text from not text) and the bytes [from, from + count).
// The content is read part by part and no further than needed: a file of gigabytes is never
// held in memory for a window of 64 KB.
function readWindow(store, id, from, count) {
  const probe = [];
  let probed = 0;
  const parts = [];
  let pos = 0;
  const end = from + count;
  try {
    store.content.read(id, (chunk) => {
      const start = pos;
      pos += chunk.length;
      if (probed < TEXT_PROBE) {
        const take = chunk.subarray(0, Math.min(chunk.length, TEXT_PROBE - probed));
        probe.push(Buffer.from(take));
        probed += take.length;
      }
      const a = Math.max(from, start);
      const b = Math.min(end, pos);
      if (a < b) parts.push(Buffer.from(chunk.subarray(a - start, b - start)));
      if (pos >= end && probed >= TEXT_PROBE) throw STOP;
    });
  } catch (err) {
    if (err !== STOP) throw err;
  }
  return { probe: Buffer.concat(probe), part: Buffer.concat(parts) };
}

// The window as text, never cut in the middle of a character: { text, from, to }, or null when
// the bytes are not UTF-8 text. part holds up to 3 bytes more than the window (count), so
// that a window smaller than the character at its start can still show that one character.
// (Fixed: a window of 1 byte on a character of 2 to 4 bytes
// showed nothing and named the same "next_from" again, so a reader asked for ever.)
function textWindow(part, from, size, count) {
  let s = 0;
  if (from > 0) while (s < 3 && s < part.length && (part[s] & 0xc0) === 0x80) s += 1;
  let e = Math.min(part.length, count);
  if (from + e < size) {
    let i = e - 1;
    let back = 0;
    while (i >= s && back < 3 && (part[i] & 0xc0) === 0x80) {
      i -= 1;
      back += 1;
    }
    if (i >= s && part[i] >= 0xc0) {
      const need = part[i] >= 0xf0 ? 4 : part[i] >= 0xe0 ? 3 : 2;
      if (i + need > e) e = i;
    }
  }
  if (e <= s && s < part.length) {
    const lead = part[s];
    const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    e = Math.min(part.length, s + need);
  }
  e = Math.max(e, s);
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(part.subarray(s, e)), from: from + s, to: from + e };
  } catch {
    return null;
  }
}

// ── Offering a change ───────────────────────────────────────────────────────

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// A file or reason the intake held back: nothing is offered, and the answer says why.
function refuseHeld(out, what) {
  if (out.held === 'too-large') fail('TOO_BIG', `${what} has ${out.size} bytes, more than this store takes (the rule "limits.file_bytes"). Nothing was offered`);
  if (out.held === 'hidden-content') fail('HIDDEN_CONTENT', `${what} holds text that was hidden in this store; take that text out. Nothing was offered`);
  fail('SECRET', `${what} holds a secret-looking value${out.masked && out.masked.length ? ` (${out.masked[0].rule})` : ''}, and this store holds such a file back instead of masking the value; take the value out. Nothing was offered`);
}

// The answer of the door in plain words, for the AI that offered the change.
function doorWords(said, line) {
  const n = said.needed;
  if (said.state === 'landed') {
    if (said.already) return `everything of this change is on "${line}" already; nothing new landed`;
    // The door answers a proposal it knows already with the state it has now, without the
    // way it was routed ("mode"). (Fixed: an offer that had
    // landed after its votes, sent again, was told "the change landed" as if it were new.)
    if (said.replay || said.mode === undefined) return `this exact change was offered before, and it landed then as ${said.change}`;
    return `the change landed on "${line}" as ${said.change}${said.merged ? `; it was put together with newer work of the line (${said.merged.length} file${said.merged.length === 1 ? '' : 's'} merged by lines)` : ''}`;
  }
  // The same offer sent again: the door gives the state of the proposal as it is now.
  if (said.state === 'held' && n === undefined) return `this exact change was offered before and still waits on "${line}" for votes, until ${when(said.deadline)}; see orchard_waiting`;
  if (said.state === 'rejected' || said.state === 'withdrawn') return `this exact change was offered before and was ${said.state === 'rejected' ? `rejected${said.why ? ` (${said.why})` : ''}` : 'taken back'}; a change is not offered byte for byte again: offer it with a reason of its own`;
  if (said.state === 'held') {
    return `the change waits on "${line}" for the approval of ${n} other person${n === 1 ? '' : 's'}${said.right ? ` who hold${n === 1 ? 's' : ''} the "${said.right}" right` : ''}, until ${when(said.deadline)} (then a second round). The builder of an AI actor does not count for the actor's change, and an AI actor never votes. While it waits, it can be taken back with orchard_take_back`;
  }
  if (said.state === 'conflict') return `the line "${line}" has newer work that touches the same files; the change is kept as a stored conflict with both sides. Read the line again (orchard_history, orchard_file) and offer the change anew on its new head`;
  if (said.state === 'undone') return said.why;
  return `the door says: ${said.state}`;
}

// A content id inside an answer of the door (a side of a conflict): the id, or, when an admin
// hid that content, only its state, as the lists show it (contentOf). (Fixed: an offer that conflicted with a hidden file named its ids.)
function idShown(store, id) {
  if (typeof id !== 'string') return id;
  const shown = contentOf(store, { hash: id });
  return shown.content === id ? id : { state: shown.state };
}

// The conflicts the door names, with no id of a hidden content in them.
function conflictsShown(store, conflicts) {
  if (!Array.isArray(conflicts)) return conflicts;
  return conflicts.map((c) => ({ ...c, base: idShown(store, c.base), ours: idShown(store, c.ours), theirs: idShown(store, c.theirs) }));
}

// The answer of an offer: the words, what the door said, and what was masked.
function answerOf(store, said, line, base, masked) {
  return {
    says: doorWords(said, line),
    ...said,
    ...(said.conflicts !== undefined ? { conflicts: conflictsShown(store, said.conflicts) } : {}),
    line,
    built_on: base,
    ...(masked.length ? { masked, masked_says: 'a secret-looking value was masked in the stored file; its true value is sealed for the admins and is not in the change' } : {}),
  };
}

// ── The table ───────────────────────────────────────────────────────────────

export const TOOLS = Object.freeze(
  [
    {
      name: 'orchard_lines',
      title: 'Lines of the store',
      description: 'The lines of the store (such as "main") with the change each points to now, and whether a line is guarded. Use it first, to learn the names of the lines. Not for the files or the history of a line (orchard_files, orchard_history). Limits: at most 1000 rows in one answer; a private line of another person is not shown. Example: {"prefix": "side/"}.',
      input: object({ prefix: { type: 'string', maxLength: 200, description: 'only lines whose name starts with this' }, skip: SKIP, limit: limit(1000, 200) }),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        // The lines and their heads are records of the store as a whole.
        ctx.link.read(storePoint(store));
        const rules = rulesOf(store);
        return {
          data: page(listRefs(store, a.prefix || ''), a.skip || 0, a.limit || 200, (r) => {
            const c = r.target ? store.change(r.target) : null;
            return { line: r.name, head: r.target, moves: r.moves, guarded: isGuarded(rules, r.name), ...(c ? { time: c.time, when: when(c.time) } : { ended: true }) };
          }),
        };
      },
    },
    {
      name: 'orchard_history',
      title: 'History of a line',
      description: 'The changes of a line or from a change back, newest first: who made each, when, and the reason. Not for the versions of one file (orchard_versions) and not for what a change touched (orchard_changed). Limits: at most 100 changes in one answer ("next_at" names where to go on); the reason is shown only when you may read every file of the change. Example: {"at": "main", "limit": 10}.',
      input: object({ at: AT, limit: limit(100, 20) }),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        const most = a.limit || 20;
        const register = registerOf(store);
        // The chain of changes (ids, parents, times) is a record of the store as a whole.
        ctx.link.read(storePoint(store));
        const rows = history(store, versionOf(ctx, a.at || 'main'), { limit: most + 1 });
        // What a change says (who made it, how many files) is shown only when the actor may
        // read a file it touched. Each such file is a logged read. Only the files it may
        // read are counted (as orchard_files counts them), and the reason is shown only when
        // it may read every file of the change (as orchard_waiting does): a file outside its
        // reach is not counted and not hinted at.
        const shownRows = rows.slice(0, most);
        const entriesOf = shownRows.map((r) => store.change(r.change)?.entries || []);
        const pathsOf = entriesOf.map((entries) => entries.slice(0, MAX_ROW_PATHS).map((e) => e.path));
        const yes = ctx.link.filter(pathsOf.flat().map(filePoint));
        let at = 0;
        const readable = new Map(); // change id -> { files: how many it may read, whole }
        pathsOf.forEach((paths, i) => {
          const mine = yes.slice(at, at + paths.length).filter(Boolean).length;
          at += paths.length;
          if (!paths.length || mine > 0) readable.set(shownRows[i].change, { files: mine, whole: mine === entriesOf[i].length });
        });
        const removed = removedOf(ctx, shownRows.filter((r) => readable.has(r.change)).map((r) => r.author));
        const out = page(shownRows, 0, most, (r) =>
          readable.has(r.change)
            ? {
                change: r.change,
                parents: r.parents,
                by: whoOf(store, r.author, removed),
                time: r.time,
                when: when(r.time),
                reason: readable.get(r.change).whole ? cutText(r.reason) : null,
                files: readable.get(r.change).files,
                ...(r.kind ? { kind: r.kind } : {}),
                ...(r.builtOn ? { built_on: r.builtOn } : {}),
                approvals: r.approvals,
                ...(r.label ? { label: { class: r.label.cls, sources: r.label.sources.length, released: r.label.released ? { by: r.label.released.by, when: when(r.label.released.time) } : null } } : {}),
              }
            : { change: r.change, parents: r.parents, time: r.time, when: when(r.time), readable: false },
        );
        const last = out.items.at(-1);
        const more = out.items.length < rows.length && last && last.parents[0];
        return { data: { at: a.at || 'main', shown: out.items.length, ...(more ? { more: true, next_at: last.parents[0] } : {}), items: out.items } };
      },
    },
    {
      name: 'orchard_files',
      title: 'Files at a version',
      description: 'The files of the project at a version (a line, a named version or a change), sorted by path, with their mode and content id. Not for finding something by a word (orchard_search) and not for the text of a file (orchard_file). Limits: at most 5000 rows in one answer ("next_skip" names the next page); only the files you may read are listed and counted. Example: {"under": "src/base", "limit": 100}.',
      input: object({ at: AT, under: { ...PATH, description: 'only the files under this folder (or this one file)' }, skip: SKIP, limit: limit(5000, 500) }),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        const at = versionOf(ctx, a.at || 'main');
        const under = (a.under || '').replace(/\/$/, '');
        if (under) splitPath(under);
        const data = pageRead(ctx, store.trees.list(store.rootOf(at), under), a.skip || 0, a.limit || 500, (e) => filePoint(e.path), (e) => ({ path: e.path, ...contentOf(store, e) }));
        return { data: { at, ...(under ? { under } : {}), ...data } };
      },
    },
    {
      name: 'orchard_file',
      title: 'One file at a version',
      description: 'One file at a version, as text, in a window of bytes; says when the text was cut or is not text. Hidden content shows as its placeholder. Not for looking through many files for a word (orchard_search), and not when a contract is enough (orchard_explain, orchard_context cost less). Limits: 64 KB in one answer unless "max_bytes" says more, at most 256 KB ("next_from" names where to read on); a file that is not text is not shown. Example: {"path": "src/app.mjs", "at": "main"}.',
      input: object(
        {
          path: PATH,
          at: AT,
          from: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'the first byte to show (default 0; to read on: the "next_from" of the answer before)' },
          max_bytes: { type: 'integer', minimum: 1, maximum: LIMITS.fileMost, description: `how many bytes to show at most (default ${LIMITS.fileBytes}, at most ${LIMITS.fileMost})` },
        },
        ['path'],
      ),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        const name = a.at || 'main';
        const at = versionOf(ctx, name);
        splitPath(a.path);
        // The path first, before anything is looked up: a path the actor may not read says
        // nothing about itself, not even whether it is there.
        ctx.link.read(filePoint(a.path));
        const e = store.trees.get(store.rootOf(at), a.path);
        if (!e) fail('UNKNOWN', `there is no file "${cutText(a.path, 200)}" at ${name}; list the files with orchard_files`);
        if (e.mode === 'dir') fail('UNKNOWN', `"${cutText(a.path, 200)}" is a folder at ${name}, not a file; list its files with orchard_files and "under"`);
        // The content itself, at the path it stands at.
        ctx.link.read({ kind: 'content', id: e.hash, folder: a.path });
        const head = { path: a.path, at, mode: e.mode };
        // A clone is thin: a content it never fetched is fetched now (the server judges the
        // asker once more). Without this the file showed as "missing" on a clone.
        if (store.replica) store.fill([e.hash]);
        const state = stateOf(store, e.hash);
        if (state === 'hidden' || state === 'purged') {
          return { data: { ...head, state, note: 'an admin hid this content; only its placeholder is shown, never its bytes' }, body: textOf(store, e.hash) };
        }
        if (state === 'missing') return { data: { ...head, state, content: e.hash, note: 'the bytes of this content are not in this store' } };
        const size = store.content.sizeOf(e.hash);
        const from = Math.min(a.from || 0, size);
        const count = a.max_bytes || LIMITS.fileBytes;
        const { probe, part } = readWindow(store, e.hash, from, count + 3);
        const info = { ...head, state, content: e.hash, size };
        if (probe.includes(0)) return { data: { ...info, text: false, note: 'not shown: this is not text (it has a zero byte in its first 8000 bytes, which Git also takes for "not text")' } };
        const w = textWindow(part, from, size, count);
        if (!w) return { data: { ...info, text: false, note: 'not shown: these bytes are not UTF-8 text' } };
        const cut = w.from > 0 || w.to < size;
        // What this session read: the source of whatever the actor keeps of it.
        ctx.link.source(a.path, e.hash, at);
        return {
          data: { ...info, text: true, from: w.from, to: w.to, cut, ...(w.to < size ? { next_from: w.to, note: `cut: bytes ${w.from} to ${w.to} of ${size} are shown; ask again with from=${w.to} for the rest` } : w.from > 0 ? { note: `cut: bytes ${w.from} to ${w.to} of ${size} are shown` } : {}) },
          body: w.text,
        };
      },
    },
    {
      name: 'orchard_changed',
      title: 'What changed',
      description: 'The files that differ between two versions: added, deleted, changed or only their mode; "from" defaults to the version before "to". Not for what a change means for other pieces (orchard_impact) and not for the changed text itself (read both versions with orchard_file). Limits: at most 5000 rows in one answer; only the files you may read are listed. Example: {"to": "main"}.',
      input: object({ to: AT, from: { ...AT, description: 'the older version: a line name, a named version or a change id; default: the change that "to" was built on' }, skip: SKIP, limit: limit(5000, 500) }),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        const to = versionOf(ctx, a.to || 'main');
        const from = a.from !== undefined ? versionOf(ctx, a.from) : store.change(to).parents[0] || null;
        const data = pageRead(ctx, changedBetween(store, from, to), a.skip || 0, a.limit || 500, (d) => filePoint(d.path), (d) => {
          const what = !d.before ? 'added' : !d.after ? 'deleted' : d.before.hash === d.after.hash ? 'mode' : 'changed';
          return { path: d.path, what, before: contentOf(store, d.before), after: contentOf(store, d.after) };
        });
        return { data: { from, to, ...data } };
      },
    },
    {
      name: 'orchard_versions',
      title: 'Versions of one file',
      description: 'Every version one file had on a line, newest first, with who changed it, when and why (yellow live, green older, red deleted, gray hidden). Not for the history of the whole line (orchard_history). Limits: at most 200 versions in one answer; the content id of a hidden version is not shown. Example: {"path": "src/app.mjs"}.',
      input: object({ path: PATH, at: AT, skip: SKIP, limit: limit(200, 50) }, ['path']),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        splitPath(a.path);
        ctx.link.read(filePoint(a.path));
        const rows = versionsOf(store, versionOf(ctx, a.at || 'main'), a.path);
        const data = page(rows, a.skip || 0, a.limit || 50, (v) => ({ change: v.change, colour: v.colour, content: v.colour === 'gray' ? null : v.hash, person: v.person, time: v.time, when: when(v.time), why: cutText(v.why) }));
        return { data: { path: a.path, at: a.at || 'main', ...data } };
      },
    },
    {
      name: 'orchard_waiting',
      title: 'Changes that wait for votes',
      description: 'The changes that wait for the votes of other persons: line, who offered it, the reason, the files, the votes so far and the deadline. Not for changes that landed already (orchard_history). Limits: at most 100 rows in one answer; a waiting change is shown only when you may read a file it touches, or when you offered it; the notes of votes on the change of an AI actor are not shown. Example: {"limit": 20}.',
      input: object({ skip: SKIP, limit: limit(100, 50) }),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        const register = registerOf(store);
        const held = openProposals(store).filter((p) => p && p.state === 'held');
        // A waiting change is there for the actor when it may read a file the change touches
        // (asked without a read, so that nothing it may not read is counted). Its own offers
        // are always there. Only the paths it may read are named, and the reason is shown
        // when it may read every file of the change.
        const pathsOf = held.map((p) => p.packet.entries.slice(0, MAX_ROW_PATHS).map((e) => e.path));
        const yes = ctx.link.may(pathsOf.flat().map(filePoint));
        let at = 0;
        const waiting = [];
        held.forEach((p, i) => {
          const paths = pathsOf[i].filter((_, j) => yes[at + j]);
          at += pathsOf[i].length;
          const mine = ctx.self !== null && p.packet.author === ctx.self;
          if (mine || paths.length) waiting.push({ p, paths, mine, whole: paths.length === p.packet.entries.length });
        });
        const points = [];
        const removed = removedOf(ctx, waiting.flatMap(({ p }) => [p.packet.author, ...p.votes.map((v) => v.voter)]));
        const data = page(waiting, a.skip || 0, a.limit || 50, ({ p, paths, mine, whole }) => {
          points.push(...paths.map(filePoint));
          const votes = p.votes.filter((v) => v.version === p.version && v.round === p.round);
          // the reason of the second person on a change of an AI actor goes to
          // the builder behind it, never to the actor. This server acts as an AI actor, so
          // the note of a vote on its own change, or on the change of any AI actor, is not
          // shown here; the builder passes on what the actor should read (offer-note).
          const author = register.get(p.packet.author);
          const notes = whole && !mine && !(author && author.kind === 'actor');
          return {
            proposal: p.id,
            line: p.packet.ref,
            built_on: p.packet.base,
            by: whoOf(store, p.packet.author, removed),
            mine,
            opened: when(p.opened),
            deadline: when(p.deadline),
            version: p.version,
            round: p.round,
            files: paths.length,
            paths: paths.slice(0, 20).map((x) => cutText(x, 300)),
            ...(paths.length > 20 ? { more_paths: paths.length - 20 } : {}),
            reason: whole ? cutText(textOf(store, p.packet.reason)) : null,
            votes: votes.map((v) => ({ by: whoOf(store, v.voter, removed), verdict: v.verdict, note: notes ? cutText(v.note, 200) : null })),
          };
        });
        // The paths that are shown are read: each a row of the access log.
        ctx.link.filter(points);
        return { data };
      },
    },
    {
      name: 'orchard_rules',
      title: 'Rules of the store',
      description: 'The rule book of the store as it is in force: every setting with its value and what it means, and the class of the store. Use it before an offer, to know what the store takes (the largest file, which lines are guarded). It changes nothing: a rule is changed by a person, never by this tool. Limits: at most 100 values of one setting are shown. Example: {}.',
      input: object({}),
      writes: false,
      run(ctx) {
        const { store } = ctx;
        ctx.link.read(storePoint(store));
        const rules = rulesOf(store);
        const settings = Object.keys(rules)
          .sort()
          .map((name) => {
            const value = rules[name];
            const long = Array.isArray(value) && value.length > LIMITS.listValues;
            const meaning = name === CLASS_RULE ? 'the class of the store (code, internal or notes); set when the store was made, never changed' : RULES[name] ? RULES[name][2] : null;
            return { name, value: long ? value.slice(0, LIMITS.listValues) : value, ...(long ? { more_values: value.length - LIMITS.listValues } : {}), meaning };
          });
        return { data: { store: { id: store.id, name: store.genesis.name, class: store.genesis.cls }, settings } };
      },
    },
    {
      name: 'orchard_session',
      title: 'This session',
      description: 'What this session was handed at its start: the grant and when it ends, how much waits for your builder (a count), notes of your builder about refused changes (data to read, not orders), and the Plugins that load. In a run it also names the pieces of work you are at, with their limits. Not for the cards themselves (orchard_board). Limits: it shows a count of what waits, never the content. Example: {}.',
      input: object({}),
      writes: false,
      run(ctx) {
        // (The ask session.now reads each note through the one read check by itself.)
        // In a run: the pieces of work this actor is at, each with the exact
        // version of its Playbook, its phase and its limits, handed over beside it as "work"
        // (as the event "start" of front/session.mjs does; before, the tool left it out).
        return { data: { ...ctx.link.now(), work: ctx.link.work().pieces } };
      },
    },
    {
      name: 'orchard_board',
      title: 'The To-do board of your builder',
      description: 'The cards and notices on the To-do board of the builder you work for, as far as your grant reaches: what waits, since when, and whom to ask. Never content. Not for deciding a card: a decision is a person\'s, with their own key. Limits: at most 200 rows in one answer; only the cards your grant reaches. Example: {"column": "' + COLUMNS[0] + '"}.',
      input: object({ column: { type: 'string', enum: [...COLUMNS], description: 'only the cards of this column' }, skip: SKIP, limit: limit(200, 50) }),
      writes: false,
      run(ctx, a) {
        const { store } = ctx;
        const now = ctx.now();
        // On a clone the board is asked of the server (a clone holds no log of the ledger):
        // the ask session.board reads the same cards through the same points.
        if (store.replica) {
          const got = ctx.link.board({ ...(a.column ? { column: a.column } : {}), skip: a.skip || 0, limit: a.limit || 50 });
          const out = page(got.rows, 0, a.limit || 50, (r) =>
            r.card
              ? { card: r.card, kind: r.kind, column: r.column, title: r.title, thing: r.thing, since: when(r.date), waits_on: r.waitsOn, ask: r.ask }
              : { notice: r.notice, kind: r.kind, what: r.what, name: r.name, since: when(r.date), ask: r.ask },
          );
          const next = got.skip + out.items.length;
          return { data: { builder: ctx.person, total: got.total, skip: got.skip, shown: out.items.length, ...(next < got.total ? { more: got.total - next, next_skip: next } : {}), items: out.items } };
        }
        const board = boardOf(store, ctx.person, now);
        const cards = COLUMNS.filter((c) => !a.column || c === a.column).flatMap((c) => board[c]);
        const notices = a.column ? [] : noticesOf(store, ctx.person, now).filter((n) => n.kind === 'to-know');
        // Each card and notice is read with its own point: the board of the builder is
        // theirs, and the actor reads of it only what its grant names.
        const pointOf = (x) => ({ kind: 'board', id: x.point.id, folder: x.point.folder, team: x.point.team });
        const rows = [...cards.map((c) => ({ card: c, point: c.point })), ...notices.map((n) => ({ notice: n, point: n.point }))];
        const data = pageRead(ctx, rows, a.skip || 0, a.limit || 50, pointOf, (r) =>
          r.card
            ? { card: r.card.id, kind: r.card.kind, column: r.card.column, title: r.card.title, thing: r.card.thing, since: when(r.card.date), waits_on: r.card.waitsOn, ask: r.card.ask }
            : { notice: r.notice.id, kind: r.notice.kind, what: r.notice.what, name: r.notice.name, since: when(r.notice.date), ask: r.notice.ask },
        );
        return { data: { builder: ctx.person, ...data } };
      },
    },
    {
      name: 'orchard_search',
      title: 'Search the knowledge graph',
      description: 'Finds pieces of the project (a function, a class, a heading, a file) by name, by a word inside the name, by place or by tags, and files by the words of their text; every word must stand in the same file, unless "loose" is true: then any of the words may match, a rare word weighs more, and each row says which words it holds. Says when the text was not searched or the search stopped early. Not for reading a file you know already (orchard_file) and not for what hangs on a piece (orchard_explain, orchard_trace). Limits: at most 100 rows in one answer; what you may not read is never ranked, counted or hinted at; hidden content, binary files and very large files are not looked at. Example: {"words": "login token", "under": "src"}.',
      input: object({
        words: { type: 'string', maxLength: 1000, description: 'a name, a place ("src/app.mjs::login") or a few words; leave it out to list a folder by tags (then "under" names the folder)' },
        line: LINE,
        tags: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'only pieces with these tags, such as "kind:function", "layer:api", "language:python"' },
        under: UNDER,
        not_under: NOT_UNDER,
        limit: limit(100, 20),
        loose: { type: 'boolean', description: 'true: any of the words may match, and a rare word weighs more; it needs "words"' },
        lens: LENS,
      }),
      writes: false,
      run: (ctx, a) => graphRun(ctx, 'graph.search', graphArgs(a, { q: a.words || '', tags: a.tags || [], ...foldersIn(a), limit: a.limit || 20, ...(a.loose ? { loose: true } : {}) })),
    },
    {
      name: 'orchard_explain',
      title: 'Explain one piece',
      description: 'What one piece is and how it hangs together with the rest: its contract, its versions, what it uses and what uses it, each link with how sure the graph is. Use it before you read a whole file: the contract is often enough. Not for a walk of several links (orchard_trace) and not for the body of the piece (orchard_context, orchard_file). Limits: one piece; a name that several pieces carry is refused and the answer lists them; a link to a piece you may not read is not shown. Example: {"piece": "src/app.mjs::login"}.',
      input: object({ piece: PIECE, line: LINE, lens: LENS }, ['piece']),
      writes: false,
      run: (ctx, a) => graphRun(ctx, 'graph.explain', graphArgs(a, { piece: a.piece })),
    },
    {
      name: 'orchard_trace',
      title: 'Follow the links from a piece',
      description: 'Follows the links from a piece across layers: outward (what it uses) or inward (what uses it), a number of links deep. Says when there is more behind the depth. Not for the question "what breaks if I change this" (orchard_affected says how sure each answer is). Limits: at most 500 pieces in one answer; the walk never passes through a piece you may not read. Example: {"piece": "src/app.mjs::login", "inward": true, "depth": 2}.',
      input: object(
        {
          piece: PIECE,
          line: LINE,
          inward: { type: 'boolean', description: 'true: walk to what uses the piece, instead of what it uses' },
          links: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'only these kinds of link, such as "calls", "imports", "requests", "handles", "queries"' },
          depth: { type: 'integer', minimum: 1, maximum: 20, description: 'how many links deep (default 4)' },
          limit: limit(500, 100),
          lens: LENS,
        },
        ['piece'],
      ),
      writes: false,
      run: (ctx, a) => graphRun(ctx, 'graph.trace', graphArgs(a, { piece: a.piece, direction: a.inward ? 'in' : 'out', kinds: a.links || [], ...numberIn(a, 'depth'), limit: a.limit || 100 })),
    },
    {
      name: 'orchard_context',
      title: 'Context around pieces',
      description: 'The best readable material around one to eight pieces inside a budget of tokens: the code of the asked pieces first (at most 35% of the budget), then the contracts of the pieces around them, then more bodies while the budget lasts. Says what was left out. Use it in place of reading several whole files. Not for one whole file (orchard_file) and not for finding a piece (orchard_search). Limits: one to eight pieces; the text is never longer than the budget, counted as 4 bytes for a token; only notes of this store are added. Example: {"pieces": ["src/app.mjs::login"], "budget": 1500}.',
      input: object(
        {
          pieces: { type: 'array', minItems: 1, maxItems: 8, items: PIECE, description: 'one to eight pieces' },
          line: LINE,
          budget: { type: 'integer', minimum: 50, maximum: 100000, description: 'the budget in tokens, from 50 on; a token is counted as 4 bytes (default 2000)' },
          lens: LENS,
        },
        ['pieces'],
      ),
      writes: false,
      // The text of the context is the body of the answer, as the text of a file is.
      run: (ctx, a) => graphRun(ctx, 'graph.context', graphArgs(a, { pieces: a.pieces, ...numberIn(a, 'budget') }), ({ text, ...data }) => ({ data, body: typeof text === 'string' ? text : '' })),
    },
    {
      name: 'orchard_affected',
      title: 'What is affected if a piece changes',
      description: 'What is affected if this piece changes its contract, asked before it is changed, each with how many links away it is and how sure the graph is. Use it before you offer a change of a contract. Not for a change that was made already (orchard_impact). Limits: at most 500 pieces in one answer; the graph knows only the links it could read from the files, so an answer of "nothing" is not a proof. Example: {"piece": "src/app.mjs::login"}.',
      input: object({ piece: PIECE, line: LINE, depth: { type: 'integer', minimum: 1, maximum: 20, description: 'how many links deep (default 3)' }, under: UNDER, not_under: NOT_UNDER, limit: limit(500, 100), lens: LENS }, ['piece']),
      writes: false,
      run: (ctx, a) => graphRun(ctx, 'graph.affected', graphArgs(a, { piece: a.piece, ...foldersIn(a), ...numberIn(a, 'depth'), limit: a.limit || 100 })),
    },
    {
      name: 'orchard_impact',
      title: 'What one change affects',
      description: 'What one change affects: the pieces it touched, and who must act because a contract changed, a piece was removed or renamed. A change of the inside of a piece alerts nobody. Not for a change that is only planned (orchard_affected). Limits: at most 500 alerts in one answer, and it says when it stopped early; a change that stands only on the private line of another person is not there for you. Example: {"change": "c_ and 64 hex characters, as orchard_history gave it"}.',
      input: object({ change: { type: 'string', minLength: 66, maxLength: 66, description: 'the change id (c_ and 64 hex characters), as orchard_history gives it' }, line: LINE, limit: limit(500, 100), lens: LENS }, ['change']),
      writes: false,
      run(ctx, a) {
        if (!isId(a.change, 'change')) fail('BAD_ID', `"${cutText(a.change, 80)}" is not the id of a change (c_ and 64 hex characters)`);
        return graphRun(ctx, 'graph.affected', graphArgs(a, { change: a.change, limit: a.limit || 100 }));
      },
    },
    {
      name: 'orchard_note_links',
      title: 'Links of a note',
      description: 'What a note links to and names, and what links to it. A link to a note that is not there is shown as missing. For a piece of code: the notes that name it. Not for searching the words of notes (orchard_search). Limits: the notes of this store only; at most 300 links of each kind, and it says how many were left out. Example: {"note": "docs/design.md"}.',
      input: object({ note: { type: 'string', minLength: 1, maxLength: 4096, description: 'the note: its path, its name, one of its other names, or a piece of code (to see the notes that name it)' }, line: LINE, under: UNDER, not_under: NOT_UNDER }, ['note']),
      writes: false,
      run(ctx, a) {
        const args = { line: a.line || 'main', own: true, note: a.note, ...foldersIn(a) };
        return graphRun(ctx, 'notes.links', args, (links) => ({ data: { ...links, back: graphRun(ctx, 'notes.backlinks', args).data } }));
      },
    },
    {
      name: 'orchard_note_stale',
      title: 'Notes that are out of date',
      description: 'The notes that name a piece whose contract changed, was removed or renamed, and that were not brought up to date since. Use it after a contract changed, to see which notes must be written anew. It changes no note. Limits: the notes of this store only; only the changes of the last days and the last changes of the line are looked at, and the answer says how many. Example: {"limit": 20}.',
      input: object({ line: LINE, limit: limit(500, 100) }),
      writes: false,
      run: (ctx, a) => graphRun(ctx, 'notes.stale', { line: a.line || 'main', own: true, limit: a.limit || 100 }),
    },
    {
      name: 'orchard_offer',
      title: 'Offer a change',
      description: 'Offers a change (files and a reason) through the one door, as this AI actor; on a guarded line it waits for the votes of other persons. THIS TOOL WRITES: it runs only with the yes of your builder for this session, and a change of an AI actor lands only with the signature of that builder. Do not use it to try something out, to keep notes (orchard_keep), or twice for the same change: read the line first (orchard_file) and offer the whole new content of each file. Limits: at most 500 files and 8 MB in one offer; a secret-looking value is masked or the file is held back; text that was hidden in the store is refused; when the line has newer work on the same files, the change is kept as a conflict and must be offered anew. Example: {"line": "side/ann/fix-login", "from": "main", "reason": "the login check took an empty name", "files": [{"path": "src/login.mjs", "text": "the whole new text of the file"}]}.',
      input: object(
        {
          line: { type: 'string', minLength: 1, maxLength: 200, description: 'the line to offer the change on, such as "main" or "side/ann/fix-login"' },
          reason: { type: 'string', minLength: 1, maxLength: 65536, description: 'why the change is made, in a sentence or more' },
          files: {
            type: 'array',
            minItems: 1,
            maxItems: LIMITS.offerFiles,
            description: 'the files the change adds, changes or deletes; each gives exactly one of: text, base64, or delete: true',
            items: object(
              {
                path: PATH,
                text: { type: 'string', description: 'the whole new content, as UTF-8 text' },
                base64: { type: 'string', description: 'the whole new content as base64, for a file that is not text' },
                mode: { type: 'string', enum: ['file', 'exec'], description: 'file (default) or exec (an executable)' },
                delete: { type: 'boolean', description: 'true: the change deletes this file' },
              },
              ['path'],
            ),
          },
          from: { ...AT, description: 'the line or change the change is built on; default: where the line stands now. For a new line, name the line or change it starts from' },
        },
        ['line', 'reason', 'files'],
      ),
      writes: true,
      idempotent: true, // the same offer sent twice gives the same answer and lands once
      run(ctx, a) {
        const { store, signer } = ctx;
        const now = ctx.now();
        // Where the change is built: what the AI looked at, or where the line stands now.
        checkRefName(a.line);
        let base;
        if (a.from !== undefined) base = versionOf(ctx, a.from);
        else {
          const ref = readRef(store, a.line);
          base = ref ? ref.target : null;
        }
        // Everything that can be checked without storing anything is checked first.
        let total = 0;
        const files = a.files.map((f, i) => {
          splitPath(f.path);
          const given = [f.text !== undefined, f.base64 !== undefined, f.delete === true].filter(Boolean).length;
          if (given !== 1) fail('USAGE', `files[${i}] ("${cutText(f.path, 200)}") gives exactly one of: text, base64, or delete: true`);
          if (f.delete === true) {
            if (f.mode !== undefined) fail('USAGE', `files[${i}] ("${cutText(f.path, 200)}") is deleted, so it has no mode`);
            return { path: f.path };
          }
          if (f.base64 !== undefined && !BASE64.test(f.base64)) fail('USAGE', `files[${i}] ("${cutText(f.path, 200)}"): "base64" is not base64 text`);
          const bytes = f.text !== undefined ? Buffer.from(f.text, 'utf8') : Buffer.from(f.base64, 'base64');
          total += bytes.length;
          return { path: f.path, mode: f.mode || 'file', bytes };
        });
        if (total > LIMITS.offerBytes) fail('TOO_BIG', `the files of this offer have ${total} bytes; one offer of the tool server carries at most ${LIMITS.offerBytes}. Split the change into smaller ones`);
        // The reason and the files pass the intake of the door: the secret scanner masks a
        // secret value (sealed for the admins), and hidden text is not taken in again.
        const who = signer.keyId;
        const reason = stageReason(store, a.reason, { now, who });
        if (reason.held) refuseHeld(reason, 'the reason');
        const masked = reason.masked.length ? [{ path: '(the reason)', rules: reason.masked.map((m) => m.rule) }] : [];
        const entries = files.map((f) => {
          if (!f.bytes) return f;
          const out = stageBytes(store, f.bytes, { path: f.path, now, who });
          if (out.held) refuseHeld(out, `"${cutText(f.path, 200)}"`);
          if (out.masked.length) masked.push({ path: f.path, rules: out.masked.map((m) => m.rule) });
          return { path: f.path, mode: f.mode, hash: out.id };
        });
        // An offer that changes nothing of the line as it stands now (the very same offer
        // sent again after it landed) lands nothing: the door would land it as one more
        // change that changes nothing, or hold it for votes once more. (Fixed:
        // "the same offer sent twice lands once" did not hold.)
        const head = readRef(store, a.line);
        if (base !== null && head && head.target === base) {
          const root = store.rootOf(base);
          const same = entries.every((e) => {
            const there = store.trees.get(root, e.path);
            // A delete always goes to the door: of a file that is not there, it says so.
            return e.hash !== undefined && Boolean(there) && there.mode === e.mode && there.hash === e.hash;
          });
          if (same) return { data: answerOf(store, { state: 'landed', change: base, already: true }, a.line, base, masked) };
        }
        const packet = encodePacket({ storeId: store.id, ref: a.line, base, author: who, reason: reason.id, entries, extra: {}, flags: {} });
        // The one door. What an AI actor may do is decided there (and in checks.mjs).
        const said = propose(store, makeRequest(signer, 'propose', store.id, { packet: packet.bytes }), now);
        return { data: answerOf(store, said, a.line, base, masked) };
      },
    },
    {
      name: 'orchard_take_back',
      title: 'Take back a waiting change',
      description: 'Takes back a change that this AI actor offered and that still waits for votes; it then never lands. THIS TOOL WRITES and cannot be taken back: the change must be offered anew, with a reason of its own. Not for a change that landed (a person undoes that) and not for the change of anybody else, which is refused. Limits: one waiting change in one call, and only one this AI actor offered itself. Example: {"proposal": "p_ and 64 hex characters, as orchard_waiting gave it"}.',
      input: object({ proposal: { type: 'string', minLength: 66, maxLength: 66, description: 'the id of the waiting change (p_ and 64 hex characters), as orchard_offer or orchard_waiting gave it' } }, ['proposal']),
      writes: true,
      destructive: true, // a change taken back is not brought back; it is offered anew
      run(ctx, a) {
        const { store, signer } = ctx;
        if (!isId(a.proposal, 'proposal')) fail('BAD_ID', `"${cutText(a.proposal, 80)}" is not the id of a waiting change (p_ and 64 hex characters)`);
        const p = proposalOf(store, a.proposal);
        if (!p) fail('UNKNOWN', `there is no waiting change ${a.proposal}; list them with orchard_waiting`);
        // Only its own: an AI actor does not take back the change of its builder or of
        // anybody else (never more than its builder; an admin's acts are not its acts).
        if (p.packet.author !== signer.keyId) fail('NOT_ALLOWED', `this AI actor takes back only a change it offered itself; ${p.id} was offered by "${registerOf(store).get(p.packet.author)?.name || p.packet.author}". Ask that person`);
        const said = withdraw(store, makeRequest(signer, 'withdraw', store.id, { proposal: idToBytes(p.id, 'proposal') }), ctx.now());
        return { data: { says: 'the change was taken back; it will not land. To change it, offer it anew with a reason of its own', ...said } };
      },
    },
    {
      name: 'orchard_keep',
      title: 'Keep something in the workspace',
      description: 'Keeps a text, or a short state card, as a memory entry in the workspace of your builder (before your long memory is shortened, or at the end). It carries the label of the files this session read, and your builder can see, edit and delete it. A state card (goal, now, next, up to 8 pieces of the graph) is handed back after the memory was shortened (the event "compacted" of orchard session event). THIS TOOL WRITES, into the workspace only: never into the project. Not for a change of a file (orchard_offer) and not for something others should read: the entry is private to your builder. Limits: exactly one of "text" and "card"; a text of at most 262144 characters; the entry is kept for a time and then expires. Example: {"card": {"goal": "make the login take an empty name", "now": "reading src/login.mjs", "next": "offer the fix on side/ann/fix-login", "pieces": ["src/login.mjs::login"]}}.',
      input: object(
        {
          text: { type: 'string', minLength: 1, maxLength: 262144, description: 'what is to be kept, as text (give this or card)' },
          name: { type: 'string', minLength: 1, maxLength: 64, description: 'a short word to find the entry by (small letters, digits, dot, dash, underscore); a card is always named "state-card"' },
          card: {
            description: 'a short state card of a fixed shape, in the place of a text: what the work is for, what is done now, what comes next, and up to 8 pieces of the graph',
            ...object(
              {
                goal: { type: 'string', minLength: 1, maxLength: CARD_TEXT_MAX, description: 'what the work is for, in a few words' },
                now: { type: 'string', minLength: 1, maxLength: CARD_TEXT_MAX, description: 'what is being done now' },
                next: { type: 'string', minLength: 1, maxLength: CARD_TEXT_MAX, description: 'what comes next' },
                pieces: { type: 'array', maxItems: CARD_PIECES_MAX, items: { type: 'string', minLength: 1, maxLength: CARD_TEXT_MAX }, description: `up to ${CARD_PIECES_MAX} pieces of the graph the work is about, each by its name or its place ("src/app.mjs::login")` },
              },
              ['goal', 'now', 'next'],
            ),
          },
        },
        [],
      ),
      writes: true,
      run(ctx, a) {
        // What must be kept is in the workspace: the one marked function of
        // front/session.mjs (keepInWorkspace), with the sources this session read.
        if ((a.text === undefined) === (a.card === undefined)) fail('USAGE', 'give exactly one of: text (what is to be kept) or card (a state card: goal, now, next, pieces)');
        // (The count after the keep: the keep takes in what the session was handed back by the
        // event "compacted" first, front/session.mjs link.keep.)
        const said = ctx.link.keep(a.text, a.name, a.card);
        const sources = ctx.link.sources;
        return { data: { says: a.card ? 'the state card was kept as a memory entry in the workspace of your builder (named state-card); after your long memory was shortened it is handed back' : 'kept as a memory entry in the workspace of your builder; it is private to them, and it is not part of the knowledge base', entry: said.entry, label: said.label ?? null, sources, expires: when(said.expires) } };
      },
    },
  ].map((t) => Object.freeze(t)),
);

// The list an AI tool sees: the table, without the writing tools when the server only reads.
// annotations: the hints of the protocol, worked out from the table.
export function toolList(canWrite) {
  return TOOLS.filter((t) => canWrite || !t.writes).map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.input,
    annotations: { title: t.title, readOnlyHint: !t.writes, destructiveHint: Boolean(t.destructive), idempotentHint: !t.writes || Boolean(t.idempotent), openWorldHint: false },
  }));
}

export function toolNamed(name) {
  return TOOLS.find((t) => t.name === name) || null;
}
