// The pass of the landing step.
//
// A store refuses every write to its change records, its line moves and its lines ("changes",
// "moves", "refs") unless the landing step is running. The landing step shows this pass while
// it runs. Only two files may import this one (the layering test enforces it):
// src/truth/landing.mjs, which shows the pass, and src/truth/store.mjs, which asks for it.
//
// Why it is built so: a test that reads the source text for the
// names of logs can be fooled by a name that is put together while the program runs; and a
// pass that hangs on the store as a property can be found by looking at the store. So the
// store itself says no, and who holds the pass is written down here, where nothing outside
// this file can reach it.
//
// What this does not stop, said plainly: a program that opens records.sqlite by itself, as a
// file. That is a person with write access to the disk, and the logs are tamper-evident
// against that, not tamper-proof.

const running = new WeakMap(); // store -> how many landing steps are running in it

export const LANDING_LOGS = Object.freeze(['changes', 'moves']);
export const LANDING_MAPS = Object.freeze(['refs']);

// Runs fn as the landing step of this store.
export function withLandingPass(store, fn) {
  running.set(store, (running.get(store) || 0) + 1);
  try {
    return fn();
  } finally {
    running.set(store, running.get(store) - 1);
  }
}

export function landingRuns(store) {
  return (running.get(store) || 0) > 0;
}
