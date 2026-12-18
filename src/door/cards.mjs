// The door's side of feature cards and release cards.
// truth/cards.mjs says what a card is, what code rights are and what counts as not plain.
//
// Acts (log "cards" of the product store):
//   card-add          { name, title, text }   a feature card, or its next version. By a
//                     person who may write the product store. Words that hold code, a file
//                     path or a secret are refused.
//   releasecard-add   { name, title, text, status }   a release card written by a person
//                     with code rights: it is a card at once.
//   releasecard-draft { name, title, text, status, sources }   a draft: by a person without
//                     code rights, or by the key of an AI actor (with a live grant), which
//                     must name its sources: tickets and changes only, each readable to the
//                     builder behind it. It waits as an approval of the kind "release-card".
//   releasecard-set   { name, status, public, why }   the status and the public mark of a
//                     card, by a person with code rights. The public mark is a mark: saying
//                     anything in public still goes through the release path.
// The decision of a draft is the act approval-decide (door/approvals.mjs): only a person
// with code rights is among its deciders (truth/cards.mjs, codePeople), so a card with no
// approver who holds code rights never becomes one.
//
// Asks:
//   cards.list     the feature cards the asker may read
//   cards.show     { name }: one feature card with its words
//   cards.releases { name, drafts, all }: the release cards; with drafts, also the drafts
//                  the asker may see
//   cards.titles   { items, changes }: the titles of tickets and changes of THIS store, for
//                  a draft (asked of the store they are in; the words of a change's reason
//                  are cut at the first line)
//
// THE LABEL OF A DRAFT. Until a person with code rights reviewed it, a draft
// keeps the label of its sources: the read rule "card-label" (order 9) refuses its point
// and the contents of its title and words to everyone who may not read every source in the
// store that source is in, with their key as it is registered THERE. Its writer still reads
// it. A marketing key that the code store does not know therefore sees no draft made from
// titles of the code store, and reads the card once it is approved.
//
// THE READERS. "Parses as a statement" is judged by the readers of the graph layer, which
// stands above the door: whoever loads them hands a function in (setStatementReader; the
// command file of the cards does). With no reader handed in, the own patterns of
// truth/cards.mjs judge alone.

import { fail } from '../base/errors.mjs';
import { actorFault } from '../truth/actors.mjs';
import {
  CARD_NAME,
  STATUSES,
  TEXT_MAX,
  TITLE_MAX,
  codePeople,
  codeRightOf,
  draftPoint,
  draftsOfContent,
  featureCard,
  featureCards,
  featurePoint,
  hasCards,
  labelOf,
  plainFault,
  releaseCard,
  releaseCards,
  releaseDrafts,
  releasePoint,
  releaseVersion,
  releaseVersions,
  sourceStore,
  sourcesOf,
} from '../truth/cards.mjs';
import { memberOf } from '../truth/company.mjs';
import { grayOf } from '../truth/gray.mjs';
import { itemOf } from '../truth/items.mjs';
import { idOut } from '../truth/ledger.mjs';
import { registerOf } from '../truth/registry.mjs';
import { grantToActWith } from '../truth/sessions.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { addRule, checkWrite, couldRead } from './reading.mjs';

const MIN_TEXT = 10;
const MIN_REASON = 3;
const MAX_ASK = 200;
const TO_TOP = Object.freeze(['owner', 'auditor']);

// ── Plain words ──────────────────────────────────────────────────────────────

let statementReader = null;

// fn(line) -> true when the line parses as a statement of a language the readers know.
export function setStatementReader(fn) {
  if (typeof fn !== 'function') fail('FAULT', 'the reader of statements is a function of one line');
  statementReader = fn;
}

// Why these words are no words of a card, or null: { what, why, line }. For a command, so
// that words with a secret are refused before anything of them is stored.
export const cardFault = (text) => plainFault(text, statementReader);

