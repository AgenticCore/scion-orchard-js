// The one table of error codes. Every refusal in scion-orchard is an OrchardError
// with a code from this table. Each code has a meaning, a next step for the
// person, a retry hint and an exit value for the command line.
//
// retry: 'fix'   = after fixing the input
//        'later' = try again later
//        'owner' = after the owner or an admin acts
//        'never' = it will never work
//
// A code is added here by the module that first uses it, together with a test.

export const CODES = Object.freeze({
  FAULT: { exit: 4, retry: 'never', meaning: 'A fault inside scion-orchard, not a mistake in the input.', next: 'Run "orchard verify" and report the fault with its message.' },
  BAD_ENCODING: { exit: 3, retry: 'never', meaning: 'Bytes are not in the fixed encoding.', next: 'Run "orchard repair plan".' },
  BAD_ID: { exit: 1, retry: 'fix', meaning: 'This is not a valid id for the kind of thing asked for.', next: 'Copy the id again from the command that printed it.' },
  CAS: { exit: 2, retry: 'later', meaning: 'Something changed since you read it.', next: 'Read the newest state and try again.' },
  BUSY: { exit: 2, retry: 'later', meaning: 'Another writer holds the store.', next: 'Wait a moment and try again.' },
  READ_ONLY: { exit: 1, retry: 'owner', meaning: 'The store is open read-only.', next: 'Open the store for writing, or ask its owner.' },
  DAMAGED: { exit: 3, retry: 'owner', meaning: 'Stored data failed its integrity check.', next: 'Run "orchard repair plan".' },
  NO_STORE: { exit: 1, retry: 'fix', meaning: 'This folder holds no store. Nothing was created.', next: 'Run "orchard init" first, or give the right folder.' },
  EXISTS: { exit: 1, retry: 'fix', meaning: 'It exists already and is never overwritten.', next: 'Choose another name or folder.' },
  USAGE: { exit: 1, retry: 'fix', meaning: 'The command or call was not given what it needs.', next: 'Read the message, correct the input and try again.' },
  UNKNOWN: { exit: 1, retry: 'fix', meaning: 'The change, line, key or item does not exist.', next: 'List what exists and use one of those names.' },
  BAD_PATH: { exit: 1, retry: 'fix', meaning: 'A file path breaks the path rules, or cannot be applied to the files that are there.', next: 'Correct the path named in the message and try again.' },
  NOT_LOCAL: { exit: 1, retry: 'fix', meaning: 'The bytes of a content are not in this store.', next: 'Store the content first, or fetch it from the store that holds it.' },
  NO_CHANGE: { exit: 1, retry: 'fix', meaning: 'The change touches no file.', next: 'Change, add or delete at least one file, then offer the change again.' },
  NO_REASON: { exit: 1, retry: 'fix', meaning: 'The change gives no reason.', next: 'Say in a sentence why the change is made.' },
  NEEDS_REASON: { exit: 1, retry: 'fix', meaning: 'The reason is too short.', next: 'Write a longer reason: say why the change is made.' },
  TOO_BIG: { exit: 1, retry: 'fix', meaning: 'Something is larger than a limit of the store.', next: 'Make it smaller or split it; or ask the owner to raise the limit in the rule book.' },
  SECRET: { exit: 1, retry: 'fix', meaning: 'A secret was found that is not masked. Nothing was stored.', next: 'Store the file through the normal read command, which masks the value; or remove the secret.' },
  NOT_ALLOWED: { exit: 1, retry: 'owner', meaning: 'This key may not do this.', next: 'Ask the person named in the message, or the owner of the store.' },
  NEVER_AUTOMATIC: { exit: 1, retry: 'owner', meaning: 'This needs the signature of the owner, or of two admins.', next: 'Ask the owner (or two admins) to sign it.' },
  STALE: { exit: 2, retry: 'fix', meaning: 'The thing you acted on has changed since you looked at it.', next: 'Look at it again and repeat the action on what is there now.' },
  BAD_SIGNATURE: { exit: 1, retry: 'fix', meaning: 'A signature does not verify, or a key file does not open.', next: 'Sign again with the right key, or give the right passphrase.' },
  KEY_UNSAFE: { exit: 1, retry: 'fix', meaning: 'A private key file is kept in an unsafe way.', next: 'Move the key file to your own key folder, outside every project, readable by you alone.' },
  DIRTY: { exit: 1, retry: 'fix', meaning: 'The folder holds files that were changed since they were written, or files that are in the way. Nothing was written.', next: 'Read the folder into the store first (so your changes are kept), or move the files named in the message away; then try again. To overwrite them, ask for it plainly (force).' },
  HIDDEN_CONTENT: { exit: 1, retry: 'owner', meaning: 'This content was hidden or purged in this store, or it holds text that was. Nothing was stored.', next: 'Take the hidden text out of the file; or ask an admin of the store why it was hidden.' },
  STAYS_INSIDE: { exit: 1, retry: 'owner', meaning: 'This may not leave the company. Nothing was sent.', next: 'Only a code store, asked by a key that is registered for that outside door, is sent; the message says which rule held it back. Ask the owner of the store.' },
  OFFLINE: { exit: 2, retry: 'later', meaning: 'The server did not answer.', next: 'See that the server runs ("orchard server status") and that the address is right ("orchard remote list"); then try again.' },
  OVERLOAD: { exit: 2, retry: 'later', meaning: 'The server is at one of its limits and took nothing of this call.', next: 'Wait a moment and try again; or send less in one call.' },
  ON_HOLD: { exit: 1, retry: 'owner', meaning: 'A hold stands on this: nothing of it is removed while the hold stands.', next: 'Ask the owner or an admin about the hold named in the message ("orchard hold list").' },
  PLAYBOOK_RULE: { exit: 1, retry: 'fix', meaning: 'The folder of a Playbook breaks a rule of Playbooks (the detail names the rule, such as PLAYBOOK_NESTED or PLAYBOOK_FORMAT).', next: 'Correct the files as the message says ("orchard playbook check FOLDER" lists every problem) and try again.' },
  WAITS: { exit: 1, retry: 'later', meaning: 'This waits: for an approval, or for a time that has not come yet.', next: 'See what it waits for in the message; "orchard todo list" shows what waits for you.' },
  BAD_FORMAT: { exit: 3, retry: 'owner', meaning: 'A stored format is newer than this program can read.', next: 'Use a newer scion-orchard to open this store.' },
});

