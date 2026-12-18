#!/usr/bin/env -S node --disallow-code-generation-from-strings
// The program "orchard". It is started by bin\orchard.cmd (Windows) or bin/orchard (Linux,
// macOS), which start Node with --disallow-code-generation-from-strings. The first line
// passes the same flag when this file is started by itself, or through the "bin" entry of
// package.json (npm's launchers read that first line).
//
// This file is the only one that touches the process: it reads the words of the command
// line, the environment variables and the current folder, hands them to the command line
// (src\front\cli.mjs), prints what comes back and sets the exit value. Everything else is
// in src\, which takes nothing more from the process than its platform, its number, kill
// and the clock.
//
// First of all it proves that making code out of text is switched off in this process. The
// layering test reads the source of the program; it cannot see a name that is put together
// while the program runs. What stops such a name from becoming code is the runtime itself,
// and this proof: when code can be made out of a text here, the program refuses to run.

import os from 'node:os';
import vm from 'node:vm';

// The proof. A fixed text is compiled as a script of this very context (the runtime allows
// that to the program itself), and inside it, code is made out of a text the usual way.
// With the flag, the runtime refuses that inner step.
let codeFromText = true;
try {
  vm.runInThisContext('eval("0")');
} catch {
  codeFromText = false;
}
if (codeFromText) {
  process.stderr.write(
    [
      'Refused: this program must be started with code made out of text switched off.',
      'Why: without that, a part of the program could make and run code that no review has seen.',
      'Next: start it with bin/orchard (Linux, macOS) or bin\\orchard.cmd (Windows),',
      '      or run: node --disallow-code-generation-from-strings bin/orchard.mjs ...',
      '',
    ].join('\n'),
  );
  process.exitCode = 4;
} else {
  // Exit cleanly when stdout/stderr is piped to a consumer like `head` that closes early.
  const ignoreEpipe = (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
    throw err;
  };
  process.stdout.on('error', ignoreEpipe);
  process.stderr.on('error', ignoreEpipe);

  // The program is loaded only after the proof.
  const { run } = await import('../src/front/cli.mjs');
  // Ctrl+C stops a long-running command (the Git gateway) cleanly; a second one ends the program.
  const stop = new AbortController();
  process.on('SIGINT', () => {
    if (stop.signal.aborted) process.exit(130);
    stop.abort();
  });
  process.on('SIGTERM', () => stop.abort());
  const result = await run(process.argv.slice(2), {
    vars: { ...process.env },
    cwd: process.cwd(),
    home: os.homedir(),
    clock: Date.now,
    out: (line) => process.stdout.write(`${line}\n`),
    // With --json the standard output holds the JSON answer alone: what a long-running
    // command says while it runs goes to the standard error then.
    err: (line) => process.stderr.write(`${line}\n`),
    signal: stop.signal,
    // For the one command that speaks over the standard streams itself (the AI tool server,
    // "orchard tools serve"); the command table says which (a row with streams: true).
    // Getters: standard input is only touched by the command that reads it.
    get input() {
      return process.stdin;
    },
    get output() {
      return process.stdout;
    },
  });
  if (result.out) process.stdout.write(result.out);
  if (result.err) process.stderr.write(result.err);
  process.exitCode = result.exit;
}