function plainOrFail(text, what) {
  const f = cardFault(text);
  if (f) fail(f.what === 'secret' ? 'SECRET' : 'USAGE', `${what} ${f.what === 'secret' ? 'hold a secret' : `are refused: ${f.why}`}${f.line ? ` (line ${f.line})` : ''}. A card says the product in plain words: no code, no file path, no secret`);
}

// ── Helpers of the acts ──────────────────────────────────────────────────────

function needProduct(ctx) {
  const m = memberOf(ctx.store);
  if (!m || m.kind !== 'product') fail('NOT_ALLOWED', `cards are kept in the product store of the company; this store is ${m ? `its ${m.kind} store` : 'not on the list of stores'} (orchard store list)`);
}

function nameIn(v) {
  if (typeof v !== 'string' || !CARD_NAME.test(v)) fail('USAGE', 'the name of a card is a short word: small letters, digits and dashes, at most 60 (such as team-inbox or release-4-2)');
  return v;
}

// The title and the words of a card: contents of the store, plain, within their sizes.
function wordsIn(ctx) {
  const p = ctx.payload;
  const title = ctx.contentId(p.title, 'the title of the card');
  const text = ctx.contentId(p.text, 'the words of the card');
  const titleText = (ctx.textOf(title) || '').trim();
  const words = ctx.textOf(text) || '';
  if (!titleText || [...titleText].length > TITLE_MAX || /[\r\n]/.test(titleText)) fail('USAGE', `the title of a card is one line of at most ${TITLE_MAX} characters`);
  if ([...words.trim()].length < MIN_TEXT) fail('USAGE', `the words of a card are needed, in at least ${MIN_TEXT} characters`);
  if (words.length > TEXT_MAX) fail('TOO_BIG', `the words of a card are at most ${TEXT_MAX} characters`);
  plainOrFail(titleText, 'the title of the card');
  plainOrFail(words, 'the words of the card');
  return { title, text };
}

function statusIn(v) {
  if (!STATUSES.includes(v)) fail('USAGE', `the status of a release card is one of: ${STATUSES.join(', ')} (switch: behind a switch)`);
  return v;
}

function needCodeRights(ctx, what) {
  const right = codeRightOf(ctx.store, ctx.who.id);
  if (!right.ok) fail('NOT_ALLOWED', `${what} by a person with code rights; ${right.why}`);
  return right;
}

// ── card-add ─────────────────────────────────────────────────────────────────

defineAct('card-add', {
  log: 'cards',
  fields: ['name', 'title', 'text'],
  by: 'person',
  run(ctx) {
    needProduct(ctx);
    const name = nameIn(ctx.payload.name);
    checkWrite(ctx.store, ctx.who, featurePoint(name).id, ctx.now);
    const { title, text } = wordsIn(ctx);
    const had = featureCard(ctx.store, name);
    if (had && had.title === title && had.text === text) fail('EXISTS', `the feature card "${name}" says exactly this already`);
    return { result: { card: ctx.id, name, title, text, version: had ? had.versions + 1 : 1 } };
  },
});

// ── releasecard-add ──────────────────────────────────────────────────────────

defineAct('releasecard-add', {
  log: 'cards',
  fields: ['name', 'title', 'text', 'status'],
  by: 'person',
  run(ctx) {
    needProduct(ctx);
    const name = nameIn(ctx.payload.name);
    const right = needCodeRights(ctx, 'a release card is written');
    checkWrite(ctx.store, ctx.who, releasePoint(name).id, ctx.now);
    const status = statusIn(ctx.payload.status);
    const { title, text } = wordsIn(ctx);
    const had = releaseCard(ctx.store, name);
    if (had && had.title === title && had.text === text) fail('EXISTS', `the release card "${name}" says exactly this already`);
    return { result: { card: ctx.id, name, title, text, status, public: false, state: 'approved', version: releaseVersions(ctx.store, name).length + 1, code: right.store } };
  },
});

// ── releasecard-draft ────────────────────────────────────────────────────────

