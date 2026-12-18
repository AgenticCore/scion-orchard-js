// The commands of the model register and of the link to the LLM:
//   model add NAME      the owner names an LLM as inside or outside, with its address
//   model list          the registered models and where each runs
//   model remove NAME   the owner takes a model out; nothing is sent to it any more
//   ask WORDS…          ask a question in plain words: Orchard builds the allowed context,
//                       hands it to a registered model, and brings the answer back with
//                       its sources. Orchard holds no model of its own.
//                       With --dry-run it does everything up to the sending
//                       and sends nothing: it says what would be sent, and why not more.
//
// With no model in the register, `ask` sends nothing and says so.
//
// How `ask` runs (server/model-link.mjs says it in full): the server builds the context
// behind the one read check (the ask `model.context`); this command makes the one call to
// the model; the answer comes back through the read check (the ask `model.answer`): it is
// shown only when every source it was made from is still readable to the asker.

import { fail } from '../../base/errors.mjs';
import { makeRequest } from '../../door/request.mjs';
import '../../door/models.mjs';
import { TOKEN_BYTES } from '../../graph/context.mjs';
import { MODEL_DOOR, callModel, wireBody } from '../../server/model-link.mjs';
import { askBrain } from './brain.mjs';
import { LINE, REASON, WHO, arg, day, opt, table, textId } from './kit.mjs';

export const GROUP = { name: 'models', title: 'Models and the link to the LLM' };

const MODEL = opt('model', 'text', 'the name of the model in the register (needed when more than one is registered)');
const line = (input) => input.line || 'main';

const nothingSent = (d) => {
  if (d.why === 'none') return 'No model is registered in this store, so nothing was sent. Orchard holds no model of its own; the owner names one: orchard model add NAME --inside --address URL --reason WHY';
  if (d.why === 'several') return `${d.names.length} models are registered (${d.names.join(', ')}); name one with --model. Nothing was sent.`;
  if (d.why === 'unknown') return `There is no such model in the register (it holds: ${d.names.join(', ')}). Nothing was sent.`;
  if (d.why === 'empty') return d.outside ? `No file that you may read was named for the outside model "${d.model}" (name files or folders of the code store with --source), so nothing was sent.` : 'Nothing that you may read matches the question, so nothing was sent. Name a piece with --piece (its id, its place PATH::NAME, or its name).';
  if (d.why === 'model') return 'The model was taken out of the register while it answered; its answer is not shown.';
  return 'The answer was made from material that you may not read any more; it is not shown.';
};

function askText(d) {
  if (!d.answered) return nothingSent(d);
  const lines = [d.answer.endsWith('\n') ? d.answer.slice(0, -1) : d.answer, '', `Sources (${d.sources.length}):`];
  for (const s of d.sources) lines.push(s.id ? `  ${s.place}  (${s.id})` : `  ${s.path}`);
  lines.push(`(model "${d.model}", ${d.kind}; the context held ${d.context.bytes} bytes, ${d.context.tokens} of ${d.context.budget} tokens)`);
  return lines.join('\n');
}

// ── ask --dry-run ──────────────────────────────────────────────
//
// Everything `ask` does up to the sending, and then nothing is sent: the same asks of the
// server, with dry: true, so the server hands out no bytes of the context, only what would
// be sent and its sizes (server/model-link.mjs, THE DRY RUN). callModel is never reached
// from here, and no answer is asked back or stored. The answer:
//   { dryRun: true, sent: false, wouldSend, model: { name, kind, address } | null,
//     why: null | 'none' | 'several' | 'unknown' | 'empty', names, line, outside,
//     pieces: [{ id, place, rank, body, bodyBytes, store? }], files: [{ path, bytes }],
//     notes: [{ store, id, place }], stores: [{ store, storeKind, pieces, notes, bytes }],
//     context: { bytes, tokens, budget, files, rawBytes, leftOut } | null,
//     wire: { bytes, tokens } | null,
//     heldBack: null | { count, refusesAll, items: [{ what, path, guard, code, why }],
//                        refused: null | { guard, code, says, next } } }
function dryRun(env, args) {
  const nothing = (d, why) => ({ dryRun: true, sent: false, wouldSend: false, model: d.model || null, why, names: d.names || [], outside: Boolean(d.outside), heldBack: null });
  const done = (d) => ({ stores: [], ...d, why: null, names: [], wouldSend: !(d.heldBack && d.heldBack.refusesAll) });
  // Several stores are open (--with): the context of an inside model comes from the brain,
  // as for `ask`. For an outside model it builds nothing, and the dry run
  // goes on with the one store, through the outbound check.
  if (env.with.length) {
    const b = env.ask('brain.context', { question: args.question, line: args.line, pieces: args.pieces, forModel: true, ...(args.model ? { model: args.model } : {}), ...(args.budget ? { budget: args.budget } : {}) });
    if (!b.model) return nothing(b, b.why);
    if (!b.outside) {
      if (b.empty) return nothing(b, 'empty');
      const body = wireBody(b.model.name, b.text, args.question);
      return done({
        dryRun: true,
        sent: false,
        model: b.model,
        line: b.line,
        outside: false,
        empty: false,
        pieces: b.pieces.map((p) => ({ store: p.store, id: p.id, place: p.place, rank: p.rank, body: p.body, bodyBytes: null })),
        files: [],
        notes: b.notes.map((n) => ({ store: n.store, id: n.id, place: n.place })),
        stores: b.stores.map((s) => ({ store: s.store, storeKind: s.storeKind, pieces: s.pieces, notes: s.notes, bytes: s.bytes })),
        context: { bytes: b.bytes, tokens: b.tokens, budget: b.budget, files: b.files, rawBytes: b.rawBytes, leftOut: b.leftOut },
        wire: { bytes: body.length, tokens: Math.ceil(body.length / TOKEN_BYTES) },
        heldBack: null,
      });
    }
  }
  const dry = { ...args, dry: true };
  let d = env.ask('model.context', dry);
  if (d.model && d.needsSend) {
    // The outbound check judges a request to send that this key signs, as for `ask`; the
    // session it opens for a dry run sends nothing and writes no row of the outbound log.
    const send = makeRequest(env.needSigner(), 'send', env.store.id, { door: MODEL_DOOR, at: env.now });
    d = env.ask('model.context', { ...dry, send: { body: send.body, sigs: send.sigs } });
  }
  if (!d.model) return nothing(d, d.why);
  if (d.empty) return nothing(d, 'empty');
  if (d.dryRun !== true) fail('FAULT', 'the server did not answer the dry run as a dry run (it may run an older Orchard); nothing was sent to any model from here. Bring the server up to date, then try again');
  return done(d);
}

