// The client: how this program calls a server.
//
// callServer(remote, call) sends one call of the wire format and returns its answer, or
// throws the refusal the server gave, with its code. It is synchronous on purpose: the door,
// the working folder and every command are synchronous, and a clone must be able to fetch a
// content in the middle of any of them. The sending itself happens in one worker thread
// (client-worker.mjs); this thread waits for it, with a time limit.
//
//   remote: { url, pin? }     pin: the fingerprint of the server's certificate (HTTPS)
//   call:   { store, op, arg }   (wire.mjs)
//   opts:   { timeoutMs }        default 120 seconds; every call has a time limit
//
// postJson(url, body, opts) is the second kind of call: one HTTP POST with
// a JSON body to the address of a model, through the same worker and with the same wait.
// It returns the bytes of the answer. Only server/model-link.mjs calls it.
//
// The layering test lets only this file use worker threads, for this one purpose.

import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { fail } from '../base/errors.mjs';
import { CLIENT_TIMEOUT_MS } from './limits.mjs';
import { MAX_ANSWER_BYTES, decodeAnswer, encodeCall } from './wire.mjs';

export const DEFAULT_TIMEOUT_MS = CLIENT_TIMEOUT_MS;
let worker = null;

function workerOf() {
  if (!worker) {
    worker = new Worker(new URL('./client-worker.mjs', import.meta.url));
    // The worker never keeps the program alive by itself.
    worker.unref();
    worker.on('error', () => {
      worker = null;
    });
    worker.on('exit', () => {
      worker = null;
    });
  }
  return worker;
}

export function callServer(remote, call, opts = {}) {
  if (!remote || typeof remote.url !== 'string') fail('USAGE', 'a call needs the address of its server');
  const timeoutMs = Number.isSafeInteger(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const body = encodeCall(call);
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  try {
    workerOf().postMessage({ url: remote.url, body, port: port2, flag, timeoutMs, pin: remote.pin || null, maxBytes: MAX_ANSWER_BYTES }, [port2]);
    // The worker has its own time limit; this one is the last resort.
    Atomics.wait(flag, 0, 0, timeoutMs + 5000);
    const got = receiveMessageOnPort(port1);
    if (!got) fail('OFFLINE', `the server at ${remote.url} did not answer within ${Math.round(timeoutMs / 1000)} seconds`);
    const out = got.message;
    if (!out.ok) fail(out.code, `${out.message} (${remote.url})`);
    return decodeAnswer(Buffer.from(out.body));
  } finally {
    port1.close();
  }
}

// One POST of a JSON body (bytes). opts: { timeoutMs, maxBytes }. The worker refuses every
// host that is not this machine.
export function postJson(url, body, opts = {}) {
  if (typeof url !== 'string' || !(body instanceof Uint8Array)) fail('USAGE', 'a call of a model needs its address and the bytes to send');
  const timeoutMs = Number.isSafeInteger(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBytes = Number.isSafeInteger(opts.maxBytes) && opts.maxBytes > 0 ? Math.min(opts.maxBytes, MAX_ANSWER_BYTES) : MAX_ANSWER_BYTES;
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  try {
    workerOf().postMessage({ url, body, port: port2, flag, timeoutMs, pin: null, maxBytes, json: true }, [port2]);
    Atomics.wait(flag, 0, 0, timeoutMs + 5000);
    const got = receiveMessageOnPort(port1);
    if (!got) fail('OFFLINE', `the model at ${url} did not answer within ${Math.round(timeoutMs / 1000)} seconds`);
    const out = got.message;
    if (!out.ok) fail(out.code, `${String(out.message).replace(/the server/g, 'the model')} (${url})`);
    return Buffer.from(out.body);
  } finally {
    port1.close();
  }
}

// Ends the worker thread (a long-running command calls this when it stops).
export function closeClient() {
  if (worker) {
    const w = worker;
    worker = null;
    return w.terminate();
  }
  return Promise.resolve();
}
