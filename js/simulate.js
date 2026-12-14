window.PF = window.PF || {};

// Forecast ("what if") engine. Nothing here touches transactions — it's a
// calculation over your current balances plus a list of expected items.
//
// How the expected items are built (rebuilt from your real data on every
// render, so a new import is reflected right away):
//   - income: the scholarship parts (PF.SCHOLARSHIP_PARTS), the expected
//     university-work pay (PF.UNIVERSITY_WORK_AMOUNT) — both set in
//     js/personal-income.js — and tutoring as one monthly
//     row (cash + Bit) at its average monthly rate;
//   - fixed: anything charged every month at a similar amount (insurance,
//     subscriptions, regular personal payments...), the monthly transfer to the joint account, each
//     loan until it's paid off, and card bills that only appear on the bank
//     statement (no purchase data);
//   - installments: each active plan until its last payment;
//   - variable: the rest of the card spending, per category, averaged over the
//     last 90 days; large one-off purchases (≥ LUMPY_THRESHOLD) as one
//     separate average line;
//   - one-time transfers to other people: an optional (unchecked) line.
// Card spending reaches the bank on the next billing day (the 10th), not on
// the purchase date — so the coming bill uses the card company's own known
// figure (card.pendingAmount, from the latest statement import) plus an
// estimate for the rest of the cycle, and the per-category estimates start
// from the bill after that.
//
// Ranges: every estimate that comes from an average also carries `spread`
// ([low, high] as factors of its amount), taken from how much that line moved
// between the last three months. projectTimeline() turns those into a
// realistic band around the expected line (deviations of independent lines
// add up as a square root, so it's not "every category at its worst at once").
//
// Saved state lives in the data file (data.simulation), so it syncs with the
// file: edits to estimated items (overrides, by each item's stable `key`),
// named scenarios (each a list of your own items), settings (safety buffer,
// savings goal) and monthly forecast snapshots (see PF.insights). Per-device
// view preferences (horizon, which accounts count) stay in localStorage.
PF.simulate = (function () {
  const addMonths = PF.addMonths;
  const round2 = n => Math.round(n * 100) / 100;

  const WINDOW_DAYS = 90;          // history window for averages
  const LUMPY_THRESHOLD = 500;     // a single purchase this big isn't "everyday" spending
  const CYCLE_CLOSE_OFFSET = 2;    // card cycles close ~2 days before the billing day

  // ---- date helpers ------------------------------------------------------
  function currentMonth() { return PF.todayStr().slice(0, 7); }
  function nextMonth() { return addMonths(currentMonth(), 1); }
  function monthDiff(a, b) {
    const [ay, am] = a.split("-").map(Number);
    const [by, bm] = b.split("-").map(Number);
    return (by - ay) * 12 + (bm - am);
  }
  function toDate(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
  function daysBetween(a, b) { return Math.round((toDate(b) - toDate(a)) / 86400000); }
  function addDays(s, n) {
    const d = toDate(s); d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function daysInMonth(month) { const [y, m] = month.split("-").map(Number); return new Date(y, m, 0).getDate(); }
  // Clamped to 28 so every month has the day (chart/calendar labeling only).
  function dateForDay(month, day) { return `${month}-${String(Math.min(28, Math.max(1, day))).padStart(2, "0")}`; }
  function monthLabel(month) {
    const names = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
    const [y, m] = month.split("-").map(Number);
    return `${names[m - 1]} ${y}`;
  }
  function horizonMonths(startMonth, count) {
    const out = [];
    for (let i = 0; i < count; i++) out.push(addMonths(startMonth, i));
    return out;
  }
  function shortDate(s) { const [, m, d] = s.split("-").map(Number); return `${d}/${m}`; }

  // Does item `it` apply in month `m`? One-time: only its own month.
  // Recurring: from its start month on — forever, or for durationMonths.
  function itemAppliesInMonth(it, m) {
    if (!it.recurring) return m === it.month;
    const diff = monthDiff(it.month, m);
    return diff >= 0 && (!it.durationMonths || diff < it.durationMonths);
  }

  // `count` evenly-spaced days within a month, e.g. 4 -> [4, 11, 19, 26].
  function spreadDays(count) {
    const days = [];
    for (let i = 0; i < count; i++) days.push(Math.max(1, Math.round((i + 0.5) * 30 / count)));
    return days;
  }

  function median(arr) {
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }
  const mean = arr => arr.reduce((s, v) => s + v, 0) / (arr.length || 1);
  // Three monthly sums -> expected (mean) with its low/high month.
  function stat(buckets) {
    return { mean: round2(mean(buckets)), lo: round2(Math.min(...buckets)), hi: round2(Math.max(...buckets)) };
  }
  // [low, high] as factors of the expected amount (null when there's no spread).
  function spreadOf(s, expected) {
    const e = expected != null ? expected : s.mean;
    if (!(e > 0)) return null;
    const lo = Math.min(1, s.lo / e), hi = Math.max(1, s.hi / e);
    return lo === 1 && hi === 1 ? null : [round2(lo), round2(hi)];
  }

  // ---- history analysis --------------------------------------------------
  function isAdjustment(t) { return t.isAdjustment || /^התאמת/.test(t.payee || ""); }
  function normPayee(p) { return PF.dedupe ? PF.dedupe.normalizePayee(p) : (p || "").trim().toLowerCase(); }
  function catName(id) { return id ? (PF.categories.byId(id) || {}).name || "?" : "לא מסווג"; }
  function accountName(id) { return (PF.store.data.accounts.find(a => a.id === id) || {}).name || "?"; }
  function shortAccountName(id) { return accountName(id).split(" - ")[0]; }

  function nextBillingDate() { return PF.accounts.nextCardBillingDate(); }

  // Everything the forecast learns from your transactions, in one pass over
  // the 90 days up to `asOf` (default today), split into three 30-day
  // "months" so every average also knows its lowest and highest month.
  function analyzeHistory(asOf) {
    const data = PF.store.data;
    const today = asOf || PF.todayStr();
    const from = addDays(today, -WINDOW_DAYS);
    const inWindow = t => t.date > from && t.date <= today;
    const bucketOf = t => Math.min(2, Math.floor(daysBetween(t.date, today) / 30));
    const bank = data.accounts.find(a => a.type === "bank") || data.accounts[0];
    const zero = () => [0, 0, 0];

    // Expenses that describe ongoing spending — not adjustments, loan
    // payments (modeled per loan), installments (modeled per plan) or
    // household purchases (the joint account covers those now; see
    // js/household.js).
    const isHousehold = t => !!(PF.household && PF.household.isHousehold(t));
    // The joint app also leaves out rows it forecasts its own way (Dolly,
    // shared purchases paid privately — see PF.joint.excludeFromAverages).
    const excluded = t => !!(PF.profile.excludeFromAverages && PF.profile.excludeFromAverages(t));
    const spend = data.transactions.filter(t => t.type === "expense" && inWindow(t) &&
      !isAdjustment(t) && !t.loanId && !t.installmentTotal && !isHousehold(t) && !excluded(t));
    const householdRows = data.transactions.filter(t => inWindow(t) && isHousehold(t));

    // Fixed: present in all three 30-day windows with totals within 1.5x of
    // each other, or in two of them with near-identical totals (a new
    // subscription) — so irregular one-offs from the same payee (e.g. two
    // different semester fees) don't pass as a monthly charge.
    const groups = {};
    spend.forEach(t => {
      const onCard = PF.transactions.isCardRow(t);
      const key = (onCard ? "card" : t.accountId) + "|" + normPayee(t.payee);
      const g = groups[key] = groups[key] || { key, onCard, accountId: t.accountId, sums: zero(), rows: [] };
      g.sums[bucketOf(t)] += t.amount;
      g.rows.push(t);
    });
    const fixed = Object.values(groups).filter(g => {
      const present = g.sums.filter(s => s > 0);
      if (present.length < 2) return false;
      const ratio = Math.max(...present) / Math.min(...present);
      return present.length === 3 ? ratio <= 1.5 : ratio <= 1.1;
    }).map(g => {
      const last = g.rows.slice().sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      return {
        key: g.key, onCard: g.onCard, accountId: g.accountId, payee: last.payee, categoryId: last.categoryId, cardId: last.cardId || null,
        amount: round2(median(g.sums.filter(s => s > 0))), day: Number(last.date.slice(8, 10)), lastDate: last.date,
        count: g.rows.length, perCharge: round2(median(g.rows.map(t => t.amount)))
      };
    });
    const fixedKeys = new Set(fixed.map(f => f.key));
    const fixedKeyOf = t => (PF.transactions.isCardRow(t) ? "card" : t.accountId) + "|" + normPayee(t.payee);
    const isFixed = t => fixedKeys.has(fixedKeyOf(t));

    // Variable card spending per category, big one-offs on cards, and
    // non-card variable spending per account (cash, Bit, direct debits).
    const varCat = {};
    const lumpyB = zero();
    const lumpyRows = [];
    const varPayees = {};
    const varAcc = {};
    spend.filter(t => !isFixed(t)).forEach(t => {
      const b = bucketOf(t);
      if (PF.transactions.isCardRow(t)) {
        if (t.amount >= LUMPY_THRESHOLD) { lumpyB[b] += t.amount; lumpyRows.push(t); return; }
        const k = t.categoryId || "";
        (varCat[k] = varCat[k] || zero())[b] += t.amount;
        (varPayees[k] = varPayees[k] || []).push(t);
      } else {
        if (t.amount >= LUMPY_THRESHOLD) { lumpyB[b] += t.amount; lumpyRows.push(t); return; }
        const k = t.accountId + "|" + (t.categoryId || "");
        const g = varAcc[k] || (varAcc[k] = { accountId: t.accountId, categoryId: t.categoryId || "", buckets: zero() });
        g.buckets[b] += t.amount;
      }
    });
    // Card refunds lower the card bill — net them out of their category.
    data.transactions.filter(t => t.type === "income" && inWindow(t) && PF.transactions.isCardRow(t)).forEach(t => {
      const k = t.categoryId || "";
      if (varCat[k]) { const b = bucketOf(t); varCat[k][b] = Math.max(0, varCat[k][b] - t.amount); }
    });
    const variableByCat = Object.fromEntries(Object.entries(varCat).map(([k, b]) => [k, stat(b)]));
    const cardVarBuckets = [0, 1, 2].map(i => Object.values(varCat).reduce((s, b) => s + b[i], 0));
    const cardVar = stat(cardVarBuckets);
    const variableCardMonthly = cardVar.mean;
    // Spending outside the cards, per account and category. Cash and Bit are
    // only known from when you started logging them, so their average is
    // over that time (at least a month), not the whole 90 days.
    const loggedSince = id => data.transactions.filter(t => t.type === "expense" && t.accountId === id && !isAdjustment(t))
      .reduce((m, t) => (t.date < m ? t.date : m), today);
    const variableOther = Object.values(varAcc).map(g => {
      const acc = data.accounts.find(a => a.id === g.accountId);
      const since = acc && (acc.type === "cash" || acc.type === "bit") ? loggedSince(g.accountId) : null;
      const span = since ? Math.max(30, daysBetween(since, today) + 1) : WINDOW_DAYS;
      if (span >= WINDOW_DAYS) return { accountId: g.accountId, categoryId: g.categoryId, ...stat(g.buckets) };
      const m = round2(g.buckets.reduce((s, v) => s + v, 0) / (span / 30));
      return { accountId: g.accountId, categoryId: g.categoryId, mean: m, lo: m, hi: m, since };
    });
    // Who the money went to, per card category (shown on its row).
    const topPayees = Object.fromEntries(Object.entries(varPayees).map(([k, rows]) => {
      const by = {};
      rows.forEach(t => { by[t.payee] = (by[t.payee] || 0) + t.amount; });
      return [k, Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0])];
    }));

    // Per-category view of ALL regular spending (fixed or not, card or not),
    // with every non-fixed expense ≥ LUMPY_THRESHOLD kept apart — used for
    // "typical month" comparisons (PF.insights).
    const allCat = {};
    const allLumpyB = zero();
    spend.forEach(t => {
      const b = bucketOf(t);
      if (t.amount >= LUMPY_THRESHOLD && !isFixed(t)) { allLumpyB[b] += t.amount; return; }
      const k = t.categoryId || "";
      (allCat[k] = allCat[k] || zero())[b] += t.amount;
    });
    data.transactions.filter(t => t.type === "expense" && inWindow(t) && t.loanId && !isAdjustment(t)).forEach(t => {
      const k = t.categoryId || "";
      (allCat[k] = allCat[k] || zero())[bucketOf(t)] += t.amount;
    });
    data.transactions.filter(t => t.type === "income" && inWindow(t) && PF.transactions.isCardRow(t)).forEach(t => {
      const k = t.categoryId || "";
      if (allCat[k]) { const b = bucketOf(t); allCat[k][b] = Math.max(0, allCat[k][b] - t.amount); }
    });
    const incCat = {};
    data.transactions.filter(t => t.type === "income" && inWindow(t) && !isAdjustment(t) && !PF.transactions.isCardRow(t)).forEach(t => {
      const k = t.categoryId || "";
      (incCat[k] = incCat[k] || zero())[bucketOf(t)] += t.amount;
    });

    // Transfers to people outside your accounts (one-time by nature).
    const external = new Set(data.accounts.filter(a => a.type === "external").map(a => a.id));
    const toOthers = data.transactions.filter(t => t.type === "transfer" && inWindow(t) && external.has(t.toAccountId));

    // Card bills that only exist on the bank statement (no purchase data for
    // that card): non-Cal settlements (e.g. Isracard 7801), and a Cal
    // settlement whose exact amount repeats in 2+ different months.
    const settlements = data.transactions.filter(t => t.cardSettlement && t.fromAccountId && t.date > addDays(today, -100) && t.date <= today);
    const settleFixed = [];
    const byPayee = {};
    // Banks write it "כאל" or 'כא"ל' (Mizrahi): missing the quoted form made
    // Cal's ordinary monthly bill look like an extra fixed charge, on top of
    // the card purchases already forecast.
    const isCal = t => /כאל/.test((t.payee || "").replace(/["'״׳]/g, ""));
    settlements.filter(t => !isCal(t)).forEach(t => { (byPayee[t.payee] = byPayee[t.payee] || []).push(t); });
    Object.entries(byPayee).forEach(([payee, rows]) => {
      const last = rows.slice().sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      settleFixed.push({ key: "settle|" + payee, label: `חיוב ${payee}`, accountId: last.fromAccountId, lastDate: last.date,
        amount: round2(rows.reduce((s, t) => s + t.amount, 0) / rows.length), day: Number(last.date.slice(8, 10)), count: rows.length });
    });
    const byAmount = {};
    settlements.filter(isCal).forEach(t => { (byAmount[t.amount.toFixed(2)] = byAmount[t.amount.toFixed(2)] || []).push(t); });
    Object.entries(byAmount).forEach(([amt, rows]) => {
      if (new Set(rows.map(t => t.date.slice(0, 7))).size < 2) return;
      const last = rows.slice().sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      settleFixed.push({ key: "settle|cal|" + amt, label: "חיוב כאל קבוע (כרטיס בלי פירוט עסקאות)", accountId: last.fromAccountId, lastDate: last.date,
        amount: Number(amt), day: Number(last.date.slice(8, 10)), count: rows.length });
    });

    return {
      today, bank, fixed, fixedKeyOf, isFixed, variableByCat, variableCardMonthly, cardVar, months: WINDOW_DAYS / 30,
      lumpy: stat(lumpyB), lumpyMonthly: stat(lumpyB).mean, lumpyRows,
      variableOther, topPayees,
      byCategory: Object.fromEntries(Object.entries(allCat).map(([k, b]) => [k, stat(b)])),
      lumpyAll: stat(allLumpyB),
      incomeByCategory: Object.fromEntries(Object.entries(incCat).map(([k, b]) => [k, stat(b)])),
      toOthersMonthly: round2(toOthers.reduce((s, t) => s + t.amount, 0) / (WINDOW_DAYS / 30)), toOthers,
      settleFixed,
      // Left out of every average above (see `spend`).
      householdRows, householdMonthly: round2(householdRows.reduce((s, t) => s + t.amount, 0) / (WINDOW_DAYS / 30))
    };
  }

  // The coming card bill: what the card company has already reported
  // (pendingAmount from each card's latest statement import, if it was
  // imported after the last billing day) plus an estimate for the purchases
  // still to come before the cycle closes.
  function cardBillEstimate(history) {
    history = history || analyzeHistory();
    const date = nextBillingDate();
    const lastBilling = PF.accounts.lastCardBillingDate();
    const fresh = PF.store.data.cards.filter(c => c.pendingAmount && (c.pendingAsOf || "") >= lastBilling);
    const known = round2(fresh.reduce((s, c) => s + c.pendingAmount, 0));
    if (!fresh.length) return { date, known: 0, rest: 0, total: 0, asOf: null, cards: [] };
    const asOf = fresh.reduce((m, c) => (c.pendingAsOf > m ? c.pendingAsOf : m), "0000-00-00");
    const close = addDays(date, -CYCLE_CLOSE_OFFSET);
    const daysLeft = Math.max(0, Math.min(30, daysBetween(asOf, close)));
    // Recurring card charges (subscriptions etc.) whose usual day falls
    // between the statement read and the cycle close also land on this bill.
    const daysInWindow = new Set();
    for (let i = 1; i <= daysLeft; i++) daysInWindow.add(Number(addDays(asOf, i).slice(8, 10)));
    const fixedRest = history.fixed.filter(f => f.onCard && daysInWindow.has(f.day)).reduce((s, f) => s + f.amount, 0);
    const varRest = history.variableCardMonthly * daysLeft / 30;
    const rest = round2(varRest + fixedRest);
    return { date, known, rest, varRest: round2(varRest), total: round2(known + rest), asOf, daysLeft,
      cards: fresh.map(c => ({ name: c.name, amount: c.pendingAmount, asOf: c.pendingAsOf })) };
  }

  // Active installment plans and where each one stands at the coming bill.
  // A Cal installment row is dated on the ORIGINAL purchase date, with
  // "payment k of N" in its notes — payment k lands roughly k months after
  // the purchase. The latest imported index is trusted unless it's clearly
  // stale (more than a month behind what the purchase date implies).
  function installmentPlans(billMonth, billKnown) {
    const latestByPlan = {};
    for (const t of PF.store.data.transactions) {
      if (t.type !== "expense" || !t.installmentTotal) continue;
      const key = [t.payee, t.amount, t.installmentTotal].join("|");
      const cur = latestByPlan[key];
      if (!cur || t.installmentIndex > cur.installmentIndex) latestByPlan[key] = t;
    }
    return Object.entries(latestByPlan).map(([key, t]) => {
      const expected = monthDiff(t.date.slice(0, 7), billMonth);
      // Index of the payment inside the coming bill.
      const atBill = billKnown ? Math.max(t.installmentIndex, expected - 1) : Math.max(t.installmentIndex + 1, expected);
      // Payments still to come AFTER what the coming bill already covers.
      const remaining = billKnown ? t.installmentTotal - atBill : t.installmentTotal - atBill + 1;
      return { key, latest: t, nextIndex: billKnown ? atBill + 1 : atBill, remaining };
    }).filter(p => p.remaining > 0);
  }

  // ---- saved state ---------------------------------------------------------
  // In the data file (syncs everywhere): see the header comment.
  function state() {
    const data = PF.store.data;
    const s = data.simulation = data.simulation || {};
    s.overrides = s.overrides || {};
    s.scenarios = s.scenarios || [];
    s.settings = Object.assign({ buffer: 1000, goal: 0 }, s.settings || {});
    s.snapshots = s.snapshots || {};
    s.dismissedAlerts = s.dismissedAlerts || [];
    s.nextId = s.nextId || 1;
    return s;
  }
  function save() { PF.store.touch(); }

  // Per-device view preferences.
  const PREFS_KEY = PF.profile.prefsPrefix + "pf_simulation_prefs_v7";
  const LEGACY_KEY = "pf_simulation_scenario_v6";
  const prefs = { horizon: 3, includeAccountIds: null, activeScenarioId: null };
  let prefsLoaded = false;
  function loadPrefs() {
    if (prefsLoaded) return;
    prefsLoaded = true;
    try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")); } catch (e) { /* ignore */ }
  }
  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* private browsing etc. */ }
  }

  // One-time move of the old browser-only state (v6) into the data file.
  function migrateLegacy() {
    if (PF.isJoint) return; // the old browser-only state belongs to the personal app
    let legacy = null;
    try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || "null"); } catch (e) { /* ignore */ }
    if (!legacy) return;
    const s = state();
    if (legacy.overrides && !Object.keys(s.overrides).length) s.overrides = legacy.overrides;
    if (legacy.custom && legacy.custom.length) {
      const sc = { id: "sc-" + s.nextId++, name: "התרחיש שלי", compare: true, items: [] };
      legacy.custom.forEach(it => sc.items.push({ ...it, id: "c-" + s.nextId++, kind: "custom" }));
      s.scenarios.push(sc);
      prefs.activeScenarioId = sc.id;
    }
    if (legacy.horizon) prefs.horizon = legacy.horizon;
    if (legacy.includeAccountIds) prefs.includeAccountIds = legacy.includeAccountIds;
    savePrefs();
    try { localStorage.removeItem(LEGACY_KEY); } catch (e) { /* ignore */ }
    save();
  }

  // ---- estimates -------------------------------------------------------------
  // Builds every estimated item from the data, then applies your overrides.
  function buildEstimates() {
    const data = PF.store.data;
    const H = analyzeHistory();
    const bank = H.bank;
    const cur = currentMonth();
    const todayDay = Number(H.today.slice(8, 10));
    const bill = cardBillEstimate(H);
    const billMonth = bill.date.slice(0, 7);
    const billKnown = bill.known > 0;
    // Recurring card spending starts with the first bill NOT already covered
    // by the card company's reported figure.
    const cardStart = billKnown ? addMonths(billMonth, 1) : billMonth;
    const out = [];
    const push = (it) => out.push({ included: true, recurring: true, month: cur, ...it });
    const money = n => (PF.ui ? PF.ui.money(n) : String(n));
    const rangeNote = s => (s.lo !== s.hi ? `בין ${money(s.lo)} ל-${money(s.hi)} בחודש` : "");

    // -- income (the personal app's; the joint app's income is your transfers
    // in, added by PF.profile.finalizeEstimates below)
    const catByName = (n, kind) => PF.categories.findByName(n, kind);
    if (!PF.isJoint) {
    const scholarship = catByName("מלגה", "income");
    PF.SCHOLARSHIP_PARTS.forEach(p => push({ key: p.key, kind: "income", type: "income", label: p.label, amount: p.amount, day: p.day,
      accountId: bank.id, categoryId: scholarship && scholarship.id, note: "קבוע" }));

    const workCat = catByName("עבודה באוניברסיטה", "income");
    const workRows = workCat ? data.transactions.filter(t => t.type === "income" && t.categoryId === workCat.id && !isAdjustment(t) &&
      t.date > addDays(H.today, -120) && t.date <= H.today).sort((a, b) => (a.date < b.date ? 1 : -1)) : [];
    // The amount is the expected pay going forward (past payments were
    // lower and aren't representative); the payday and account come from
    // the latest payment.
    const lastWork = workRows.find(t => t.date > addDays(H.today, -75));
    if (PF.UNIVERSITY_WORK_AMOUNT) push({ key: "inc|work", kind: "income", type: "income", label: "עבודה באוניברסיטה",
      amount: PF.UNIVERSITY_WORK_AMOUNT, day: lastWork ? Number(lastWork.date.slice(8, 10)) : 1,
      accountId: lastWork ? lastWork.accountId : bank.id, categoryId: workCat && workCat.id,
      note: `צפי קבוע: בערך ${money(PF.UNIVERSITY_WORK_AMOUNT)} בחודש` + (lastWork ? ` (האחרון: ${money(lastWork.amount)} ב-${shortDate(lastWork.date)})` : "") });

    const tutorCat = catByName("שיעורים פרטיים", "income");
    const tutorRows = tutorCat ? data.transactions.filter(t => t.type === "income" && t.categoryId === tutorCat.id && !isAdjustment(t) &&
      t.date > addDays(H.today, -WINDOW_DAYS) && t.date <= H.today) : [];
    // One row for all tutoring (cash + Bit), at the average monthly rate,
    // paid in weekly parts: the money trickles in, it doesn't land at once. Days before the first logged lesson are missing data, not days
    // without lessons, so the average only counts days since then; each
    // 30-day block with at least 10 covered days gives a low/high month.
    const recentTutor = tutorRows.some(t => t.date > addDays(H.today, -30));
    if (tutorRows.length && recentTutor) {
      const first = tutorRows.reduce((m, t) => (t.date < m ? t.date : m), tutorRows[0].date);
      const covered = Math.min(WINDOW_DAYS, daysBetween(addDays(first, -1), H.today));
      const total = tutorRows.reduce((s, t) => s + t.amount, 0);
      const monthly = total / covered * 30;
      const blocks = [0, 1, 2].map(b => {
        const end = addDays(H.today, -30 * b), start = addDays(end, -30); // block = (start, end]
        const days = Math.min(30, daysBetween(start < addDays(first, -1) ? addDays(first, -1) : start, end));
        const sum = tutorRows.filter(t => t.date > start && t.date <= end).reduce((s, t) => s + t.amount, 0);
        return days >= 10 ? sum / days * 30 : null;
      }).filter(v => v != null);
      const byAcc = {};
      tutorRows.forEach(t => { byAcc[t.accountId] = (byAcc[t.accountId] || 0) + t.amount; });
      const accs = Object.entries(byAcc).sort((a, b) => b[1] - a[1]);
      const split = accs.map(([id, s]) => `${shortAccountName(id)} ${Math.round(s / total * 100)}%`).join(", ");
      const range = blocks.length > 1 ? { lo: Math.min(...blocks), hi: Math.max(...blocks) } : null;
      push({
        key: "inc|tutoring", kind: "income", type: "income", label: "שיעורים פרטיים (מזומן + Bit)",
        amount: round2(monthly), day: 28, occurrencesPerMonth: 4, accountId: accs[0][0], categoryId: tutorCat.id,
        spread: range ? spreadOf(range, monthly) : null,
        note: `ממוצע חודשי מאז ${shortDate(first)} (${tutorRows.length} תשלומים, ${split}); מחולק ל-4 תשלומים לאורך החודש, ל${shortAccountName(accs[0][0])}` +
          (range ? `. בין ${money(range.lo)} ל-${money(range.hi)} בחודש` : "")
      });
    } else {
      const cash = data.accounts.find(a => a.type === "cash") || bank;
      push({ key: "inc|tutoring", kind: "income", type: "income", label: "שיעורים פרטיים (מזומן + Bit)", amount: 1000, day: 28,
        occurrencesPerMonth: 4, accountId: cash.id, categoryId: tutorCat && tutorCat.id, spread: [0.5, 1.5],
        note: "הערכה — אין שיעורים ב-30 הימים האחרונים" });
    }
    } // personal income

    // -- fixed: joint account, loans, statement-only card bills, recurring charges
    const shared = data.accounts.find(a => a.type === "shared_bank");
    if (shared) {
      const lastJoint = data.transactions.filter(t => t.type === "transfer" && t.toAccountId === shared.id && t.fromAccountId === bank.id &&
        t.date > addDays(H.today, -62)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      // Your share as the joint app plans it (PF.jointLink reads its summary);
      // otherwise the last transfer, as before.
      const planned = !PF.isJoint && PF.jointLink ? PF.jointLink.myMonths() : null;
      const paidThisMonth = lastJoint && lastJoint.date.slice(0, 7) === cur;
      if (planned && planned.length) {
        const s = PF.jointLink.fresh();
        const todayDay = Number(H.today.slice(8, 10));
        const label = `העברה ל${shared.name}`;
        const note = `לפי התחזית בחשבון המשותף (עודכן ${shortDate(s.asOf)})`;
        const due = (s.dueNow || {})[PF.jointLink.me()];
        if (due && !paidThisMonth) push({ key: "fix|joint|due", series: "joint", kind: "fixed", type: "transfer", label, amount: due, recurring: false,
          day: Math.min(daysInMonth(cur), Math.max(s.day || 1, todayDay + 1)), fromAccountId: bank.id, toAccountId: shared.id,
          note: `${note} · החלק שלך החודש` });
        const months = planned.filter(m => m.month > cur || (m.month === cur && !paidThisMonth));
        const runs = [];
        // The current month is a run of its own (its day may be moved to tomorrow).
        months.forEach(m => { const r = runs[runs.length - 1]; if (r && r.amount === m.amount && r.start !== cur) r.len++; else runs.push({ start: m.month, amount: m.amount, len: 1 }); });
        runs.forEach((r, i) => {
          if (!r.amount) return;
          push({ key: "fix|joint|" + r.start, series: "joint", kind: "fixed", type: "transfer", label, amount: r.amount, month: r.start,
            durationMonths: i === runs.length - 1 ? undefined : r.len,
            day: r.start === cur ? Math.min(daysInMonth(cur), Math.max(s.day || 1, todayDay + 1)) : (s.day || 1),
            fromAccountId: bank.id, toAccountId: shared.id, note });
        });
      } else if (lastJoint) push({ key: "fix|joint", kind: "fixed", type: "transfer", label: `העברה קבועה ל${shared.name}`,
        amount: lastJoint.amount, day: Number(lastJoint.date.slice(8, 10)), fromAccountId: bank.id, toAccountId: shared.id,
        note: `לפי ההעברה האחרונה (${shortDate(lastJoint.date)})` + (PF.jointLink && PF.jointLink.summary() ? ` · התחזית מהחשבון המשותף ישנה מ-${PF.jointLink.STALE_DAYS} ימים` : "") });
    }

    const loanCat = catByName("הלוואה", "expense");
    PF.loans.all().forEach(loan => {
      const owed = -PF.loans.remaining(loan.id);
      if (owed <= 0.5) return;
      const last = data.transactions.filter(t => t.type === "expense" && t.loanId === loan.id && !isAdjustment(t))
        .sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (!last) return;
      const day = Number(last.date.slice(8, 10));
      const paidThisMonth = last.date.slice(0, 7) === cur;
      const start = !paidThisMonth && todayDay < day ? cur : nextMonth();
      const payments = Math.ceil(owed / last.amount - 0.001);
      push({ key: "fix|loan|" + loan.id, kind: "fixed", type: "expense", label: `הלוואה: ${loan.name}`, amount: last.amount, day,
        month: start, durationMonths: payments, accountId: last.accountId || bank.id, categoryId: loanCat && loanCat.id, loanId: loan.id,
        note: `נותרו ${payments} תשלומים (חוב ${money(owed)})` });
    });

    H.settleFixed.forEach(s => push({ key: "fix|" + s.key, kind: "fixed", type: "expense", label: s.label, amount: s.amount, day: s.day,
      accountId: s.accountId, note: `לפי ${s.count} חיובים אחרונים בדף הבנק` }));

    H.fixed.forEach(f => push({
      key: "fix|" + f.key, kind: "fixed", type: "expense", label: f.payee, amount: f.amount,
      day: f.onCard ? PF.CARD_BILLING_DAY : f.day, month: f.onCard ? cardStart : cur,
      accountId: f.onCard ? bank.id : f.accountId, categoryId: f.categoryId,
      note: (f.onCard ? `בכרטיס · יורד מהבנק ב-${PF.CARD_BILLING_DAY} לחודש הבא` : `ישירות מ${shortAccountName(f.accountId)}`) +
        (f.count > 3 && f.perCharge < f.amount ? ` · ${f.count} חיובים של כ-${money(f.perCharge)} ב-90 יום` : "")
    }));

    // -- the coming card bill
    if (billKnown) {
      push({ key: "card|known", kind: "cardbill", type: "expense", recurring: false, month: billMonth, day: PF.CARD_BILLING_DAY,
        label: `חיוב כרטיסים ${shortDate(bill.date)} — מה שכבר ידוע`, amount: bill.known, accountId: bank.id,
        note: bill.cards.map(c => `${c.name} ${money(c.amount)}`).join(" · ") });
      if (bill.rest > 0) push({ key: "card|rest", kind: "cardbill", type: "expense", recurring: false, month: billMonth, day: PF.CARD_BILLING_DAY,
        label: `חיוב כרטיסים ${shortDate(bill.date)} — המשך המחזור (הערכה)`, amount: bill.rest, accountId: bank.id,
        spread: bill.varRest > 0 ? spreadOf({ lo: bill.rest - bill.varRest * (1 - H.cardVar.lo / (H.cardVar.mean || 1)),
          hi: bill.rest + bill.varRest * (H.cardVar.hi / (H.cardVar.mean || 1) - 1) }, bill.rest) : null,
        note: `${bill.daysLeft} ימים עד סגירת המחזור × קצב ההוצאות השוטפות, וחיובים קבועים שנופלים בימים האלה` });
    }

    // -- installments
    installmentPlans(billMonth, billKnown).forEach(p => push({
      key: "inst|" + p.key, kind: "installment", type: "expense",
      label: `${p.latest.payee} (מתשלום ${p.nextIndex} מתוך ${p.latest.installmentTotal})`, amount: p.latest.amount,
      day: PF.CARD_BILLING_DAY, month: cardStart, durationMonths: p.remaining, accountId: bank.id, categoryId: p.latest.categoryId,
      note: `נותרו ${p.remaining} תשלומים אחרי החיוב הקרוב`
    }));

    // -- variable card spending per category, billed on the 10th
    Object.entries(H.variableByCat).filter(([, s]) => s.mean >= 1)
      .sort((a, b) => b[1].mean - a[1].mean).forEach(([catId, s]) => push({
        key: "var|" + catId, kind: "expense", type: "expense", label: catName(catId), amount: s.mean,
        day: PF.CARD_BILLING_DAY, month: cardStart, accountId: bank.id, categoryId: catId || null, spread: spreadOf(s),
        note: `ממוצע 90 יום, בכרטיס. ${rangeNote(s)}` +
          ((H.topPayees[catId] || []).length ? ` · בעיקר: ${H.topPayees[catId].join(", ")}` : "")
      }));
    H.variableOther.filter(s => s.mean >= 1).sort((a, b) => b.mean - a.mean).forEach(s => push({
      key: `var|acc|${s.accountId}|${s.categoryId}`, kind: "expense", type: "expense", label: catName(s.categoryId), amount: s.mean,
      day: 15, accountId: s.accountId, categoryId: s.categoryId || null, spread: spreadOf(s),
      // A row you switched off when an account had a single line stays off.
      included: (state().overrides["var|acc|" + s.accountId] || {}).included !== false,
      note: `${s.since ? "ממוצע מאז " + shortDate(s.since) : "ממוצע 90 יום"}, מ${shortAccountName(s.accountId)}. ${rangeNote(s)}`
    }));
    if (H.lumpy.mean > 0) push({
      key: "lumpy", kind: "lumpy", type: "expense", label: "הוצאות גדולות לא קבועות (ממוצע)", amount: H.lumpy.mean,
      day: PF.CARD_BILLING_DAY, month: cardStart, accountId: bank.id, spread: spreadOf(H.lumpy),
      note: `${rangeNote(H.lumpy)}. ב-90 הימים האחרונים: ` + H.lumpyRows.slice().sort((a, b) => b.amount - a.amount).slice(0, 4)
        .map(t => `${t.payee} ${Math.round(t.amount)}`).join(", ")
    });
    if (H.toOthersMonthly > 0) push({
      key: "others", kind: "lumpy", type: "expense", included: false, label: "העברות חד-פעמיות לאחרים (ממוצע)",
      amount: H.toOthersMonthly, day: 15, accountId: bank.id,
      note: "ב-90 הימים האחרונים: " + H.toOthers.map(t => `${t.payee} ${Math.round(t.amount)}`).join(", ")
    });

    // The joint app swaps in its own rows (Gabbay baseline, Dolly's plan).
    const hookCtx = { H, bill, cardStart, bank, cur, push, money, spreadOf };
    let items = PF.profile.adjustEstimates ? PF.profile.adjustEstimates(out, hookCtx) : out;

    const overrides = state().overrides;
    const finish = it => {
      it.estimated = { ...it };
      const ov = overrides[it.key];
      if (ov) {
        const { included, ...rest } = ov;
        Object.assign(it, it.series ? rest : ov);
        it.edited = isEdited(it);
      }
      // A stepped series (the joint transfer) is switched on or off as one:
      // switching off single steps would drop the transfer from those months.
      const whole = it.series && overrides["series|" + it.series];
      if (whole) it.included = whole.included;
      it.id = it.key;
      // Paid through the monthly card bill rather than directly — the
      // calendar folds these into one "card bill" line per billing day.
      it.viaCard = /^(fix\|card\||card\||inst\||lumpy$)/.test(it.key) || (/^var\|/.test(it.key) && !/^var\|acc\|/.test(it.key));
      return it;
    };
    items.forEach(finish);
    // ...and adds rows that depend on everything else (your transfers in).
    if (PF.profile.finalizeEstimates) items = PF.profile.finalizeEstimates(items, { ...hookCtx, finish });
    return items;
  }

  // ---- public state API ------------------------------------------------------
  let estimates = [];
  // Rebuilds the estimated items from the data; returns them.
  function refresh() {
    loadPrefs();
    migrateLegacy();
    estimates = buildEstimates();
    return estimates;
  }
  function scenarios() { return state().scenarios; }
  function scenarioById(id) { return scenarios().find(s => s.id === id) || null; }
  function activeScenario() { loadPrefs(); return scenarioById(prefs.activeScenarioId); }
  function setActiveScenario(id) { prefs.activeScenarioId = id; savePrefs(); }
  // Estimated items plus the given scenario's own items.
  function itemsFor(scenario) { return scenario ? estimates.concat(scenario.items) : estimates.slice(); }

  // Edit one field of an item: a scenario's own item is edited in place; an
  // estimated item's change is recorded as an override so it survives refresh().
  function setField(it, field, value) {
    it[field] = value;
    if (it.kind !== "custom" && it.key) {
      const s = state();
      const ov = { ...(s.overrides[it.key] || {}), [field]: value };
      // Setting a field back to the estimate isn't an edit.
      if (it.estimated && it.estimated[field] === value) delete ov[field];
      if (Object.keys(ov).length) s.overrides[it.key] = ov; else delete s.overrides[it.key];
      it.edited = isEdited(it);
    }
    save();
  }
  function isEdited(it) {
    const ov = state().overrides[it.key];
    return !!ov && Object.entries(ov).some(([k, v]) => !(it.series && k === "included") && (!it.estimated || it.estimated[k] !== v));
  }
  function setSeriesIncluded(rows, included) {
    const key = "series|" + rows[0].series;
    if (included) delete state().overrides[key]; else state().overrides[key] = { included: false };
    rows.forEach(r => { r.included = included; });
    save();
  }
  function resetItem(it) {
    delete state().overrides[it.key];
    save();
  }
  function resetEstimates() {
    state().overrides = {};
    save();
  }

  function addScenario(name, fromScenario) {
    const s = state();
    const sc = { id: "sc-" + s.nextId++, name: name || `תרחיש ${s.scenarios.length + 1}`, compare: true, items: [] };
    if (fromScenario) sc.items = fromScenario.items.map(it => ({ ...it, id: "c-" + s.nextId++ }));
    s.scenarios.push(sc);
    save();
    setActiveScenario(sc.id);
    return sc;
  }
  function renameScenario(sc, name) { sc.name = name; save(); }
  function deleteScenario(sc) {
    const s = state();
    s.scenarios = s.scenarios.filter(x => x !== sc);
    if (prefs.activeScenarioId === sc.id) setActiveScenario(null);
    save();
  }
  function addItem(sc, item) {
    const s = state();
    sc.items.push({ id: "c-" + s.nextId++, kind: "custom", included: true, recurring: false, month: nextMonth(), day: 1, ...item });
    save();
  }
  function removeItem(sc, it) {
    sc.items = sc.items.filter(x => x !== it);
    save();
  }
  function settings() { return state().settings; }
  function setSetting(key, value) { state().settings[key] = value; save(); }

  // ---- projection ------------------------------------------------------------
  function currentBalances() {
    const map = {};
    for (const acc of PF.store.data.accounts) map[acc.id] = PF.accounts.balance(acc.id);
    return map;
  }

  function applyItem(balances, it, amount) {
    if (it.type === "income") balances[it.accountId] = (balances[it.accountId] || 0) + amount;
    else if (it.type === "expense") balances[it.accountId] = (balances[it.accountId] || 0) - amount;
    else if (it.type === "transfer") {
      balances[it.fromAccountId] = (balances[it.fromAccountId] || 0) - amount;
      balances[it.toAccountId] = (balances[it.toAccountId] || 0) + amount;
    }
  }

  // Walks from TODAY through the end of the current month and then `count`
  // more months, applying items in day order (so a card bill on the 10th
  // only meets the income that has landed by the 10th). In the current month
  // only days after today are applied — earlier ones already happened and are
  // part of today's balances.
  // Returns: months, end-of-month snapshots (with a realistic low/high), the
  // lowest liquid point per month, the first day any real account goes
  // negative, an event trace (one point per item occurrence, with the bank
  // and liquid balance after it, each with its band), per-month flows split
  // into estimates vs. your own scenario items, and the lowest bank point
  // (expected, and at the bottom of the band).
  function projectTimeline(items, count, includeAccountIds) {
    const data = PF.store.data;
    const months = horizonMonths(currentMonth(), count + 1);
    const today = PF.todayStr();
    const todayDay = Number(today.slice(8, 10));
    const balances = currentBalances();
    const bank = data.accounts.find(a => a.type === "bank") || data.accounts[0];
    const liquidIds = includeAccountIds || data.accounts.filter(a => !PF.accounts.EXCLUDED_FROM_TOTAL.includes(a.type)).map(a => a.id);
    const liquidSet = new Set(liquidIds);
    const liquidNow = () => round2(liquidIds.reduce((s, id) => s + (balances[id] || 0), 0));
    // "private" (joint app): what each of you paid privately — a ledger of
    // who owes whom, not money that can run out.
    const NOT_A_REAL_PROBLEM = ["external", "private"];
    let firstProblem = null;
    const checkNegative = (m, day) => {
      if (firstProblem) return;
      const neg = data.accounts.find(a => !NOT_A_REAL_PROBLEM.includes(a.type) && round2(balances[a.id] || 0) < 0);
      if (neg) firstProblem = { month: m, day, account: neg, balance: round2(balances[neg.id] || 0) };
    };
    // Squared deviations (worse / better than expected), for the band.
    const sq = { liqWorse: 0, liqBetter: 0, bankWorse: 0, bankBetter: 0 };
    const band = () => ({
      lo: round2(liquidNow() - Math.sqrt(sq.liqWorse)), hi: round2(liquidNow() + Math.sqrt(sq.liqBetter)),
      bankLo: round2((balances[bank.id] || 0) - Math.sqrt(sq.bankWorse)), bankHi: round2((balances[bank.id] || 0) + Math.sqrt(sq.bankBetter))
    });
    const start = { date: today, value: liquidNow(), bank: round2(balances[bank.id] || 0), ...band() };
    const trace = [start];
    const timeline = [], monthMinLiquid = [], flows = [];
    let minBank = { value: start.bank, date: today };
    let minBankLo = { value: start.bank, date: today };
    let minLiquid = { value: start.value, date: today };
    checkNegative(months[0], todayDay);

    months.forEach((m, mi) => {
      const occ = [];
      items.filter(it => it.included && it.amount && itemAppliesInMonth(it, m)).forEach(it => {
        const n = it.occurrencesPerMonth > 1 ? it.occurrencesPerMonth : 1;
        const days = n === 1 ? [it.day || 1] : spreadDays(n);
        const amount = n === 1 ? it.amount : round2(it.amount / n);
        days.forEach(day => { if (mi > 0 || day > todayDay) occ.push({ it, day, amount }); });
      });
      // Within a day, card-billed items come last so they form one card-bill block.
      occ.sort((a, b) => a.day - b.day || (a.it.viaCard ? 1 : 0) - (b.it.viaCard ? 1 : 0));
      const flow = { month: m, income: 0, expense: 0, transfer: 0, customIncome: 0, customExpense: 0, customTransfer: 0, oneOffIn: 0, oneOffOut: 0 };
      let monthMin = { value: liquidNow(), day: 0 };
      occ.forEach(({ it, day, amount }) => {
        applyItem(balances, it, amount);
        const custom = it.kind === "custom";
        const t = it.type === "income" ? "income" : it.type === "expense" ? "expense" : "transfer";
        // A transfer only counts as money "going out" if it leaves the
        // accounts you're looking at (e.g. bank → joint account).
        if (t !== "transfer" || (liquidSet.has(it.fromAccountId) && !liquidSet.has(it.toAccountId))) {
          flow[custom ? "custom" + t[0].toUpperCase() + t.slice(1) : t] += amount;
          // A one-time scenario item isn't part of "a normal month".
          if (custom && !it.recurring) flow[t === "income" ? "oneOffIn" : "oneOffOut"] += amount;
        }
        if (it.spread && t !== "transfer") {
          const [lo, hi] = it.spread;
          const worse = t === "expense" ? amount * (hi - 1) : amount * (1 - lo);
          const better = t === "expense" ? amount * (1 - lo) : amount * (hi - 1);
          if (liquidSet.has(it.accountId)) { sq.liqWorse += worse * worse; sq.liqBetter += better * better; }
          if (it.accountId === bank.id) { sq.bankWorse += worse * worse; sq.bankBetter += better * better; }
        }
        const value = liquidNow();
        if (value < monthMin.value) monthMin = { value, day };
        const bankVal = round2(balances[bank.id] || 0);
        const date = dateForDay(m, day);
        const b = band();
        if (bankVal < minBank.value) minBank = { value: bankVal, date };
        if (b.bankLo < minBankLo.value) minBankLo = { value: b.bankLo, date };
        if (value < minLiquid.value) minLiquid = { value, date };
        checkNegative(m, day);
        trace.push({ date, value, bank: bankVal, ...b, label: it.label, type: it.type, amount, kind: it.kind, viaCard: !!it.viaCard,
          accountId: it.accountId, fromAccountId: it.fromAccountId, toAccountId: it.toAccountId });
      });
      for (const id in balances) balances[id] = round2(balances[id]);
      Object.keys(flow).forEach(k => { if (k !== "month") flow[k] = round2(flow[k]); });
      const b = band();
      timeline.push({ month: m, balances: { ...balances }, liquid: liquidNow(), liquidLo: b.lo, liquidHi: b.hi });
      monthMinLiquid.push(monthMin);
      flows.push(flow);
    });
    return { months, timeline, firstProblem, monthMinLiquid, dailyTrace: trace, flows, minBank, minBankLo, minLiquid, bankId: bank.id, liquidIds };
  }

  // What a normal month looks like, from the items themselves (not from the
  // projected months, which also carry one-offs like the coming card bill):
  //   - routine: every recurring line except the big irregular expenses,
  //     with temporary payments (loan, installments) listed with their end;
  //     a payment that ends within two months isn't part of "normal";
  //   - irregular: the big-expenses average, kept apart — it's real money,
  //     but much of it is yearly or per-semester, not monthly.
  // Only money in and out of the counted accounts (`liquidIds`) counts.
  function routineMonth(items, liquidIds) {
    const liquid = new Set(liquidIds);
    const effect = it => {
      if (it.type === "income") return liquid.has(it.accountId) ? it.amount : 0;
      if (it.type === "expense") return liquid.has(it.accountId) ? -it.amount : 0;
      const from = liquid.has(it.fromAccountId), to = liquid.has(it.toAccountId);
      return from && !to ? -it.amount : !from && to ? it.amount : 0;
    };
    const endOf = it => addMonths(it.month, it.durationMonths - 1);
    const soon = addMonths(currentMonth(), 2);
    // Of a stepped series (the joint transfer), only the lasting step counts.
    const active = items.filter(it => it.included && it.amount && it.recurring !== false && it.kind !== "cardbill" &&
      !(it.series && it.durationMonths));
    const endingSoon = it => it.kind !== "lumpy" && it.durationMonths && endOf(it) <= soon;
    const regular = active.filter(it => it.kind !== "lumpy" && !endingSoon(it));
    const irregularItems = active.filter(it => it.kind === "lumpy");
    const income = round2(regular.reduce((s, it) => s + Math.max(0, effect(it)), 0));
    const out = round2(-regular.reduce((s, it) => s + Math.min(0, effect(it)), 0));
    const net = round2(income - out);
    const temporary = regular.filter(it => it.durationMonths && effect(it))
      .map(it => ({ label: it.label.replace(/ \(מתשלום.*\)$/, ""), amount: round2(-effect(it)), end: endOf(it) }))
      .sort((a, b) => (a.end < b.end ? -1 : 1));
    const irregular = round2(-irregularItems.reduce((s, it) => s + effect(it), 0));
    return {
      income, out, net, temporary,
      afterTemporary: round2(net + temporary.reduce((s, t) => s + t.amount, 0)),
      endingSoon: active.filter(endingSoon).map(it => ({ label: it.label.replace(/ \(מתשלום.*\)$/, ""), amount: it.amount, end: endOf(it) })),
      irregular, irregularItems, withIrregular: round2(net - irregular)
    };
  }

  // Plain answers from a projection: a normal month (routine, and with the
  // big irregular expenses), how much can be spent now beyond the plan while
  // staying above the safety buffer, and how long until the savings goal
  // (at the pace that includes the irregular expenses, to be safe).
  function answers(result, items) {
    const { dailyTrace, timeline } = result;
    const set = settings();
    const routine = routineMonth(items || itemsFor(null), result.liquidIds);
    const monthNet = routine.withIrregular;
    const now = dailyTrace[0].value;
    // Extra spending today lowers every later point by the same amount.
    const lowest = dailyTrace.reduce((m, p) => (p.value < m.value ? p : m), dailyTrace[0]);
    const lowestLo = dailyTrace.reduce((m, p) => (p.lo < m.lo ? p : m), dailyTrace[0]);
    const safeToSpend = round2(Math.max(0, lowest.value - set.buffer));
    let goal = null;
    if (set.goal > 0) {
      const end = timeline[timeline.length - 1].liquid;
      if (now >= set.goal) goal = { reached: true };
      else if (monthNet <= 0) goal = { reached: false, months: null, gapPerMonth: round2(-monthNet) };
      else goal = { reached: false, months: Math.ceil((set.goal - now) / monthNet), end };
    }
    return { routine, monthNet, now, lowest, lowestLo, safeToSpend, goal, buffer: set.buffer };
  }

  return {
    currentMonth, nextMonth, addMonths, addDays, daysBetween, daysInMonth, monthLabel, horizonMonths, monthDiff,
    itemAppliesInMonth, shortDate, isAdjustment, normPayee, catName,
    analyzeHistory, cardBillEstimate, installmentPlans, currentBalances, projectTimeline, answers, routineMonth,
    refresh, itemsFor, setField, setSeriesIncluded, resetItem, resetEstimates, state, save, prefs, savePrefs, loadPrefs,
    scenarios, scenarioById, activeScenario, setActiveScenario, addScenario, renameScenario, deleteScenario, addItem, removeItem,
    settings, setSetting,
    LUMPY_THRESHOLD
  };
})();
