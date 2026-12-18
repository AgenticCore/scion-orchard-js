// Git's pkt-line framing, used by the Git wire protocol: each line is 4 hex digits of
// length (the 4 digits included) and then the data. "0000" is a flush, "0001" a delimiter
// and "0002" the end of a response (protocol version 2).

import { fail } from '../../base/errors.mjs';

// The largest pkt-line Git sends: 65520 bytes in all, so 65516 bytes of data.
export const PKT_MAX_DATA = 65516;

export const FLUSH = Buffer.from('0000', 'latin1');
export const DELIM = Buffer.from('0001', 'latin1');
export const RESPONSE_END = Buffer.from('0002', 'latin1');

// The bytes of one pkt-line holding data (a string is taken as UTF-8).
export function pkt(data) {
  const b = Buffer.isBuffer(data) ? data : data instanceof Uint8Array ? Buffer.from(data) : Buffer.from(String(data), 'utf8');
  if (b.length > PKT_MAX_DATA) fail('USAGE', `a pkt-line holds at most ${PKT_MAX_DATA} bytes of data, not ${b.length}`);
  return Buffer.concat([Buffer.from((b.length + 4).toString(16).padStart(4, '0'), 'latin1'), b]);
}

const HEX = /^[0-9a-fA-F]{4}$/;

// Reads pkt-lines from bytes: { pkts: [{ kind: 'data' | 'flush' | 'delim' | 'end', data }], pos }.
// pos is where reading stopped: the end, the first 4 bytes that are not a length (such as the
// "PACK" that follows the lines), or (with { untilFlush: true }) just after the first flush.
// A length that runs past the end is refused, unless { partial: true }: then reading stops
// before that line, so that more bytes can be awaited.
export function readPkts(bytes, opts = {}) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const pkts = [];
  let pos = opts.from || 0;
  while (pos < b.length) {
    if (pos + 4 > b.length) {
      if (opts.partial) break;
      const head = b.toString('latin1', pos);
      if (/^[0-9a-fA-F]*$/.test(head)) fail('DAMAGED', `a pkt-line length is cut off at byte ${pos}`);
      break;
    }
    const head = b.toString('latin1', pos, pos + 4);
    if (!HEX.test(head)) break;
    const len = parseInt(head, 16);
    if (len === 0) {
      pkts.push({ kind: 'flush', data: null });
      pos += 4;
      if (opts.untilFlush) break;
      continue;
    }
    if (len === 1 || len === 2) {
      pkts.push({ kind: len === 1 ? 'delim' : 'end', data: null });
      pos += 4;
      continue;
    }
    if (len === 3) fail('DAMAGED', `a pkt-line has the length 3 at byte ${pos}`);
    if (pos + len > b.length) {
      if (opts.partial) break;
      fail('DAMAGED', `a pkt-line at byte ${pos} says ${len} bytes, but only ${b.length - pos} are there`);
    }
    pkts.push({ kind: 'data', data: Buffer.from(b.subarray(pos + 4, pos + len)) });
    pos += len;
  }
  return { pkts, pos };
}