// The sources of a draft: tickets and changes only, each in an open store of the company,
// each readable to the builder behind the key, each with the class of its store.
function sourcesIn(ctx, list, actor) {
  const out = sourcesOf(list);
  if (!out) fail('USAGE', 'a source of a draft is [class, store id, "item" or "change", id]: a ticket or a change, never a file; one store has one class');
  if (actor && !out.length) fail('USAGE', 'a draft by an AI actor names the tickets and changes whose titles it was made from (--ticket, --from-change); it is never made from the code itself');
  for (const s of out) {
    const src = sourceStore(ctx.store, s);
    if (!src) fail('UNKNOWN', `the store ${s.store} of a source is not open beside the product store; give its folder (the home store with --store, the others with --with)`);
    if (src.genesis.cls !== s.cls) fail('NOT_ALLOWED', `a source of the store ${s.store} carries the class of that store ("${src.genesis.cls}"): the class of a label is never chosen`);
    const k = registerOf(src).get(ctx.who.id);
    if (!k || k.revoked) fail('NOT_ALLOWED', 'this key is not registered in the store of a source: a draft is made only from what the builder behind it may read');
    const what = s.kind === 'item' ? `the ticket ${s.id}` : `the change ${s.id}`;
    if (s.kind === 'item' ? !itemOf(src, s.id, ctx.now) : !src.change(s.id)) fail('UNKNOWN', `${what} is not in the store ${s.store}`);
    if (!couldRead(src, k.person, sourcePoint(src, s), ctx.now)) fail('NOT_ALLOWED', `the builder behind this key may not read ${what}`);
  }
  return out;
}

const sourcePoint = (src, s) => (s.kind === 'item' ? { kind: 'item', id: s.id, part: 'title' } : { kind: 'store', id: src.id });

defineAct('releasecard-draft', {
  log: 'cards',
  fields: ['name', 'title', 'text', 'status', 'sources'],
  by: 'any',
  run(ctx) {
    needProduct(ctx);
    const actor = ctx.who.kind === 'actor';
    if (ctx.who.kind === 'machine') fail('NOT_ALLOWED', 'a draft of a release card is written by a person or by the AI actor of a builder, never by the key of a machine');
    if (actor) {
      const fault = actorFault(ctx.store, ctx.who.id);
      if (fault) fail('NOT_ALLOWED', fault);
      // The live grant, and not one that a session used up (truth/sessions.mjs).
      const g = grantToActWith(ctx.store, ctx.who.id, ctx.now);
      if (!g.grant) fail('NOT_ALLOWED', `it offers no draft of a release card: ${g.why}`);
    }
    if (!ctx.builder || ctx.builder.off) fail('NOT_ALLOWED', ctx.builder ? 'this builder is switched off' : `the key "${ctx.who.name}" is tied to no builder`);
    const name = nameIn(ctx.payload.name);
    checkWrite(ctx.store, ctx.who, draftPoint(name).id, ctx.now);
    const status = statusIn(ctx.payload.status);
    const waiting = releaseDrafts(ctx.store).find((d) => d.name === name);
    if (waiting) fail('EXISTS', `a draft of the release card "${name}" waits already (${waiting.id}); it is approved or refused first`);
    const { title, text } = wordsIn(ctx);
    const sources = sourcesIn(ctx, ctx.payload.sources, actor);
    const deciders = codePeople(ctx.store).filter((p) => actor || p !== ctx.who.person);
    return { result: { draft: ctx.id, name, title, text, status, state: 'waiting', actor, label: labelOf(sources), sources: sources.length, deciders } };
  },
});

// ── releasecard-set ──────────────────────────────────────────────────────────

