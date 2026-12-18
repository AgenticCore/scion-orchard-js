// The one place where bytes are handed to the outside.
//
// A transport is whatever carries bytes to an outside asker: a function that takes one
// buffer (a socket's write, a file's write for an export, a list in a test). Whoever opens
// a connection gives its transport to the outbound check when it opens a session, and to
// nobody else; an outside door never holds one, it holds the session. Only the outbound
// check (outbound.mjs) may import this file; the layering test enforces it. So "no
// response leaves a door by another function" is: this is the only function of the
// program that calls a transport, and only the outbound check can call it.

import { fail } from '../base/errors.mjs';

export function checkTransport(write) {
  if (typeof write !== 'function') fail('USAGE', 'the outbound check needs the transport of the connection: a function that takes the bytes to send');
  return write;
}

// bytes: a buffer (the outbound check has made sure of that).
export function deliver(write, bytes) {
  write(bytes);
}
