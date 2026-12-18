// The commands of the server and of a clone:
//   server start, server status, server limits, server cert
//   remote add, remote list, remote remove
//   clone, server link, link pull, link push, fetch, push, fill

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../../base/errors.mjs';
import { isId } from '../../base/hash.mjs';
import { setServerKey } from '../../door/parts.mjs';
import { checkUrl, cloneStore, fetchRecords, hello, makeLink, remoteOf } from '../../server/clone.mjs';
import { LIMITS } from '../../server/limits.mjs';
import { LOCAL_HOST, startServer } from '../../server/listen.mjs';
import { makeCertificate } from '../../server/cert.mjs';
import { resolveAny } from '../../truth/named.mjs';
import { listRefs, readRef } from '../../truth/refs.mjs';
import { loadState, stateFileOf } from '../../work/folder-state.mjs';
import { pullLink, pushLink } from '../../work/link-folder.mjs';
import { readFolder } from '../../work/read.mjs';
import { WHO, arg, opt, table, untilStopped } from './kit.mjs';

const SERVER_FILE = 'server.json'; // in the store folder, while a server runs: { pid, url, started }
const REMOTES_FILE = 'remotes.json'; // in the key folder: the servers this person named

function readRemotes(keysDir) {
  const file = path.join(keysDir, REMOTES_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    fail('DAMAGED', `${file} is not readable; remove it and add the remotes again`);
  }
}

