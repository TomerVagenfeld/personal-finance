window.PF = window.PF || {};

// Forecast ("what if") engine. Nothing here touches real data — it's a pure
// calculation over your current balances plus a list of expected items.
//
// How the expected items are built (rebuilt from your real data on every
// render, so a new import is reflected right away):
//   - income: scholarship (fixed 3,000 on the 1st + 4,500 on the 10th), the
//     latest university-work payment, tutoring from the last 30 days split by
//     the account it was paid into (cash / Bit);
//   - fixed: anything charged in at least 2 of the last three 30-day windows
//     at a similar amount (insurance, subscriptions, שרי...), the monthly
//     transfer to the joint account, each loan until it's paid off, and card
//     bills that only appear on the bank statement (no purchase data);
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
// Every seeded item has a stable `key`. Edits you make to a seeded item are
// stored as overrides by that key, so they survive the rebuild; your own
// added scenarios ("custom" items) are stored as-is.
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

  // `count` evenly-spaced days within a month, e.g. 4 -> [6, 11, 17, 22].
  function spreadDays(count) {
    const days = [];
    for (let i = 0; i < count; i++) days.push(Math.max(1, Math.round((i + 1) * 28 / (count + 1))));
    return days;
  }

  function median(arr) {
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  // ---- history analysis --------------------------------------------------
  function isAdjustment(t) { return t.isAdjustment || /^התאמת/.test(t.payee || ""); }
  function normPayee(p) { return PF.dedupe ? PF.dedupe.normalizePayee(p) : (p || "").trim().toLowerCase(); }
  function catName(id) { return id ? (PF.categories.byId(id) || {}).name || "?" : "לא מסווג"; }
  function accountName(id) { return (PF.store.data.accounts.find(a => a.id === id) || {}).name || "?"; }

  function nextBillingDate() { return PF.accounts.nextCardBillingDate(); }

  // Everything the forecast learns from your transactions, in one pass.
  function analyzeHistory() {
    const data = PF.store.data;
    const today = PF.todayStr();
    const from = addDays(today, -WINDOW_DAYS);
    const inWindow = t => t.date > from && t.date <= today;
    const bank = data.accounts.find(a => a.type === "bank") || data.accounts[0];

    // Expenses that describe ongoing spending — not adjustments, loan
    // payments (modeled per loan) or installments (modeled per plan).
    const spend = data.transactions.filter(t => t.type === "expense" && inWindow(t) &&
      !isAdjustment(t) && !t.loanId && !t.installmentTotal);

    // Fixed: present in all three 30-day windows with totals within 1.5x of
    // each other, or in two of them with near-identical totals (a new
    // subscription) — so irregular one-offs from the same payee (e.g. two
    // different semester fees) don't pass as a monthly charge.
    const groups = {};
    spend.forEach(t => {
      const onCard = PF.transactions.isCardRow(t);
      const key = (onCard ? "card" : t.accountId) + "|" + normPayee(t.payee);
      const bucket = Math.min(2, Math.floor(daysBetween(t.date, today) / 30));
      const g = groups[key] = groups[key] || { key, onCard, accountId: t.accountId, sums: [0, 0, 0], rows: [] };
      g.sums[bucket] += t.amount;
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
        key: g.key, onCard: g.onCard, accountId: g.accountId, payee: last.payee, categoryId: last.categoryId,
        amount: round2(median(g.sums.filter(s => s > 0))), day: Number(last.date.slice(8, 10)), lastDate: last.date
      };
    });
    const fixedKeys = new Set(fixed.map(f => f.key));
    const isFixed = t => fixedKeys.has((PF.transactions.isCardRow(t) ? "card" : t.accountId) + "|" + normPayee(t.payee));

    // Variable card spending per category, and big one-offs on cards.
    const variableByCat = {};
    let lumpySum = 0;
    const lumpyRows = [];
    // Non-card variable spending, per account (cash, Bit, direct bank debits).
    const variableByAccount = {};
    spend.filter(t => !isFixed(t)).forEach(t => {
      if (PF.transactions.isCardRow(t)) {
        if (t.amount >= LUMPY_THRESHOLD) { lumpySum += t.amount; lumpyRows.push(t); return; }
        const k = t.categoryId || "";
        variableByCat[k] = (variableByCat[k] || 0) + t.amount;
      } else {
        variableByAccount[t.accountId] = (variableByAccount[t.accountId] || 0) + t.amount;
      }
    });
    // Card refunds lower the card bill — net them out of their category.
    data.transactions.filter(t => t.type === "income" && inWindow(t) && PF.transactions.isCardRow(t)).forEach(t => {
      const k = t.categoryId || "";
      if (variableByCat[k]) variableByCat[k] = Math.max(0, variableByCat[k] - t.amount);
    });
    const months = WINDOW_DAYS / 30;
    const variableCardMonthly = round2(Object.values(variableByCat).reduce((s, v) => s + v, 0) / months);

    // Transfers to people outside your accounts (one-time by nature).
    const external = new Set(data.accounts.filter(a => a.type === "external").map(a => a.id));
    const toOthers = data.transactions.filter(t => t.type === "transfer" && inWindow(t) && external.has(t.toAccountId));

    // Card bills that only exist on the bank statement (no purchase data for
    // that card): non-Cal settlements (e.g. Isracard 7801), and a Cal
    // settlement whose exact amount repeats in 2+ different months.
    const settlements = data.transactions.filter(t => t.cardSettlement && t.fromAccountId && t.date > addDays(today, -100) && t.date <= today);
    const settleFixed = [];
    const byPayee = {};
    settlements.filter(t => !/כאל/.test(t.payee || "")).forEach(t => { (byPayee[t.payee] = byPayee[t.payee] || []).push(t); });
    Object.entries(byPayee).forEach(([payee, rows]) => {
      const last = rows.slice().sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      settleFixed.push({ key: "settle|" + payee, label: `חיוב ${payee}`, accountId: last.fromAccountId,
        amount: round2(rows.reduce((s, t) => s + t.amount, 0) / rows.length), day: Number(last.date.slice(8, 10)), count: rows.length });
    });
    const byAmount = {};
    settlements.filter(t => /כאל/.test(t.payee || "")).forEach(t => { (byAmount[t.amount.toFixed(2)] = byAmount[t.amount.toFixed(2)] || []).push(t); });
    Object.entries(byAmount).forEach(([amt, rows]) => {
      if (new Set(rows.map(t => t.date.slice(0, 7))).size < 2) return;
      const last = rows.slice().sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      settleFixed.push({ key: "settle|cal|" + amt, label: "חיוב כאל קבוע (כרטיס בלי פירוט עסקאות)", accountId: last.fromAccountId,
        amount: Number(amt), day: Number(last.date.slice(8, 10)), count: rows.length });
    });

    return {
      today, bank, fixed, variableByCat, variableCardMonthly, months,
      lumpyMonthly: round2(lumpySum / months), lumpyRows,
      variableByAccount: Object.fromEntries(Object.entries(variableByAccount).map(([k, v]) => [k, round2(v / months)])),
      toOthersMonthly: round2(toOthers.reduce((s, t) => s + t.amount, 0) / months), toOthers,
      settleFixed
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
    const rest = round2(history.variableCardMonthly * daysLeft / 30 + fixedRest);
    return { date, known, rest, total: round2(known + rest), asOf, daysLeft,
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

  // ---- scenario state ----------------------------------------------------
  // v6: items are rebuilt from data on every render; only custom items and
  // per-key overrides are persisted.
  const STORAGE_KEY = "pf_simulation_scenario_v6";
  const scenario = { items: [], custom: [], overrides: {}, nextId: 1, horizon: 3, includeAccountIds: null, loaded: false };

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        custom: scenario.custom, overrides: scenario.overrides, nextId: scenario.nextId,
        horizon: scenario.horizon, includeAccountIds: scenario.includeAccountIds
      }));
    } catch (e) { /* private browsing etc. — just skip persisting */ }
  }

  function loadPersisted() {
    if (scenario.loaded) return;
    scenario.loaded = true;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (!saved) return;
      ["custom", "overrides", "nextId", "horizon", "includeAccountIds"].forEach(k => { if (saved[k] != null) scenario[k] = saved[k]; });
    } catch (e) { /* ignore a corrupt entry */ }
  }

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

    // -- income
    const catByName = (n, kind) => PF.categories.findByName(n, kind);
    const scholarship = catByName("מלגה", "income");
    push({ key: "inc|scholarship-a", kind: "income", type: "income", label: "מלגה (חלק א')", amount: 3000, day: 1,
      accountId: bank.id, categoryId: scholarship && scholarship.id, note: "קבוע" });
    push({ key: "inc|scholarship-b", kind: "income", type: "income", label: "מלגה (חלק ב')", amount: 4500, day: PF.CARD_BILLING_DAY,
      accountId: bank.id, categoryId: scholarship && scholarship.id, note: "קבוע" });

    const workCat = catByName("עבודה באוניברסיטה", "income");
    const lastWork = workCat && data.transactions.filter(t => t.type === "income" && t.categoryId === workCat.id && !isAdjustment(t) &&
      t.date > addDays(H.today, -75)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    push({ key: "inc|work", kind: "income", type: "income", label: "עבודה באוניברסיטה",
      amount: lastWork ? lastWork.amount : 3000, day: lastWork ? Number(lastWork.date.slice(8, 10)) : 1,
      accountId: lastWork ? lastWork.accountId : bank.id, categoryId: workCat && workCat.id,
      note: lastWork ? `לפי התשלום האחרון (${shortDate(lastWork.date)})` : "הערכה — אין עדיין תשלום אחרון" });

    const tutorCat = catByName("שיעורים פרטיים", "income");
    const tutoring = tutorCat ? data.transactions.filter(t => t.type === "income" && t.categoryId === tutorCat.id && !isAdjustment(t) &&
      t.date > addDays(H.today, -30) && t.date <= H.today) : [];
    const tutorByAcc = {};
    tutoring.forEach(t => { const a = tutorByAcc[t.accountId] = tutorByAcc[t.accountId] || { sum: 0, n: 0 }; a.sum += t.amount; a.n++; });
    if (Object.keys(tutorByAcc).length) {
      Object.entries(tutorByAcc).forEach(([accId, a]) => push({
        key: "inc|tutoring|" + accId, kind: "income", type: "income", label: `שיעורים פרטיים (${accountName(accId)})`,
        amount: round2(a.sum), day: 15, occurrencesPerMonth: Math.min(12, Math.max(1, a.n)),
        accountId: accId, categoryId: tutorCat.id, note: `לפי 30 הימים האחרונים (${a.n} תשלומים)`
      }));
    } else {
      const cash = data.accounts.find(a => a.type === "cash") || bank;
      push({ key: "inc|tutoring|default", kind: "income", type: "income", label: "שיעורים פרטיים", amount: 1000, day: 15,
        occurrencesPerMonth: 8, accountId: cash.id, categoryId: tutorCat && tutorCat.id, note: "הערכה — אין שיעורים ב-30 הימים האחרונים" });
    }

    // -- fixed: joint account, loans, statement-only card bills, recurring charges
    const shared = data.accounts.find(a => a.type === "shared_bank");
    if (shared) {
      const lastJoint = data.transactions.filter(t => t.type === "transfer" && t.toAccountId === shared.id && t.fromAccountId === bank.id &&
        t.date > addDays(H.today, -62)).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      if (lastJoint) push({ key: "fix|joint", kind: "fixed", type: "transfer", label: `העברה קבועה ל${shared.name}`,
        amount: lastJoint.amount, day: Number(lastJoint.date.slice(8, 10)), fromAccountId: bank.id, toAccountId: shared.id,
        note: `לפי ההעברה האחרונה (${shortDate(lastJoint.date)})` });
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
        note: `נותרו ${payments} תשלומים (חוב ${PF.ui ? PF.ui.money(owed) : owed})` });
    });

    H.settleFixed.forEach(s => push({ key: "fix|" + s.key, kind: "fixed", type: "expense", label: s.label, amount: s.amount, day: s.day,
      accountId: s.accountId, note: `לפי ${s.count} חיובים אחרונים בדף הבנק` }));

    H.fixed.forEach(f => push({
      key: "fix|" + f.key, kind: "fixed", type: "expense", label: f.payee, amount: f.amount,
      day: f.onCard ? PF.CARD_BILLING_DAY : f.day, month: f.onCard ? cardStart : cur,
      accountId: f.onCard ? bank.id : f.accountId, categoryId: f.categoryId,
      note: f.onCard ? `בכרטיס · יורד מהבנק ב-${PF.CARD_BILLING_DAY} לחודש הבא` : `ישירות מ${accountName(f.accountId)}`
    }));

    // -- the coming card bill
    if (billKnown) {
      push({ key: "card|known", kind: "cardbill", type: "expense", recurring: false, month: billMonth, day: PF.CARD_BILLING_DAY,
        label: `חיוב כרטיסים ${shortDate(bill.date)} — מה שכבר ידוע`, amount: bill.known, accountId: bank.id,
        note: bill.cards.map(c => `${c.name} ${PF.ui ? PF.ui.money(c.amount) : c.amount}`).join(" · ") });
      if (bill.rest > 0) push({ key: "card|rest", kind: "cardbill", type: "expense", recurring: false, month: billMonth, day: PF.CARD_BILLING_DAY,
        label: `חיוב כרטיסים ${shortDate(bill.date)} — המשך המחזור (הערכה)`, amount: bill.rest, accountId: bank.id,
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
    Object.entries(H.variableByCat).map(([k, sum]) => [k, round2(sum / H.months)]).filter(([, v]) => v >= 1)
      .sort((a, b) => b[1] - a[1]).forEach(([catId, monthly]) => push({
        key: "var|" + catId, kind: "expense", type: "expense", label: catName(catId), amount: monthly,
        day: PF.CARD_BILLING_DAY, month: cardStart, accountId: bank.id, categoryId: catId || null,
        note: "ממוצע 90 יום, בכרטיס"
      }));
    Object.entries(H.variableByAccount).filter(([, v]) => v >= 1).forEach(([accId, monthly]) => push({
      key: "var|acc|" + accId, kind: "expense", type: "expense", label: `הוצאות שוטפות מ${accountName(accId)}`, amount: monthly,
      day: 15, accountId: accId, note: "ממוצע 90 יום, לא בכרטיס"
    }));
    if (H.lumpyMonthly > 0) push({
      key: "lumpy", kind: "lumpy", type: "expense", label: "הוצאות גדולות לא קבועות (ממוצע)", amount: H.lumpyMonthly,
      day: PF.CARD_BILLING_DAY, month: cardStart, accountId: bank.id,
      note: "ב-90 הימים האחרונים: " + H.lumpyRows.slice().sort((a, b) => b.amount - a.amount).slice(0, 4)
        .map(t => `${t.payee} ${Math.round(t.amount)}`).join(", ")
    });
    if (H.toOthersMonthly > 0) push({
      key: "others", kind: "lumpy", type: "expense", included: false, label: "העברות חד-פעמיות לאחרים (ממוצע)",
      amount: H.toOthersMonthly, day: 15, accountId: bank.id,
      note: "ב-90 הימים האחרונים: " + H.toOthers.map(t => `${t.payee} ${Math.round(t.amount)}`).join(", ")
    });

    out.forEach(it => {
      const ov = scenario.overrides[it.key];
      if (ov) Object.assign(it, ov);
      it.id = it.key;
      // Paid through the monthly card bill rather than directly — the
      // calendar folds these into one "card bill" line per billing day.
      it.viaCard = /^(fix\|card\||card\||inst\||lumpy$)/.test(it.key) || (/^var\|/.test(it.key) && !/^var\|acc\|/.test(it.key));
    });
    return out;
  }

  // Rebuilds scenario.items (estimates + your custom items) from the data.
  function refresh() {
    loadPersisted();
    scenario.items = buildEstimates().concat(scenario.custom);
    return scenario.items;
  }

  // Edit one field of an item: custom items are edited in place; a seeded
  // item's change is also recorded as an override so it survives refresh().
  function setField(it, field, value) {
    it[field] = value;
    if (it.key && it.kind !== "custom") {
      scenario.overrides[it.key] = { ...(scenario.overrides[it.key] || {}), [field]: value };
    }
    persist();
  }

  function resetScenario() {
    scenario.custom = [];
    scenario.overrides = {};
    scenario.nextId = 1;
    scenario.horizon = 3;
    scenario.includeAccountIds = null;
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  }

  function addCustomItem(item) {
    scenario.custom.push({
      id: "custom-" + scenario.nextId++, kind: "custom", included: true,
      recurring: false, month: nextMonth(), day: 1, ...item
    });
    persist();
  }

  function removeItem(it) {
    const idx = scenario.custom.indexOf(it);
    if (idx >= 0) scenario.custom.splice(idx, 1);
    persist();
  }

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
  // Returns: months, end-of-month snapshots, the lowest liquid point per
  // month, the first day any real account goes negative, an event trace
  // (one point per item occurrence, with the bank and liquid balance after
  // it), and per-month flows split into estimates vs. your own scenarios.
  function projectTimeline(items, count, includeAccountIds) {
    const data = PF.store.data;
    const months = horizonMonths(currentMonth(), count + 1);
    const today = PF.todayStr();
    const todayDay = Number(today.slice(8, 10));
    const balances = currentBalances();
    const bank = data.accounts.find(a => a.type === "bank") || data.accounts[0];
    const liquidIds = includeAccountIds || data.accounts.filter(a => !PF.accounts.EXCLUDED_FROM_TOTAL.includes(a.type)).map(a => a.id);
    const liquidNow = () => round2(liquidIds.reduce((s, id) => s + (balances[id] || 0), 0));
    const NOT_A_REAL_PROBLEM = ["external"];
    let firstProblem = null;
    const checkNegative = (m, day) => {
      if (firstProblem) return;
      const neg = data.accounts.find(a => !NOT_A_REAL_PROBLEM.includes(a.type) && round2(balances[a.id] || 0) < 0);
      if (neg) firstProblem = { month: m, day, account: neg, balance: round2(balances[neg.id] || 0) };
    };
    const trace = [{ date: today, value: liquidNow(), bank: round2(balances[bank.id] || 0) }];
    const timeline = [], monthMinLiquid = [], flows = [];
    let minBank = { value: round2(balances[bank.id] || 0), date: today };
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
      const flow = { month: m, income: 0, expense: 0, transfer: 0, customIncome: 0, customExpense: 0, customTransfer: 0 };
      let minLiquid = { value: liquidNow(), day: 0 };
      occ.forEach(({ it, day, amount }) => {
        applyItem(balances, it, amount);
        const custom = it.kind === "custom";
        const t = it.type === "income" ? "income" : it.type === "expense" ? "expense" : "transfer";
        // A transfer only counts as money "going out" if it leaves the
        // accounts you're looking at (e.g. bank → joint account).
        if (t !== "transfer" || (liquidIds.includes(it.fromAccountId) && !liquidIds.includes(it.toAccountId))) {
          flow[custom ? "custom" + t[0].toUpperCase() + t.slice(1) : t] += amount;
        }
        const value = liquidNow();
        if (value < minLiquid.value) minLiquid = { value, day };
        const bankVal = round2(balances[bank.id] || 0);
        const date = dateForDay(m, day);
        if (bankVal < minBank.value) minBank = { value: bankVal, date };
        checkNegative(m, day);
        trace.push({ date, value, bank: bankVal, label: it.label, type: it.type, amount, kind: it.kind, viaCard: !!it.viaCard,
          accountId: it.accountId, fromAccountId: it.fromAccountId, toAccountId: it.toAccountId });
      });
      for (const id in balances) balances[id] = round2(balances[id]);
      Object.keys(flow).forEach(k => { if (k !== "month") flow[k] = round2(flow[k]); });
      timeline.push({ month: m, balances: { ...balances }, liquid: liquidNow() });
      monthMinLiquid.push(minLiquid);
      flows.push(flow);
    });
    return { months, timeline, firstProblem, monthMinLiquid, dailyTrace: trace, flows, minBank, bankId: bank.id };
  }

  return {
    currentMonth, nextMonth, addMonths, monthLabel, horizonMonths, monthDiff, itemAppliesInMonth, shortDate,
    analyzeHistory, cardBillEstimate, installmentPlans, currentBalances, projectTimeline,
    scenario, refresh, setField, resetScenario, addCustomItem, removeItem, persist,
    LUMPY_THRESHOLD
  };
})();
