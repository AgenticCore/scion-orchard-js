// The named versions of a store as the Git door hands them out: [{ name, change, object }].
//   object  the kept tag object of an imported annotated tag ({ format, chain }: origin.mjs
//           decodeGitTag), or null: the tag goes out as a plain tag on its commit.
// A kept tag object whose content was hidden, or is not on this machine, or is not readable
// is null here (the tag then goes out plain). What leaves is checked again by the outbound
// session (serve.mjs gitRefs: its words pass the check of words, like a line name).
//
// Every caller of the Git door's answers (git bundle, git serve, the server) hands this list
// in, so the tags are the same in all of them.

import { OrchardError } from '../../base/errors.mjs';
import { show } from '../../truth/gate.mjs';
import { namedVersions } from '../../truth/named.mjs';
import { decodeGitTag } from './origin.mjs';

export function gitTagsOf(store) {
  return namedVersions(store).map((n) => {
    const id = n.imported ? n.imported.object : null;
    let object = null;
    if (id) {
      try {
        const s = show(store, id);
        object = s.state === 'ok' && s.bytes ? decodeGitTag(s.bytes) : null;
      } catch (err) {
        if (!(err instanceof OrchardError)) throw err;
        object = null;
      }
    }
    return { name: n.name, change: n.change, object };
  });
}