function writeRemotes(keysDir, remotes) {
  fs.mkdirSync(keysDir, { recursive: true });
  fs.writeFileSync(path.join(keysDir, REMOTES_FILE), `${JSON.stringify(remotes, null, 2)}\n`);
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const PIN = /^[0-9a-f]{64}$/;
const pinOf = (text) => {
  if (text === undefined) return null;
  const pin = String(text).replace(/:/g, '').toLowerCase();
  if (!PIN.test(pin)) fail('USAGE', 'the fingerprint of a certificate is 64 hex letters (SHA-256), as "orchard server cert" prints it');
  return pin;
};

// The server a word names: a remote of the key folder, or an address.
function serverOf(word, env, pin) {
  if (/^https?:\/\//i.test(word)) {
    checkUrl(word);
    return { name: 'origin', url: word, pin: pinOf(pin) };
  }
  const r = readRemotes(env.keysDir)[word];
  if (!r) fail('UNKNOWN', `there is no remote "${String(word).slice(0, 40)}"; see "orchard remote list", or give the address (http://127.0.0.1:PORT)`);
  return { name: word, url: r.url, pin: pin !== undefined ? pinOf(pin) : r.pin || null };
}

function needClone(env) {
  if (!env.remote || !env.store.replica) fail('USAGE', `${env.storeDir} is not a clone: it follows no server. A clone is made with "orchard clone SERVER FOLDER"`);
  return env.follow.link;
}

// "link pull" and "link push" are for a link: a clone has checkout and read.
function needLink(env) {
  if (!env.store.link) fail('USAGE', `${env.storeDir} is not a link (orchard server link SERVER FOLDER). On a clone or on the store itself, use "orchard checkout" and "orchard read"`);
  return env.follow.link;
}

export const GROUP = { name: 'server', title: 'The server and clones' };

export const ROWS = [
  {
    name: 'server start',
    group: 'server',
    summary: 'Serve this store to clones on this computer (127.0.0.1) until stopped (Ctrl+C, or the end of standard input). Every call must be signed by a registered key.',
    who: WHO.holder,
    store: 'write',
    key: false,
    args: [],
    options: [
      opt('port', 'number', 'the port (default: one the system picks)'),
      opt('host', 'text', `the address to listen on (default: ${LOCAL_HOST}). Any other address needs --cert and --cert-key: the connection is then encrypted`),
      opt('cert', 'path', 'the certificate of the server, a PEM file (made with "orchard server cert")'),
      opt('cert-key', 'path', 'the private key of that certificate, a PEM file'),
      opt('seconds', 'number', 'stop by itself after this many seconds (default: run until Ctrl+C, or until standard input ends)'),
      opt('server-key', 'text', 'the key file of the server\'s own machine key, the one "orchard server key" named: it signs the hidden list for caches and seeds. Without it the list is signed by nobody, and every cache and seed serves nothing'),
    ],
    async run(input, env) {
      if (input.seconds !== undefined && input.seconds < 1) fail('USAGE', 'the server runs for at least one second');
      if (env.store.replica) fail('USAGE', 'this store is a clone; a server is started on the store itself');
      // The server's own key: it lives in this process only.
      if (input['server-key']) setServerKey(env.store, env.signerOf(input['server-key']));
      if (Boolean(input.cert) !== Boolean(input['cert-key'])) fail('USAGE', 'give both --cert and --cert-key, or neither');
      const read = (file) => {
        try {
          return fs.readFileSync(path.resolve(env.cwd, file));
        } catch (err) {
          fail('UNKNOWN', `the file ${file} cannot be read (${err.code || err.message})`);
        }
      };
      const tls = input.cert ? { cert: read(input.cert), key: read(input['cert-key']) } : null;
      const faults = [];
      // Several stores of one company: the store of --store is the home store,
      // the folders of --with are served beside it.
      for (const other of env.with) if (other.replica) fail('USAGE', `${other.dir} is a clone; a server serves the stores themselves`);
      const server = await startServer([env.store, ...env.with], { host: input.host, port: input.port, tls, clock: env.clock, onFault: (err) => faults.push(String(err && err.message ? err.message : err).slice(0, 300)) });
      const started = env.clock();
      const mark = path.join(env.storeDir, SERVER_FILE);
      fs.writeFileSync(mark, `${JSON.stringify({ pid: process.pid, url: server.url, started }, null, 2)}\n`);
      env.out(`The server listens at ${server.url} for the store ${env.store.id}${env.with.length ? ` and ${env.with.length} more of its company (${env.with.map((s) => s.id).join(', ')}; a clone of one of them names it with --id)` : ''}. Make a clone with: orchard clone ${server.url} FOLDER. Stop the server with Ctrl+C, or end its input.${input['server-key'] ? '' : ' (Started without --server-key: the hidden list is signed by nobody, so every cache and seed serves nothing.)'}`);
      try {
        const why = await untilStopped(env, input.seconds);
        return { url: server.url, port: server.port, secure: server.secure, stopped: why, ran: env.clock() - started, ...server.stats(), faultWords: faults.slice(0, 20) };
      } finally {
        fs.rmSync(mark, { force: true });
        await server.close();
      }
    },
    text: (d) => `The server at ${d.url} stopped (${d.stopped === 'time' ? 'its time was up' : d.stopped === 'input' ? 'its input ended' : 'it was asked to stop'}). It answered ${d.calls} calls; ${d.refused} were refused, ${d.overload} turned away at a limit.`,
  },
  {
    name: 'server status',
    group: 'server',
    summary: 'Say whether a server runs for this store, and at which address.',
    who: WHO.holder,
    store: 'own',
    key: false,
    args: [],
    options: [],
    run(input, env) {
      const mark = path.join(env.storeDir, SERVER_FILE);
      if (!fs.existsSync(mark)) return { running: false, why: 'no server was started for this store (or it was stopped)' };
      let m;
      try {
        m = JSON.parse(fs.readFileSync(mark, 'utf8'));
      } catch {
        return { running: false, why: `${mark} is not readable` };
      }
      try {
        const hi = hello({ url: m.url }, { timeoutMs: 5000 });
        return { running: true, url: m.url, pid: m.pid, started: m.started, stores: hi.stores, format: hi.format };
      } catch (err) {
        return { running: false, url: m.url, pid: m.pid, why: `the server that was started at ${m.url} does not answer (${err.code || 'no answer'}); it was stopped without its own stop, or it speaks HTTPS (ask it through a remote)` };
      }
    },
    exit: (d) => (d.running ? 0 : 2),
    text: (d) => (d.running ? `A server runs at ${d.url} (process ${d.pid}); it serves ${d.stores.length === 1 ? 'one store' : `${d.stores.length} stores`}.` : `No server runs: ${d.why}.`),
  },
  {
    name: 'server limits',
    group: 'server',
    summary: 'Show the limits of the server and of its clients: each with its default, its range and the code a call gets that breaks it.',
    who: WHO.anyone,
    store: 'none',
    key: false,
    args: [],
    options: [],
    run() {
      return { limits: LIMITS.map((l) => ({ name: l.name, where: l.where, value: l.value, unit: l.unit, min: l.min, max: l.max, code: l.code, what: l.what })) };
    },
    text: (d) =>
      [
        ...table(
          ['LIMIT', 'WHERE', 'DEFAULT', 'RANGE', 'REFUSAL', 'WHAT'],
          d.limits.map((l) => [l.name, l.where, `${l.value} ${l.unit}`, `${l.min} to ${l.max}`, l.code || '(cut off)', l.what]),
        ),
        '',
        'A call that breaks a limit is refused with its code, or cut off; the server goes on answering the others.',
      ].join('\n'),
  },
  {
    name: 'server cert',
    group: 'server',
    summary: 'Make a certificate and its key for a server that listens beyond this computer, and print the fingerprint that clients pin.',
    who: WHO.holder,
    store: 'none',
    key: false,
    args: [arg('name', 'the name or address the server is reached at, such as orchard.example.internal or 10.0.0.5')],
    options: [opt('out', 'path', 'the folder the two new files are written into (default: the current folder)'), opt('days', 'number', 'how long the certificate is good (default: 365)')],
    run(input, env) {
      const days = input.days === undefined ? 365 : input.days;
      if (!Number.isSafeInteger(days) || days < 1 || days > 3650) fail('USAGE', 'a certificate is good for 1 to 3650 days');
      const dir = path.resolve(env.cwd, input.out || '.');
      const made = makeCertificate({ name: input.name, days, now: env.now });
      const certFile = path.join(dir, 'server-cert.pem');
      const keyFile = env.plainFile(path.join(dir, 'server-key.pem'));
      fs.mkdirSync(dir, { recursive: true });
      for (const [file, text] of [[certFile, made.cert], [keyFile, made.key]]) {
        try {
          fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
        } catch (err) {
          fail(err.code === 'EEXIST' ? 'EXISTS' : 'BAD_PATH', `the file ${file} ${err.code === 'EEXIST' ? 'exists already; it is never overwritten' : `cannot be written (${err.code || err.message})`}`);
        }
      }
      return { cert: certFile, key: keyFile, fingerprint: made.fingerprint, name: input.name, days };
    },
    text: (d) => [`Wrote ${d.cert} and ${d.key} (keep the key file to the server alone).`, `Fingerprint (SHA-256): ${d.fingerprint}`, `Start the server with: orchard server start --host ADDRESS --cert "${d.cert}" --cert-key "${d.key}"`, `On each client: orchard remote add NAME https://${d.name}:PORT --pin ${d.fingerprint}`].join('\n'),
  },
  {
    name: 'remote add',
    group: 'server',
    summary: 'Give a server a short name on this computer.',
    who: WHO.holder,
    store: 'none',
    key: false,
    args: [arg('name', 'the short name, such as office'), arg('url', 'the address of the server, such as http://127.0.0.1:7420 or https://orchard.example.internal:7420')],
    options: [opt('pin', 'text', 'for https: the fingerprint of the server\'s certificate (64 hex letters); the server is trusted only with exactly this certificate')],
    run(input, env) {
      if (!NAME.test(input.name)) fail('USAGE', 'the name of a remote is a short word: small letters, digits, dot, dash or underscore');
      const u = checkUrl(input.url);
      const pin = pinOf(input.pin);
      if (u.protocol === 'https:' && !pin) fail('USAGE', 'an https server is added with the fingerprint of its certificate: --pin FINGERPRINT ("orchard server cert" prints it)');
      const remotes = readRemotes(env.keysDir);
      if (remotes[input.name]) fail('EXISTS', `there is a remote "${input.name}" already; remove it first (orchard remote remove ${input.name})`);
      remotes[input.name] = { url: input.url, pin };
      writeRemotes(env.keysDir, remotes);
      return { name: input.name, url: input.url, pin };
    },
    text: (d) => `Added the remote "${d.name}": ${d.url}${d.pin ? ' (its certificate is pinned)' : ''}.`,
  },
  {
    name: 'remote list',
    group: 'server',
    summary: 'List the servers that have a short name on this computer, and the server this store follows when it is a clone.',
    who: WHO.holder,
    store: 'none',
    key: false,
    args: [],
    options: [opt('of', 'path', 'the folder of a clone: also show the server it follows')],
    run(input, env) {
      const remotes = readRemotes(env.keysDir);
      const out = { remotes: Object.keys(remotes).sort().map((name) => ({ name, url: remotes[name].url, pinned: Boolean(remotes[name].pin) })) };
      if (input.of) {
        const r = remoteOf(path.resolve(env.cwd, input.of));
        out.follows = r ? { url: r.url, pinned: Boolean(r.pin) } : null;
      }
      return out;
    },
    text: (d) => [d.remotes.length ? d.remotes.map((r) => `${r.name}  ${r.url}${r.pinned ? '  (pinned)' : ''}`).join('\n') : 'No server has a name yet. Add one: orchard remote add NAME URL', ...(d.follows === undefined ? [] : [d.follows ? `This clone follows ${d.follows.url}.` : 'That folder is not a clone.'])].join('\n'),
  },
  {
    name: 'remote remove',
    group: 'server',
    summary: 'Forget the short name of a server on this computer. Clones made from it keep working.',
    who: WHO.holder,
    store: 'none',
    key: false,
    args: [arg('name', 'the short name')],
    options: [],
    run(input, env) {
      const remotes = readRemotes(env.keysDir);
      if (!remotes[input.name]) fail('UNKNOWN', `there is no remote "${String(input.name).slice(0, 40)}"; see "orchard remote list"`);
      delete remotes[input.name];
      writeRemotes(env.keysDir, remotes);
      return { name: input.name };
    },
    text: (d) => `Removed the remote "${d.name}".`,
  },
  {
    name: 'clone',
    group: 'server',
    summary: 'Make a thin copy of a store on a server: its records, and no file contents until they are needed.',
    who: WHO.key,
    store: 'none',
    key: true,
    args: [arg('server', 'the short name of a remote, or the address of the server'), arg('into', 'the new folder of the clone')],
    options: [opt('id', 'text', 'the id of the store, when the server serves more than one'), opt('pin', 'text', 'for an https address given directly: the fingerprint of the server\'s certificate')],
    run(input, env) {
      const remote = serverOf(input.server, env, input.pin);
      if (input.id !== undefined && !isId(input.id, 'record')) fail('BAD_ID', 'the id of a store starts with r_; "orchard server status" on the server prints it');
      const dir = path.resolve(env.cwd, input.into);
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) fail('EXISTS', `the folder ${dir} is not empty; a clone is made in a new or empty folder`);
      const store = cloneStore(dir, remote, env.signer, env.clock, { storeId: input.id });
      try {
        const lines = listRefs(store).map((r) => r.name);
        return { folder: dir, store: store.id, server: remote.url, lines, changes: store.records.head('changes').seq };
      } finally {
        store.close();
      }
    },
    text: (d) => [`Cloned the store ${d.store} from ${d.server} into ${d.folder}: ${d.changes} changes on ${d.lines.length} lines, no file contents yet.`, `Write a version into a working folder with: orchard checkout --store "${d.folder}" --folder FOLDER   (only what that folder needs is fetched)`, `For work without a connection, fetch everything first: orchard fill --store "${d.folder}"`].join('\n'),
  },
  {
    name: 'server link',
    group: 'server',
    summary: 'Make a link to a store on a server: a small folder that holds the id of the store, the address and the pinned certificate, and no record and no content. For a key that makes no clone: a right to one folder, a share only, or an outside asker (a CI machine). Commands that ask or act work with --store on that folder; a command that needs the records of the store needs a clone.',
    who: WHO.holder,
    store: 'none',
    key: false,
    args: [arg('server', 'the short name of a remote, or the address of the server'), arg('into', 'the new folder of the link')],
    options: [opt('id', 'text', 'the id of the store, when the server serves more than one'), opt('pin', 'text', 'for an https address given directly: the fingerprint of the server\'s certificate')],
    run(input, env) {
      const remote = serverOf(input.server, env, input.pin);
      if (input.id !== undefined && !isId(input.id, 'record')) fail('BAD_ID', 'the id of a store starts with r_; "orchard server status" on the server prints it');
      const dir = path.resolve(env.cwd, input.into);
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) fail('EXISTS', `the folder ${dir} is not empty; a link is made in a new or empty folder`);
      return makeLink(dir, remote, { storeId: input.id });
    },
    text: (d) => [`Made a link to the store ${d.store} on ${d.server} in ${d.folder}. It holds no record and no content.`, `Ask the server with your key: orchard todo list --store "${d.folder}"   (also: search, context, access check, file show PATH)`, 'A command that needs the records of the store (history, checkout, verify) needs a clone, and a clone needs the right to read the whole store.'].join('\n'),
  },
  {
    name: 'link pull',
    group: 'server',
    summary: 'Through a link: bring the files your key may read at the head of a line into a folder of this computer, and remember what was brought. Files that are not for your key are not there and are not counted. A pull never overwrites your edits and never merges.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [arg('dir', 'the folder the files are written into: new, empty, or one that was pulled before')],
    options: [opt('line', 'text', 'the line (default: the line the folder holds, or main)')],
    run(input, env) {
      return pullLink(env.store, needLink(env), path.resolve(env.cwd, input.dir), { line: input.line });
    },
    text: (d) => [`Pulled the line "${d.line}" at ${d.change} into ${d.folder}: ${d.written} written, ${d.same} were here already, ${d.removed} removed; the folder holds ${d.files} files of the project.`, ...d.left.map((l) => `Left out: ${l.path} (${l.why}).`), `Edit the files, then send them as one change: orchard link push "${d.folder}" --reason "why"`].join('\n'),
  },
  {
    name: 'link push',
    group: 'server',
    summary: 'Through a link: send the files of a pulled folder that differ from what was pulled, as one change on the head that was pulled. The server judges it as any change (your write rights, the rules of the line); when the line moved, the server puts the change onto the newer work or names the conflict. Nothing is merged on this computer.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [arg('dir', 'the folder that "link pull" made')],
    options: [opt('reason', 'text', 'why the change is made', { need: true })],
    run(input, env) {
      return pushLink(env.store, needLink(env), path.resolve(env.cwd, input.dir), { signer: env.signer, reason: input.reason, now: env.now });
    },
    exit: (d) => (d.state === 'conflict' ? 2 : 0),
    text: (d) => {
      const c = d.counts;
      const lines = [`Read ${d.folder}, line "${d.line}": ${c.added} new, ${c.changed} changed, ${c.deleted} deleted.`];
      if (d.state === 'nothing-to-do') lines.push('Nothing differs from what was pulled, so nothing was sent.');
      else if (d.state === 'landed') lines.push(`Landed as ${d.change}.`, d.refreshed ? 'The folder is at the new head of the line.' : `The folder could not be brought to the new head (${d.refreshError || 'no answer'}); run "orchard link pull" on it.`);
      else if (d.state === 'held') lines.push(`Held: it waits for ${d.needed ?? 'the'} approval${d.needed === 1 ? '' : 's'} (proposal ${d.proposal}). The folder remembers the head it was pulled at; pull again when the change has landed.`);
      else lines.push(`State: ${d.state} (proposal ${d.proposal}). Nothing of the folder was changed.`);
      for (const l of d.left) lines.push(`Not sent: ${l.path} (${l.why}).`);
      return lines.join('\n');
    },
  },
  {
    name: 'fetch',
    group: 'server',
    summary: 'Bring the records of this clone up to the server\'s: new changes, lines, keys and rules. File contents are fetched when they are needed.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      const link = needClone(env);
      const got = fetchRecords(env.store, link);
      return { server: env.remote.url, rows: got.rows, logs: got.logs, lines: listRefs(env.store).length };
    },
    text: (d) => (d.rows ? `Fetched ${d.rows} new records from ${d.server} (${Object.entries(d.logs).map(([log, n]) => `${log}: ${n}`).join(', ')}).` : `Nothing new on ${d.server}.`),
  },
  {
    name: 'push',
    group: 'server',
    summary: 'Read the working folder and send its changes to the server as one change. (On a clone, "read" does the same: a change lands on the server or not at all.)',
    who: WHO.key,
    store: 'write',
    key: true,
    folder: true,
    args: [],
    options: [opt('line', 'text', 'the line the change goes to (default: the line the folder follows, or main)'), opt('reason', 'text', 'why the change is made (default: a plain one that counts the files)')],
    run(input, env) {
      needClone(env);
      const state = loadState(stateFileOf(env.folder), env.store.id);
      const ref = input.line || state.line || 'main';
      const r = readFolder(env.store, env.folder, { signer: env.signer, ref, reason: input.reason, now: env.now });
      return { server: env.remote.url, ...r };
    },
    exit: (d) => (d.state === 'conflict' ? 2 : 0),
    text: (d) => {
      const c = d.counts;
      const lines = [`Read ${d.folder} and sent it to ${d.server}, line "${d.ref}": ${c.added} new, ${c.changed} changed, ${c.deleted} deleted.`];
      if (d.state === 'nothing-to-do') lines.push('Nothing changed, so nothing was sent.');
      for (const a of d.changes) lines.push(a.state === 'landed' ? `Landed as ${a.change}.` : a.state === 'held' ? `Held: it waits for ${a.needed ?? 'the'} approval${a.needed === 1 ? '' : 's'} (proposal ${a.proposal}).` : `State: ${a.state} (proposal ${a.proposal}).`);
      for (const h of d.held) lines.push(`Not taken: ${h.path} (${h.why}). ${h.next || ''}`.trimEnd());
      return lines.join('\n');
    },
  },
  {
    name: 'fill',
    group: 'server',
    summary: 'Fetch file contents ahead of time, for work without a connection: everything of a line as it is now, or with its whole history.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [opt('at', 'text', 'a line name, a named version or a change id (default: every line)'), opt('prefix', 'text', 'only this folder of the project'), opt('history', 'flag', 'also every older version and every reason, so that the past opens without a connection')],
    run(input, env) {
      const link = needClone(env);
      fetchRecords(env.store, link);
      const store = env.store;
      // (The one lookup of a version, truth/named.mjs resolveAny.)
      const heads = input.at ? [resolveAny(store, input.at)] : listRefs(store).map((r) => readRef(store, r.name)).filter((r) => r && r.target).map((r) => r.target);
      const prefix = input.prefix ? String(input.prefix).replace(/\/+$/, '') : '';
      const inside = (p) => !prefix || p === prefix || p.startsWith(`${prefix}/`);
      const ids = new Set();
      const seen = new Set();
      // Where each content stands (a change and a path): the server is asked with it and
      // judges the content at that path, as for "link pull". By its bare id a content of a
      // restricted folder that this key reads through a share is not handed out (fault 21).
      const where = new Map();
      const note = (hash, change, at) => {
        ids.add(hash);
        if (!where.has(hash)) where.set(hash, { change, path: at });
      };
      for (const head of heads) {
        if (!head) continue;
        for (const f of store.trees.list(store.rootOf(head))) if (f.hash && inside(f.path)) note(f.hash, head, f.path);
        if (!input.history) {
          const c = store.change(head);
          if (c && c.reason) ids.add(c.reason);
          continue;
        }
        for (let cur = head; cur && !seen.has(cur); ) {
          seen.add(cur);
          const c = store.change(cur);
          if (!c) break;
          if (c.reason) ids.add(c.reason);
          for (const e of c.entries) if (e.hash && inside(e.path)) note(e.hash, cur, e.path);
          cur = c.parents[0] || null;
        }
      }
      const asked = store.fill([...ids], where);
      const lacking = [...ids].filter((id) => store.content.missingParts(id).length).length;
      return { server: env.remote.url, contents: ids.size, fetched: asked - lacking, lacking, history: Boolean(input.history) };
    },
    text: (d) => [`${d.contents} contents are needed${d.history ? ' (with history)' : ''}; ${d.fetched} were fetched from ${d.server}, the others were here already.`, d.lacking ? `${d.lacking} could not be fetched (hidden on the server, or not for your key).` : 'Everything is here now: these files open without a connection.'].join('\n'),
  },
];
