// The commands of named shares:
//   share give, share list, share inbox, share pass, share end, share confirm, share ask
// Every one of them goes through the server (env.act or env.ask): the shares are judged
// there (door/shares.mjs), and every read is written into the access log.
//
// A point is written as a path, or the id of an item (r_…). A path is the folder or the file
// it is in the lines (share give, share pass); a "/" at its end, or "folder:", "file:" or
// "item:" in front, says it outright, and a path that is not what it says is refused.
// (share ask: a path without "/" is asked for as a file.)

import { fail } from '../../base/errors.mjs';
import { REASON, WHO, arg, dateOf, day, idBytes, opt, short, table, textId } from './kit.mjs';

const NEED_REASON = { ...REASON, need: true };
const ALL = opt('all', 'flag', 'also the shares that ended');
const UNTIL = opt('until', 'text', 'the end date, such as 2026-12-31 (the share works to the end of that day, UTC)');
const PASS = opt('pass', 'flag', 'the receiver may pass it on (each step can only narrow it)');
// A share opens its points in every line, so the paths are looked up in every line you may
// see unless you name one; this option does not follow the line of the folder.
const SHARE_LINE = opt('line', 'text', 'the one line to look the paths up in (default: every line you may see; a share opens its points in every line)');
const POINTS_ABOUT = 'what is shared: a file (docs/plan.md), a folder (docs or docs/: a folder is shared with everything under it), or an item (r_…). A path that is no file or folder is refused';

// A point as the user typed it -> { kind, id } for the request.
function pointIn(text) {
  const t = String(text ?? '').trim();
  if (!t) fail('USAGE', 'a point is a file, a folder (ending in /) or an item id (r_…)');
  const m = /^(folder|file|item):(.+)$/.exec(t);
  let kind;
  let rest;
  if (m) {
    kind = m[1];
    rest = m[2].trim();
  } else if (t.startsWith('r_')) {
    kind = 'item';
    rest = t;
  } else {
    // A path without "/" at its end may be a folder or a file: the server says which
    // (resolved below), so that "src/truth" shares the folder src/truth when it is one.
    kind = t.endsWith('/') ? 'folder' : 'path';
    rest = t;
  }
  if (kind === 'item') return { kind, id: idBytes(rest, 'record', 'the id of an item') };
  return { kind, id: rest };
}

// The points with every path as it is in the lines (the ask "share.points"): a folder is a
// folder, a file a file; a path that is neither is refused there. Items stay as they are.
// Returns the points to sign: the items, then the paths as the server found them.
function resolved(env, points, line, to) {
  const paths = points.filter((p) => p.kind !== 'item');
  if (!paths.length) return points;
  const got = env.ask('share.points', { points: paths, line: line ?? null, to: to ?? null }).points;
  return [...points.filter((p) => p.kind === 'item'), ...got.map((p) => ({ kind: p.kind, id: p.id }))];
}

// What was shared, in words: "the folder src/truth and everything under it (37 files you
// reach in the line work)", "the file docs/plan.md", "the item r_…".
function shownText(list) {
  return list
    .map((s) => {
      if (s.kind === 'item') return `the item ${short(s.id)}`;
      if (s.kind === 'file') return `the file ${s.id}`;
      const n = s.more ? `more than ${s.files} files` : `${s.files} file${s.files === 1 ? '' : 's'}`;
      return `the folder ${s.id} and everything under it (${n} you reach in the line ${s.line})`;
    })
    .join(', ');
}

const pointText = (p) => (p.kind === 'item' ? `item ${short(p.id)}` : p.kind === 'folder' ? `${p.id}/` : p.id);
const pointsText = (list) => (list && list.length ? list.map(pointText).join(', ') : '-');
const stateText = (s) => {
  if (s.state === 'ended') return `ended ${day(s.end && s.end.at)} (${s.end ? s.end.how : '-'})`;
  if (s.state === 'to-confirm') return `to confirm by ${s.wait ? s.wait.deciders.join(', ') || 'nobody' : '-'} before ${day(s.wait && s.wait.due)}`;
  return 'live';
};

export const GROUP = { name: 'shares', title: 'Named shares' };