defineAct('releasecard-set', {
  log: 'cards',
  fields: ['name', 'status', 'public', 'why'],
  by: 'person',
  admin: 'releasecard-set',
  run(ctx) {
    const p = ctx.payload;
    needProduct(ctx);
    const name = nameIn(p.name);
    const right = needCodeRights(ctx, 'the status and the public mark of a release card are set');
    const card = releaseCard(ctx.store, name);
    if (!card) fail('UNKNOWN', `there is no release card "${name}" (a draft becomes a card when a person with code rights approves it)`);
    const none = (v) => v === null || v === undefined;
    const status = none(p.status) ? null : statusIn(p.status);
    if (!none(p.public) && typeof p.public !== 'boolean') fail('USAGE', 'the public mark is yes or no');
    const pub = none(p.public) ? null : p.public;
    if (status === null && pub === null) fail('USAGE', 'say what is set: the status, the public mark, or both');
    if ((status === null || status === card.status) && (pub === null || pub === card.public)) fail('EXISTS', `the release card "${name}" says this already`);
    let why = null;
    if (!none(p.why)) why = ctx.contentId(p.why, 'the reason');
    if (pub === true && (!why || [...(ctx.textOf(why) || '').trim()].length < MIN_REASON)) fail('NEEDS_REASON', 'marking a card as "may be said in public" needs a reason');
    return {
      result: { card: card.id, name, status: status ?? card.status, public: pub ?? card.public, was: { status: card.status, public: card.public }, why },
      about: { card: card.id, status: status ?? card.status, public: pub ?? card.public, code: right.store },
      alerts: pub !== null && pub !== card.public ? [{ kind: 'card-public', to: [...TO_TOP] }] : [],
    };
  },
});

// ── The label of a draft: the read rule ──────────────────────────────────────

// Why this key may not read this draft because of what it was made from; null when it may.
function labelFault(ctx, v) {
  if (v.state === 'approved') return null;
  if (v.by && v.by === ctx.person) return null;
  for (const s of v.sources) {
    const src = sourceStore(ctx.store, s);
    if (!src) return `it is a draft made from ${s.cls} material of a store that is not open here`;
    const k = registerOf(src).get(ctx.who.id);
    if (!k || k.revoked || !couldRead(src, k.person, sourcePoint(src, s), ctx.now)) return `it is a draft made from ${s.cls} material this key may not read; it keeps that label until a person with code rights reviewed it`;
  }
  return null;
}

addRule(
  'card-label',
  (ctx, point) => {
    if (!hasCards(ctx.store)) return null;
    // (The key of an AI actor: the rules "actor-grant" and "actor" judge its builder, and
    // this rule is asked again for the builder.)
    if (ctx.who.kind === 'actor') return null;
    let drafts = [];
    if (point.kind === 'content' && typeof point.id === 'string') drafts = draftsOfContent(ctx.store, point.id);
    else if (point.kind === 'file' && typeof point.draft === 'string') {
      const v = releaseVersion(ctx.store, point.draft);
      if (v) drafts = [v];
    }
    for (const v of drafts) {
      const fault = labelFault(ctx, v);
      if (fault) return { deny: fault };
    }
    return null;
  },
  9,
);

// ── Asks ─────────────────────────────────────────────────────────────────────

// The text of a content the asker was let through to; null when it is hidden or not here.
function wordsOf(store, id) {
  if (!id || grayOf(store, id)) return null;
  const size = store.content.sizeOf(id);
  if (size === null || size > 4 * TEXT_MAX) return null;
  const bytes = store.content.get(id);
  return bytes ? Buffer.from(bytes).toString('utf8') : null;
}

const featureRow = (store, c, full) => ({ name: c.name, id: c.id, title: wordsOf(store, c.title), ...(full ? { text: wordsOf(store, c.text) } : {}), by: c.by, at: c.at, first: c.first, versions: c.versions });

defineAsk('cards.list', {
  run(ctx) {
    const all = featureCards(ctx.store);
    const kept = new Set(ctx.filter(all.map((c) => featurePoint(c.name))).map((pt) => pt.id));
    return { store: ctx.store.id, cards: all.filter((c) => kept.has(featurePoint(c.name).id)).map((c) => featureRow(ctx.store, c, false)) };
  },
});

defineAsk('cards.show', {
  run(ctx, args) {
    const name = nameIn(args.name);
    // The read is asked first: who may not read the folder of the cards learns nothing,
    // also not whether a card of this name exists.
    ctx.read(featurePoint(name));
    const c = featureCard(ctx.store, name);
    if (!c) fail('UNKNOWN', `there is no feature card "${name}" (orchard card list)`);
    return { store: ctx.store.id, ...featureRow(ctx.store, c, true) };
  },
});

