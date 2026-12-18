// Reads an existing Git repository on disk without the git program: its refs (loose,
// packed and HEAD), and its objects (loose, and packed through the .idx files with delta
// chains resolved by a loop). It only reads; it never writes into the repository.

import { constants as bufferConstants } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fail } from '../../base/errors.mjs';
import { gitId, idLength } from './objects.mjs';
import { gitDeltaApply, inflateExact, parseEntryHeader, readIdx } from './packfile.mjs';

const CACHE_BYTES = 64 * 1024 * 1024;
const CACHE_ITEMS = 512;
const LOOSE_TYPES = new Set(['commit', 'tree', 'blob', 'tag']);
// The largest object that is read: the same as the pack reader takes (packfile.mjs, the
// largest result of a delta: "Git delta result is too large").
export const MAX_OBJECT = 2 ** 32 * 4;
const BUFFER_MAX = bufferConstants.MAX_LENGTH;

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

// Finds the folder that holds objects and refs: a .git folder, a bare repository, a work
// folder with .git inside, or a .git file that says "gitdir: <path>".
function findGitDir(given) {
  const p = path.resolve(given);
  const dotGit = path.join(p, '.git');
  if (fs.existsSync(dotGit)) {
    if (fs.statSync(dotGit).isDirectory()) return dotGit;
    const m = /^gitdir: (.+)$/m.exec(readText(dotGit) || '');
    if (m) return path.resolve(p, m[1].trim());
  }
  if (fs.existsSync(path.join(p, 'HEAD')) && fs.existsSync(path.join(p, 'objects'))) return p;
  if (fs.existsSync(path.join(p, 'HEAD')) && fs.existsSync(path.join(p, 'commondir'))) return p;
  fail('USAGE', `not a Git repository: ${given}`);
}

