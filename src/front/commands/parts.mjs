// The commands of caches and seeds:
//   cache add, cache list, cache remove, cache serve
//   seed make, seed list, seed use, seed remove
//   server key   (the owner names the machine key the server signs the hidden list with)
//
// A cache or a seed is a registered part with a machine key of its own. It gets nothing by
// being a part: give its key a read right on the whole store, like any reader:
//   orchard access set read --person WORD --reason "…"     (WORD: the person word of its key)
// The server signs the hidden list with its own machine key: the owner names it once
// ("orchard server key"), and the server is started with it ("orchard server start
// --server-key NAME"). Without it the list is signed by nobody, and every cache and every
// seed serves nothing.

import fs from 'node:fs';
import path from 'node:path';
import { OrchardError, fail } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { serveCache } from '../../server/cache.mjs';
import { checkUrl, cloneStore, remoteOf } from '../../server/clone.mjs';
import { LOCAL_HOST } from '../../server/listen.mjs';
import { makeSeed, useSeed } from '../../server/seed.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { openStore } from '../../truth/store.mjs';
import { MAIN_LINE as LINE, REASON, WHO, arg, day, idBytes, opt, short, table, textId, untilStopped } from './kit.mjs';

const NEED_REASON = { ...REASON, need: true };
const ALL = opt('all', 'flag', 'also the parts that were taken out');
const PIN = opt('pin', 'text', 'for an https address: the fingerprint of the server\'s certificate (64 hex letters)');

// A machine key named by its id (y_…) or by its name in the key register.
function machineKeyOf(env, text) {
  if (isId(text, 'key')) return text;
  const found = registerOf(env.store).list().filter((k) => !k.revoked && k.name === text);
  if (!found.length) fail('UNKNOWN', `there is no live key named "${String(text).slice(0, 60)}" in this store; name it by its id (y_…), as "orchard key list" shows it`);
  if (found.length > 1) fail('USAGE', `${found.length} live keys are named "${String(text).slice(0, 60)}"; name the one you mean by its id (y_…)`);
  return found[0].id;
}

const reasonOf = (env, text) => textId(env, text, 'the reason', { min: 3 });

const PIN_RE = /^[0-9a-f]{64}$/;
function remoteOfWord(url, pin) {
  const u = checkUrl(url);
  const p = pin === undefined ? null : String(pin).replace(/:/g, '').toLowerCase();
  if (p !== null && !PIN_RE.test(p)) fail('USAGE', 'the fingerprint of a certificate is 64 hex letters (SHA-256), as "orchard server cert" prints it');
  if (u.protocol === 'https:' && !p) fail('USAGE', 'an https server is reached with the fingerprint of its certificate: --pin FINGERPRINT');
  return { name: 'origin', url, pin: p };
}

function readPem(env, file) {
  try {
    return fs.readFileSync(path.resolve(env.cwd, file));
  } catch (err) {
    return fail('UNKNOWN', `the file ${file} cannot be read (${err.code || err.message})`);
  }
}

const partRows = (d, all) =>
  table(
    ['part', 'key', 'person', 'since', 'reported', 'list', 'contents', 'fresh'],
    d.parts.filter((p) => all || !p.removed).map((p) => [short(p.id), short(p.key), p.person || '-', day(p.at), p.report ? day(p.report.at) : 'never', p.report ? p.report.list : '-', p.report ? p.report.count : '-', p.removed ? `taken out ${day(p.removed.at)}` : p.fresh ? 'yes' : 'no']),
  );

function listText(d, kind, all) {
  const live = d.parts.filter((p) => all || !p.removed);
  const lines = [];
  if (!live.length) lines.push(`No ${kind} is registered. Register one: orchard ${kind === 'cache' ? 'cache add MACHINE-KEY' : 'seed make FOLDER --seed-key NAME'} --reason "…"`);
  else lines.push(...partRows(d, all));
  lines.push(`The hidden list of the server has the number ${d.number}; a ${kind} whose list is older than ${d.maxAgeMinutes} minutes serves nothing.`);
  for (const h of d.hidden) lines.push(`${h.content} (${h.state}): copies that still hold it: ${h.copies}`);
  if (live.length && !d.hidden.length) lines.push(`No ${kind} still holds a hidden or purged content: every hide and purge reached every copy.`);
  return lines.join('\n');
}