const pieceLine = (p) => `  ${p.store ? `${p.store}: ` : ''}${p.place}  ${p.body ? `[its line and its body${Number.isSafeInteger(p.bodyBytes) ? `, ${p.bodyBytes} bytes of body` : ''}]` : '[its line only]'}`;

function leftOutWords(d) {
  const l = (d.context && d.context.leftOut) || {};
  const n = (k) => (Number.isSafeInteger(l[k]) ? l[k] : 0);
  if (d.outside) return `Left out: ${n('files')} files for the budget, ${n('notText')} files that are not text${n('unreached') ? `, ${n('unreached')} files whose change lies too far back` : ''}.`;
  return `Left out for the budget: ${n('signatures')} pieces, ${n('bodies')} bodies${n('notes') ? `, ${n('notes')} notes` : ''}; ${n('unranked')} more pieces around them were not ranked.`;
}

function dryText(d) {
  const head = 'Dry run: nothing was sent to any model, and no answer was asked for.';
  if (d.why) return `${head}\n${nothingSent({ ...d, model: d.model ? d.model.name : undefined }).replace('was sent', 'would be sent')}`;
  const m = d.model;
  const lines = [head, m.kind === 'outside' ? `It would go to the model "${m.name}", OUTSIDE the company (${m.address}), through the outbound check (the outside door "${MODEL_DOOR}").` : `It would go to the model "${m.name}", inside the company (${m.address}). An inside model gets what you may read; no outbound check stands between.`];
  const held = d.heldBack;
  if (held && held.refused) {
    lines.push(`The outbound check would refuse the whole send (the guard "${held.refused.guard}"): ${held.refused.says}`, `Nothing would be sent. ${held.refused.next}`);
    return lines.join('\n');
  }
  if (d.pieces.length) lines.push(`Pieces (${d.pieces.length}):`, ...d.pieces.map(pieceLine));
  if (d.files.length) lines.push(d.outside ? `Files that would be sent (${d.files.length}):` : `Files the pieces stand in (${d.files.length}; parts of them are sent, not the whole files):`, ...d.files.map((f) => `  ${f.path}  ${f.bytes} bytes`));
  if (d.notes.length) lines.push(`Notes (${d.notes.length}):`, ...d.notes.map((x) => `  ${x.store ? `${x.store}: ` : ''}${x.place}`));
  if (d.stores.length) lines.push(`Stores (${d.stores.length}):`, ...d.stores.map((s) => `  ${s.store} (${s.storeKind}): ${s.pieces} pieces, ${s.notes} notes, ${s.bytes} bytes`));
  const c = d.context;
  lines.push(`The context: ${c.bytes} bytes, ${c.tokens} of ${c.budget} tokens; the call would be ${d.wire.bytes} bytes (about ${d.wire.tokens} tokens) with the question.`, leftOutWords(d));
  if (held) {
    if (!held.count) lines.push('The outbound check would hold nothing back.');
    else {
      lines.push(`The outbound check would hold back ${held.count} ${held.count === 1 ? 'thing' : 'things'}:`, ...held.items.map((x) => `  ${x.path || x.what}: ${x.why}`));
      if (held.refusesAll) lines.push('With these, the outbound check would refuse the whole send: nothing would be sent. Leave those files out of --source, or take the secret or the hidden text out of the file or the question, and try again.');
    }
  }
  return lines.join('\n');
}

