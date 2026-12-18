// A reader of a store for use inside the company: what the Git view needs to work out
// commits when nothing is sent anywhere (an import that asks "which commits do I have
// already", a comparison of a line with a Git folder). What leaves the company is read
// through the outbound session instead (boundary/outbound.mjs), never through this.

import { fail } from '../../base/errors.mjs';
import { grayOf } from '../../truth/gray.mjs';
import { registerOf } from '../../truth/registry.mjs';

export function insideReader(store) {
  const register = registerOf(store);
  const isHidden = (id) => Boolean(grayOf(store, id));
  return {
    change(id) {
      const c = store.change(id);
      if (!c) fail('UNKNOWN', `there is no change ${id}`);
      const by = register.get(c.author);
      return {
        id: c.id,
        parents: [...c.parents],
        author: c.author,
        name: by ? by.name : null,
        person: by ? by.person : null,
        time: c.time,
        reason: c.reason,
        reasonHidden: isHidden(c.reason),
        gitHeadHidden: c.extra.g ? isHidden(c.extra.g) : false,
        entries: c.entries.map((e) => (e.hash && isHidden(e.hash) ? { ...e, hidden: true } : { ...e })),
        extra: c.extra,
      };
    },
    content(id) {
      const bytes = store.content.get(id);
      if (!bytes) fail('NOT_LOCAL', `the bytes of the content ${id} are not in this store`);
      return bytes;
    },
  };
}