export const ROWS = [
  {
    name: 'share give',
    group: 'shares',
    summary: 'Give named points (a folder, a file, an item) to one builder, with an end date. Never more than you reach yourself; with nobody reporting to you, only your own work.',
    who: WHO.builder,
    store: 'write',
    key: true,
    args: [arg('to', 'the person word of the builder who gets it, such as p-7f3a9c21e0'), arg('point', POINTS_ABOUT, { many: true })],
    options: [{ ...UNTIL, need: true }, PASS, SHARE_LINE, NEED_REASON],
    run(input, env) {
      const until = dateOf(input.until, 'the end date');
      const line = input.line || null;
      const points = resolved(env, input.point.map(pointIn), line, input.to);
      const why = textId(env, input.reason, 'the reason of the share', { min: 3 });
      const args = { to: input.to, points, until, pass: Boolean(input.pass), why };
      if (line) args.line = line;
      return env.act('share-give', args);
    },
    text: (d) => `Shared ${d.shown ? shownText(d.shown) : pointsText(d.points)} with ${d.to} until ${day(d.until)}${d.pass ? ' (may be passed on)' : ''}. The share is ${d.id}.`,
  },
  {
    name: 'share list',
    group: 'shares',
    summary: 'See the shares you gave (or hold after confirming them): to whom, what, until when, and their state.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [ALL],
    run(input, env) {
      return env.ask('share.list', { all: Boolean(input.all) });
    },
    text: (d) =>
      d.shares.length
        ? table(['share', 'to', 'what', 'until', 'pass', 'state'], d.shares.map((s) => [short(s.id), s.to, pointsText(s.points), day(s.until), s.pass ? 'yes' : 'no', stateText(s)])).join('\n')
        : 'You have given no share that stands.',
  },
  {
    name: 'share inbox',
    group: 'shares',
    summary: 'See everything that was shared with you by name, and nothing else.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [ALL],
    run(input, env) {
      return env.ask('share.inbox', { all: Boolean(input.all) });
    },
    text: (d) =>
      d.shares.length
        ? table(['share', 'from', 'what', 'until', 'pass', 'state', 'opens now'], d.shares.map((s) => [short(s.id), s.holder || s.giver || '-', pointsText(s.points), day(s.until), s.pass ? 'yes' : 'no', stateText(s), s.works ? 'yes' : 'no'])).join('\n')
        : 'Nothing is shared with you.',
  },
  {
    name: 'share pass',
    group: 'shares',
    summary: 'Pass a share on to another builder, when its giver marked it "may pass on". Each step only narrows: fewer points, an end no later.',
    who: 'the builder the share was given to',
    store: 'write',
    key: true,
    args: [arg('share', 'the id of the share (r_…), as "orchard share inbox" shows it'), arg('to', 'the person word of the builder who gets it'), arg('point', `${POINTS_ABOUT} (default: all the points of the share)`, { need: false, many: true })],
    options: [{ ...UNTIL, about: 'the end date (default: the end of the share you pass on; never later)' }, PASS, NEED_REASON],
    run(input, env) {
      const share = idBytes(input.share, 'record', 'the id of a share');
      const points = resolved(env, (input.point || []).map(pointIn), null);
      const until = input.until ? dateOf(input.until, 'the end date') : null;
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('share-pass', { share, to: input.to, points, until, pass: Boolean(input.pass), why });
    },
    text: (d) => `Passed ${pointsText(d.points)} on to ${d.to}${d.until ? ` until ${day(d.until)}` : ''}${d.pass ? ' (may be passed on)' : ''}. The share is ${d.id}; it ends when ${short(d.from)} ends.`,
  },
  {
    name: 'share end',
    group: 'shares',
    summary: 'End a share. Everything passed on from it ends too. (The same withdraws a request you made, or says no to one you got.)',
    who: 'the giver, the one who confirmed it, the one who must confirm it, or someone above the giver',
    store: 'write',
    key: true,
    args: [arg('share', 'the id of the share (r_…), or of a request')],
    options: [NEED_REASON],
    run(input, env) {
      const share = idBytes(input.share, 'record', 'the id of a share');
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('share-end', { share, why });
    },
    text: (d) => (d.request ? `The request ${d.share} is closed.` : `Ended the share ${d.share}${d.ended > 1 ? `, and ${d.ended - 1} passed on from it` : ''}.`),
  },
  {
    name: 'share confirm',
    group: 'shares',
    summary: 'Confirm a share that waits, after its giver moved or left (yes: you hold it from now on; no: it ends). Unconfirmed, it ends after the grace period.',
    who: 'the one it waits on: one step up from its giver (in the end the owner); never an AI actor',
    store: 'write',
    key: true,
    args: [arg('share', 'the id of the share (r_…), as the To-do board shows it'), arg('answer', 'yes or no')],
    options: [REASON],
    run(input, env) {
      if (input.answer !== 'yes' && input.answer !== 'no') fail('USAGE', 'the answer is "yes" or "no"');
      if (input.answer === 'no' && (typeof input.reason !== 'string' || !input.reason.trim())) fail('NEEDS_REASON', 'a "no" needs a reason: --reason "why it ends"');
      const approval = idBytes(input.share, 'record', 'the id of a share');
      const why = typeof input.reason === 'string' && input.reason.trim() ? textId(env, input.reason, 'the reason of the decision', { min: 3 }) : null;
      const done = env.act('approval-decide', { log: 'shares', approval, answer: input.answer, why });
      return { id: done.id, share: input.share, answer: input.answer };
    },
    text: (d) => (d.answer === 'yes' ? `Confirmed the share ${d.share}: you hold it now (${d.id}).` : `Said no to the share ${d.share}: it has ended (${d.id}).`),
  },
  {
    name: 'share ask',
    group: 'shares',
    summary: 'Ask for a point to be shared with you. It goes to the one who could share it (the giver of a share you hold, else the first one up your line who reaches it) and does nothing until they give it.',
    who: WHO.builder,
    store: 'write',
    key: true,
    args: [arg('point', 'a file (docs/plan.md), a folder (docs/) or an item (r_…)')],
    options: [NEED_REASON],
    run(input, env) {
      // The one who asks does not read the point, so the server does not tell them whether
      // it is a folder: a path without "/" at its end is asked for as a file, as before.
      const asked = pointIn(input.point);
      const point = asked.kind === 'path' ? { kind: 'file', id: asked.id } : asked;
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('share-ask', { point, why });
    },
    text: (d) => `Asked ${d.to} to share ${pointText(d.point)} with you. It is on their board until it is shared or answered; the request is ${d.id}.`,
  },
];
