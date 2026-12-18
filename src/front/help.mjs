// The help of the program and of each command, and the whole of docs\COMMANDS.md. All of
// it is worked out from the command table (commands.mjs) and the table of error codes
// (base/errors.mjs), and from nothing else: a command that is in the table is in the help
// and in the docs, with the same words. docs\COMMANDS.md is exactly what commandsDoc() gives.

import { CODES } from '../base/errors.mjs';
import { COMMANDS, GLOBAL_OPTIONS, GROUPS, MORE_ENV } from './commands.mjs';

const STORE_WORDS = { none: 'no store', new: 'makes a new store', read: 'reads the store', write: 'writes the store', own: 'opens the store itself (read-only unless it writes)' };
const KIND_WORDS = { text: 'TEXT', number: 'NUMBER', time: 'TIME', list: 'TEXT', path: 'PATH' };

// The value an option takes, as the usage line shows it.
function valueOf(o) {
  if (o.kind === 'flag') return '';
  if (o.kind === 'choice') return ` ${o.choices.join('|')}`;
  return ` ${KIND_WORDS[o.kind]}`;
}

function optionWords(o) {
  const words = `--${o.name}${valueOf(o)}`;
  const many = o.kind === 'list' ? '…' : '';
  return o.need ? `${words}${many}` : `[${words}]${many}`;
}

function argWords(a) {
  const name = a.name.toUpperCase();
  const words = a.many ? `${name}…` : name;
  return a.need ? words : `[${words}]`;
}

// One line: how the command is written.
export function usageLine(cmd) {
  return ['orchard', cmd.name, ...(cmd.args || []).map(argWords), ...(cmd.options || []).map(optionWords)].join(' ');
}

// What a row says about itself, in lines (shared by the help and the docs).
function facts(cmd) {
  const out = [`Who may run it: ${cmd.who}.`, `Store: ${STORE_WORDS[cmd.store]}.`];
  if (cmd.key) out.push('Signs with your key (--key).');
  if (cmd.folder) out.push('Works on the working folder (--folder).');
  if (cmd.streams) out.push('Speaks over standard input and output; nothing else is written to standard output while it runs.');
  return out;
}

// The exit values, worked out from the table of error codes.
function exitValues() {
  const byExit = new Map();
  for (const [code, row] of Object.entries(CODES)) {
    if (!byExit.has(row.exit)) byExit.set(row.exit, []);
    byExit.get(row.exit).push(code);
  }
  const rows = [{ exit: 0, codes: [], what: 'done' }];
  const what = { 1: 'refused: the input, or who asks, is not right', 2: 'try again: something changed meanwhile, or is busy', 3: 'damaged: stored data failed a check', 4: 'a fault inside scion-orchard' };
  for (const exit of [...byExit.keys()].sort((a, b) => a - b)) rows.push({ exit, codes: byExit.get(exit).sort(), what: what[exit] || 'refused' });
  return rows;
}

// The help of the whole program.
export function programHelp(table = COMMANDS) {
  const lines = ['orchard: scion-orchard on the command line.', '', 'Usage: orchard COMMAND [ARGUMENTS] [OPTIONS]', '       orchard help COMMAND     (or: orchard COMMAND --help)', ''];
  for (const g of GROUPS) {
    const rows = table.filter((c) => c.group === g.name);
    if (!rows.length) continue;
    lines.push(`${g.title}:`);
    const width = Math.max(...rows.map((c) => c.name.length));
    for (const c of rows) lines.push(`  ${c.name.padEnd(width)}  ${c.summary}`);
    lines.push('');
  }
  lines.push('Options of every command:');
  const width = Math.max(...GLOBAL_OPTIONS.map((o) => optionWords({ ...o, need: true }).length));
  for (const o of GLOBAL_OPTIONS) lines.push(`  ${optionWords({ ...o, need: true }).padEnd(width)}  ${o.about}${o.env ? ` (or ${o.env})` : ''}`);
  lines.push('', 'Exit values:');
  for (const r of exitValues()) lines.push(`  ${r.exit}  ${r.what}`);
  return `${lines.join('\n')}\n`;
}

