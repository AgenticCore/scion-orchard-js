// How object bytes are made smaller inside a pack file.
// The codec number is stored with every record, so new codecs can be added later.

import zlib from 'node:zlib';
import { OrchardError, fail } from '../base/errors.mjs';

// Inputs smaller than this are stored raw; compressing them gains nothing.
export const SQUEEZE_MIN_BYTES = 40;
// Inputs larger than this are sampled before attempting full compression.
export const SQUEEZE_PROBE_BYTES = 65536;

export const CODEC_RAW = 0;
export const CODEC_BROTLI = 1;
export const CODEC_ZSTD = 2;

const K = zlib.constants;

function brotli(bytes, quality) {
  // A window just large enough for the input keeps small inputs fast.
  const lgwin = Math.max(10, Math.min(24, Math.ceil(Math.log2(bytes.length + 1)) + 1));
  return zlib.brotliCompressSync(bytes, {
    params: { [K.BROTLI_PARAM_QUALITY]: quality, [K.BROTLI_PARAM_LGWIN]: lgwin, [K.BROTLI_PARAM_SIZE_HINT]: bytes.length },
  });
}

// True when a sample of the bytes does not get smaller: random or already-compressed data.
function looksIncompressible(bytes) {
  const size = 16384;
  const probe = (from) => {
    const part = bytes.subarray(from, from + size);
    return zlib.zstdCompressSync(part, { params: { [K.ZSTD_c_compressionLevel]: 1 } }).length >= part.length * 0.97;
  };
  return probe(0) && probe(Math.max(0, (bytes.length >> 1) - (size >> 1)));
}

// effort: 'normal' when storing, 'high' when re-packing at rest, 'quick' for worked-out data
// that is built again from the truth (the rows of the knowledge graph): quality 5, which
// packs several times faster and a little less small. Every quality unpacks the same way.
export function squeeze(bytes, effort = 'normal') {
  const n = bytes.length;
  if (n < SQUEEZE_MIN_BYTES) return { codec: CODEC_RAW, data: bytes };
  if (n > SQUEEZE_PROBE_BYTES && looksIncompressible(bytes)) return { codec: CODEC_RAW, data: bytes };
  let quality;
  if (effort === 'high') quality = n <= 4 << 20 ? 11 : 9;
  else if (effort === 'quick') quality = 5;
  else quality = n <= 262144 ? 9 : 5;
  const out = brotli(bytes, quality);
  if (out.length >= n) return { codec: CODEC_RAW, data: bytes };
  return { codec: CODEC_BROTLI, data: out };
}

// The largest thing one record may unpack to when its length is not stated (a delta).
const UNSTATED_LIMIT = 512 * 1024 * 1024;

// rawLen null = the length is not stated in the record.
export function unsqueeze(codec, data, rawLen) {
  try {
    const limit = rawLen === null ? UNSTATED_LIMIT : Math.max(rawLen, 1);
    let out;
    if (codec === CODEC_RAW) out = data;
    else if (codec === CODEC_BROTLI) out = zlib.brotliDecompressSync(data, { maxOutputLength: limit });
    else if (codec === CODEC_ZSTD) out = zlib.zstdDecompressSync(data, { maxOutputLength: limit });
    else fail('BAD_FORMAT', `unknown codec ${codec} in a pack record`);
    if (rawLen !== null && out.length !== rawLen) fail('DAMAGED', 'a pack record does not unpack to its stated length');
    return out;
  } catch (err) {
    if (err instanceof OrchardError) throw err;
    fail('DAMAGED', `a pack record cannot be unpacked: ${err.message}`);
  }
}