// Reads the value of section.key from a Git config text (keys and section names ignore case).
function configValue(text, section, key) {
  let current = null;
  let value = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s+/, '');
    if (!line || line[0] === '#' || line[0] === ';') continue;
    const s = /^\[\s*([^\]\s"]+)(?:\s+"[^"]*")?\s*\]/.exec(line);
    if (s) {
      current = s[1].toLowerCase();
      continue;
    }
    if (current !== section) continue;
    const kv = /^([A-Za-z0-9-]+)\s*(?:=\s*(.*?))?\s*(?:[#;].*)?$/.exec(line);
    if (kv && kv[1].toLowerCase() === key) value = kv[2] === undefined ? 'true' : kv[2].replace(/^"(.*)"$/, '$1');
  }
  return value;
}

export class GitRepoReader {
  // opts.maxObject: the largest object that is read, in bytes (default MAX_OBJECT; smaller in a test).
  constructor(gitDir, opts = {}) {
    this.maxObject = opts.maxObject || MAX_OBJECT;
    this.gitDir = findGitDir(gitDir);
    const common = readText(path.join(this.gitDir, 'commondir'));
    this.commonDir = common ? path.resolve(this.gitDir, common.trim()) : this.gitDir;
    const config = readText(path.join(this.commonDir, 'config')) || '';
    const version = Number(configValue(config, 'core', 'repositoryformatversion') || 0);
    if (version > 1) fail('BAD_FORMAT', `Git repository format version ${version} is not known`);
    const format = (configValue(config, 'extensions', 'objectformat') || 'sha1').toLowerCase();
    if (format !== 'sha1' && format !== 'sha256') fail('BAD_FORMAT', `Git object format ${format} is not known`);
    this.format = format;
    this.hashLen = idLength(format);
    const refStorage = (configValue(config, 'extensions', 'refstorage') || 'files').toLowerCase();
    if (refStorage !== 'files') fail('BAD_FORMAT', `Git ref storage ${refStorage} is not known`);
    this.objectDirs = this.findObjectDirs(path.join(this.commonDir, 'objects'));
    this.packs = null;
    this.cache = new Map();
    this.cacheBytes = 0;
  }

  objectFormat() {
    return this.format;
  }

  // The object folder and the folders named in objects/info/alternates (followed with a loop).
  findObjectDirs(first) {
    const out = [];
    const todo = [first];
    while (todo.length && out.length < 32) {
      const dir = path.resolve(todo.shift());
      if (out.includes(dir)) continue;
      out.push(dir);
      const alt = readText(path.join(dir, 'info', 'alternates'));
      if (!alt) continue;
      for (const line of alt.split(/\r?\n/)) {
        const t = line.trim();
        if (t && t[0] !== '#') todo.push(path.resolve(dir, t));
      }
    }
    return out;
  }

  // ---------- refs ----------

  // [{ name, id }] for every ref, sorted by name as git for-each-ref sorts, with HEAD first:
  // { name: 'HEAD', head: 'refs/heads/main', id } (id null when the branch has no commit yet)
  // or { name: 'HEAD', id } when HEAD is detached. A symbolic ref under refs/ also has
  // { symref: target }. A packed ref with a peeled line has { peeled: id }.
  refs() {
    const all = this.refMap();
    const rows = [];
    for (const [name, raw] of all) {
      const id = this.resolveRef(name, all);
      if (!id) continue;
      const row = { name, id };
      if (raw.symref) row.symref = raw.symref;
      if (raw.peeled) row.peeled = raw.peeled;
      rows.push(row);
    }
    rows.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
    return [this.head(all), ...rows];
  }

  // What HEAD points to: { name: 'HEAD', head, id } or { name: 'HEAD', id } when detached.
  head(all = this.refMap()) {
    const raw = this.readRefFile(path.join(this.gitDir, 'HEAD'));
    if (!raw) return { name: 'HEAD', id: null };
    if (raw.symref) return { name: 'HEAD', head: raw.symref, id: this.resolveRef(raw.symref, all) };
    return { name: 'HEAD', id: raw.id };
  }

  readRefFile(file) {
    const text = readText(file);
    if (text === null) return null;
    const t = text.trim();
    if (t.startsWith('ref: ')) return { symref: t.slice(5).trim() };
    if (/^[0-9a-f]+$/.test(t) && t.length === this.hashLen * 2) return { id: t };
    return null;
  }

  // Map name -> { id } or { symref }: packed-refs first, loose refs over them.
  refMap() {
    const map = new Map();
    const packed = readText(path.join(this.commonDir, 'packed-refs'));
    if (packed) {
      let last = null;
      for (const line of packed.split(/\r?\n/)) {
        if (!line || line[0] === '#') continue;
        if (line[0] === '^') {
          if (last) last.peeled = line.slice(1).trim();
          continue;
        }
        const at = line.indexOf(' ');
        const id = line.slice(0, at);
        const name = line.slice(at + 1).trim();
        if (at !== this.hashLen * 2 || !/^[0-9a-f]+$/.test(id) || !name.startsWith('refs/')) fail('DAMAGED', `packed-refs has a line that cannot be read: ${line}`);
        last = { id };
        map.set(name, last);
      }
    }
    const walk = (dir, prefix) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        const name = `${prefix}/${e.name}`;
        if (e.isDirectory()) walk(full, name);
        else if (e.isFile() && !e.name.endsWith('.lock')) {
          const raw = this.readRefFile(full);
          if (raw) map.set(name, raw);
        }
      }
    };
    walk(path.join(this.commonDir, 'refs'), 'refs');
    return map;
  }

  // The id a ref name ends at, following symbolic refs (at most 10), or null.
  resolveRef(name, all = this.refMap()) {
    let cur = name;
    for (let i = 0; i < 10; i++) {
      const raw = all.get(cur);
      if (!raw) return null;
      if (raw.id) return raw.id;
      cur = raw.symref;
    }
    return null;
  }

  // ---------- objects ----------

  loadPacks() {
    if (this.packs) return this.packs;
    this.packs = [];
    for (const dir of this.objectDirs) {
      const packDir = path.join(dir, 'pack');
      let names;
      try {
        names = fs.readdirSync(packDir).filter((f) => f.endsWith('.idx')).sort();
      } catch {
        continue;
      }
      for (const name of names) {
        const packPath = path.join(packDir, name.slice(0, -4) + '.pack');
        if (!fs.existsSync(packPath)) continue;
        const idx = readIdx(fs.readFileSync(path.join(packDir, name)), { algo: this.format });
        this.packs.push({ path: packPath, idx, fd: null, size: fs.statSync(packPath).size });
      }
    }
    return this.packs;
  }

  loosePath(dir, id) {
    return path.join(dir, id.slice(0, 2), id.slice(2));
  }

  checkId(id) {
    if (typeof id !== 'string' || id.length !== this.hashLen * 2 || !/^[0-9a-f]+$/.test(id)) fail('BAD_ID', `not a Git ${this.format} id: ${id}`);
  }

  has(id) {
    this.checkId(id);
    if (this.objectDirs.some((d) => fs.existsSync(this.loosePath(d, id)))) return true;
    return this.loadPacks().some((p) => p.idx.find(id) !== null);
  }

  // Every object id in the repository (loose and packed), each once.
  *allIds() {
    const seen = new Set();
    for (const dir of this.objectDirs) {
      let subs;
      try {
        subs = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const sub of subs) {
        if (!/^[0-9a-f]{2}$/.test(sub)) continue;
        for (const rest of fs.readdirSync(path.join(dir, sub))) {
          const id = sub + rest;
          if (id.length === this.hashLen * 2 && /^[0-9a-f]+$/.test(rest) && !seen.has(id)) {
            seen.add(id);
            yield id;
          }
        }
      }
    }
    for (const p of this.loadPacks()) {
      for (const id of p.idx.ids()) {
        if (!seen.has(id)) {
          seen.add(id);
          yield id;
        }
      }
    }
  }

  // { type, body } of an object, or null when it is not in the repository.
  // The id of what was read is checked; damage is refused.
  read(id) {
    this.checkId(id);
    const got = this.readLoose(id) || this.readPacked(id);
    if (!got) return null;
    if (gitId(got.type, got.body, this.format) !== id) fail('DAMAGED', `Git object ${id} does not have the id it is stored under`);
    return got;
  }

  readLoose(id) {
    for (const dir of this.objectDirs) {
      let raw;
      try {
        raw = fs.readFileSync(this.loosePath(dir, id));
      } catch {
        continue;
      }
      let all;
      try {
        // (Room for the header "<type> <size>\0" on top of the largest body.)
        all = zlib.inflateSync(raw, { maxOutputLength: Math.min(this.maxObject + 64, BUFFER_MAX) });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError)) fail('DAMAGED', `loose Git object ${id} is too large: it inflates to more than ${this.maxObject} bytes`);
        fail('DAMAGED', `loose Git object ${id} does not inflate: ${err.message}`);
      }
      const nul = all.indexOf(0);
      const head = nul > 0 ? all.toString('latin1', 0, nul) : '';
      const m = /^([a-z]+) (\d+)$/.exec(head);
      if (!m || !LOOSE_TYPES.has(m[1])) fail('DAMAGED', `loose Git object ${id} has a bad header`);
      const body = all.subarray(nul + 1);
      if (body.length > this.maxObject) fail('DAMAGED', `loose Git object ${id} is too large: it inflates to more than ${this.maxObject} bytes`);
      if (body.length !== Number(m[2])) fail('DAMAGED', `loose Git object ${id} says ${m[2]} bytes but holds ${body.length}`);
      return { type: m[1], body };
    }
    return null;
  }

  locate(id) {
    for (const p of this.loadPacks()) {
      const off = p.idx.find(id);
      if (off !== null) return { pack: p, offset: off };
    }
    return null;
  }

  // Reads the entry at offset of a pack: { code, type, size, baseOffset, baseId, data }.
  readEntry(pack, offset) {
    if (pack.fd === null) pack.fd = fs.openSync(pack.path, 'r');
    const end = pack.size - this.hashLen;
    if (offset < 12 || offset >= end) fail('DAMAGED', `Git pack index points outside its pack: ${offset}`);
    let want = 4096;
    for (;;) {
      const len = Math.min(want, end - offset);
      const buf = Buffer.allocUnsafe(len);
      const n = fs.readSync(pack.fd, buf, 0, len, offset);
      const view = buf.subarray(0, n);
      const atEnd = offset + n >= end;
      const h = parseEntryHeader(view, 0, this.hashLen, { more: !atEnd, origin: offset });
      if (h) {
        if (!atEnd && want < h.dataPos + h.size + 1024) {
          want = h.dataPos + h.size + h.size / 64 + 1024;
          continue;
        }
        const inf = inflateExact(view, h.dataPos, h.size, { more: !atEnd });
        if (inf) {
          return { code: h.code, type: h.type, size: h.size, baseOffset: h.baseOffset, baseId: h.baseId, data: inf.data };
        }
      }
      if (atEnd) fail('DAMAGED', `Git pack entry at ${offset} is cut off`);
      want *= 2;
    }
  }

  cacheGet(key) {
    const v = this.cache.get(key);
    if (v) {
      this.cache.delete(key);
      this.cache.set(key, v);
    }
    return v;
  }

  cachePut(key, v) {
    if (v.body.length > CACHE_BYTES / 4 || this.cache.has(key)) return;
    this.cache.set(key, v);
    this.cacheBytes += v.body.length;
    while (this.cache.size > CACHE_ITEMS || this.cacheBytes > CACHE_BYTES) {
      const [k, old] = this.cache.entries().next().value;
      this.cache.delete(k);
      this.cacheBytes -= old.body.length;
    }
  }

  // A packed object, with its delta chain followed by a loop (OFS bases in the same pack,
  // REF bases in any pack or loose).
  readPacked(id) {
    const at = this.locate(id);
    if (!at) return null;
    const chain = [];
    let cur = at;
    let base = null;
    for (;;) {
      const key = `${cur.pack.path}:${cur.offset}`;
      const cached = this.cacheGet(key);
      if (cached) {
        base = cached;
        break;
      }
      const e = this.readEntry(cur.pack, cur.offset);
      if (e.code < 5) {
        base = { type: e.type, body: e.data };
        if (chain.length) this.cachePut(key, base);
        break;
      }
      chain.push({ key, data: e.data });
      if (chain.length > 100000) fail('DAMAGED', `Git delta chain of ${id} is too long or loops`);
      if (e.code === 6) {
        cur = { pack: cur.pack, offset: e.baseOffset };
      } else {
        const next = this.locate(e.baseId);
        if (next) cur = next;
        else {
          const loose = this.readLoose(e.baseId);
          if (!loose) fail('DAMAGED', `Git delta base ${e.baseId} of ${id} is not in the repository`);
          base = loose;
          break;
        }
      }
    }
    for (let k = chain.length - 1; k >= 0; k--) {
      base = { type: base.type, body: gitDeltaApply(base.body, chain[k].data) };
      if (k > 0) this.cachePut(chain[k].key, base);
    }
    return base;
  }

  close() {
    for (const p of this.packs || []) {
      if (p.fd !== null) {
        fs.closeSync(p.fd);
        p.fd = null;
      }
    }
    this.cache.clear();
    this.cacheBytes = 0;
  }
}
