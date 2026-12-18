// The model register: which LLMs this store may hand a context to.
// This file reads and judges; the door writes (door/models.mjs).
//
// Orchard holds no model of its own. An LLM is a part that Orchard connects to, and
// the owner names each one: a signed record, the act `model-set` in the log `models` of the
// ledger.
//
//   model-set { name, kind, address, why }
//     name     a short word of the program ("local-llm"); never a person's name
//     kind     'inside'   the company runs the model itself and holds the keys, the network
//                         rules and the logs. It may get what its asker may read.
//              'outside'  a model in another company's cloud: an outside asker. It gets
//                         files of a code store only, through the outbound check.
//              'off'      the model is taken out of the register; nothing is sent to it
//     address  where the model is reached: http:// or https://, a host, a port, a path. No
//              name and password, no "?" part and no "#" part: an address is kept in the
//              clear for ever and holds no key. '' for 'off'.
//     why      the id of the content that holds the typed reason
//
// The newest record about a name is the one in force. Nothing is erased: a model that was
// taken out stays readable in the log.
//
// WITH NO MODEL IN THE REGISTER NOTHING IS SENT: models() is empty, pickModel finds none,
// and the link (server/model-link.mjs) has nothing to call.
//
//   models(store)              -> every model in force, by name (copies)
//   modelOf(store, name)       -> one model, or null
//   pickModel(store, name?)    -> { model, why }: the named one; with no name, the only one
//   addressProblem(text)       -> null, or why the text is not the address of a model
//   isLocalAddress(text)       -> true for a host 127.0.0.1 or localhost
//
// The log `models` must be a log of the ledger (LEDGER_LOGS in truth/ledger.mjs). While
// that line is missing there, the register is empty and no model can be set: so nothing
// is sent.

import { LEDGER_LOGS, isWord, ledgerMemory } from './ledger.mjs';

export const MODEL_SET = 'model-set';
export const MODELS_LOG = 'models';
export const MODEL_KINDS = Object.freeze(['inside', 'outside']);
export const MODEL_OFF = 'off';
export const ADDRESS_MAX = 300;
export const NAME_MAX = 40;

export const hasModelsLog = () => Object.hasOwn(LEDGER_LOGS, MODELS_LOG);
export const isModelName = (text) => isWord(text) && text.length <= NAME_MAX;

function parsed(text) {
  if (typeof text !== 'string' || !text || text.length > ADDRESS_MAX || !text.isWellFormed()) return null;
  if (/[\s\x00-\x1f\x7f]/.test(text)) return null;
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

// null when the text is the address of a model, else what is wrong with it.
export function addressProblem(text) {
  const url = parsed(text);
  if (!url) return `the address of a model is a web address of at most ${ADDRESS_MAX} characters, such as http://127.0.0.1:8080/ask`;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'the address of a model starts with http:// or https://';
  if (!url.hostname) return 'the address of a model names its host';
  if (url.username || url.password) return 'the address of a model holds no name and no password: it is kept in the clear for ever';
  if (url.search || url.hash || text.includes('?') || text.includes('#')) return 'the address of a model has no "?" part and no "#" part: it is kept in the clear for ever and holds no key';
  return null;
}

// The hosts of this machine. (Only these are called in this stage: server/model-link.mjs.)
export function isLocalAddress(text) {
  const url = parsed(text);
  return Boolean(url) && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}

let memory = null;
function stateOf(store) {
  if (!memory) {
    memory = ledgerMemory(
      MODELS_LOG,
      () => ({ models: new Map() }),
      (state, entry) => {
        if (entry.kind !== MODEL_SET) return;
        const p = entry.payload;
        // A record that does not have the shape is not applied. (The door refuses it; this
        // is for a log that was written by another version of the program.)
        if (!isModelName(p.name)) return;
        if (p.kind === MODEL_OFF) {
          state.models.delete(p.name);
          return;
        }
        if (!MODEL_KINDS.includes(p.kind) || addressProblem(p.address)) return;
        state.models.set(p.name, { name: p.name, kind: p.kind, address: p.address, id: entry.id, who: entry.who, at: entry.at });
      },
    );
  }
  return memory(store);
}

// Every model in force, by name.
export function models(store) {
  if (!hasModelsLog() || store.records.head(MODELS_LOG).seq === 0) return [];
  return [...stateOf(store).models.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((m) => ({ ...m }));
}

export function modelOf(store, name) {
  if (!isModelName(name)) return null;
  if (!hasModelsLog() || store.records.head(MODELS_LOG).seq === 0) return null;
  const m = stateOf(store).models.get(name);
  return m ? { ...m } : null;
}

// The model an ask goes to. With a name: that model. With no name: the only model of the
// register; with several, none is picked (the asker names one), so that a context never
// goes to a model the asker did not mean.
//   -> { model: the entry | null, why: null | 'none' | 'unknown' | 'several', names: [..] }
export function pickModel(store, name) {
  const all = models(store);
  const names = all.map((m) => m.name);
  if (!all.length) return { model: null, why: 'none', names };
  if (name !== undefined && name !== null && name !== '') {
    const model = all.find((m) => m.name === name) || null;
    return { model, why: model ? null : 'unknown', names };
  }
  if (all.length > 1) return { model: null, why: 'several', names };
  return { model: all[0], why: null, names };
}
