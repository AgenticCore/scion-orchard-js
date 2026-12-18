// How the command line shows a result: as simple text for a person, or as JSON for a
// program (--json). Nothing here reads or writes anything; it only turns data into text.
//
// The JSON form is plain: bytes become hex, big whole numbers become text, a Map becomes an
// object and a Set a list, so that every value can be read back by any JSON reader.
// The text form is short lines, one fact a line, with the full ids (a person copies an id
// from one command into the next, so an id is never shortened).

// A value as plain JSON data.
export function plain(value, depth = 0) {
  if (depth > 40) return '(more)';
  if (value === undefined) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');
  if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [String(k), plain(v, depth + 1)]));
  if (value instanceof Set) return [...value].map((v) => plain(v, depth + 1));
  if (Array.isArray(value)) return value.map((v) => plain(v, depth + 1));
  if (typeof value === 'function') return null;
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined && typeof v !== 'function') out[k] = plain(v, depth + 1);
    return out;
  }
  return String(value);
}

export function toJson(value) {
  return `${JSON.stringify(plain(value), null, 2)}\n`;
}

// A time in milliseconds as a person reads it (UTC, to the second).
export function when(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return '-';
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

// Words for a name in a sentence: "1 file", "2 files".
export function count(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

// A first line of a text, cut to a length that fits a screen line.
export function firstLine(text, max = 72) {
  if (typeof text !== 'string') return '';
  const line = text.split(/\r?\n/)[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

// Rows as aligned columns. columns: [{ head, of: (row) => text }].
export function columns(rows, cols) {
  if (!rows.length) return [];
  const cells = rows.map((r) => cols.map((c) => String(c.of(r) ?? '')));
  // Use reduce instead of spread to avoid the ~65 K argument limit on Math.max.
  const widths = cols.map((c, i) => cells.reduce((w, row) => Math.max(w, row[i].length), c.head.length));
  const line = (parts) => parts.map((p, i) => (i === parts.length - 1 ? p : p.padEnd(widths[i]))).join('  ').trimEnd();
  return [line(cols.map((c) => c.head)), ...cells.map(line)];
}

// Any value as indented "name: value" lines (the text form of a command that has no text
// form of its own).
export function toText(value) {
  const lines = [];
  const scalar = (v) => {
    if (v === null || v === undefined) return '-';
    if (typeof v === 'string') return v === '' ? '""' : v;
    return String(v);
  };
  const walk = (v, indent, label) => {
    const pad = '  '.repeat(indent);
    if (v === null || typeof v !== 'object') {
      lines.push(label === null ? `${pad}${scalar(v)}` : `${pad}${label}: ${scalar(v)}`);
      return;
    }
    if (Array.isArray(v)) {
      if (!v.length) {
        lines.push(label === null ? `${pad}(none)` : `${pad}${label}: (none)`);
        return;
      }
      if (label !== null) lines.push(`${pad}${label}:`);
      for (const item of v) {
        if (item === null || typeof item !== 'object') lines.push(`${pad}  - ${scalar(item)}`);
        else {
          const before = lines.length;
          walk(item, indent + 2, null);
          if (lines.length > before) lines[before] = `${pad}  - ${lines[before].trimStart()}`;
        }
      }
      return;
    }
    const entries = Object.entries(v);
    if (label !== null) {
      if (!entries.length) {
        lines.push(`${pad}${label}: (none)`);
        return;
      }
      lines.push(`${pad}${label}:`);
    }
    for (const [k, x] of entries) walk(x, label === null ? indent : indent + 1, k);
  };
  walk(plain(value), 0, null);
  return `${lines.join('\n')}\n`;
}

// The distance between two words (how many letters to add, take away or change): to find
// the right word nearest to a wrong one.
export function distance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = keep;
    }
  }
  return prev[b.length];
}

// The word of a list nearest to a wrong one, or null when none is near enough.
export function nearest(word, list) {
  let best = null;
  let bestD = Infinity;
  for (const w of list) {
    const d = w.startsWith(word) || word.startsWith(w) ? Math.min(1, distance(word, w)) : distance(word, w);
    if (d < bestD) {
      best = w;
      bestD = d;
    }
  }
  return best !== null && bestD <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}