export const GROUP = { name: 'parts', title: 'Caches near CI and seeds for new machines' };

export const ROWS = [
  {
    name: 'cache add',
    group: 'parts',
    summary: 'Register a cache near CI, with its own machine key. It serves code only to keys it checks the same way as the server.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('machine', 'the machine key of the cache: its id (y_…) or its name in the key register. It has a person word of its own, which no other key and no builder has. The owner registers it first: orchard key add --public HEX --kind machine --person cache-ci1 (only the owner registers a machine with a new person word)')],
    options: [NEED_REASON],
    run(input, env) {
      const key = machineKeyOf(env, input.machine);
      return env.act('cache-add', { key: idToBytes(key, 'key'), why: reasonOf(env, input.reason) });
    },
    text: (d) => [`Registered the cache ${d.part} (key ${d.key}).`, `It reads the store only with a right, like any reader: orchard access set read --person ${d.person} --reason "…"`, 'Start it near CI with: orchard cache serve SERVER FOLDER --key KEY-FILE-OF-THE-CACHE', 'The owner and the auditor are told.'].join('\n'),
  },
  {
    name: 'cache list',
    group: 'parts',
    summary: 'See the registered caches, how fresh the hidden list of each is, and the hidden contents that copies still hold. A cache with an old hidden list serves nothing.',
    who: 'the owner, an admin or the auditor',
    store: 'write',
    key: true,
    args: [],
    options: [ALL],
    run(input, env) {
      return { ...env.ask('parts.list', { kind: 'cache' }), all: Boolean(input.all) };
    },
    text: (d) => listText(d, 'cache', d.all),
  },
  {
    name: 'cache remove',
    group: 'parts',
    summary: 'Take a cache out of the register, so that it is served nothing more and serves nothing.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('part', 'the id of the cache (r_…), as "orchard cache list" shows it')],
    options: [NEED_REASON],
    run(input, env) {
      return env.act('cache-remove', { part: idBytes(input.part, 'record', 'the id of a cache'), why: reasonOf(env, input.reason) });
    },
    text: (d) => `Took the cache ${d.part} out of the register. It serves nothing from now on; take its key away too (orchard access set none --person …). The owner and the auditor are told.`,
  },
  {
    name: 'cache serve',
    group: 'parts',
    summary: 'Run a cache near CI until stopped: a copy of a store on a server that answers clones and reads through to the server. Made in FOLDER the first time.',
    who: 'the key of a registered cache',
    store: 'none',
    key: true,
    args: [arg('server', 'the address of the server, such as http://127.0.0.1:7420'), arg('folder', 'the folder of the cache (a new or empty folder the first time)')],
    options: [
      PIN,
      opt('port', 'number', 'the port (default: one the system picks)'),
      opt('host', 'text', `the address to listen on (default: ${LOCAL_HOST}). Any other address needs --cert and --cert-key: the connection is then encrypted`),
      opt('cert', 'path', 'the certificate of the cache, a PEM file (made with "orchard server cert")'),
      opt('cert-key', 'path', 'the private key of that certificate, a PEM file'),
      opt('interval', 'number', 'fetch the records and the hidden list every this many minutes (default: 2)'),
      opt('seconds', 'number', 'stop by itself after this many seconds (default: run until Ctrl+C, or until standard input ends)'),
    ],
    async run(input, env) {
      if (input.seconds !== undefined && input.seconds < 1) fail('USAGE', 'a cache runs for at least one second');
      if (input.interval !== undefined && (input.interval < 1 || input.interval > 1440)) fail('USAGE', 'the interval is 1 to 1440 minutes');
      if (Boolean(input.cert) !== Boolean(input['cert-key'])) fail('USAGE', 'give both --cert and --cert-key, or neither');
      const remote = remoteOfWord(input.server, input.pin);
      const dir = path.resolve(env.cwd, input.folder);
      let store;
      let made = false;
      if (fs.existsSync(path.join(dir, 'store.json'))) {
        const kept = remoteOf(dir);
        if (!kept || kept.url !== remote.url) fail('USAGE', `the cache in ${dir} follows ${kept ? kept.url : 'no server'}, not ${remote.url}`);
        store = openStore(dir);
        if (!store.replica) {
          store.close();
          fail('USAGE', `${dir} is a store itself, not a copy of one; a cache is a copy of a store on a server`);
        }
      } else {
        if (fs.existsSync(dir) && fs.readdirSync(dir).length) fail('EXISTS', `the folder ${dir} is not empty; a cache is made in a new or empty folder`);
        try {
          store = cloneStore(dir, remote, env.signer, env.clock);
          made = true;
        } catch (err) {
          fs.rmSync(dir, { recursive: true, force: true });
          throw err;
        }
      }
      const faults = [];
      const tls = input.cert ? { cert: readPem(env, input.cert), key: readPem(env, input['cert-key']) } : null;
      // A cache that was refused before it listened (a key that is no registered cache)
      // leaves nothing behind: the folder this run made is taken away again.
      let listened = false;
      try {
        const cache = await serveCache(store, {
          remote,
          signer: env.signer,
          clock: env.clock,
          host: input.host,
          port: input.port,
          tls,
          intervalMs: (input.interval || 2) * 60 * 1000,
          onFault: (err) => faults.push(String(err && err.message ? err.message : err).slice(0, 300)),
        });
        listened = true;
        const first = cache.state();
        env.out(`The cache of the store ${store.id} listens at ${cache.url}. ${first.serves ? 'It serves.' : `It serves nothing yet: ${first.why}.`} Point a clone at it with: orchard clone ${cache.url} FOLDER. Stop it with Ctrl+C, or end its input.`);
        const started = env.clock();
        try {
          const why = await untilStopped(env, input.seconds);
          return { url: cache.url, store: store.id, made, stopped: why, ran: env.clock() - started, ...cache.stats(), state: cache.state(), faultWords: faults.slice(0, 20) };
        } finally {
          await cache.close();
        }
      } finally {
        store.close();
        if (made && !listened) fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    text: (d) => `The cache at ${d.url} stopped (${d.stopped === 'time' ? 'its time was up' : d.stopped === 'input' ? 'its input ended' : 'it was asked to stop'}). It answered ${d.calls} calls; ${d.refused} were refused.${d.state.serves ? '' : ` At the end it served nothing: ${d.state.why}.`}`,
  },
  {
    name: 'seed make',
    group: 'parts',
    summary: 'Make a signed starter for new machines: the records a reader gets and the live contents of one line. Code only, unless the owner names another store.',
    who: 'the owner or an admin (a store that is not of class code: the owner)',
    store: 'write',
    key: true,
    args: [arg('folder', 'the new folder of the seed')],
    options: [
      opt('seed-key', 'text', 'the key file of the seed: a registered machine key with a person word of its own, and a read right on the whole store. The owner registers it first: orchard key add --public HEX --kind machine --person seed-1 (only the owner registers a machine with a new person word); then orchard access set read --person seed-1', { need: true }),
      LINE,
      opt('of-store', 'text', 'the id of this store (r_…), to make a seed of a store that is not of class code (the owner only)'),
      opt('from', 'text', 'the address of the server (default: the server this clone follows)'),
      PIN,
      NEED_REASON,
    ],
    run(input, env) {
      const dir = path.resolve(env.cwd, input.folder);
      if (fs.existsSync(dir) && fs.readdirSync(dir).length) fail('EXISTS', `the folder ${dir} is not empty; a seed is made in a new or empty folder`);
      let remote;
      if (input.from) remote = remoteOfWord(input.from, input.pin);
      else if (env.remote) remote = env.remote;
      else fail('USAGE', 'a seed is fetched from the server with the key of the seed: give the address of the server (--from URL), or run this in a clone');
      const seedSigner = env.signerOf(input['seed-key']);
      const payload = { key: idToBytes(seedSigner.keyId, 'key'), store: input['of-store'] ? idBytes(input['of-store'], 'record', 'the id of a store') : null, why: reasonOf(env, input.reason) };
      const made = env.act('seed-make', payload);
      try {
        const seed = makeSeed(dir, { remote, signer: seedSigner, clock: env.clock, part: made.part, line: input.line || 'main' });
        return { ...seed, cls: made.cls, alerts: made.alerts };
      } catch (err) {
        if (err instanceof OrchardError && err.code !== 'FAULT') fail(err.code, `${err.message}. The seed ${made.part} is registered and holds nothing yet: make it again (after giving its key a read right on the whole store), or take it out: orchard seed remove ${made.part} --reason "…"`);
        throw err;
      }
    },
    text: (d) => [`Made the seed ${d.part} in ${d.folder}: ${d.contents} contents of the line "${d.line}" (change ${d.head}), with the hidden list number ${d.list}.`, d.lacking ? `${d.lacking} contents were not taken (hidden, or not for the key of the seed).` : null, `Start a new machine from it with: orchard seed use "${d.folder}" NEW-FOLDER`, 'The owner and the auditor are told.'].filter(Boolean).join('\n'),
  },
  {
    name: 'seed list',
    group: 'parts',
    summary: 'See the registered seeds, what each holds, and the hidden contents that seeds still hold.',
    who: 'the owner, an admin or the auditor',
    store: 'write',
    key: true,
    args: [],
    options: [ALL],
    run(input, env) {
      return { ...env.ask('parts.list', { kind: 'seed' }), all: Boolean(input.all) };
    },
    text: (d) => listText(d, 'seed', d.all),
  },
  {
    name: 'seed use',
    group: 'parts',
    summary: 'Start a new machine from a seed, so that the first day needs no long download. The server first confirms that your key may read the store and that the seed is still registered.',
    who: WHO.key,
    store: 'none',
    key: true,
    args: [arg('seed', 'the folder of the seed'), arg('into', 'the new folder of your clone')],
    options: [opt('from', 'text', 'the address of the server (default: the server the seed names)'), PIN],
    run(input, env) {
      const remote = input.from ? remoteOfWord(input.from, input.pin) : null;
      return useSeed(path.resolve(env.cwd, input.seed), path.resolve(env.cwd, input.into), { signer: env.signer, clock: env.clock, remote });
    },
    text: (d) => [`Made a clone of the store ${d.store} in ${d.folder} from the seed ${d.part}: ${d.contents} contents of the line "${d.line}" came from the seed${d.left ? `; ${d.left} were left out (hidden since the seed was made, or missing)` : ''}.`, `The records were checked against the server's. Work in it as in any clone: orchard checkout --store "${d.folder}" --folder FOLDER`].join('\n'),
  },
  {
    name: 'seed remove',
    group: 'parts',
    summary: 'Take a seed out of the register, so that it serves nothing more. An old seed may hold content that was hidden later.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('part', 'the id of the seed (r_…), as "orchard seed list" shows it')],
    options: [NEED_REASON],
    run(input, env) {
      return env.act('seed-remove', { part: idBytes(input.part, 'record', 'the id of a seed'), why: reasonOf(env, input.reason) });
    },
    text: (d) => `Took the seed ${d.part} out of the register: from now on it serves nothing. Delete its folder wherever it was copied to. The owner and the auditor are told.`,
  },
  {
    name: 'server key',
    group: 'server',
    summary: 'Name the machine key the server signs the hidden list with (then start the server with --server-key). Without it every cache and seed serves nothing.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('machine', 'the machine key of the server: its id (y_…) or its name in the key register')],
    options: [NEED_REASON],
    run(input, env) {
      const key = machineKeyOf(env, input.machine);
      return env.act('server-key', { key: idToBytes(key, 'key'), why: reasonOf(env, input.reason) });
    },
    text: (d) => `The server signs the hidden list with the key ${d.key} from now on. Start it with: orchard server start --server-key KEY-FILE. The owner and the auditor are told.`,
  },
];
