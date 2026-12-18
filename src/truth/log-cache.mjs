// What a program remembers of one log of a store, so that it reads only the new rows.
//
// The memory is private to the module that made it: it is not a property of the store, so
// no other code can put something else in its place. And it is never believed blindly: it
// is used only while the row it stopped at is still in the log, with the same chain value.
// (A log only grows; but a write that was rolled back leaves a row number free that another
// row takes later. The chain value tells the two apart.)

const same = (a, b) => Buffer.compare(a, b) === 0;

// fresh(): the empty state. apply(state, row): takes one row in.
// Returns upTo(store) -> the state with every row of the log taken in.
export function logMemory(log, fresh, apply, batch = 500) {
  const memories = new WeakMap();
  return function upTo(store) {
    const head = store.records.head(log);
    let m = memories.get(store);
    if (m && m.seq === head.seq && (head.seq === 0 || same(m.chain, head.chain))) return m.state;
    if (m && m.seq > 0) {
      const row = m.seq <= head.seq ? store.records.at(log, m.seq) : null;
      if (!row || !same(row.chain, m.chain)) m = null;
    }
    if (!m) {
      m = { seq: 0, chain: null, state: fresh() };
      memories.set(store, m);
    }
    while (m.seq < head.seq) {
      const rows = store.records.range(log, m.seq, batch);
      if (!rows.length) break;
      for (const row of rows) {
        try {
          apply(m.state, row);
        } catch (err) {
          // m.state may be partially mutated; discard it so the next call starts
          // from fresh() rather than replaying a row against a corrupt state.
          memories.delete(store);
          throw err;
        }
        m.seq = row.seq;
        m.chain = row.chain;
      }
    }
    return m.state;
  };
}

// The same for something that is worked out from the whole log at once (the rules in
// force, the register of keys): build(store) is called again whenever the log has changed.
export function headMemory(log, build) {
  const memories = new WeakMap();
  return function current(store) {
    const head = store.records.head(log);
    const m = memories.get(store);
    if (m && m.seq === head.seq && (head.seq === 0 || same(m.chain, head.chain))) return m.value;
    const value = build(store);
    memories.set(store, { seq: head.seq, chain: head.chain, value });
    return value;
  };
}
