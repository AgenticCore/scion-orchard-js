// The commands of the workspace per builder:
//   workspace save, workspace list, workspace show, workspace edit, workspace delete,
//   workspace restore, workspace pin, workspace use, workspace expire, workspace handover
//   memory save, memory edit, memory delete
// Each reads through the server (env.ask, the one read check) or sends a signed act
// (env.act). The acts, the asks and the read rules are in door/workspace.mjs; what an entry
// is, its label and its keeping time are in truth/workspace.mjs.
//
// Not in the command list of the plan, and added because an act has no other way in:
// "workspace save" and "memory save" (an entry must get into the workspace), "workspace
// edit" and "workspace delete" (the list names them only for memory), "workspace restore"
// (a hidden entry can still be brought back), "workspace use" (the keeping time counts
// from the last use) and "workspace expire" (expired entries are moved to hidden by a
// command, never by a timer).
//
// A share of an entry is "orchard share give PERSON r_…" with the id of the entry.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { fail } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { hide } from '../../door/via.mjs';
import { stageBytes } from '../../door/intake.mjs';
import { makeRequest } from '../../door/request.mjs';
import { SOURCE_CLASSES } from '../../truth/labels.mjs';
import { readRef } from '../../truth/refs.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { cleanPath } from '../../truth/rights.mjs';
import { MAX_ENTRY_BYTES, MAX_EXPIRE, packEntry } from '../../truth/workspace.mjs';
import { AT, REASON, WHO, YES, arg, day, idBytes, opt, short, table, textId } from './kit.mjs';

export const GROUP = { name: 'workspace', title: 'Drafts and the memory of AI actors' };

const ROW = { group: 'workspace', store: 'write', key: true };
const ENTRY = arg('entry', 'the entry (r_…), as "orchard workspace list" shows it');
const FILE = opt('file', 'path', 'the file that holds the text');
const TEXT = opt('text', 'text', 'the text itself, when it is short');
const NAME = opt('name', 'text', 'a short word to find the entry by');
const ACTOR = opt('actor', 'text', 'the name of the AI actor whose memory it is, such as researcher');
const SOURCE = opt('source', 'list', 'a file of this store the entry was made from, by its path on the line --at (give it once for each); the label of the entry is worked out from its sources');
const PERSON = opt('person', 'text', 'the person word of another builder: what of their workspace you may read');
const ALL = opt('all', 'flag', 'also your hidden and expired entries');
const HIDE_WHY = 'the keeping time of this workspace entry ended, or its builder deleted it';
const DELETE_SAYS = 'Deleted means hidden: nobody reads it any more, and you can bring it back (orchard workspace restore) until an admin hides its bytes. Only two admins purge it for good.';

const entryId = (input) => idBytes(input.entry, 'record', 'the id of an entry (r_…)');

// The key that signs, as the register of this store knows it.
function signerRow(env) {
  const k = registerOf(env.store).get(env.needSigner().keyId);
  if (!k) fail('NOT_ALLOWED', 'your key is not registered in this store');
  return k;
}

// The text the user gave: the bytes of --file, or --text.
function textOf(input) {
  if (input.file && input.text) fail('USAGE', 'give the text once: --file or --text');
  let bytes;
  if (input.file) {
    try {
      bytes = fs.readFileSync(input.file);
    } catch (err) {
      fail('BAD_PATH', `the file ${input.file} cannot be read (${err.code || err.message})`);
    }
  } else if (typeof input.text === 'string') bytes = Buffer.from(input.text, 'utf8');
  else fail('USAGE', 'the text is needed: --file FILE or --text "…"');
  if (!bytes.length) fail('USAGE', 'the text is empty');
  if (bytes.length > MAX_ENTRY_BYTES - 200) fail('TOO_BIG', `the text of an entry is at most ${MAX_ENTRY_BYTES - 200} bytes`);
  return bytes;
}

// Stores the text as the content of an entry of this builder (truth/workspace.mjs packEntry)
// and returns the 33 bytes of its id for a payload.
function stageEntry(env, kind, bytes) {
  const who = signerRow(env);
  const packed = packEntry({ kind, person: who.person, salt: randomBytes(16).toString('hex'), text: bytes });
  const out = stageBytes(env.store, packed, { path: '(a workspace entry)', now: env.now, who: who.id });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : out.held === 'too-large' ? 'TOO_BIG' : 'SECRET', `the text was not taken (${out.held}); write it without what must not be kept`);
  if (out.masked && out.masked.length) fail('SECRET', `the text holds a secret-looking value (${out.masked[0].rule}, line ${out.masked[0].line - 1}); write it without the secret`);
  env.store.flush();
  return idToBytes(out.id, 'content');
}

