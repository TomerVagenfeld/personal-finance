window.PF = window.PF || {};

// Three-way merge of the data file, used when the file on disk changed since
// this tab last read or wrote it (another tab, another computer through
// Google Drive, or the other person in the joint app).
//
//   base   = the file as this tab last read or wrote it
//   mine   = what this tab has in memory now
//   theirs = the file on disk now
//
// Plain objects merge key by key; arrays whose items all have an `id` merge
// item by item. Anything else (numbers, strings, other arrays) is one value.
// For each value: if only one side changed it, that side wins; if both did,
// this tab wins. A row deleted on one side and untouched on the other stays
// deleted; a row deleted on one side but edited on the other is kept.
PF.merge = (function () {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const isObj = v => v && typeof v === "object" && !Array.isArray(v);
  const isIdArray = v => Array.isArray(v) && v.every(x => isObj(x) && x.id != null);

  function value(base, mine, theirs) {
    if (same(mine, theirs)) return mine;
    if (same(mine, base)) return theirs;
    if (same(theirs, base)) return mine;
    // Both changed.
    if (isObj(mine) && isObj(theirs)) return objects(isObj(base) ? base : {}, mine, theirs);
    if (isIdArray(mine) && isIdArray(theirs)) return idArrays(isIdArray(base) ? base : [], mine, theirs);
    return mine;
  }

  function objects(base, mine, theirs) {
    const out = {};
    const keys = new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(base)]);
    keys.forEach(k => {
      const v = value(base[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    });
    return out;
  }

  // Keeps this tab's order, then appends rows that only the other side has.
  function idArrays(base, mine, theirs) {
    const b = new Map(base.map(x => [x.id, x]));
    const t = new Map(theirs.map(x => [x.id, x]));
    const m = new Map(mine.map(x => [x.id, x]));
    const out = [];
    mine.forEach(x => {
      const v = value(b.get(x.id), x, t.get(x.id));
      if (v !== undefined) out.push(v);
    });
    theirs.forEach(x => {
      if (m.has(x.id)) return;
      const v = value(b.get(x.id), undefined, x);
      if (v !== undefined) out.push(v);
    });
    return out;
  }

  // Returns { data, changedByThem } — changedByThem is true when anything
  // from the disk copy made it into the result.
  function threeWay(base, mine, theirs) {
    const data = value(base, mine, theirs);
    return { data, changedByThem: !same(data, mine) };
  }

  return { threeWay, same };
})();
