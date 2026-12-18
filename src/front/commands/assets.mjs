// The commands of the design asset store:
//   asset list, asset add, asset open, asset state, asset lock, asset unlock, asset locks,
//   asset end
// Every one of them goes through the server (env.act or env.ask): the states, the locks and
// the end dates are judged there (door/assets.mjs), and every read is written into the
// access log. Other teams see approved versions only.
//
// A large file is never held in memory: "asset add" reads it through the one door like
// "read --only" (the intake stores it piece by piece), and "asset open" writes the bytes of
// one version into a file piece by piece (a clone fetches them only then).

import fs from 'node:fs';
import path from 'node:path';
import { OrchardError, fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { assetPathIn, contentAt } from '../../truth/assets.mjs';
import { rulesOf } from '../../truth/rulebook.mjs';
import { loadState, stateFileOf } from '../../work/folder-state.mjs';
import { readFolder } from '../../work/read.mjs';
import { LINE, REASON, WHO, arg, dateOf, day, idBytes, opt, table, textId } from './kit.mjs';

const NEED_REASON = { ...REASON, need: true };
const PATH = arg('path', 'the path of the design file in the store, such as brand/logo.psd');
const TEAM = opt('team', 'text', 'the team that holds the asset; needed for the first state of a new asset');
const VERSION = opt('version', 'text', 'the version: the content id (f_…) as "orchard asset list" prints it (default: the one at the head of the line)');
const when = (ms) => (Number.isSafeInteger(ms) ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z') : '-');
const lineOf = (input) => input.line || 'main';

function insideOf(file, dir) {
  if (!dir) return false;
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const lockText = (l) => (l ? `locked by ${l.holder || '?'} until ${when(l.until)}` : '');

export const GROUP = { name: 'assets', title: 'The design asset store' };

export const ROWS = [
  {
    name: 'asset list',
    group: 'assets',
    summary: 'See the design assets of this store with their state: working, approved or archived. Members of the team see the newest version; other teams see approved versions only.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [opt('all', 'flag', 'also the assets past their end date'), LINE, opt('path', 'text', 'only this asset')],
    run(input, env) {
      const args = { all: Boolean(input.all), line: lineOf(input) };
      if (input.path !== undefined) args.path = assetPathIn(input.path);
      return env.ask('assets.list', args);
    },
    text: (d) => {
      if (!d.assets.length) return d.all ? 'No design asset here that you may see.' : 'No design asset here that you may see (those past their end date are shown with --all).';
      const rows = d.assets.map((a) => [a.path, a.state || 'not on the line', a.content || '-', a.team, a.ended ? `ended ${day(a.until)}` : a.until ? `ends ${day(a.until)}` : '', lockText(a.lock)]);
      return table(['path', 'state', 'version', 'team', 'end', 'lock'], rows).join('\n');
    },
  },
  {
    name: 'asset add',
    group: 'assets',
    summary: 'Put one design file of the working folder into the asset store through the one door. The history holds its hash, so the big file is stored once; the new version starts as "working".',
    who: WHO.builder,
    store: 'write',
    key: true,
    folder: true,
    args: [arg('path', 'the file in the working folder, as its path in the store (brand/logo.psd)')],
    options: [LINE, REASON, TEAM],
    run(input, env) {
      const file = assetPathIn(String(input.path).replaceAll('\\', '/').replace(/^(\.\/)+/, ''));
      const state = loadState(stateFileOf(env.folder), env.store.id);
      const ref = input.line || state.line || 'main';
      const read = readFolder(env.store, env.folder, { signer: env.signer, ref, reason: input.reason, now: env.now, only: [file] });
      const out = { path: file, line: ref, read: { state: read.state, changes: read.changes, held: read.held }, content: null, state: null, stateRefused: null };
      if (read.state === 'held' || read.state === 'conflict') return out;
      const content = contentAt(env.store, ref, file);
      if (!content) fail('UNKNOWN', `"${file}" is not on the line "${ref}"; is it in the working folder${read.held.length ? ` (not taken: ${read.held.map((h) => `${h.path}: ${h.why}`).join(', ')})` : ''}?`);
      out.content = content;
      const seen = env.ask('assets.list', { all: true, line: ref, path: file });
      const have = (seen.assets || []).find((a) => a.path.toLowerCase() === file.toLowerCase());
      if (have && have.content === content && have.recorded) {
        out.state = have.state;
        return out;
      }
      try {
        const why = textId(env, input.reason || `A new version of the design file ${file}`, 'the reason', { min: 3 });
        const payload = { path: file, content: idToBytes(content, 'content'), state: 'working', why };
        if (input.team !== undefined) payload.team = input.team;
        env.act('asset-state', payload);
        out.state = 'working';
      } catch (err) {
        if (!(err instanceof OrchardError)) throw err;
        out.stateRefused = { code: err.code, message: err.message };
      }
      return out;
    },
    exit: (d) => (d.read.state === 'conflict' ? 2 : 0),
    text: (d) => {
      const lines = [];
      for (const a of d.read.changes) lines.push(a.state === 'landed' ? `Landed as ${a.change}.` : a.state === 'held' ? `Held: it waits for ${a.needed ?? 'the'} approval${a.needed === 1 ? '' : 's'} (proposal ${a.proposal}); give it its state after it landed (orchard asset state).` : `State: ${a.state} (proposal ${a.proposal}).`);
      if (!d.read.changes.length) lines.push(`"${d.path}" did not change; nothing new landed.`);
      for (const h of d.read.held) lines.push(`Not taken: ${h.path} (${h.why}).`);
      if (d.content) lines.push(`Version ${d.content} of "${d.path}" is ${d.state || 'working'}.`);
      if (d.stateRefused) lines.push(`Its state was not written (${d.stateRefused.code}): ${d.stateRefused.message}`);
      return lines.join('\n');
    },
  },
  {
    name: 'asset open',
    group: 'assets',
    summary: 'Open one version of a design file: its bytes are written into a file you name, and only now fetched. Other teams open approved versions only.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [PATH],
    options: [opt('out', 'path', 'the new file the bytes are written into (it must not exist)', { need: true }), VERSION, LINE],
    run(input, env) {
      const asset = assetPathIn(input.path);
      const args = { path: asset, line: lineOf(input) };
      if (input.version !== undefined) args.content = idBytes(input.version, 'content', 'a version (a content id, f_…)');
      const got = env.ask('assets.open', args);
      const dest = path.resolve(env.cwd, input.out);
      if (insideOf(dest, env.storeDir)) fail('BAD_PATH', `${dest} lies inside the store folder; name a file outside it`);
      if (fs.existsSync(dest)) fail('EXISTS', `the file ${dest} exists already; it is never overwritten. Give another name`);
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
      } catch (err) {
        fail('BAD_PATH', `the folder of ${dest} cannot be made (${err.code || err.message})`);
      }
      const tmp = `${dest}.orchard-${process.pid}.tmp`;
      let size;
      try {
        size = env.store.content.writeFile(got.content, tmp);
        if (size === null) fail('NOT_LOCAL', `the bytes of ${got.content} are not here and could not be fetched`);
        if (fs.existsSync(dest)) fail('EXISTS', `the file ${dest} appeared while it was written; it is never overwritten`);
        fs.renameSync(tmp, dest);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
      return { path: got.path, content: got.content, state: got.state, team: got.team, ended: got.ended, lock: got.lock, file: dest, bytes: size };
    },
    text: (d) => [`Wrote version ${d.content} of "${d.path}" (${d.state}${d.ended ? ', past its end date' : ''}) into ${d.file}: ${d.bytes} bytes.`, d.lock ? `It is ${lockText(d.lock)}.` : ''].filter(Boolean).join('\n'),
  },
  {
    name: 'asset state',
    group: 'assets',
    summary: 'Set the state of one version of an asset: working, approved or archived. Approving and archiving are for a Lead or above of the team that holds the asset.',
    who: WHO.builder,
    store: 'write',
    key: true,
    args: [PATH, arg('state', 'working, approved or archived')],
    options: [VERSION, LINE, NEED_REASON, TEAM],
    run(input, env) {
      const asset = assetPathIn(input.path);
      const content = input.version !== undefined ? input.version : contentAt(env.store, lineOf(input), asset);
      if (!content) fail('UNKNOWN', `"${asset}" is not on the line "${lineOf(input)}"; name the version (--version f_…)`);
      const payload = { path: asset, content: idBytes(content, 'content', 'a version (a content id, f_…)'), state: input.state, why: textId(env, input.reason, 'the reason', { min: 3 }) };
      if (input.team !== undefined) payload.team = input.team;
      return env.act('asset-state', payload);
    },
    text: (d) => `Version ${d.content} of "${d.path}" is ${d.state} now (it was ${d.before}); team ${d.team}.`,
  },
  {
    name: 'asset lock',
    group: 'assets',
    summary: 'Take the edit lock of a design file, so two people do not overwrite each other: while it stands, a change to the file by anyone else is refused at the door. It ends by itself after its time.',
    who: WHO.builder,
    store: 'write',
    key: true,
    args: [PATH],
    options: [opt('minutes', 'number', 'how long the lock stands (default and most: the rule book, assets.lock_minutes)'), NEED_REASON],
    run(input, env) {
      const asset = assetPathIn(input.path);
      const minutes = input.minutes !== undefined ? input.minutes : rulesOf(env.store)['assets.lock_minutes'];
      return env.act('asset-lock', { path: asset, minutes, why: textId(env, input.reason, 'the reason', { min: 3 }) });
    },
    text: (d) => `You hold the edit lock of "${d.path}" until ${when(d.until)}${d.renewed ? ' (taken again)' : ''}.`,
  },
  {
    name: 'asset unlock',
    group: 'assets',
    summary: 'Release an edit lock before its time: your own, or, logged with an alert, one held by a builder of your line (a Lead or above), or any as an admin.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [PATH],
    options: [NEED_REASON],
    run(input, env) {
      return env.act('asset-unlock', { path: assetPathIn(input.path), why: textId(env, input.reason, 'the reason', { min: 3 }) });
    },
    text: (d) => (d.own ? `Released your edit lock of "${d.path}".` : `Released the edit lock of "${d.path}" held by ${d.holder} (as ${d.as === 'admin' ? 'an admin' : 'a Lead or above of their line'}); the release is logged, and the owner and the auditor are told.`),
  },
  {
    name: 'asset locks',
    group: 'assets',
    summary: 'See who holds which edit lock and until when. A lock ends by itself after its time.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('assets.locks', {});
    },
    text: (d) => (d.locks.length ? table(['path', 'held by', 'since', 'until'], d.locks.map((l) => [l.path, l.holder || '?', when(l.since), when(l.until)])).join('\n') : 'No edit lock stands now.'),
  },
  {
    name: 'asset end',
    group: 'assets',
    summary: 'Set the end date of an asset (the end of a licence or a campaign). Past that date it counts as archived and drops out of the normal list; nothing is deleted.',
    who: WHO.builder,
    store: 'write',
    key: true,
    args: [PATH],
    options: [opt('until', 'text', 'the end date, such as 2026-12-31 (to the end of that day, UTC); "none" takes the end date off', { need: true }), NEED_REASON],
    run(input, env) {
      const until = String(input.until).trim().toLowerCase() === 'none' ? null : dateOf(input.until, 'the end date');
      return env.act('asset-end', { path: assetPathIn(input.path), until, why: textId(env, input.reason, 'the reason', { min: 3 }) });
    },
    text: (d) => (d.until === null ? `"${d.path}" has no end date any more.` : `"${d.path}" ends at ${when(d.until)}; after that it counts as archived and drops out of the normal list.`),
  },
];