// The sources named by path: each is looked up on the line (or in the change) --at, and
// handed over as [class, store, content, path, change]. The class is that of this store.
function sourcesOf(env, input) {
  const paths = input.source || [];
  if (!paths.length) return [];
  const at = input.at || 'main';
  let change = at;
  if (!isId(at, 'change')) {
    const line = readRef(env.store, at);
    if (!line || !line.target) fail('UNKNOWN', `there is no line named "${at}"`);
    change = line.target;
  }
  if (!env.store.change(change)) fail('UNKNOWN', `the change ${change} is not in this store`);
  const mine = env.store.genesis.cls;
  const cls = SOURCE_CLASSES.includes(mine) ? mine : SOURCE_CLASSES[0];
  const root = env.store.rootOf(change);
  return paths.map((raw) => {
    const path = cleanPath(raw);
    const f = path ? env.store.trees.get(root, path) : null;
    if (!f || !f.hash) fail('UNKNOWN', `"${String(raw).slice(0, 100)}" is no file on "${at}"`);
    return [cls, idToBytes(env.store.id, 'record'), idToBytes(f.hash, 'content'), path, idToBytes(change, 'change')];
  });
}

function save(asked, input, env) {
  const who = signerRow(env);
  // What the key of an AI actor keeps is a memory entry, whichever of the two commands it
  // ran (the door refuses a draft signed by an actor's key).
  const kind = who.kind === 'actor' ? 'memory' : asked;
  if (kind === 'memory' && !input.actor) fail('USAGE', 'a memory entry names the AI actor it belongs to: --actor NAME');
  if (who.kind === 'actor' && !input.actor) fail('USAGE', 'the key of an AI actor names its actor: --actor NAME');
  const content = stageEntry(env, kind, textOf(input));
  return env.act('workspace-save', { kind, content, name: input.name || null, actor: input.actor || null, sources: sourcesOf(env, input) });
}

// The kind of one of my entries (the text of an edit is stored for that kind).
function kindOf(env, id, only) {
  const mine = env.ask('workspace.list', { all: true }).entries.find((e) => e.id === id);
  if (!mine) fail('UNKNOWN', `there is no entry ${id} in your workspace (orchard workspace list)`);
  if (only && mine.kind !== only) fail('USAGE', `${id} is a ${mine.kind} entry; use the command "orchard workspace …" for it`);
  return mine.kind;
}

function edit(only, input, env) {
  const kind = kindOf(env, input.entry, only);
  const content = stageEntry(env, kind, textOf(input));
  return env.act('workspace-edit', { entry: entryId(input), content, sources: sourcesOf(env, input) });
}

function remove(only, input, env) {
  if (only) kindOf(env, input.entry, only);
  const payload = { entry: entryId(input), why: null };
  if (input.reason) payload.why = textId(env, input.reason, 'the reason');
  return env.act('workspace-delete', payload);
}

const labelText = (label) => (label ? `label ${label}` : 'no label');
const untilText = (d) => (d.expires === null || d.expires === undefined ? 'pinned: it does not expire' : `kept until ${day(d.expires)}, counted from its last use`);
const stateText = (e) => (e.state === 'live' ? (e.pinned ? 'pinned' : `until ${day(e.expires)}`) : `hidden (${e.how})`);

const SAVE_OPTIONS = [FILE, TEXT, NAME, ACTOR, SOURCE, AT];
const EDIT_OPTIONS = [FILE, TEXT, SOURCE, AT];
const savedText = (d) => `Saved the ${d.kind} entry ${d.entry} in the workspace of ${d.owner}${d.actor ? ` (AI actor "${d.actor}")` : ''}: ${labelText(d.label)}, ${d.sources} source(s), ${untilText(d)}. It is private to its builder.`;
const editedText = (d) => `Changed the ${d.kind} entry ${d.entry} (version ${d.version}): ${labelText(d.label)}, ${untilText(d)}.`;
const deletedText = (d) => `Deleted the ${d.kind} entry ${d.entry}. ${DELETE_SAYS}`;

