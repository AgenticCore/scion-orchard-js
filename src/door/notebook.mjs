// THE COMPANION NOTE: tags and a description on any file.
//
// A file that is not text (a deck, a PDF, an image, a film) carries its tags in a small
// note beside it:
//
//     deck.pptx
//     deck.pptx.note.md        ---
//                              tags: [brand, launch]
//                              description: "The launch deck of spring."
//                              ---
//
//                              Tags of deck.pptx: #brand #launch
//
// The companion note is AN ORDINARY VERSIONED FILE of the store: it is written into the
// working folder and read into the store like every other file, through the one door (the
// check for secrets, the write check, the label), by `orchard tag add`. Nothing here writes
// a record, and there is no second way to set a tag. The notebook of the graph
// (graph/notes.mjs) reads it with the Markdown reader like every note, and a search for a
// tag finds the file it stands beside.
//
// This file is the one place that knows the FORM of a companion note: its name, what a tag
// is, and how a tag is added to a note that is there already. It reads and writes no file
// and no store; it is in the door layer so that the commands (which write the note) and the
// graph (which reads it) share one form.
//
//   COMPANION_SUFFIX                 ".note.md"
//   companionOf(path)             -> the path of the companion note of a file
//   targetOf(path)                -> the path of the file a companion note stands beside,
//                                    or null when the path is not a companion note
//   tagWord(text)                 -> the tag in its one form (no "#", small letters), or a
//                                    refusal
//   companionText(old, change)    -> { text, tags, description, added }
//       old      the text of the note as it is, or null when there is none
//       change   { file (the name of the file it stands beside), add: [tag], about: text | null }
//       Keys of the note that are not `tags` or `description` and everything under the
//       block of keys stay as they are; the line "Tags of …" is written again.

import { fail } from '../base/errors.mjs';

export const COMPANION_SUFFIX = '.note.md';
export const TAGS_MAX = 50;
export const DESCRIPTION_MAX = 500;

const TAG = /^[a-z0-9_][a-z0-9_/-]{0,59}$/;

export function companionOf(path) {
  return `${path}${COMPANION_SUFFIX}`;
}

export function targetOf(path) {
  if (typeof path !== 'string' || !path.toLowerCase().endsWith(COMPANION_SUFFIX)) return null;
  const target = path.slice(0, -COMPANION_SUFFIX.length);
  return target && !target.endsWith('/') ? target : null;
}

// A tag: letters, digits, "_", "-" and "/" (for "area/topic"), at most 60 characters, not
// digits only (the Markdown reader takes "#12" for a number, not for a tag).
export function tagWord(text) {
  const tag = String(text ?? '').trim().replace(/^#/, '').toLowerCase();
  if (!TAG.test(tag) || !/[^0-9]/.test(tag)) fail('USAGE', `"${String(text).slice(0, 60)}" is not a tag: a tag is letters, digits, "_", "-" and "/" (at most 60 characters, not digits only), such as brand or area/launch`);
  return tag;
}

const quoted = (text) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function unquoted(value) {
  const v = value.trim();
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') return v.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

// The tags a line of keys names: "[a, b]", "a, b" or "a".
function listOf(value) {
  const v = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  return v.split(',').map((item) => unquoted(item).replace(/^#/, '').toLowerCase()).filter((item) => TAG.test(item));
}

export function companionText(old, change) {
  const file = String(change.file || '').split('/').pop();
  const add = (Array.isArray(change.add) ? change.add : []).map(tagWord);
  let about = typeof change.about === 'string' ? change.about.replace(/\s+/g, ' ').trim() : null;
  if (about !== null && about.length > DESCRIPTION_MAX) fail('TOO_BIG', `the description of a file is at most ${DESCRIPTION_MAX} characters`);
  if (about === '') about = null;

  // The note as it is: its block of keys, and what stands under it.
  const lines = typeof old === 'string' ? old.replace(/^\ufeff/, '').split(/\r\n|\r|\n/) : [];
  let keys = [];
  let body = lines;
  if (lines.length && lines[0].trimEnd() === '---') {
    const close = lines.findIndex((l, i) => i > 0 && (l.trimEnd() === '---' || l.trimEnd() === '...'));
    if (close > 0) {
      keys = lines.slice(1, close);
      body = lines.slice(close + 1);
    }
  }
  const tags = [];
  let description = null;
  const kept = [];
  for (let i = 0; i < keys.length; i += 1) {
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(keys[i]);
    if (m && m[1] === 'tags') {
      for (const t of listOf(m[2])) if (!tags.includes(t)) tags.push(t);
      // A list written as lines: "- brand".
      while (i + 1 < keys.length && /^\s*-\s+/.test(keys[i + 1])) {
        i += 1;
        for (const t of listOf(keys[i].replace(/^\s*-\s+/, ''))) if (!tags.includes(t)) tags.push(t);
      }
    } else if (m && m[1] === 'description') description = unquoted(m[2]);
    else kept.push(keys[i]);
  }
  const added = [];
  for (const t of add) {
    if (tags.includes(t)) continue;
    tags.push(t);
    added.push(t);
  }
  if (tags.length > TAGS_MAX) fail('TOO_BIG', `a file carries at most ${TAGS_MAX} tags`);
  if (about !== null) description = about;
  const tagLine = /^Tags of .*: (?:#\S+ ?)*$/;
  const rest = body.filter((l) => !tagLine.test(l.trimEnd()));
  while (rest.length && rest[0].trim() === '') rest.shift();
  while (rest.length && rest[rest.length - 1].trim() === '') rest.pop();
  const out = ['---', `tags: [${tags.join(', ')}]`];
  if (description) out.push(`description: ${quoted(description)}`);
  out.push(...kept, '---', '', `Tags of ${file}: ${tags.map((t) => `#${t}`).join(' ')}`);
  if (rest.length) out.push('', ...rest);
  return { text: `${out.join('\n')}\n`, tags, description, added };
}
