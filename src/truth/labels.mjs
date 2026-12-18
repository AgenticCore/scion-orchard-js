// Labels on content.
//
// A change that was made from other material carries a label: the tightest class of the
// sources it used, with the list of those sources. The label is part of the change (extra
// "c" of the change record: [class, list of sources]) and so part of what is signed,
// approved and kept.
//
//   - The class of a label is never chosen: it is the tightest class among its sources,
//     and the door works that out again from the list. A label whose class is looser than
//     one of its sources is refused. A source that names the store itself must carry the
//     class that store has.
//   - A source is named by ids only: "<class>:<store id>:<content id>". No title, no path:
//     the name of a note must not travel into another store with the label.
//   - The door refuses a change whose label is tighter than the class of the store it is
//     offered to ("a save into a looser store"), and says which source and who can release.
//   - A release lets one change in, on purpose: a person who holds the right
//     "release-<class>" in that store signs for exactly that change (its packet), with a
//     typed reason. Every release is one row of the log "releases". The change keeps its
//     label when it lands, so its history shows what it was made from and who released it.
//
// The classes, loosest first: public, code, internal, notes.
//
// What this build cannot know yet, said plainly: which sources a person or an AI actor
// really used. That is known where the reading happens: the server's session
// (the context builder) fills the list. Until then the list is what the tool that made
// the change says, and the door holds it to its word: it cannot be made looser afterwards,
// and a change that carries a label cannot get in without the release.

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { decodeEvent } from './proposals.mjs';

export const CLASS_ORDER = Object.freeze(['public', 'code', 'internal', 'notes']); // loosest first
export const SOURCE_CLASSES = Object.freeze(['code', 'internal', 'notes']);
export const RELEASE_LOG = 'releases';
export const MAX_SOURCES = 1000;

export const isTighter = (a, b) => CLASS_ORDER.indexOf(a) > CLASS_ORDER.indexOf(b);
export const releaseRight = (cls) => `release-${cls}`;

export function sourceText({ cls, store, content }) {
  return `${cls}:${store}:${content}`;
}

function parseSource(text) {
  const parts = typeof text === 'string' ? text.split(':') : [];
  if (parts.length !== 3 || !SOURCE_CLASSES.includes(parts[0]) || !isId(parts[1], 'record') || !isId(parts[2], 'content')) return null;
  return { cls: parts[0], store: parts[1], content: parts[2] };
}

// The label for a list of sources ([{ cls, store, content }]), as it stands in a change:
// [class, list of source texts], or undefined when there are none.
export function labelOf(sources) {
  if (!sources || !sources.length) return undefined;
  const texts = [...new Set(sources.map(sourceText))].sort();
  let cls = 'code';
  for (const s of sources) if (isTighter(s.cls, cls)) cls = s.cls;
  return [cls, texts];
}

// Reads a label as it stands in a change. Returns { cls, sources: [{ cls, store, content }] },
// or refuses a label that is not in its one form or whose class is not the tightest of its sources.
export function readLabel(label) {
  if (!Array.isArray(label) || label.length !== 2 || !Array.isArray(label[1])) fail('USAGE', 'the label of a change is its class and the list of its sources');
  const [cls, texts] = label;
  if (!texts.length || texts.length > MAX_SOURCES) fail('USAGE', `a label names 1 to ${MAX_SOURCES} sources`);
  const sources = texts.map(parseSource);
  if (sources.some((s) => s === null)) fail('USAGE', 'a source of a label is written "<class>:<store id>:<content id>", with the class code, internal or notes');
  for (let i = 1; i < texts.length; i++) if (!(texts[i - 1] < texts[i])) fail('USAGE', 'the sources of a label are sorted, and none stands twice');
  const same = new Map();
  for (const s of sources) {
    if (same.has(s.store) && same.get(s.store) !== s.cls) fail('USAGE', 'a label gives one store two classes');
    same.set(s.store, s.cls);
  }
  let tightest = 'code';
  for (const s of sources) if (isTighter(s.cls, tightest)) tightest = s.cls;
  if (cls !== tightest) fail('NOT_ALLOWED', `the label says "${String(cls).slice(0, 20)}", and the tightest of its sources is "${tightest}": the class of a label is never chosen, it is the tightest class of the sources`);
  return { cls, sources };
}

// The release of one change (by its packet id), or null: { packet, by, time, why, cls }.
export function releaseOf(store, packetId) {
  const row = store.records.last(RELEASE_LOG, packetId);
  if (!row) return null;
  const ev = decodeEvent(row.body);
  return { packet: packetId, by: ev.who, time: ev.time, why: ev.data.why, cls: ev.data.cls, seq: row.seq };
}

// Every release of the store, oldest first.
export function releases(store, opts = {}) {
  return store.records.range(RELEASE_LOG, opts.after || 0, opts.limit || 1000).map((row) => {
    const ev = decodeEvent(row.body);
    return { seq: row.seq, packet: row.key, by: ev.who, time: ev.time, why: ev.data.why, cls: ev.data.cls, sources: ev.data.sources };
  });
}
