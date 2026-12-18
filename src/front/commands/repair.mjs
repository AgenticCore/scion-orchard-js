// The commands of the repair after damage:
//   repair plan   what is damaged, where a proven copy would come from; changes nothing
//   repair        carry out one plan, as one admin (with the plan's id and --yes)
//   repair lost   sign a part with no proven copy as lost (two different admins; with the
//                 owner as the only admin, the owner alone)
// The three open the store themselves ("own"): the plan opens it read-only; the other two
// open it for writing also while a repair holds it read-only (truth/store.mjs, repairing).

import path from 'node:path';
import { fail } from '../../base/errors.mjs';
import { idFromBytes, idToBytes } from '../../base/hash.mjs';
import { stageBytes } from '../../door/intake.mjs';
import { repairLost } from '../../door/repair.mjs';
import { makeRequest } from '../../door/request.mjs';
import { linkOf, refetch, remoteOf } from '../../server/clone.mjs';
import { partOfKey, partToPayload } from '../../truth/repair.mjs';
import { openStore } from '../../truth/store.mjs';
import { repairPlan, runRepair } from '../../upkeep/repair.mjs';
import { ALSO, WHO, YES, arg, needId, opt, table } from './kit.mjs';

const BACKUP = opt('backup', 'list', 'the folder of a backup to take proven copies from (it counts only when it passes "backup check"); give it once for each backup');
const CLONE = opt('clone', 'list', 'the folder of another copy of this store (another machine\'s clone) to take contents from, each checked by its hash; give it once for each');
const FROM_SERVER = opt('from-server', 'flag', 'on a clone: fetch damaged contents again from the server it follows (only asks: nothing is written there)');
const LOGS_COPY = opt('logs-copy', 'path', 'the auditor\'s copy of the anchors outside the store: a records file is put back only when it fits it too');
const WHY = (about) => opt('why', 'text', about);

// The sources the options name (upkeep/repair.mjs).
function sourcesOf(input, env, store) {
  const at = (p) => path.resolve(env.cwd, p);
  const out = { backups: (input.backup || []).map(at), clones: (input.clone || []).map(at), logsCopy: input['logs-copy'] || null, server: null };
  if (input['from-server']) {
    const remote = remoteOf(env.storeDir);
    if (!remote || !store.replica) fail('USAGE', `${env.storeDir} is not a clone: it follows no server. --from-server is for a clone`);
    let link = null;
    const linkNow = () => {
      if (!link) link = linkOf(store.id, remote, env.needSigner(), env.clock);
      return link;
    };
    out.server = {
      // What the server would not hand out again: asked with "objects.may", the judgment of
      // the fetch itself (door/remote.mjs: the server holds it, and this key may read it by
      // its id now). Not with "objects.lack": that is the question of a push ("what must I
      // send"), and it also names contents the server holds but has not looked at since it
      // was started, so a repair took a content the server holds for one it lacks.
      lacks: (ids) => {
        const may = new Set((linkNow().ask('objects.may', { ids: ids.map((id) => idToBytes(id, 'content')) }).may || []).map((raw) => idFromBytes(raw, 'content')));
        return ids.filter((id) => !may.has(id));
      },
      refetch: (s, ids) => refetch(s, linkNow(), ids, env.now),
    };
  }
  return out;
}

// A typed reason, kept as a content of the store (as kit.mjs textId, for a store this row opened).
function reasonId(env, store, text, what) {
  if (typeof text !== 'string' || [...text.trim()].length < 8) fail('NEEDS_REASON', `${what} is needed, in at least 8 characters (--why)`);
  const out = stageBytes(store, Buffer.from(text.trim(), 'utf8'), { path: `(${what})`, now: env.now, who: env.signer.keyId });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : 'SECRET', `${what} was not taken (${out.held}); say it in other words`);
  if (out.masked && out.masked.length) fail('SECRET', `${what} holds a secret-looking value (${out.masked[0].rule}); write it without the secret`);
  store.flush();
  return idToBytes(out.id, 'content');
}

const planView = (p) => ({ id: p.id, store: p.store, at: p.at, ends: p.ends, parts: p.parts, records: p.records, held: p.held, sources: p.sources, leftovers: p.leftovers, notes: p.notes, says: p.says });

