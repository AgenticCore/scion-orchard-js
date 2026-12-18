// Verify and replay: is the truth of a store whole, and does it still say the same thing
// when it is worked out again from the first record?
//
//   verifyStore(store)                 the records: chains, ids, parents, refs against their moves,
//                                      the key register, the rule book, the signed votes
//   verifyStore(store, { deep: true }) and every stored content is read and checked, and every
//                                      folder listing is worked out again from the change records
//                                      alone and compared with what the derived store holds
//   replay(store)                      the files of every line, worked out from the change
//                                      records alone (the derived store is not used)
//
// The records are read in one snapshot, so a writer that lands changes meanwhile cannot make
// a healthy store look damaged. A problem is reported, never repaired here.

import { decode } from '../base/enc.mjs';
import { idFromBytes, idOf, idToBytes } from '../base/hash.mjs';
import { openRecords } from '../storage/open.mjs';
import { contentsOf, decodeChange } from './change.mjs';
import { verifySignature } from './keys.mjs';
import { ADMIN_LOG, decodeAdmin, encodeAdmin } from './admin-rows.mjs';
import { checkAnchors } from './anchors.mjs';
import { RELEASE_LOG, isTighter, readLabel } from './labels.mjs';
import { GUARDS, OUTBOUND_LOG, decodeOutbound } from './outbound-rows.mjs';
import { decodeEvent } from './proposals.mjs';
import { PUBLISH_LOG } from './publish.mjs';
import { MOVE_KINDS, decodeMove, decodeRef } from './refs.mjs';
import { checkedRegister, decodeKeyEvent } from './registry.mjs';
import { REVIEW_KINDS } from './reviews.mjs';
import { checkedRules } from './rulebook.mjs';
import { decodeGenesis } from './store.mjs';
import { readRoot, Trees } from './tree.mjs';

const PAGE = 500;
// The log of the clean-up (door/cleanup.mjs writes it under the same name; the truth layer
// cannot import the door, so the name is said here too, and a test holds the two together).
const CLEANUP_LOG = 'cleanup';

function* rowsOf(records, log) {
  let after = 0;
  for (;;) {
    const rows = records.range(log, after, PAGE);
    if (!rows.length) return;
    yield* rows;
    after = rows[rows.length - 1].seq;
  }
}

// What is wrong with what a move says, or null. A move must be of a known kind, and the two
// changes it names must stand in the relation its kind promises. from: where the line was.
function moveProblem(m, from, parentOf, seen) {
  if (!MOVE_KINDS.includes(m.kind)) return `is of the unknown kind "${m.kind}"`;
  const landing = m.kind === 'land' || m.kind === 'import';
  if (landing ? m.who !== null || m.time !== null : m.who === null || !Number.isSafeInteger(m.time) || m.time < 0) return landing ? 'is a landing that names its own who or when' : 'has no who, or a time that is not a whole number of milliseconds';
  const onLine = (start, ancestor) => {
    for (let cur = start; cur; cur = parentOf.get(cur)) if (cur === ancestor) return true;
    return false;
  };
  if (m.to !== null && !seen.has(m.to)) return null; // reported elsewhere
  if (landing) {
    if (!m.to) return 'is a landing that points nowhere';
    if (from && parentOf.get(m.to) !== from) return `is a landing of ${m.to}, which is not built on the old head ${from}`;
  } else if (m.kind === 'create') {
    if (from !== null || m.to === null) return 'is a "create" that does not start a line';
  } else if (m.kind === 'drop') {
    if (from === null || m.to !== null) return 'is a "drop" that does not end a line';
  } else if (m.kind === 'forward' || m.kind === 'redo') {
    if (!from || !m.to || from === m.to || !onLine(m.to, from)) return `moves forward to ${m.to}, which is not built on the old head`;
  } else if (m.kind === 'undo') {
    if (!from || !m.to || from === m.to || !onLine(from, m.to)) return `is an undo to ${m.to}, which is not in the history of the old head`;
  }
  return null;
}

