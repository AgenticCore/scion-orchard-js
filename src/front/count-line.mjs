// The count line: after every command, one line that says how much
// waits for the builder who ran it ("3 things wait for you: orchard todo list"), and no line
// when nothing waits or when the builder switched the line off for themselves.
//
// countLine(env, cmd) -> the line, or null. env: the environment of the command (cli.mjs).
//
// It sends no ask: an ask writes the access log, and a count line after every command would
// flood that log (and would fail on a store opened for reading). The count is worked out
// here, from the records of the store, with the same read check the door uses (couldRead:
// asked without a read, so nothing is logged): what the builder may not read is not counted.
//
// On a clone (env.store.replica) it says nothing: the server holds the records of the board,
// and a clone would count from a copy that may be behind. The builder runs "orchard todo list"
// there, which asks the server.

import { couldRead } from '../door/reading.mjs';
import { boardOf } from '../truth/board.mjs';
import { lineIsOn, noticesOf } from '../truth/notices.mjs';
import { registerOf } from '../truth/registry.mjs';

// Returns the number of board to-do cards the person may read, or 0.
// Separated from countLine so it can be tested without a full env.
export function countTodo(store, person, now) {
  const may = (x) => couldRead(store, person, x.point, now);
  return boardOf(store, person, now).todo.filter(may).length;
}

// Returns the number of to-know notices the person may read, or 0.
export function countToKnow(store, person, now) {
  const may = (x) => couldRead(store, person, x.point, now);
  return noticesOf(store, person, now).filter((n) => n.kind === 'to-know').filter(may).length;
}

export function countLine(env) {
  const store = env && env.store;
  if (!store || store.replica) return null;
  const signer = env.signer;
  if (!signer || !signer.keyId) return null;
  const person = registerOf(store).personOf(signer.keyId);
  if (!person) return null;
  if (!lineIsOn(store, person)) return null;
  const now = env.now;
  const total = countTodo(store, person, now) + countToKnow(store, person, now);
  if (!total) return null;
  return `${total} ${total === 1 ? 'thing waits' : 'things wait'} for you: orchard todo list`;
}
