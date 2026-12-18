// Reading files on the other cores of the machine, while a graph is built.
//
// WHAT IT DOES. Reading a file (the reader of its language, the bodies of its pieces) and
// packing the reading small is the part of a build that one file needs alone: nothing of
// the store is asked for it. A build hands that work to helpers (worker threads) for the
// files it is about to write, and takes their packed readings back. Everything else of the
// build stays on the main thread, in the order it always had, so the graph is the same row
// for row and byte for byte: a helper runs the same function (packedReadingOf) on the same
// bytes as the main thread would.
//
// HOW MANY HELPERS. Worked out from the machine the build runs on, each time:
//   - one fewer than the cores the process may use (the main thread keeps one), at most 32;
//   - fewer when the free memory is low: each helper is given HELPER_MEMORY of it;
//   - none on a machine of one or two cores, and none for a job of few files (starting
//     helpers would cost more than it saves).
// `graph build --helpers N` and `graph rebuild --helpers N` set the number for one build
// (0: no helpers, every file is read on the main thread).
//
// WHEN A HELPER FAILS. A file whose reading does not come back (a helper that stopped or
// took too long) is read on the main thread as before. The build never depends on them.
//
// NO DEPENDENCY. node:worker_threads only. The main thread waits for an answer with
// Atomics.wait and takes it with receiveMessageOnPort, as server/client.mjs does, so the
// build stays one plain call. A helper starts with the flags of the process
// (--disallow-code-generation-from-strings among them).

import os from 'node:os';
import { MessageChannel, Worker, isMainThread, receiveMessageOnPort, workerData } from 'node:worker_threads';
import { encodePaths, packReading } from './graph.mjs';
import { ownBodies } from './identity.mjs';
import { readText, readsBytes, textOfBytes } from './reader/index.mjs';
import { packNumbers, packWords, wordsOfBytes } from './words.mjs';

export const HELPERS_MAX = 32;
const HELPER_MEMORY = 256 * 1024 * 1024;
// A job of fewer files than this is read on the main thread.
export const HELPER_MIN_FILES = 64;
// What is handed out at once: the files about to be written, up to these bounds.
export const AHEAD_FILES = 2048;
export const AHEAD_BYTES = 64 * 1024 * 1024;
// Files waiting at one helper at a time; the next goes to whichever answers first.
const QUEUED = 2;
// With no answer for this long, the files still out are read on the main thread.
const SILENT_MS = 120000;

