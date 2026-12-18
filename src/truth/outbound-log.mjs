// Writes the outbound log. Only the outbound check (boundary/outbound.mjs) may import this
// file; the layering test enforces it. What a row holds: outbound-rows.mjs.

import { writerOf } from './record-writer.mjs';
import { OUTBOUND_LOG, encodeOutbound } from './outbound-rows.mjs';

// Appends one row. Returns its number in the log.
export function appendOutbound(store, row) {
  return writerOf(store).append(OUTBOUND_LOG, row.door, encodeOutbound(row)).seq;
}
