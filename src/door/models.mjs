// The door of the model register: the one act that names an LLM,
// and the ask that lists the register. truth/models.mjs says what a model is.
//
//   model-set { name, kind, address, why }   THE OWNER names a model as inside or outside,
//                                            with its address, or takes it out (kind 'off').
//                                            It is on the short list of the admin log and
//                                            raises an alert to the owner, the auditor and
//                                            the admins. Never the key of an AI actor or a
//                                            machine, never an admin: where a model runs is
//                                            the owner's decision.
//
//   models.list {}                           the models in force. The register is read as
//                                            the log it is kept in: by the owner, the admins
//                                            and the auditor, and by every registered key
//                                            while no right was ever set in the store.
//
// An outside model can be named only in a store of class `code`: nothing of a notes or
// internal store is ever sent to one, so the register of such a store holds no
// outside model at all.
//
// The log `models` must be a log of the ledger (LEDGER_LOGS). While that line is missing
// in truth/ledger.mjs the act is not defined (the program would not load otherwise) and
// the register stays empty: nothing is sent.

import { fail } from '../base/errors.mjs';
import { MODELS_LOG, MODEL_KINDS, MODEL_OFF, addressProblem, hasModelsLog, isModelName, modelOf, models } from '../truth/models.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { plainWords } from './door.mjs';

const MIN_REASON = 3;
const TOLD = Object.freeze(['owner', 'auditor', 'admins']);

if (hasModelsLog()) {
  defineAct('model-set', {
    log: 'models',
    fields: ['name', 'kind', 'address', 'why'],
    by: 'person',
    admin: 'model-set',
    run(ctx) {
      const p = ctx.payload;
      if (ctx.who.id !== ctx.register.owner) fail('NOT_ALLOWED', 'a model is named, and taken out, by the owner: where an LLM runs is the owner\'s decision');
      if (!isModelName(p.name)) fail('USAGE', 'the name of a model is a short word: small letters, digits, dot, dash or underscore, at most 40 (such as local-llm)');
      const why = ctx.contentId(p.why, 'the reason');
      if ([...(ctx.textOf(why) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `the reason is needed, in at least ${MIN_REASON} characters`);
      const now = modelOf(ctx.store, p.name);
      if (p.kind === MODEL_OFF) {
        if (!now) fail('UNKNOWN', `there is no model "${p.name}" in the register (orchard model list)`);
        if (p.address !== '') fail('USAGE', 'a model that is taken out is named without an address');
        return { result: { name: p.name, kind: MODEL_OFF, was: now.kind }, about: { model: p.name, kind: MODEL_OFF }, alerts: [{ kind: 'model-set', to: [...TOLD] }] };
      }
      if (!MODEL_KINDS.includes(p.kind)) fail('USAGE', 'a model is named as "inside" (the company runs it itself) or "outside" (it runs in another company\'s cloud)');
      const problem = addressProblem(p.address);
      if (problem) fail('USAGE', problem);
      plainWords(p.address, 'the address of the model', ctx.store);
      if (p.kind === 'outside' && ctx.store.genesis.cls !== 'code') fail('STAYS_INSIDE', `this is a store of class "${ctx.store.genesis.cls}"; an outside model is named only in a code store, because nothing of a notes or internal store is ever sent to one`);
      if (now && now.kind === p.kind && now.address === p.address) fail('EXISTS', `the model "${p.name}" is in the register already, as ${p.kind}, at this address`);
      return { result: { name: p.name, kind: p.kind, address: p.address, was: now ? now.kind : null }, about: { model: p.name, kind: p.kind }, alerts: [{ kind: 'model-set', to: [...TOLD] }] };
    },
  });
}

defineAsk('models.list', {
  run(ctx) {
    ctx.read({ kind: 'log', id: MODELS_LOG });
    return { rows: models(ctx.store).map((m) => ({ name: m.name, kind: m.kind, address: m.address, person: ctx.register.personOf(m.who), at: m.at, id: m.id })) };
  },
});