// The text of a content, or null when it is not text.
export function textOf(bytes) {
  if (bytes.subarray(0, 8192).includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// The packed reading of one file (the value of its g.read row), or null when it is not
// text. The one function both the main thread and every helper use.
export function packedReadingOf(path, bytes) {
  const text = readsBytes(path) ? textOfBytes(path, bytes) : textOf(bytes);
  if (text === null) return null;
  return packReading(ownBodies(readText(path, text), Buffer.from(text, 'utf8')));
}

// The packed words of one content (the value of its row of the index of words), or null
// when it is not text. The one function both the main thread and every helper use.
export function packedWordsOf(bytes) {
  if (textOf(bytes) === null) return null;
  return packWords(wordsOfBytes(bytes));
}

// How many helpers this machine gives a build now. `asked`: the number of --helpers, or
// undefined to work it out.
export function helpersFor(asked) {
  if (asked !== undefined && asked !== null) return Math.min(asked, HELPERS_MAX);
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  if (cores <= 2) return 0;
  const byMemory = Math.floor(os.freemem() / HELPER_MEMORY);
  return Math.max(0, Math.min(cores - 1, byMemory, HELPERS_MAX));
}

export class ReadPool {
  constructor(n) {
    this.flag = new Int32Array(new SharedArrayBuffer(4));
    this.helpers = [];
    this.broken = false;
    this.queue = []; // batches with jobs not given out yet, oldest first
    this.open = new Set(); // batches not all answered
    this.sent = new Map(); // message id -> { batch, i }
    this.ids = 0;
    for (let k = 0; k < n; k += 1) {
      const { port1, port2 } = new MessageChannel();
      const worker = new Worker(new URL(import.meta.url), { workerData: { readPool: true, port: port2, flag: this.flag.buffer }, transferList: [port2] });
      worker.unref();
      // A helper that fails is seen as silence (SILENT_MS): its jobs are done here.
      worker.on('error', () => {});
      this.helpers.push({ worker, port: port1, out: 0 });
    }
  }

  get size() {
    return this.helpers.length;
  }

  // Hands a batch of jobs to the helpers and comes back at once; collect(batch) waits for
  // its answers. While the main thread works on one batch, the helpers work on the next.
  // At most QUEUED jobs wait at one helper (2 x the helpers in all): the rest wait here.
  //   jobs: [{ kind: 'read', path, bytes, words } | { kind: 'words', bytes } | { kind: 'paths' | 'numbers', list }]
  submit(jobs) {
    const batch = { jobs, next: 0, left: jobs.length, got: new Map() };
    if (this.broken || !jobs.length) {
      batch.left = 0;
      return batch;
    }
    this.queue.push(batch);
    this.open.add(batch);
    this.pump();
    return batch;
  }

  // The answers of a batch: Map(index -> answer) of the jobs that came back. A job that is
  // not in it is done by the caller.
  //   read: { reading, words }   (reading null: not text; words null: not asked, or not text)
  //   words: the packed words (null: not text)
  //   paths, numbers: the packed bytes
  collect(batch) {
    while (batch.left > 0) {
      const seen = Atomics.load(this.flag, 0);
      if (!this.receive() && Atomics.wait(this.flag, 0, seen, SILENT_MS) === 'timed-out') {
        // No helper answered for a long time: what is still out is done on the main thread,
        // and this build hands nothing more to its helpers.
        this.broken = true;
        for (const b of this.open) b.left = 0;
        this.open.clear();
        this.queue = [];
        this.sent.clear();
      }
    }
    return batch.got;
  }

  run(jobs) {
    return this.collect(this.submit(jobs));
  }

  pump() {
    for (const h of this.helpers) {
      while (h.out < QUEUED && this.queue.length) {
        const batch = this.queue[0];
        const i = batch.next;
        batch.next += 1;
        if (batch.next >= batch.jobs.length) this.queue.shift();
        const id = (this.ids += 1);
        this.sent.set(id, { batch, i, h });
        h.port.postMessage({ id, ...batch.jobs[i] });
        h.out += 1;
      }
    }
  }

  receive() {
    let any = false;
    const buf = (u) => (u ? Buffer.from(u.buffer, u.byteOffset, u.byteLength) : null);
    for (const h of this.helpers) {
      for (let m = receiveMessageOnPort(h.port); m; m = receiveMessageOnPort(h.port)) {
        any = true;
        h.out -= 1;
        const r = m.message;
        const to = this.sent.get(r.id);
        if (!to) continue;
        this.sent.delete(r.id);
        if (r.ok) to.batch.got.set(to.i, r.kind === 'read' ? { reading: buf(r.reading), words: buf(r.words) } : buf(r.out));
        to.batch.left -= 1;
        if (to.batch.left === 0) this.open.delete(to.batch);
      }
    }
    if (any) this.pump();
    return any;
  }

  close() {
    for (const h of this.helpers) {
      h.port.close();
      h.worker.terminate();
    }
    this.helpers = [];
  }
}

// ── the helper ──────────────────────────────────────────────────────────────

if (!isMainThread && workerData && workerData.readPool === true) {
  const { port } = workerData;
  const flag = new Int32Array(workerData.flag);
  port.on('message', (job) => {
    let answer;
    try {
      if (job.kind === 'read') {
        const b = Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength);
        answer = { id: job.id, kind: 'read', ok: true, reading: packedReadingOf(job.path, b), words: job.words ? packedWordsOf(b) : null };
      } else if (job.kind === 'words') {
        const b = Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength);
        answer = { id: job.id, kind: 'words', ok: true, out: packedWordsOf(b) };
      } else if (job.kind === 'paths') answer = { id: job.id, kind: job.kind, ok: true, out: encodePaths(job.list) };
      else if (job.kind === 'numbers') answer = { id: job.id, kind: job.kind, ok: true, out: packNumbers(job.list) };
      else answer = { id: job.id, kind: job.kind, ok: false };
    } catch {
      // The main thread does this one itself, and meets the same fault there.
      answer = { id: job.id, kind: job.kind, ok: false };
    }
    port.postMessage(answer);
    Atomics.add(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
}