// The help of one command.
export function commandHelp(cmd) {
  const lines = [`Usage: ${usageLine(cmd)}`, '', cmd.summary, '', ...facts(cmd)];
  // The words of each part are padded to one width, so the meanings stand in one column.
  const block = (title, pairs) => {
    const width = Math.max(...pairs.map(([w]) => w.length));
    lines.push('', title, ...pairs.map(([w, about]) => `  ${w.padEnd(width)}  ${about}`));
  };
  if ((cmd.args || []).length) block('Arguments:', cmd.args.map((a) => [argWords(a), `${a.about}${a.many ? ' (one or more)' : ''}`]));
  if ((cmd.options || []).length) block('Options:', cmd.options.map((o) => [`--${o.name}${valueOf(o)}`, `${o.about}${o.need ? ' (needed)' : ''}${o.kind === 'list' ? ' (may be given more than once)' : ''}`]));
  lines.push('', 'And the options of every command: see "orchard help".');
  return `${lines.join('\n')}\n`;
}

// The whole text of docs\COMMANDS.md.
export function commandsDoc(table = COMMANDS) {
  const md = (text) => String(text).replaceAll('|', '\\|');
  const lines = [
    '# The commands of scion-orchard',
    '',
    'This file is made from the command table of the program (`src\\front\\commands.mjs`), by the function `commandsDoc` in `src\\front\\help.mjs`. Do not edit it by hand: it must say exactly what the table says.',
    '',
    'Every command is written `orchard COMMAND [ARGUMENTS] [OPTIONS]`. Options may stand before or after the arguments. `orchard help COMMAND` (or `orchard COMMAND --help`) shows the help of one command. A refusal says what was refused, why, and the next step, and ends the program with one of the exit values below. With `--json`, the result (or the refusal) is one JSON object.',
    '',
    '## Options of every command',
    '',
    '| Option | Environment variable | What it is |',
    '|---|---|---|',
    ...GLOBAL_OPTIONS.map((o) => `| \`--${o.name}${valueOf(o)}\` | ${o.env ? `\`${o.env}\`` : ''} | ${md(o.about)} |`),
    ...MORE_ENV.map((e) => `| | \`${e.name}\` | ${md(e.about)} |`),
    '',
    'A command never uses a folder in your home folder unless neither the option nor the environment variable is given.',
    '',
    '## Exit values',
    '',
    '| Exit | Meaning | Error codes |',
    '|---|---|---|',
    ...exitValues().map((r) => `| ${r.exit} | ${r.what} | ${r.codes.map((c) => `\`${c}\``).join(', ')} |`),
    '',
    '## Error codes',
    '',
    '| Code | Exit | What it means | The next step |',
    '|---|---|---|---|',
    ...Object.entries(CODES).map(([code, row]) => `| \`${code}\` | ${row.exit} | ${md(row.meaning)} | ${md(row.next)} |`),
    '',
    '## All commands',
    '',
    '| Command | Group | What it does |',
    '|---|---|---|',
    ...GROUPS.flatMap((g) => table.filter((c) => c.group === g.name).map((c) => `| \`${c.name}\` | ${md(g.title)} | ${md(c.summary)} |`)),
    '',
  ];
  for (const g of GROUPS) {
    const rows = table.filter((c) => c.group === g.name);
    if (!rows.length) continue;
    lines.push(`## ${g.title}`, '');
    for (const c of rows) {
      lines.push(`### \`${c.name}\``, '', c.summary, '', '```', usageLine(c), '```', '', ...facts(c).map((f) => `- ${f}`), '');
      if ((c.args || []).length) {
        lines.push('| Argument | Needed | What it is |', '|---|---|---|');
        for (const a of c.args) lines.push(`| \`${argWords(a)}\` | ${a.need ? 'yes' : 'no'} | ${md(a.about)}${a.many ? ' (one or more)' : ''} |`);
        lines.push('');
      }
      if ((c.options || []).length) {
        lines.push('| Option | Needed | What it is |', '|---|---|---|');
        for (const o of c.options) lines.push(`| \`--${o.name}${valueOf(o)}\` | ${o.need ? 'yes' : 'no'} | ${md(o.about)}${o.kind === 'list' ? ' (may be given more than once)' : ''} |`);
        lines.push('');
      }
    }
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}