const planText = (d) => {
  const lines = [...d.says];
  if (d.parts.length) {
    lines.push('');
    lines.push(...table(['PART', 'FROM', 'WHAT'], d.parts.map((p) => [p.key, p.from === 'backup' || p.from === 'clone' ? `${p.from} ${p.source}` : p.from, p.what])));
  }
  for (const s of d.sources.filter((x) => !x.ok)) lines.push(`  source not used (${s.kind} ${s.where}): ${s.why}`);
  for (const n of d.notes) lines.push(`  note: ${n}`);
  return lines.join('\n');
};

export const ROWS = [
  {
    name: 'repair plan',
    group: 'upkeep',
    summary: 'See what is damaged in a store, where a proven copy would come from, and what would be set aside. It changes nothing.',
    who: WHO.anyone,
    store: 'own',
    key: false,
    args: [],
    options: [BACKUP, CLONE, FROM_SERVER, LOGS_COPY],
    run(input, env) {
      const store = openStore(env.storeDir, { readOnly: true });
      try {
        return planView(repairPlan(store, sourcesOf(input, env, store), env.now));
      } finally {
        store.close();
      }
    },
    exit: (d) => (d.parts.length ? 3 : 0),
    text: planText,
  },
  {
    name: 'repair',
    group: 'upkeep',
    summary: 'Carry out one repair plan, as an admin: only copies proven the same are put back, damaged bytes are set aside, never a record changed. Without --yes it only shows the plan.',
    who: WHO.admin,
    store: 'own',
    key: true,
    args: [arg('plan', 'the id of the plan (r_…), as "orchard repair plan" printed it')],
    options: [BACKUP, CLONE, FROM_SERVER, LOGS_COPY, WHY('why the repair is done (at least 8 characters)'), YES],
    run(input, env) {
      const planId = needId(input.plan, 'record', 'the id of a repair plan');
      if (!input.yes) {
        const store = openStore(env.storeDir, { readOnly: true });
        try {
          const plan = repairPlan(store, sourcesOf(input, env, store), env.now);
          return { done: false, same: plan.id === planId, plan: planView(plan), says: [plan.id === planId ? 'This is what the repair would do. Run the command again with --yes to do it.' : 'The store changed since that plan was made, or the sources are not the same: this is the plan of now. Run it with its own id.', ...plan.says] };
        } finally {
          store.close();
        }
      }
      const store = openStore(env.storeDir, { repairing: true });
      let r = null;
      try {
        r = runRepair(store, planId, sourcesOf(input, env, store), { signer: env.signer, why: input.why || '', now: env.now });
        return { done: true, plan: r.plan, put: r.put, passed: r.passed, held: r.held, aside: r.aside, id: r.id, alerts: r.alerts, says: r.says };
      } finally {
        store.close();
        if (r && r.store && r.store !== store) r.store.close();
      }
    },
    text: (d) => (d.done ? d.says.join('\n') : [d.says[0], '', planText(d.plan)].join('\n')),
  },
  {
    name: 'repair lost',
    group: 'upkeep',
    summary: 'Sign a damaged part with no proven copy as lost, so the store can be written to again; every check keeps reporting the loss. Two different admins (the owner alone when the owner is the only admin).',
    who: WHO.admins,
    store: 'own',
    key: true,
    args: [arg('part', 'the part as "orchard repair plan" names it, such as content:f_… or row:keys:12')],
    options: [WHY('why the part is lost: what was looked for, and where (at least 8 characters)'), ALSO],
    run(input, env) {
      const part = partOfKey(input.part);
      const store = openStore(env.storeDir, { repairing: true });
      try {
        if (store.replica) fail('NOT_ALLOWED', 'a part is signed as lost where the store lies (on the server), never on a clone');
        const why = reasonId(env, store, input.why, 'the reason the part is lost');
        const signers = [env.signer, ...(input.also || []).map((name) => env.signerOf(name))];
        const request = makeRequest(signers, 'repair-lost', store.id, { part: partToPayload(part), why, at: env.now });
        const r = repairLost(store, request, env.now);
        return { id: r.id, part: r.part || input.part, way: r.way || null, repeated: Boolean(r.repeated), alerts: r.alerts || [] };
      } finally {
        store.close();
      }
    },
    text: (d) => (d.repeated ? `The part ${d.part} was signed as lost already (${d.id}).` : `The part ${d.part} is signed as lost (${d.id})${d.way === 'owner-alone' ? ', by the owner alone: the owner is the only admin (one admin: weaker mode)' : d.way === 'owner-and-admin' ? ', by the owner and one admin' : ', by two different admins'}. The owner and the auditor are told. Every verify reports it from now on.`),
  },
];
