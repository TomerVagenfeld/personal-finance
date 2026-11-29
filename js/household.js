window.PF = window.PF || {};

// Household purchases paid from your own card or cash — groceries and the
// like that the joint account covers since it opened (each of you transfers a
// fixed amount into it every month).
//
// - Before the joint account: these were your share of the household,
//   which the monthly transfer now replaces. They're left out of the
//   forecast's averages, or the forecast would count them twice (as your
//   own spending and inside the transfer).
// - Since the joint account: they shouldn't happen. Any that still land on
//   your card are money the joint account owes you, listed on Insights
//   until you mark them as paid back.
//
// A purchase counts as household if you tagged it (`t.household = true`), or
// if its payee matches one of the store names in the settings and you didn't
// tag it as personal (`t.household = false`). Settings live in the data file:
// data.household = { since, patterns }; a paid-back purchase gets
// `t.householdClaimed = true`.
PF.household = (function () {
  const DEFAULT_PATTERNS = ["שופרסל", "טיב טעם", "רמי לוי", "יוחננוף", "ויקטורי", "אושר עד", "חצי חינם", "יינות ביתן", "הדגים של השוק"];

  function settings() {
    const d = PF.store.data;
    if (!d.household) d.household = { since: null, patterns: DEFAULT_PATTERNS.slice() };
    if (!Array.isArray(d.household.patterns)) d.household.patterns = DEFAULT_PATTERNS.slice();
    return d.household;
  }

  function sharedIds() {
    return new Set(PF.store.data.accounts.filter(a => a.type === "shared_bank").map(a => a.id));
  }

  // When the joint account started covering the household: the date in the
  // settings, or else the first transfer into the joint account.
  function since() {
    const set = settings();
    if (set.since) return set.since;
    const shared = sharedIds();
    const first = PF.store.data.transactions
      .filter(t => t.type === "transfer" && shared.has(t.toAccountId))
      .reduce((m, t) => (!m || t.date < m ? t.date : m), null);
    return first;
  }

  function matchesPattern(payee) {
    const p = (payee || "").toLowerCase();
    return !!p && settings().patterns.some(x => x && p.includes(x.toLowerCase()));
  }

  // Spending from the joint account itself is the joint account's own, not
  // a household purchase you paid for.
  function isHousehold(t) {
    if (PF.isJoint) return false; // the joint app is the household itself
    if (t.type !== "expense" || t.household === false || t.loanId || t.installmentTotal) return false;
    if (sharedIds().has(t.accountId)) return false;
    return t.household === true || matchesPattern(t.payee);
  }

  function byRule(t) { return t.household == null && isHousehold(t); }

  // true = household, false = personal, null = back to the store-name rule.
  function setTag(id, value) {
    const t = PF.store.data.transactions.find(x => x.id === id);
    if (!t) return;
    if (value == null) delete t.household; else t.household = value;
    if (!isHousehold(t)) delete t.householdClaimed;
    PF.store.touch();
  }

  function toggle(t) { setTag(t.id, !isHousehold(t)); }

  function setClaimed(ids, value) {
    const set = new Set(ids);
    PF.store.data.transactions.forEach(t => {
      if (!set.has(t.id)) return;
      if (value) t.householdClaimed = true; else delete t.householdClaimed;
    });
    PF.store.touch();
  }

  // Household purchases you paid since the joint account opened.
  function sinceJoint() {
    const from = since();
    if (!from) return { since: null, open: [], claimed: [], openTotal: 0 };
    const rows = PF.store.data.transactions.filter(t => t.date >= from && isHousehold(t)).sort((a, b) => (a.date < b.date ? 1 : -1));
    const open = rows.filter(t => !t.householdClaimed);
    return { since: from, open, claimed: rows.filter(t => t.householdClaimed), openTotal: Math.round(open.reduce((s, t) => s + t.amount, 0) * 100) / 100 };
  }

  // What the forecast leaves out: household purchases in a window of days.
  function excludedIn(fromDate, toDate) {
    const rows = PF.store.data.transactions.filter(t => t.date > fromDate && t.date <= toDate && isHousehold(t));
    return { rows, total: Math.round(rows.reduce((s, t) => s + t.amount, 0) * 100) / 100 };
  }

  function setSince(date) { settings().since = date || null; PF.store.touch(); }
  function setPatterns(list) { settings().patterns = list.map(s => s.trim()).filter(Boolean); PF.store.touch(); }

  return { DEFAULT_PATTERNS, settings, since, isHousehold, byRule, setTag, toggle, setClaimed, sinceJoint, excludedIn, setSince, setPatterns, matchesPattern };
})();