export class OrchardError extends Error {
  constructor(code, message, detail) {
    const row = CODES[code];
    if (!row) throw new Error(`unknown error code: ${code}`);
    super(message || row.meaning);
    this.name = 'OrchardError';
    this.code = code;
    this.next = row.next;
    this.retry = row.retry;
    this.exit = row.exit;
    if (detail !== undefined) this.detail = detail;
  }

  toJSON() {
    const out = { code: this.code, message: this.message, next: this.next, retry: this.retry };
    if (this.detail !== undefined) out.detail = this.detail;
    return out;
  }
}

export function fail(code, message, detail) {
  throw new OrchardError(code, message, detail);
}

// Shorthand for the extremely common pattern `if (!cond) fail('USAGE', msg, detail)`.
// Use at parameter-validation sites where every failure is a caller mistake.
export function assertUsage(cond, message, detail) {
  if (!cond) throw new OrchardError('USAGE', message, detail);
}

// True when `err` is any OrchardError (the unkeyed companion to isCode).
// Prefer this over `err instanceof OrchardError` so call-sites do not need
// to import the class; it also makes grepping for intentional OrchardError
// catches straightforward.
export function isFail(err) {
  return err instanceof OrchardError;
}

export function isCode(err, code) {
  return err instanceof OrchardError && err.code === code;
}

// Returns true when `code` is a known error code in the CODES table.
export function isKnownCode(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(CODES, code);
}

// Rebuilds an OrchardError from the plain object that toJSON() produced.
// Useful when an error travels over the wire as JSON and must be re-thrown
// on the receiving side. Unknown codes fall back to FAULT so the caller
// always gets an OrchardError, never a plain object.
OrchardError.fromJSON = function fromJSON(obj) {
  if (!obj || typeof obj !== 'object') return new OrchardError('FAULT', 'could not deserialize error: not an object');
  const code = isKnownCode(obj.code) ? obj.code : 'FAULT';
  const err = new OrchardError(code, typeof obj.message === 'string' ? obj.message : undefined, obj.detail);
  return err;
};
