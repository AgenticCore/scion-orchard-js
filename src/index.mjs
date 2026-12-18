// The public surface of scion-orchard. Everything another program may rely on is
// exported here and nowhere else. A test compares this list with a frozen copy,
// so nothing is added or removed by accident.

// errors: the class, the code table, and the lightweight helpers that let callers
// branch on errors and validate arguments without importing the class directly.
export { OrchardError, CODES, fail, isFail, isCode, isKnownCode, assertUsage } from './base/errors.mjs';

// encoding: the canonical binary format, safe variants for untrusted input, and
// encodedSize() for budget checks without full serialisation.
export { encode, decode, ENCODING_FORMAT, safeEncode, safeDecode, encodedSize } from './base/enc.mjs';

// ids and hashing, plus domainOf() for safe kind-inspection without throwing.
export { idOf, parseId, isId, HASH_FORMAT, CHAIN_FORMAT, domainOf } from './base/hash.mjs';

// paths: the rules every stored path keeps, plus the utility belt.
export { splitPath, isPath, joinPath, parentPath, extOf, basenameOf, withExtension, commonPrefix, relativeTo } from './base/paths.mjs';