function releaseRow(ctx, v, full) {
  return {
    name: v.name,
    id: v.id,
    title: wordsOf(ctx.store, v.title),
    ...(full ? { text: wordsOf(ctx.store, v.text) } : {}),
    status: v.status,
    public: v.public,
    state: v.state,
    draft: v.draft,
    actor: v.actor,
    by: v.by,
    at: v.at,
    label: v.label,
    madeFrom: v.madeFrom,
    sources: v.sources.length,
    approved: v.approved ? { by: v.approved.by, at: v.approved.at } : null,
    refused: v.refused ? { by: v.refused.by, at: v.refused.at } : null,
    mayApprove: v.state === 'waiting' && ctx.who.kind === 'person' && codeRightOf(ctx.store, ctx.who.id).ok && (v.actor || v.by !== ctx.person),
  };
}

defineAsk('cards.releases', {
  run(ctx, args) {
    const only = args.name === undefined || args.name === null ? null : nameIn(args.name);
    const full = only !== null;
    const pick = (list) => list.filter((v) => !only || v.name === only);
    const cards = pick(releaseCards(ctx.store));
    const keptC = new Set(ctx.filter(cards.map((v) => releasePoint(v.name))).map((pt) => pt.id));
    let drafts = [];
    if (args.drafts === true || args.all === true) {
      const list = pick(releaseDrafts(ctx.store, args.all === true));
      const keptD = new Set(ctx.filter(list.map((v) => ({ ...draftPoint(v.name), draft: v.id }))).map((pt) => pt.draft));
      drafts = list.filter((v) => keptD.has(v.id));
    }
    if (only && !cards.some((v) => keptC.has(releasePoint(v.name).id)) && !drafts.length) fail('UNKNOWN', `there is no release card "${only}" that this key may read (orchard releasecard list)`);
    return {
      store: ctx.store.id,
      cards: cards.filter((v) => keptC.has(releasePoint(v.name).id)).map((v) => releaseRow(ctx, v, full)),
      drafts: drafts.map((v) => releaseRow(ctx, v, full)),
      codeRights: ctx.who.kind === 'person' && codeRightOf(ctx.store, ctx.who.id).ok,
    };
  },
});

// The titles of tickets and changes of this store, for a draft. Nothing but titles: the
// title of an item (truth/items.mjs keeps it as text) and the first line of the reason of a
// change. A thing the asker may not read is refused, and nothing of it is told.
defineAsk('cards.titles', {
  run(ctx, args) {
    const items = Array.isArray(args.items) ? args.items : [];
    const changes = Array.isArray(args.changes) ? args.changes : [];
    if (items.length + changes.length > MAX_ASK) fail('TOO_BIG', `at most ${MAX_ASK} tickets and changes at a time`);
    const cls = ctx.store.genesis.cls;
    const out = [];
    for (const raw of items) {
      const id = idOut(raw, 'record', 'the id of a ticket');
      ctx.read({ kind: 'item', id, part: 'title' });
      const it = itemOf(ctx.store, id, ctx.now);
      if (!it) fail('UNKNOWN', `there is no ticket ${id} in this store`);
      out.push({ kind: 'item', id, title: String(it.title || '').slice(0, 200), cls });
    }
    if (changes.length) ctx.read({ kind: 'store', id: ctx.store.id });
    for (const raw of changes) {
      const id = idOut(raw, 'change', 'the id of a change');
      const c = ctx.store.change(id);
      if (!c) fail('UNKNOWN', `there is no change ${id} in this store`);
      const words = wordsOf(ctx.store, c.reason) || '';
      out.push({ kind: 'change', id, title: (words.split(/\r?\n/).find((l) => l.trim()) || '').trim().slice(0, 200), cls });
    }
    return { store: ctx.store.id, class: cls, titles: out };
  },
});