export const ROWS = [
  {
    ...ROW,
    name: 'workspace save',
    summary: 'Save a draft in your workspace on the server. It is private to you and carries the label of what it was made from.',
    who: 'a builder, with their own key; or the key of one of their AI actors, with a live grant',
    args: [],
    options: SAVE_OPTIONS,
    run: (input, env) => save('draft', input, env),
    text: savedText,
  },
  {
    ...ROW,
    name: 'memory save',
    summary: 'Save a memory entry of one of your AI actors. It belongs to you: the same actor run for another builder never sees it.',
    who: 'a builder, with their own key; or the key of the AI actor itself, with a live grant',
    args: [],
    options: SAVE_OPTIONS,
    run: (input, env) => save('memory', input, env),
    text: savedText,
  },
  {
    ...ROW,
    name: 'workspace list',
    summary: 'See your drafts and your AI actors\' memory entries, each with its label. They are private to you.',
    who: WHO.builder,
    args: [],
    options: [ALL, PERSON],
    run(input, env) {
      const args = { all: Boolean(input.all) };
      if (input.person) args.person = input.person;
      return env.ask('workspace.list', args);
    },
    text(d) {
      if (!d.entries.length) return `No entries in the workspace of ${d.person}${d.all ? '' : ' (hidden and expired ones: --all)'}.`;
      return [
        `The workspace of ${d.person} (kept ${d.keepDays} days from the last use):`,
        ...table(['entry', 'kind', 'actor', 'name', 'label', 'sources', 'state'], d.entries.map((e) => [e.id, e.kind, e.actor, e.name, e.label, e.sources, stateText(e)])),
      ].join('\n');
    },
  },
  {
    ...ROW,
    name: 'workspace show',
    summary: 'Open one draft or memory entry of your own workspace (or one a builder shared with you by name).',
    who: WHO.builder,
    args: [ENTRY],
    options: [],
    run(input, env) {
      if (!isId(input.entry, 'record')) fail('BAD_ID', 'an entry is named by its id (r_…)');
      const d = env.ask('workspace.show', { entry: input.entry });
      return { ...d, text: Buffer.from(d.text).toString('utf8') };
    },
    text(d) {
      const made = d.made.length ? d.made.map((s) => `  made from ${s.cls}: ${s.path || short(s.content)}`) : ['  made from no named source'];
      return [`${d.kind} entry ${d.id} of ${d.owner}${d.actor ? ` (AI actor "${d.actor}")` : ''}: ${labelText(d.label)}, ${stateText(d)}${d.via === 'own' ? '' : `; read through: ${d.via}`}`, ...made, '', d.text].join('\n');
    },
  },
  {
    ...ROW,
    name: 'workspace edit',
    summary: 'Change the text of an entry of your workspace. Its sources are kept, and new ones are added.',
    who: WHO.builder,
    args: [ENTRY],
    options: EDIT_OPTIONS,
    run: (input, env) => edit(null, input, env),
    text: editedText,
  },
  {
    ...ROW,
    name: 'memory edit',
    summary: 'Correct what your AI actor remembers. The builder can see and change every memory entry.',
    who: WHO.builder,
    args: [ENTRY],
    options: EDIT_OPTIONS,
    run: (input, env) => edit('memory', input, env),
    text: editedText,
  },
  {
    ...ROW,
    name: 'workspace delete',
    summary: 'Delete an entry of your workspace. It is hidden, not purged; a hold does not stop it.',
    who: WHO.builder,
    args: [ENTRY],
    options: [REASON],
    run: (input, env) => remove(null, input, env),
    text: deletedText,
  },
  {
    ...ROW,
    name: 'memory delete',
    summary: 'Delete a memory entry of your AI actor. It is hidden, not purged; a hold does not stop it.',
    who: WHO.builder,
    args: [ENTRY],
    options: [REASON],
    run: (input, env) => remove('memory', input, env),
    text: deletedText,
  },
  {
    ...ROW,
    name: 'workspace restore',
    summary: 'Bring a hidden or expired entry of your workspace back, while an admin has not hidden its bytes.',
    who: WHO.builder,
    args: [ENTRY],
    options: [],
    run: (input, env) => env.act('workspace-restore', { entry: entryId(input) }),
    text: (d) => `Brought the ${d.kind} entry ${d.entry} back: ${untilText(d)}.`,
  },
  {
    ...ROW,
    name: 'workspace pin',
    summary: 'Keep a draft or a memory entry past its keeping time, with a reason. Unpinned items go to hidden when their time ends.',
    who: WHO.builder,
    args: [ENTRY],
    options: [REASON, opt('off', 'flag', 'take the pin off again')],
    run(input, env) {
      if (input.off) return env.act('workspace-pin', { entry: entryId(input), on: false, why: null });
      const why = textId(env, input.reason, 'the reason of the pin', { min: 3 });
      return env.act('workspace-pin', { entry: entryId(input), on: true, why });
    },
    text: (d) => (d.pinned ? `Pinned the ${d.kind} entry ${d.entry}: it does not expire.` : `Took the pin off the ${d.kind} entry ${d.entry}: ${untilText(d)}.`),
  },
  {
    ...ROW,
    name: 'workspace use',
    summary: 'Say that an entry was used now: its keeping time is counted from this moment again.',
    who: 'a builder, with their own key; or the key of the AI actor whose memory it is',
    args: [ENTRY],
    options: [],
    run: (input, env) => env.act('workspace-use', { entry: entryId(input) }),
    text: (d) => `Noted the use of the ${d.kind} entry ${d.entry}: ${untilText(d)}.`,
  },
  {
    ...ROW,
    name: 'workspace expire',
    summary: 'Move the entries whose keeping time ended to hidden: yours, or for an admin everyone\'s. Nothing is purged. Without --yes it only shows them.',
    who: 'a builder for their own entries; an admin or the owner for all',
    args: [],
    options: [YES, opt('seal', 'flag', 'an admin, with --yes: also hide the bytes of every hidden entry (orchard hide), so that they leave the store and only a sealed copy stays; after that an entry cannot be brought back')],
    run(input, env) {
      const plan = env.ask('workspace.expired', {});
      const out = { all: plan.all, keepDays: plan.keepDays, done: false, due: plan.due, hidden: 0, waiting: plan.waiting, sealed: [], notSealed: [] };
      if (!input.yes) return out;
      for (let i = 0; i < plan.due.length; i += MAX_EXPIRE) {
        const part = plan.due.slice(i, i + MAX_EXPIRE);
        out.hidden += env.act('workspace-expire', { entries: part.map((e) => idToBytes(e.id, 'record')) }).hidden;
      }
      out.done = true;
      if (!input.seal) return out;
      if (!plan.all) fail('NOT_ALLOWED', 'the bytes of a hidden entry are hidden by an admin (--seal)');
      if (env.store.replica) fail('USAGE', 'the bytes are hidden on the server\'s own store: run "workspace expire --yes --seal" there');
      const after = env.ask('workspace.expired', {});
      out.waiting = after.waiting;
      for (const w of after.waiting) {
        for (const content of w.contents) {
          try {
            hide(env.store, makeRequest(env.needSigner(), 'hide', env.store.id, { content: idToBytes(content, 'content'), why: HIDE_WHY, priority: 3, at: env.now }), env.now);
            out.sealed.push(content);
          } catch (err) {
            out.notSealed.push({ content, why: String(err && err.message ? err.message : err).slice(0, 300) });
          }
        }
      }
      return out;
    },
    text(d) {
      const lines = [];
      if (!d.due.length) lines.push('No entry has passed its keeping time.');
      else if (d.done) lines.push(`Moved ${d.hidden} expired entr${d.hidden === 1 ? 'y' : 'ies'} to hidden. Nothing was purged.`);
      else lines.push(`${d.due.length} entr${d.due.length === 1 ? 'y has' : 'ies have'} passed the keeping time of ${d.keepDays} days; --yes moves them to hidden:`, ...table(['entry', 'kind', 'builder', 'since'], d.due.map((e) => [e.id, e.kind, e.owner, day(e.since)])));
      if (d.sealed.length) lines.push(`Hid the bytes of ${d.sealed.length} text(s); a sealed copy stays for the admins until two admins purge it.`);
      for (const n of d.notSealed) lines.push(`Not hidden: ${n.content}: ${n.why}`);
      const left = d.waiting.filter((w) => w.contents.some((c) => !d.sealed.includes(c)));
      if (d.all && left.length) lines.push(`${left.length} hidden entr${left.length === 1 ? 'y still has' : 'ies still have'} bytes in the store (an admin hides them with --yes --seal, or one by one with "orchard hide")${left.some((w) => w.held) ? '; a hold names some of their builders: a purge waits for its end' : ''}.`);
      return lines.join('\n');
    },
  },
  {
    ...ROW,
    name: 'workspace handover',
    summary: 'Hand a leaver\'s workspace over as a recorded HR process. It is logged and raises an alert; nobody reads a workspace quietly.',
    who: WHO.hr,
    args: [arg('person', 'the person word of the builder who left')],
    options: [opt('to', 'text', 'the person word of the builder who gets it: the successor or the manager', { need: true }), { ...REASON, need: true }],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason of the hand-over', { min: 3 });
      return env.act('workspace-handover', { person: input.person, to: input.to, why });
    },
    text: (d) => `Handed the workspace of ${d.person} (${d.entries} entr${d.entries === 1 ? 'y' : 'ies'}) over to ${d.to} until ${day(d.until)}. The owner and the auditor are told, and so they are at every read.`,
  },
];