// mayBeGone(contentId): true for a content whose bytes are rightly not there (hidden or purged
// content, known to the hidden list). Without it, every named content must be present.
export function verifyStore(store, { deep = false, mayBeGone = () => false, anchors = [] } = {}) {
  const problems = [];
  const say = (text) => {
    if (problems.length < 200) problems.push(text);
  };
  const records = store.records;
  const counts = { changes: 0, moves: 0, refs: 0, contents: 0 };
  const seen = new Set();
  const parentOf = new Map(); // change id -> its first parent
  const authorOf = new Map(); // change id -> the key that made it
  const glass = new Set(); // the changes that say they landed by break-glass
  const labelled = []; // the changes that carry a label
  const gone = new Set(); // hidden and purged contents: their bytes are rightly not in the file store
  const contents = new Set();
  const refs = new Map();

  records.snapshot(() => {
    // 1. The first record.
    const first = records.at('genesis', 1);
    if (!first || records.head('genesis').seq !== 1) say('the store must have exactly one first record');
    else {
      if (first.key !== store.id || idOf('record', first.body) !== store.id) say('the first record does not hash to the id of the store');
      try {
        decodeGenesis(first.body);
      } catch (err) {
        say(`the first record is not readable: ${err.message}`);
      }
    }

    // 2. Every log's hash chain.
    for (const log of records.logs()) {
      const v = records.verifyLog(log);
      if (!v.ok) say(`the log "${log}" is broken at row ${v.badSeq}`);
    }

    // 3. Every change record: its id, its form, its parents (which must have landed before it).
    for (const row of rowsOf(records, 'changes')) {
      counts.changes += 1;
      let c;
      try {
        c = decodeChange(row.body);
      } catch (err) {
        say(`change row ${row.seq} is not readable: ${err.message}`);
        continue;
      }
      if (c.id !== row.key) say(`change row ${row.seq} does not hash to its id`);
      if (seen.has(c.id)) say(`change ${c.id} is stored twice`);
      for (const parent of c.parents) if (!seen.has(parent)) say(`change ${c.id} is built on ${parent}, which is not stored before it`);
      seen.add(c.id);
      parentOf.set(c.id, c.parents[0] || null);
      authorOf.set(c.id, c.author);
      if (c.extra.k === 'break-glass') glass.add(c.id);
      if (c.extra.c !== undefined) labelled.push(c);
      for (const id of contentsOf(c)) contents.add(id);
    }

    // 4. The moves, replayed, must give exactly the refs.
    const replayed = new Map();
    for (const row of rowsOf(records, 'moves')) {
      counts.moves += 1;
      let m;
      try {
        m = decodeMove(row.body);
      } catch (err) {
        say(`move row ${row.seq} is not readable: ${err.message}`);
        continue;
      }
      if (m.ref !== row.key) say(`move row ${row.seq} is filed under another line`);
      const state = replayed.get(m.ref) || { target: null, moves: 0 };
      if (m.to && !seen.has(m.to)) say(`move row ${row.seq} of "${m.ref}" points to ${m.to}, which is not stored`);
      const why = moveProblem(m, state.target, parentOf, seen);
      if (why) say(`move row ${row.seq} of "${m.ref}" ${why}`);
      replayed.set(m.ref, { target: m.to, moves: state.moves + 1 });
    }
    for (const row of records.keys('refs')) {
      counts.refs += 1;
      try {
        refs.set(row.key, decodeRef(row.value));
      } catch (err) {
        say(`the ref "${row.key}" is not readable: ${err.message}`);
      }
    }
    for (const [name, ref] of refs) {
      const want = replayed.get(name);
      if (!want) say(`the ref "${name}" has no move in the log`);
      else if (want.target !== ref.target || want.moves !== ref.moves) say(`the ref "${name}" points to ${ref.target} after ${ref.moves} moves, but its log says ${want.target} after ${want.moves}`);
    }
    for (const name of replayed.keys()) if (!refs.has(name)) say(`the log moves the line "${name}", but there is no such ref`);

    // 5. Proposals that landed must name changes that are stored.
    for (const row of records.keys('landed')) {
      let id = null;
      try {
        id = idFromBytes(row.value, 'change');
      } catch {
        // reported below
      }
      if (!id || !seen.has(id)) say(`the landed proposal ${row.key} names a change that is not stored`);
    }

    // 6. The key register and the rule book: every row is checked again, with its signatures.
    let register = null;
    try {
      register = checkedRegister(store);
    } catch (err) {
      say(`the key register does not check: ${err.message}`);
    }
    // 6b. The state the register ends in: nobody is admin and auditor, whatever way a
    // key came to its roles. (A give-back could make one key both, with every row checked
    // and verify passing.)
    if (register) {
      const live = register.list().filter((k) => !k.revoked && k.kind === 'person');
      for (const k of live) if (k.roles.includes('admin') && k.roles.includes('auditor')) say(`the key ${k.id} holds the admin role and the auditor role; one key is never both`);
      const auditors = new Set(live.filter((k) => k.roles.includes('auditor')).map((k) => k.person));
      for (const person of new Set(live.filter((k) => k.roles.includes('admin') && !k.roles.includes('auditor')).map((k) => k.person))) {
        if (auditors.has(person)) say(`the person "${person}" holds an admin key and is the auditor; one person is never both`);
      }
    }
    try {
      checkedRules(store);
    } catch (err) {
      say(`the rule book does not check: ${err.message}`);
    }

    // 7. Every stored vote carries the voter's signed request; it must verify.
    if (register) {
      for (const row of rowsOf(records, 'proposals')) {
        let ev;
        try {
          ev = decodeEvent(row.body);
        } catch (err) {
          say(`proposal row ${row.seq} is not readable: ${err.message}`);
          continue;
        }
        if (ev.kind !== 'vote') continue;
        const key = ev.who ? register.get(ev.who) : null;
        if (!key || !(ev.data.request instanceof Uint8Array) || !verifySignature(key.publicKey, ev.data.request, ev.data.sig)) say(`the vote in proposal row ${row.seq} is not signed by its voter`);
      }
    }

    // 7b. The review list: every row names a stored change; every review carries the
    //     reviewer's signed request; the small map of owed reviews says what the rows say.
    const owed = new Map(); // change id -> true while its review is owed
    for (const row of rowsOf(records, 'reviews')) {
      let ev;
      try {
        ev = decodeEvent(row.body);
      } catch (err) {
        say(`review row ${row.seq} is not readable: ${err.message}`);
        continue;
      }
      if (!seen.has(row.key)) say(`review row ${row.seq} names the change ${row.key}, which is not stored`);
      if (ev.kind === 'need') {
        if (owed.has(row.key)) say(`review row ${row.seq} puts the change ${row.key} on the review list a second time`);
        else if (!REVIEW_KINDS.includes(ev.data.why) || !Number.isSafeInteger(ev.data.due)) say(`review row ${row.seq} is not in its form`);
        if (ev.who !== authorOf.get(row.key) && seen.has(row.key)) say(`review row ${row.seq} is not under the key that landed the change ${row.key}`);
        if ((ev.data.why === 'break-glass') !== glass.has(row.key) && seen.has(row.key)) say(`review row ${row.seq} and the change ${row.key} do not agree on whether it was a break-glass landing`);
        owed.set(row.key, true);
        glass.delete(row.key);
      } else if (ev.kind === 'done') {
        if (!owed.has(row.key)) say(`review row ${row.seq} reviews the change ${row.key}, which is not on the review list`);
        const key = ev.who && register ? register.get(ev.who) : null;
        if (register && (!key || !(ev.data.request instanceof Uint8Array) || !verifySignature(key.publicKey, ev.data.request, ev.data.sig))) say(`the review in row ${row.seq} is not signed by its reviewer`);
        else if (register) {
          // The signed request must be a review of this very change with this very verdict,
          // by a person who is not the one who landed it.
          let asked = null;
          try {
            asked = decode(ev.data.request);
          } catch {
            // said below
          }
          const p = Array.isArray(asked) && asked[1] === 'review' ? asked[3] : null;
          if (!p || !(p.change instanceof Uint8Array) || !Buffer.from(p.change).equals(idToBytes(row.key, 'change')) || p.verdict !== ev.data.verdict) say(`the signed request of the review in row ${row.seq} is for another change or another verdict`);
          const author = authorOf.get(row.key);
          if (author && register.personOf(author) === key.person) say(`the review in row ${row.seq} was given by the person who landed the change`);
          if (key.kind !== 'person') say(`the review in row ${row.seq} was not given by a person's own key`);
        }
        if (ev.data.verdict === 'ok') owed.set(row.key, false);
        else if (ev.data.verdict !== 'not-ok') say(`review row ${row.seq} is not in its form`);
      } else say(`review row ${row.seq} is of the unknown kind "${ev.kind}"`);
    }
    for (const change of glass) say(`the change ${change} says it landed by break-glass and is not on the review list`);

    // 7c. The gray log: a hide is signed by its admin; an ask and a purge follow a hide; the
    //     purge is agreed by another person than the one who asked. And the plain bytes of
    //     hidden and purged content are not in the file store.
    const grayState = new Map(); // content id -> { state, asked: person | null, askSeq }
    // What the signed request of a gray row asks for. A good signature under a request for
    // something else proves nothing. (The signed hide
    // of one content must not be accepted under another content.)
    const askedFor = (ev, row, kinds) => {
      let r;
      try {
        r = decode(ev.data.request);
      } catch {
        return 'its signed request is not readable';
      }
      if (!Array.isArray(r) || r.length !== 4 || !kinds.includes(r[1])) return `its signed request is not a request to ${kinds.join(' or ')}`;
      if (!(r[2] instanceof Uint8Array) || idFromBytes(r[2], 'record') !== store.id) return 'its signed request was made for another store';
      const p = r[3] || {};
      if (r[1] === 'secret-drop') return `secret-${p.seq}` === row.key ? null : 'its signed request is for another secret';
      if (r[1] === 'sweep') return null; // a sweep names a line; the files it hid are the door's finding
      if (!(p.content instanceof Uint8Array) || idFromBytes(p.content, 'content') !== row.key) return 'its signed request is for another content';
      if (r[1] === 'purge' && p.ask !== ev.data.ask) return 'its signed request agrees to another ask than the row says';
      return null;
    };
    // Was this key an admin at that time? (The register as it stood after every key event
    // up to then. A row signed by a key that was no admin must not be accepted, and its
    // content taken out at the next open.)
    const keyTimes = [];
    for (const row of rowsOf(records, 'keys')) {
      try {
        keyTimes.push(decodeKeyEvent(row.body).time);
      } catch {
        keyTimes.push(0); // reported by step 6
      }
    }
    const registers = new Map();
    const adminThen = (keyId, time) => {
      let upTo = 0;
      while (upTo < keyTimes.length && keyTimes[upTo] <= time) upTo += 1;
      if (!registers.has(upTo)) {
        try {
          registers.set(upTo, checkedRegister(store, upTo));
        } catch {
          registers.set(upTo, null);
        }
      }
      const then = registers.get(upTo);
      if (!then) return true; // the register itself does not check: said by step 6
      const k = then.get(keyId);
      return Boolean(k && !k.revoked && k.kind === 'person' && k.roles.includes('admin'));
    };
    for (const row of rowsOf(records, 'gray')) {
      let ev;
      try {
        ev = decodeEvent(row.body);
      } catch (err) {
        say(`gray row ${row.seq} is not readable: ${err.message}`);
        continue;
      }
      const key = ev.who && register ? register.get(ev.who) : null;
      if (ev.kind === 'drop') {
        const sigs = Array.isArray(ev.data.sigs) ? ev.data.sigs : [];
        const persons = new Set();
        for (const [id, sig] of sigs) {
          const k = register ? register.get(id) : null;
          if (k && ev.data.request instanceof Uint8Array && verifySignature(k.publicKey, ev.data.request, sig)) persons.add(k.person);
        }
        if (register && persons.size < 2) say(`gray row ${row.seq} drops a sealed secret without the signatures of two different admins`);
        if (register && sigs.some(([id]) => !adminThen(id, ev.time))) say(`gray row ${row.seq} is signed by a key that was no admin then`);
        const wrong = askedFor(ev, row, ['secret-drop']);
        if (wrong) say(`gray row ${row.seq}: ${wrong}`);
        continue;
      }
      if (register && (!key || !(ev.data.request instanceof Uint8Array) || !verifySignature(key.publicKey, ev.data.request, ev.data.sig))) say(`gray row ${row.seq} is not signed by the admin it names`);
      else if (register && !adminThen(ev.who, ev.time)) say(`gray row ${row.seq} is signed by a key that was no admin then`);
      const kinds = { hide: ['hide', 'sweep'], ask: ['purge-ask'], purge: ['purge'] }[ev.kind];
      const wrong = kinds ? askedFor(ev, row, kinds) : null;
      if (wrong) say(`gray row ${row.seq}: ${wrong}`);
      const g = grayState.get(row.key);
      if (ev.kind === 'hide') {
        if (g) say(`gray row ${row.seq} hides the content ${row.key} a second time`);
        else grayState.set(row.key, { state: 'hidden', asked: null, askSeq: null });
      } else if (ev.kind === 'ask') {
        if (!g || g.state !== 'hidden') say(`gray row ${row.seq} asks for the purge of ${row.key}, which is not hidden`);
        else Object.assign(g, { asked: key ? key.person : null, askSeq: row.seq });
      } else if (ev.kind === 'purge') {
        if (!g || g.state !== 'hidden' || !g.asked) say(`gray row ${row.seq} purges ${row.key}, which nobody asked to purge`);
        else if (key && key.person === g.asked) say(`gray row ${row.seq}: the purge of ${row.key} was asked for and agreed by the same person`);
        else if (ev.data.ask !== g.askSeq) say(`gray row ${row.seq}: the purge of ${row.key} agrees to another ask than the one that stood`);
        if (g) g.state = 'purged';
      } else say(`gray row ${row.seq} is of the unknown kind "${ev.kind}"`);
    }
    for (const [id, g] of grayState) {
      gone.add(id);
      if (store.content.state(id) === 'present') say(`the content ${id} is ${g.state}, and its plain bytes are in the file store`);
    }

    // 7e. Labels and releases: every release carries the signed request of the
    //     person it names, for exactly the change it stands under; and every change that
    //     was made from tighter material than this store holds has its release.
    const released = new Set();
    for (const row of rowsOf(records, RELEASE_LOG)) {
      try {
        const ev = decodeEvent(row.body);
        const key = ev.who && register ? register.get(ev.who) : null;
        if (register && (!key || !(ev.data.request instanceof Uint8Array) || !verifySignature(key.publicKey, ev.data.request, ev.data.sig))) say(`release row ${row.seq} is not signed by the person it names`);
        const r = decode(ev.data.request);
        const packet = Array.isArray(r) && r.length === 4 && r[1] === 'release' && r[3] && r[3].packet instanceof Uint8Array ? r[3].packet : null;
        if (!packet || idOf('proposal', packet) !== row.key || idFromBytes(r[2], 'record') !== store.id) say(`release row ${row.seq}: its signed request is not a release of the change it stands under`);
        else released.add(row.key);
      } catch (err) {
        say(`release row ${row.seq} is not readable: ${err.message}`);
      }
    }
    const mine = decodeGenesis(records.at('genesis', 1).body).cls;
    for (const c of labelled) {
      try {
        const label = readLabel(c.extra.c);
        if (isTighter(label.cls, mine) && !(c.extra.p && released.has(c.extra.p))) say(`the change ${c.id} was made from ${label.cls} material and is in this ${mine} store without a release`);
      } catch (err) {
        say(`the label of the change ${c.id} is not in its form: ${err.message}`);
      }
    }

    // 7g. The public release path: every step carries the signed request of the
    //     person it names, for the release it stands under; a release stands under the
    //     hash of its own request; and no person did two steps of one release.
    const stepsOf = new Map(); // release id -> the persons who took part
    for (const row of rowsOf(records, PUBLISH_LOG)) {
      try {
        const ev = decodeEvent(row.body);
        const key = ev.who && register ? register.get(ev.who) : null;
        if (register && (!key || !(ev.data.request instanceof Uint8Array) || !verifySignature(key.publicKey, ev.data.request, ev.data.sig))) say(`publish row ${row.seq} is not signed by the person it names`);
        const r = decode(ev.data.request);
        const want = { release: 'publish-release', approve: 'publish-approve', third: 'publish-approve', withdraw: 'publish-withdraw' }[ev.kind];
        if (!want || !Array.isArray(r) || r[1] !== want || idFromBytes(r[2], 'record') !== store.id) say(`publish row ${row.seq}: its signed request is not a request for this step`);
        else if (ev.kind === 'release' ? idOf('record', ev.data.request) !== row.key : ev.kind === 'withdraw' ? idFromBytes(r[3].release, 'record') !== row.key : !r[3].releases.some((b) => idFromBytes(b, 'record') === row.key)) say(`publish row ${row.seq}: its signed request is for another release`);
        if (ev.kind !== 'release' && !stepsOf.has(row.key)) say(`publish row ${row.seq} is a step of a release that was never made`);
        const persons = stepsOf.get(row.key) || [];
        if (ev.kind !== 'withdraw' && key) {
          if (persons.includes(key.person)) say(`publish row ${row.seq}: one person did two steps of the release ${row.key}`);
          persons.push(key.person);
        }
        if (ev.kind === 'release') stepsOf.set(row.key, persons);
      } catch (err) {
        say(`publish row ${row.seq} is not readable: ${err.message}`);
      }
    }

    // 7h. The clean-up log (door/cleanup.mjs): every row carries the signed
    //     request of the admin it names, for this store; it stands under the hash of that
    //     request; the signer was an admin at the time of the row; and what the row says
    //     was taken away (contents, sealed copies) is all named in that request.
    for (const row of rowsOf(records, CLEANUP_LOG)) {
      let ev;
      let r;
      try {
        ev = decodeEvent(row.body);
        r = decode(ev.data.request);
      } catch (err) {
        say(`clean-up row ${row.seq} is not readable: ${err.message}`);
        continue;
      }
      const key = ev.who && register ? register.get(ev.who) : null;
      if (register && (!key || !(ev.data.request instanceof Uint8Array) || !verifySignature(key.publicKey, ev.data.request, ev.data.sig))) say(`clean-up row ${row.seq} is not signed by the admin it names`);
      else if (register && !adminThen(ev.who, ev.time)) say(`clean-up row ${row.seq} is signed by a key that was no admin then`);
      if (!Array.isArray(r) || r.length !== 4 || r[1] !== 'clean-up' || !r[3] || typeof r[3] !== 'object') {
        say(`clean-up row ${row.seq}: its signed request is not a request to clean up`);
        continue;
      }
      if (!(r[2] instanceof Uint8Array) || r[2].length !== 33 || idFromBytes(r[2], 'record') !== store.id) say(`clean-up row ${row.seq}: its signed request was made for another store`);
      if (idOf('record', ev.data.request) !== row.key) say(`clean-up row ${row.seq} does not stand under its own signed request`);
      const named = new Set((Array.isArray(r[3].contents) ? r[3].contents : []).filter((b) => b instanceof Uint8Array).map((b) => Buffer.from(b).toString('hex')));
      const taken = [...(Array.isArray(ev.data.removed) ? ev.data.removed : []), ...(Array.isArray(ev.data.sealed) ? ev.data.sealed : [])];
      if (taken.some((b) => !(b instanceof Uint8Array) || !named.has(Buffer.from(b).toString('hex')))) say(`clean-up row ${row.seq} takes away contents that its signed request does not name`);
    }

    // 7f. The admin log: every row is readable (and so holds facts only: a row with
    //     anything else in it does not decode into its form). And the anchors: every log
    //     still ends, at the row an anchor names, as the auditor signed it (opts.anchors:
    //     the anchors of the copy that is kept outside the store).
    for (const row of rowsOf(records, ADMIN_LOG)) {
      try {
        const r = decodeAdmin(row.body);
        encodeAdmin(r);
      } catch (err) {
        say(`row ${row.seq} of the admin log is not in its form: ${err.message}`);
      }
    }
    for (const p of checkAnchors(store, anchors)) say(p);

    // 7d. The outbound log: every row is readable, and is a send (with the hash and the
    //     count of what left) or a refusal (with the guard that said no).
    for (const row of rowsOf(records, OUTBOUND_LOG)) {
      try {
        const o = decodeOutbound(row.body);
        if (o.what === 'send' ? !(o.about.hash instanceof Uint8Array) || !Number.isSafeInteger(o.about.bytes) : o.what !== 'refuse' || !GUARDS.includes(o.guard)) say(`row ${row.seq} of the outbound log is neither a whole send nor a whole refusal`);
      } catch (err) {
        say(`row ${row.seq} of the outbound log is not readable: ${err.message}`);
      }
    }
  });

  counts.contents = contents.size;
  if (deep) {
    // 8. Every content a change names is here and reads back with the right hash.
    for (const id of contents) {
      try {
        const state = store.content.state(id);
        if (state === 'present') store.content.read(id, () => {});
        else if (!mayBeGone(id) && !gone.has(id)) say(`the content ${id} is named by a change and is not in the store (${state})`);
      } catch (err) {
        say(`the content ${id} is damaged: ${err.message}`);
      }
    }
    const v = store.files.verify ? store.files.verify() : { ok: true, bad: [] };
    for (const b of v.bad) say(`the stored object ${b.id} is damaged: ${b.why}`);
    // 9. The derived store must say what the change records say.
    const again = replay(store);
    for (const [changeId, root] of again.roots) {
      const kept = readRoot(store.derived, changeId);
      if (kept !== undefined && kept !== root) say(`the derived store holds another folder listing for change ${changeId} than the change records give`);
    }
    for (const p of again.problems) say(p);
    // 10. The folder listings the derived store holds for the heads must all be there.
    //     They are read from the derived store itself, not from this handle's memory.
    const trees = new Trees(store.derived);
    for (const [name, ref] of refs) {
      if (!ref.target || !seen.has(ref.target)) continue;
      try {
        trees.count(store.rootOf(ref.target));
      } catch (err) {
        say(`the derived store cannot list the files of "${name}": ${err.message} (delete derived.sqlite; it is built again)`);
      }
    }
  }
  return { ok: problems.length === 0, problems, counts };
}

