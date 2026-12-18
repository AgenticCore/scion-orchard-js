// The commands of the personas:
//   persona list, persona show, persona set
//
// A persona is a function word with its lens and its Plugins (truth/personas.mjs). The
// commands "lens show" and "lens check" are in commands/cards.mjs (the group of the cards,
// as the list of commands has them).

import { fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { LENS_LAYERS, NODE_KINDS } from '../../truth/personas.mjs';
import { STORE_KINDS } from '../../truth/stores.mjs';
import { REASON, WHO, arg, day, opt, table, textId } from './kit.mjs';

export const GROUP = { name: 'personas', title: 'Personas: the lens and the Plugins of a function' };

const ROW = { group: 'personas', store: 'write', key: true };
const FN = arg('function', 'the function word, such as architect, developer, marketing, design or sales');

const lensLines = (l) => [`  kinds of node shown: ${l.shows.join(', ')}`, `  layers: ${l.layers ? l.layers.join(', ') : 'every layer'}`, `  stores a machine of this function should hold: ${l.stores.join(', ') || '-'}${l.never.length ? `; never: ${l.never.join(', ')}` : ''}`];
const pluginWords = (p) => (p.limits ? p.plugins.map((e) => `${e.name}@${e.version}${e.state === 'in' ? '' : ` (${e.state})`}`).join(', ') || 'none' : 'not set (the pick of the Director alone decides)');

// The entries of the register that "name@version" names: Plugins that are in the register.
function pluginIds(env, list) {
  const known = env.ask('register.list', { kind: 'plugin' }).entries;
  return list.map((text) => {
    const cut = String(text).lastIndexOf('@');
    if (cut < 1) fail('USAGE', `a Plugin is named with its exact version, as name@1.0.0; "${String(text).slice(0, 60)}" is not`);
    const name = text.slice(0, cut);
    const version = text.slice(cut + 1);
    const hit = known.find((e) => e.name === name && e.version === version && e.state === 'in');
    if (!hit) fail('UNKNOWN', `the Plugin ${name}@${version} is not in the register (orchard register list --type plugin)`);
    return idToBytes(hit.id, 'record');
  });
}

export const ROWS = [
  {
    ...ROW,
    name: 'persona list',
    summary: 'See the personas (architect, developer, marketing, design, sales, and every other function one was set for) with the lens and the Plugins of each.',
    who: WHO.person,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('persona.list', {});
    },
    text: (d) => table(['FUNCTION', 'SHOWN', 'LAYERS', 'HOLDS', 'PLUGINS', 'BUILDERS'], d.personas.map((p) => [p.fn, p.lens.shows.length === NODE_KINDS.length ? 'every kind' : p.lens.shows.join(' '), p.lens.layers ? p.lens.layers.join(' ') : 'all', p.lens.stores.join(' ') || '-', pluginWords(p), p.builders])).join('\n'),
  },
  {
    ...ROW,
    name: 'persona show',
    summary: 'See one persona: what it is shown and which Plugins its AI actors may use, with every tool that changes something.',
    who: WHO.person,
    args: [FN],
    options: [],
    run(input, env) {
      return env.ask('persona.show', { fn: input.function });
    },
    text: (d) =>
      [
        `The persona "${d.fn}"${d.builtIn ? ' (one of the five the program knows)' : ''}${d.since ? `, set on ${day(d.since)} by ${d.by}` : ', as the program has it (nothing was set)'}:`,
        ...lensLines(d.lens),
        `  Plugins of its AI actors: ${pluginWords(d)}`,
        ...(d.changing.length ? ['  Tools marked "changes":', ...d.changing.map((t) => `    ${t.tool} of the Connector ${t.connector} (Plugin ${t.plugin})${t.code ? ', which reaches the code' : ''}`)] : d.limits ? ['  None of its Plugins holds a tool marked "changes".'] : []),
        `  Writer tools (a tool marked "changes" of a code Connector): ${d.writerTools.length}`,
        `  Builders with this function: ${d.builders}${d.people.length ? ` (${d.people.join(', ')})` : ''}`,
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'persona set',
    summary: 'Set what a function is shown (its lens) and which Plugins of the register belong to it. The AI actors of a builder follow the builder\'s function; a Director can still only narrow. A persona that is shown no code is refused a Plugin with a writer tool.',
    who: WHO.owner,
    args: [FN],
    options: [
      opt('shows', 'list', `a kind of node the function is shown; give it once for each: ${NODE_KINDS.join(', ')}`),
      opt('layer', 'list', `a layer of a project it is shown; give it once for each: ${LENS_LAYERS.join(', ')}`),
      opt('every-layer', 'flag', 'it is shown every layer'),
      opt('holds', 'list', `a kind of store a machine of this function should hold; give it once for each: ${STORE_KINDS.join(', ')}`),
      opt('plugin', 'list', 'a Plugin of the register that belongs to the function, as name@1.0.0; give it once for each. The list is set exactly: what is not named no longer belongs to it'),
      opt('no-plugins', 'flag', 'the function has no Plugins: its AI actors use none'),
      { ...REASON, need: true },
    ],
    run(input, env) {
      if (input['every-layer'] && input.layer) fail('USAGE', 'give --layer or --every-layer, not both');
      if (input['no-plugins'] && input.plugin) fail('USAGE', 'give --plugin or --no-plugins, not both');
      const payload = { fn: input.function };
      if (input.shows) payload.shows = input.shows;
      if (input.layer) payload.layers = input.layer;
      else if (input['every-layer']) payload.layers = [];
      if (input.holds) payload.stores = input.holds;
      if (input.plugin) payload.plugins = pluginIds(env, input.plugin);
      else if (input['no-plugins']) payload.plugins = [];
      payload.why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('persona-set', payload);
    },
    text: (d) =>
      [
        `Set the persona "${d.fn}" (${d.builders} builder${d.builders === 1 ? '' : 's'} with this function).`,
        ...lensLines(d.lens),
        `  Plugins of its AI actors: ${d.limits ? d.plugins.join(', ') || 'none' : 'not set (the pick of the Director alone decides)'}`,
        ...(d.added.length ? [`  Added: ${d.added.join(', ')}. An AI actor uses them from its next call, when its Director picked them.`] : []),
        ...(d.removed.length ? [`  Taken away: ${d.removed.join(', ')}. They stop at the next call.`] : []),
        ...(d.first ? ['  From now on the AI actors of this function use only these Plugins.'] : []),
      ].join('\n'),
  },
];
