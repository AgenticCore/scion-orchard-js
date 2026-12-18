// The other side of a sync, opened so that work/sync.mjs can work on it as on
// any store: the same call works on a store of this machine and on a clone.
//
//   openOther(word, opts) -> { store, kind: 'folder' | 'clone' | 'server', where, close() }
//     word   a store folder on this machine (a store of its own, or a clone that follows its
//            server), or a server: its address (http://127.0.0.1:PORT) or the short name of
//            a remote of the key folder ("orchard remote add")
//     opts   { cwd, signer, clock, keysDir (a function, asked only for a remote name),
//              storeId (when the server serves more than one store), pin }
//
// A server is reached through a clone that is made for this one sync in a folder of its own
// (records only; a content is fetched when the sync reads it) and taken away again by
// close(). Every change goes to the server's door through the clone's door, which hands it
// on: the server's intake scans every content itself. Nothing is written past the door.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { openStore } from '../truth/store.mjs';
import { checkUrl, cloneStore, followServer, remoteOf } from './clone.mjs';

const REMOTES_FILE = 'remotes.json'; // in the key folder (front/commands/server.mjs)
const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const PIN = /^[0-9a-f]{64}$/;

function pinOf(text) {
  if (text === undefined || text === null) return null;
  const pin = String(text).replace(/:/g, '').toLowerCase();
  if (!PIN.test(pin)) fail('USAGE', 'the fingerprint of a certificate is 64 hex letters (SHA-256), as "orchard server cert" prints it');
  return pin;
}

function remoteNamed(name, keysDir, pin) {
  const file = path.join(keysDir, REMOTES_FILE);
  let all = {};
  if (fs.existsSync(file)) {
    try {
      all = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    } catch {
      fail('DAMAGED', `${file} is not readable; remove it and add the remotes again`);
    }
  }
  const r = Object.hasOwn(all, name) ? all[name] : null;
  if (!r || typeof r.url !== 'string') return null;
  return { name, url: r.url, pin: pin !== undefined && pin !== null ? pinOf(pin) : typeof r.pin === 'string' ? r.pin : null };
}

function serverOf(word, opts) {
  if (/^https?:\/\//i.test(word)) {
    checkUrl(word);
    return { name: 'origin', url: word, pin: pinOf(opts.pin) };
  }
  // A short name that is no folder here: a remote of the key folder.
  if (NAME.test(word) && !fs.existsSync(path.resolve(opts.cwd, word)) && typeof opts.keysDir === 'function') return remoteNamed(word, opts.keysDir(), opts.pin);
  return null;
}

export function openOther(word, opts) {
  if (typeof word !== 'string' || !word.trim()) fail('USAGE', 'name the other store: a store folder, or a server (its address or the name of a remote)');
  if (opts.storeId !== undefined && opts.storeId !== null && !isId(opts.storeId, 'record')) fail('BAD_ID', 'the id of a store starts with r_; "orchard server status" on the server prints it');
  const remote = serverOf(word, opts);
  if (remote) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchard-sync-clone-'));
    let store = null;
    try {
      store = cloneStore(dir, remote, opts.signer, opts.clock, { storeId: opts.storeId || undefined });
      followServer(store, remote, opts.signer, opts.clock);
    } catch (err) {
      if (store) store.close();
      fs.rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    const opened = store;
    return {
      store: opened,
      kind: 'server',
      where: remote.url,
      close() {
        opened.close();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  const dir = path.resolve(opts.cwd, word);
  if (!fs.existsSync(path.join(dir, 'store.json'))) fail('NO_STORE', `${dir} holds no store; name a store folder, or a server (http://… or the name of a remote)`);
  const store = openStore(dir, {});
  try {
    const follows = remoteOf(dir);
    if (follows && store.replica) {
      followServer(store, follows, opts.signer, opts.clock);
      return { store, kind: 'clone', where: dir, close: () => store.close() };
    }
  } catch (err) {
    store.close();
    throw err;
  }
  return { store, kind: 'folder', where: dir, close: () => store.close() };
}
