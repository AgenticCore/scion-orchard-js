// The commands of the cards and of the lens per role:
//   card add, card list, card show
//   releasecard draft, releasecard add, releasecard approve, releasecard set, releasecard list
//   lens show, lens check
//
// Cards are records of the product store. A command finds it among the stores that are open:
// the store of --store when that is the product store (a marketing key opens it alone), or
// the one product store given with --with beside the home store. A release card is written
// or approved by a person with code rights, and those are asked of the code store: it must
// be open beside the product store (--store CODE --with PRODUCT).
//
// "releasecard list --name NAME" shows one release card with its words (the list of
// commands has no "releasecard show").
//
// This file also hands the readers of the graph layer to the door (door/cards.mjs,
// setStatementReader): a line of a card counts as code when a reader of a programming
// language finds a declaration or an import in it.

import fs from 'node:fs';
import { fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { cardFault, setStatementReader } from '../../door/cards.mjs';
import { READERS, readText } from '../../graph/reader/index.mjs';
import { STATUSES, STATUS_WORDS, TEXT_MAX, TITLE_MAX } from '../../truth/cards.mjs';
import { membersOf, membersOfKind, strangersOf } from '../../truth/company.mjs';
import { kindOfClass } from '../../truth/stores.mjs';
import { LIMIT, REASON, WHO, arg, day, needId, opt, short, table, textId } from './kit.mjs';

export const GROUP = { name: 'cards', title: 'Feature cards, release cards and the lens per role' };

// ── The readers, handed to the door ──────────────────────────────────────────

const CODE_LANGUAGES = new Set(['javascript', 'typescript', 'python', 'go', 'java', 'csharp', 'rust', 'ruby']);
const DECLARES = new Set(['function', 'class', 'method', 'variable', 'type']);

// Does this one line parse as a statement of a programming language the readers know?
export function readsAsStatement(line) {
  for (const reader of READERS) {
    if (!CODE_LANGUAGES.has(reader.LANGUAGE)) continue;
    const reading = readText(`card${reader.EXTENSIONS[0]}`, line);
    if (reading.pieces.some((p) => DECLARES.has(p.kind)) || reading.refs.some((r) => r.kind === 'import')) return true;
  }
  return false;
}

setStatementReader(readsAsStatement);

// ── Helpers ──────────────────────────────────────────────────────────────────

const ROW = { group: 'cards', store: 'write', key: true };
const NAME = arg('name', 'the name of the card: a short word (small letters, digits, dashes), such as team-inbox');
const TITLE = opt('title', 'text', 'the title of the card: one line, in plain words', { need: true });
const TEXT = opt('text', 'text', 'the text itself, when it is short');
const FILE = opt('file', 'path', 'the file that holds the text');
const STATUS = opt('status', 'choice', 'shipped, switch (behind a switch) or planned', { choices: [...STATUSES] });

// The product store among the stores that are open here.
function productOf(env) {
  const rows = membersOfKind(env.store, 'product').filter((r) => !r.archived);
  if (rows.length === 1) return rows[0].store;
  if (!rows.length) fail('USAGE', 'cards are kept in the product store of the company, and none is open here. Give its folder: --store PRODUCT, or --store HOME --with PRODUCT (orchard store list)');
  return fail('USAGE', `${rows.length} product stores are open here (${rows.map((r) => r.name).join(', ')}); open one`);
}

// How a call is sent to a store that is not the store of --store.
const at = (env, store) => (store === env.store ? {} : { store });
const envOf = (env, store) => ({ store, now: env.now, needSigner: env.needSigner });

function wordsIn(input, what) {
  if (input.file && input.text) fail('USAGE', 'give the text once: --file or --text');
  let text;
  if (input.file) {
    try {
      text = fs.readFileSync(input.file, 'utf8');
    } catch (err) {
      fail('BAD_PATH', `the file ${input.file} cannot be read (${err.code || err.message})`);
    }
  } else text = input.text;
  if (typeof text !== 'string' || !text.trim()) fail('USAGE', `${what} are needed: --text "…" or --file FILE`);
  return text;
}

// Refused before anything is stored: words with code, a file path or a secret.
function plain(text, what) {
  const f = cardFault(text);
  if (f) fail(f.what === 'secret' ? 'SECRET' : 'USAGE', `${what} ${f.what === 'secret' ? 'hold a secret' : `are refused: ${f.why}`}${f.line ? ` (line ${f.line})` : ''}. A card says the product in plain words: no code, no file path, no secret`);
  return text;
}

// The title and the words of a card as contents of the product store.
function staged(env, product, input, words) {
  plain(input.title, 'the title of the card');
  plain(words, 'the words of the card');
  const e = envOf(env, product);
  return { title: textId(e, input.title, 'the title of the card', { max: TITLE_MAX }), text: textId(e, words, 'the words of the card', { max: TEXT_MAX }) };
}

const pub = (v) => (v ? 'may be said in public' : 'not for the public');
const from = (r) => (r.sources ? `made from ${r.sources} title${r.sources === 1 ? '' : 's'} (${r.madeFrom})` : 'no sources named');

function releaseLines(r) {
  const head = r.state === 'approved' ? `The release card "${r.name}": ${r.title}` : `A draft of the release card "${r.name}" (${r.state === 'waiting' ? 'waits for a person with code rights' : 'refused'}): ${r.title}`;
  return [
    head,
    `  ${STATUS_WORDS[r.status]}; ${pub(r.public)}`,
    r.state === 'approved' ? `  ${r.draft ? `drafted by ${r.by}${r.actor ? ' (through an AI actor)' : ''}, ${from(r)}; approved by ${r.approved.by} on ${day(r.approved.at)}` : `written by ${r.by} on ${day(r.at)} (a person with code rights)`}` : `  drafted by ${r.by}${r.actor ? ' (through an AI actor)' : ''} on ${day(r.at)}, ${from(r)}; it keeps the label "${r.label || 'none'}" until it is reviewed: ${r.id}`,
    ...(typeof r.text === 'string' ? ['', r.text] : r.text === null ? ['', '(its words were hidden)'] : []),
  ];
}

export const ROWS = [
  {
    ...ROW,
    name: 'card add',
    summary: 'Write a feature card: the product in plain words, for marketing and sales. A card that holds code, a file path or a secret is refused. The same name again is the next version of the card.',
    who: 'a person who may write the product store',
    args: [NAME],
    options: [TITLE, TEXT, FILE],
    run(input, env) {
      const product = productOf(env);
      const words = wordsIn(input, 'the words of the card');
      return env.act('card-add', { name: input.name, ...staged(env, product, input, words) }, at(env, product));
    },
    text: (d) => `${d.version > 1 ? `Wrote version ${d.version} of` : 'Wrote'} the feature card "${d.name}" (${d.card}). Who may read the product store reads it: orchard card show ${d.name}`,
  },
  {
    ...ROW,
    name: 'card list',
    summary: 'List the feature cards. This is how marketing and sales learn the product without reading code.',
    who: WHO.key,
    args: [],
    options: [],
    run(input, env) {
      const product = productOf(env);
      return env.ask('cards.list', {}, at(env, product));
    },
    text: (d) => (d.cards.length ? table(['NAME', 'TITLE', 'VERSION', 'WRITTEN', 'BY'], d.cards.map((c) => [c.name, c.title ?? '(hidden)', c.versions, day(c.at), c.by])).join('\n') : 'There is no feature card you may read (orchard card add).'),
  },
  {
    ...ROW,
    name: 'card show',
    summary: 'Read one feature card.',
    who: WHO.key,
    args: [NAME],
    options: [],
    run(input, env) {
      const product = productOf(env);
      return env.ask('cards.show', { name: input.name }, at(env, product));
    },
    text: (d) => [`The feature card "${d.name}": ${d.title ?? '(hidden)'}`, `  version ${d.versions}, written by ${d.by} on ${day(d.at)}`, '', d.text ?? '(its words were hidden)'].join('\n'),
  },
  {
    ...ROW,
    name: 'releasecard draft',
    summary: 'Draft a release card from the titles of tickets and changes only, never from the code: by an AI actor (with its key), or by a person without code rights. The draft is no card yet: it keeps the label of its sources until a person with code rights reviewed it.',
    who: 'a builder, or the AI actor of a builder with a grant',
    args: [NAME],
    options: [
      TITLE,
      TEXT,
      FILE,
      { ...STATUS, need: true },
      opt('ticket', 'list', 'a ticket (the id of an item, r_…) whose title the draft is made from; give it once for each'),
      opt('from-change', 'list', 'a change (c_…) whose title (the first line of its reason) the draft is made from; give it once for each'),
    ],
    run(input, env) {
      const product = productOf(env);
      const open = [env.store, ...env.with];
      // The store each ticket and change is in, among the stores open here.
      const asked = new Map();
      const put = (s, key, bytes) => {
        if (!asked.has(s)) asked.set(s, { items: [], changes: [] });
        asked.get(s)[key].push(bytes);
      };
      for (const id of input.ticket || []) {
        needId(id, 'record', 'the id of a ticket (r_…)');
        const s = open.find((x) => x.records.last('items', id)) || fail('UNKNOWN', `the ticket ${id} is in none of the stores open here; give the folder of its store with --with`);
        put(s, 'items', idToBytes(id, 'record'));
      }
      for (const id of input['from-change'] || []) {
        needId(id, 'change', 'the id of a change (c_…)');
        const s = open.find((x) => x.change(id)) || fail('UNKNOWN', `the change ${id} is in none of the stores open here; give the folder of its store with --with`);
        put(s, 'changes', idToBytes(id, 'change'));
      }
      const titles = [];
      const sources = [];
      for (const [s, want] of asked) {
        const got = env.ask('cards.titles', want, at(env, s));
        for (const t of got.titles) {
          titles.push(t.title);
          sources.push([t.cls, idToBytes(s.id, 'record'), t.kind, idToBytes(t.id, t.kind === 'item' ? 'record' : 'change')]);
        }
      }
      // With no words given, the draft is the list of the titles and nothing else.
      const given = input.text !== undefined || input.file !== undefined;
      if (!given && !titles.length) fail('USAGE', 'a draft is made from the titles of tickets and changes (--ticket, --from-change), or its words are given (--text, --file)');
      const words = given ? wordsIn(input, 'the words of the draft') : ['In this release:', ...titles.map((t) => `- ${t}`)].join('\n');
      const done = env.act('releasecard-draft', { name: input.name, ...staged(env, product, input, words), status: input.status, sources }, at(env, product));
      return { ...done, titles: titles.length };
    },
    text: (d) =>
      [
        `Drafted the release card "${d.name}" (${d.draft}), from ${d.sources} title${d.sources === 1 ? '' : 's'}.`,
        d.label ? `It keeps the label "${d.label}" of its sources until it is reviewed: only who may read them sees it.` : 'It names no sources.',
        d.deciders.length ? `It becomes a card when a person with code rights approves it (orchard releasecard approve ${d.name}): ${d.deciders.join(', ')}` : 'Nobody here holds code rights: it becomes a card only when the code store of the company is open beside the product store and a person with code rights approves it.',
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'releasecard add',
    summary: 'Write a release card yourself, as a person with code rights: what is in the release, in plain words, with its status. It is a card at once.',
    who: 'a person with code rights',
    args: [NAME],
    options: [TITLE, TEXT, FILE, { ...STATUS, need: true }],
    run(input, env) {
      const product = productOf(env);
      const words = wordsIn(input, 'the words of the card');
      return env.act('releasecard-add', { name: input.name, ...staged(env, product, input, words), status: input.status }, at(env, product));
    },
    text: (d) => `Wrote the release card "${d.name}" (${d.card}): ${STATUS_WORDS[d.status]}; not for the public until it is marked (orchard releasecard set ${d.name} --in-public yes).`,
  },
  {
    ...ROW,
    name: 'releasecard approve',
    summary: 'Approve the draft of a release card as a person with code rights, or refuse it with a reason (--no). Without such an approver a draft never becomes a card.',
    who: 'a person with code rights (never the one who drafted it; the builder behind an AI actor reviews their own actor\'s draft)',
    args: [NAME],
    options: [opt('no', 'flag', 'refuse it; give the reason'), REASON],
    run(input, env) {
      const product = productOf(env);
      const seen = env.ask('cards.releases', { name: input.name, drafts: true }, at(env, product));
      const draft = seen.drafts.find((d) => d.state === 'waiting');
      if (!draft) fail('UNKNOWN', `no draft of the release card "${input.name}" waits (orchard releasecard list --drafts)`);
      if (!seen.codeRights) fail('NOT_ALLOWED', 'a release card is approved or refused by a person with code rights: your key must be a live key of a person in the code store of the company, with the right "code" or a write right there, and that store must be open here (--store CODE --with PRODUCT)');
      if (input.no && (typeof input.reason !== 'string' || !input.reason.trim())) fail('NEEDS_REASON', 'a refusal needs a reason: --reason "what is wrong"');
      const why = typeof input.reason === 'string' && input.reason.trim() ? textId(envOf(env, product), input.reason, 'the reason of the decision', { min: 3 }) : null;
      const done = env.act('approval-decide', { log: 'cards', approval: idToBytes(draft.id, 'record'), answer: input.no ? 'no' : 'yes', why }, at(env, product));
      return { name: input.name, draft: draft.id, answer: done.answer, decision: done.id, label: draft.label };
    },
    text: (d) => (d.answer === 'yes' ? `Approved the release card "${d.name}" (${short(d.draft)}): it is a card of the product store now${d.label ? `, and no longer carries the label "${d.label}" of its sources` : ''}. The decision is ${d.decision}.` : `Refused the draft of the release card "${d.name}". It never becomes a card and stays readable in the record. The decision is ${d.decision}.`),
  },
  {
    ...ROW,
    name: 'releasecard set',
    summary: 'Set the status of a release card (shipped, behind a switch, planned) and whether it may be said in public. The public mark publishes nothing: that goes through the release path.',
    who: 'a person with code rights',
    args: [NAME],
    options: [STATUS, opt('in-public', 'choice', 'yes: it may be said in public (give the reason); no: it may not', { choices: ['yes', 'no'] }), REASON],
    run(input, env) {
      const product = productOf(env);
      const payload = { name: input.name };
      if (input.status !== undefined) payload.status = input.status;
      if (input['in-public'] !== undefined) payload.public = input['in-public'] === 'yes';
      if (typeof input.reason === 'string' && input.reason.trim()) payload.why = textId(envOf(env, product), input.reason, 'the reason', { min: 3 });
      return env.act('releasecard-set', payload, at(env, product));
    },
    text: (d) => [`The release card "${d.name}": ${STATUS_WORDS[d.status]}; ${pub(d.public)}.`, ...(d.public ? ['Nothing was published: saying it in public goes through the release path (two people release one named version), which is off until the owner turns it on.'] : [])].join('\n'),
  },
  {
    ...ROW,
    name: 'releasecard list',
    summary: 'List the release cards. Marketing learns a release from these, never from the code store. With --name: one card with its words. With --drafts: also the drafts you may see.',
    who: WHO.key,
    args: [],
    options: [opt('name', 'text', 'only the release card of this name, with its words'), opt('drafts', 'flag', 'also the drafts that wait for a person with code rights'), opt('all', 'flag', 'also the drafts that were refused')],
    run(input, env) {
      const product = productOf(env);
      const args = {};
      if (input.name !== undefined) args.name = input.name;
      if (input.drafts) args.drafts = true;
      if (input.all) args.all = true;
      return env.ask('cards.releases', args, at(env, product));
    },
    text: (d) => {
      const rows = [...d.cards, ...d.drafts];
      if (!rows.length) return 'There is no release card you may read.';
      if (rows.some((r) => r.text !== undefined)) return rows.flatMap((r) => [...releaseLines(r), '']).join('\n').trimEnd();
      return table(['NAME', 'TITLE', 'STATUS', 'PUBLIC', 'STATE', 'LABEL', 'BY'], rows.map((r) => [r.name, r.title ?? '(hidden)', STATUS_WORDS[r.status], r.public ? 'yes' : 'no', r.state === 'approved' ? 'card' : r.state === 'waiting' ? 'draft' : 'refused', r.label || '-', r.state === 'approved' ? r.approved.by : r.by])).join('\n');
    },
  },
  {
    ...ROW,
    name: 'lens show',
    summary: 'See what your role is shown: which kinds of node, in which layers, and which stores your machine should hold. With --line: the nodes of that line as your lens shows them.',
    who: WHO.person,
    args: [],
    options: [
      opt('function', 'text', 'the function'),
      opt('line', 'text', 'the line (default: main)'),
      opt('under', 'text', 'only pieces of this folder'),
      LIMIT,
    ],
    run(input, env) {
      const args = {};
      if (input.function !== undefined) args.fn = input.function;
      if (input.line !== undefined) args.line = input.line;
      if (input.under !== undefined) args.under = input.under;
      if (input.limit !== undefined) args.limit = input.limit;
      return env.ask('lens.show', args);
    },
    text: (d) =>
      [
        d.fn ? `The lens of the function "${d.fn}"${d.own ? ' (yours)' : ''}${d.known ? '' : ': none was set, so everything you may read is shown'}:` : 'You have no function, so no lens: everything you may read is shown.',
        `  kinds of node shown: ${d.lens.shows.join(', ')}`,
        `  layers: ${d.lens.layers ? d.lens.layers.join(', ') : 'every layer'}`,
        `  stores your machine should hold: ${d.lens.stores.join(', ') || '-'}${d.lens.never.length ? `; never: ${d.lens.never.join(', ')}` : ''}`,
        `  Plugins of the AI actors of this function: ${d.plugins === null ? 'not set (the pick of the Director alone decides)' : d.plugins.join(', ') || 'none'}`,
        'A lens widens no reading: the access rules of each store decide what you may read.',
        ...(d.line ? ['', `The line ${d.line} through this lens (${d.nodes.length} shown${d.more ? ', more left out' : ''}):`, ...table(['KIND', 'NAME', 'LAYER', 'FILE'], d.nodes.map((n) => [n.kind, n.name || '-', n.layer, `${n.path}:${n.line}`]))] : []),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'lens check',
    summary: 'Check that this machine holds the right stores for your role: a developer the code store, marketing and sales the product store and never the code store. It warns; the access rules of the server do the enforcing.',
    who: WHO.person,
    args: [],
    options: [opt('function', 'text', 'the function')],
    run(input, env) {
      const mine = env.ask('lens.show', input.function !== undefined ? { fn: input.function } : {});
      const held = [...membersOf(env.store).map((m) => ({ kind: m.kind, name: m.name, class: m.cls, listed: true, archived: m.archived })), ...strangersOf(env.store).map((s) => ({ kind: kindOfClass(s.genesis.cls), name: String(s.genesis.name || '').slice(0, 40), class: s.genesis.cls, listed: false, archived: false }))];
      const warnings = [];
      if (!mine.fn) warnings.push('you have no function, so there is nothing to check; your manager proposes one (orchard tree propose)');
      else if (!mine.known) warnings.push(`no lens was set for the function "${mine.fn}", so there is nothing to check (orchard persona set)`);
      for (const need of mine.lens.stores) if (!held.some((h) => h.kind === need && !h.archived)) warnings.push(`this machine holds no ${need} store, and the function "${mine.fn}" works with one; open it beside this store (--with FOLDER), or make a clone of it`);
      for (const h of held) if (mine.lens.never.includes(h.kind)) warnings.push(`this machine holds the ${h.kind} store "${h.name}", and the function "${mine.fn}" is shown no code: the product is learned from the cards of the product store. The access rules of the server decide what your key reads; remove the copy from this machine`);
      for (const h of held) if (!h.listed) warnings.push(`the store "${h.name}" (class ${h.class}) was opened here and is not on the list of stores of this company (orchard store list)`);
      return { fn: mine.fn, lens: mine.lens, held, warnings, ok: warnings.length === 0 };
    },
    text: (d) =>
      [
        `This machine holds: ${d.held.map((h) => `${h.name} (${h.kind})`).join(', ')}.`,
        ...(d.ok ? [`That fits the function "${d.fn}".`] : d.warnings.map((w) => `Warning: ${w}.`)),
        'This check only warns. What a key may read is decided by the access rules of each store, on the server.',
      ].join('\n'),
  },
];
