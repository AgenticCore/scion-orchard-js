// A store that is a copy of a server's store (a clone) changes nothing by
// itself: the server is the one authority of its records. Every request to the door of such
// a store is handed on to the server, and the answer of the server is the answer.
//
// The door does not know networks (no file of src/door imports one). It only knows that a
// store may have a "forward": a function that the command line puts here when it opens a
// clone. The function takes the request and gives back what the door of the server answered.
//
//   forward(op, arg, now) -> the answer
//     op 'act'        arg: a signed request ({ kind, body, sigs })
//     op 'key-event'  arg: a key event (makeKeyEvent)
//     op 'rules'      arg: a version of the rule book (makeRules)
//   forward.pending   a list the intake fills on a clone: the sealed records of masked
//                     secrets, which go to the server together with the change that
//                     holds the masked content.

const forwards = new WeakMap();

export function setForward(store, fn) {
  if (typeof fn !== 'function') return void forwards.delete(store);
  if (!Array.isArray(fn.pending)) fn.pending = [];
  forwards.set(store, fn);
}

export function forwardOf(store) {
  return forwards.get(store) || null;
}