// Works out every folder listing from the change records alone, in a fresh place in memory.
// Returns { roots: Map change id -> root listing id, lines: Map line -> Map path -> { mode, hash }, problems }.
export function replay(store) {
  const memory = openRecords('sqlite', '', ':memory:', {});
  const trees = new Trees(memory);
  const roots = new Map();
  const problems = [];
  try {
    const lines = new Map();
    store.records.snapshot(() => {
      for (const row of rowsOf(store.records, 'changes')) {
        let c;
        try {
          c = decodeChange(row.body);
        } catch {
          continue; // reported by verifyStore
        }
        try {
          const base = c.parents.length ? roots.get(c.parents[0]) : null;
          if (c.parents.length && base === undefined) throw new Error(`its parent ${c.parents[0]} could not be worked out`);
          roots.set(c.id, trees.apply(base, c.entries));
        } catch (err) {
          problems.push(`change ${c.id} cannot be applied: ${err.message}`);
        }
      }
      for (const row of store.records.keys('refs')) {
        const ref = decodeRef(row.value);
        const files = new Map();
        if (ref.target && roots.has(ref.target)) for (const f of trees.list(roots.get(ref.target))) files.set(f.path, { mode: f.mode, hash: f.hash });
        lines.set(row.key, files);
      }
    });
    return { roots, lines, problems };
  } finally {
    memory.close();
  }
}