export const ROWS = [
  {
    name: 'model add',
    group: 'models',
    summary: 'Name an LLM in the model register as inside or outside the company, with its address. Context is handed out only as this register allows.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('name', 'a short word for the model, such as local-llm')],
    options: [
      opt('inside', 'flag', 'the company runs this model itself and holds the keys, the network rules and the logs; it may get what its asker may read'),
      opt('outside', 'flag', 'the model runs in another company\'s cloud; it gets files of a code store only, through the outbound check'),
      opt('address', 'text', 'where the model is reached, such as http://127.0.0.1:8080/ask (no password and no key in it)'),
      REASON,
    ],
    run(input, env) {
      const kind = input.inside && !input.outside ? 'inside' : input.outside && !input.inside ? 'outside' : '';
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('model-set', { name: input.name, kind, address: input.address || '', why });
    },
    text: (d) => `The model "${d.name}" is in the register as ${d.kind}, at ${d.address} (${d.id}).${d.was ? ` It was ${d.was} before.` : ''}`,
  },
  {
    name: 'model list',
    group: 'models',
    summary: 'See the registered models and where each runs. With no model registered, nothing is sent.',
    who: WHO.key,
    store: 'write',
    key: true,
    run: (input, env) => env.ask('models.list', {}),
    text: (d) => (d.rows.length ? table(['model', 'runs', 'address', 'named by', 'on'], d.rows.map((m) => [m.name, m.kind, m.address, m.person || '-', day(m.at)])).join('\n') : 'No model is registered: nothing is sent to any model.'),
  },
  {
    name: 'model remove',
    group: 'models',
    summary: 'Take a model out of the register, so nothing is sent to it any more.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('name', 'the name of the model in the register')],
    options: [REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('model-set', { name: input.name, kind: 'off', address: '', why });
    },
    text: (d) => `The model "${d.name}" is out of the register (${d.id}). Nothing is sent to it any more.`,
  },
  {
    name: 'ask',
    group: 'models',
    summary: 'Ask a question in plain words. Orchard builds the allowed context, hands it to a registered model (the LLM, the brain), and brings the answer back with its sources. Orchard holds no model of its own.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [arg('question', 'the question, in plain words', { many: true })],
    options: [
      LINE,
      MODEL,
      opt('piece', 'list', 'a piece to build the context around: its id (n_…), its place (PATH::NAME) or its name; give it once for each, up to eight (without it, the names in the question are looked up)'),
      opt('source', 'list', 'for an outside model: a file or a folder of the code store to send, by its path; give it once for each (an outside model gets no graph data)'),
      opt('budget', 'number', 'the budget in tokens; a token is counted as 4 bytes (default 2000)'),
      opt('dry-run', 'flag', 'do everything up to the sending, then send nothing: say which model it would go to, what would be sent with its sizes, what was left out for the budget, and what the outbound check would hold back. No model is called'),
    ],
    run(input, env) {
      const args = { question: input.question.join(' '), line: line(input), pieces: input.piece || [], files: input.source || [] };
      if (input.model) args.model = input.model;
      if (input.budget) args.budget = input.budget;
      if (input['dry-run']) return dryRun(env, args);
      // Several stores are open (--with): the context comes from the brain, the main
      // knowledge base over the stores. For an outside model it builds
      // nothing and this command goes on with the one store, through the outbound check.
      if (env.with.length) {
        const over = askBrain(env, args);
        if (over) return over;
      }
      let d = env.ask('model.context', args);
      if (d.model && d.needsSend) {
        // An outside model is an outside asker: the context leaves through the outbound
        // check, for a request to send that this key signs.
        const send = makeRequest(env.needSigner(), 'send', env.store.id, { door: MODEL_DOOR, at: env.now });
        d = env.ask('model.context', { ...args, send: { body: send.body, sigs: send.sigs } });
      }
      if (!d.model) return { answered: false, sent: false, why: d.why, names: d.names };
      if (d.empty) return { answered: false, sent: false, why: 'empty', model: d.model.name, outside: d.outside };
      const answer = callModel(d.model, d.body);
      // The answer returns through the access rules: its sources are read again.
      const back = env.ask('model.answer', { line: d.line, model: d.model.name, nodes: d.sources.filter((s) => s.id).map((s) => s.id), paths: d.sources.filter((s) => s.path).map((s) => s.path) });
      if (!back.ok) return { answered: false, sent: true, why: back.why, model: d.model.name };
      return { answered: true, sent: true, model: d.model.name, kind: d.model.kind, answer, sources: back.sources, context: d.context };
    },
    exit: (d) => (d.answered || (d.dryRun && d.wouldSend) ? 0 : 2),
    text: (d) => (d.dryRun ? dryText(d) : askText(d)),
  },
];
