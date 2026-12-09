window.PF = window.PF || {};

// Looking back, to learn from what actually happened: where each month's
// money went, how this month is going against a typical month, plan vs.
// actual per month, recurring charges and alerts about new/changed ones,
// and which months/cards are missing data (so you know what to trust).
//
// Everything here is by purchase date (when the money was spent), not by the
// day it left the bank — that's the forecast's job (PF.simulate).
PF.insights = (function () {
  const S = PF.simulate;
  const round2 = n => Math.round(n * 100) / 100;
  const data = () => PF.store.data;
  const monthOf = t => t.date.slice(0, 7);
  const sum = obj => Object.values(obj).reduce((s, v) => s + v, 0);
  const add = (obj, k, v) => { obj[k] = (obj[k] || 0) + v; };

  function lastMonths(n) {
    const cur = S.currentMonth();
    const out = [];
    for (let i = n - 1; i >= 0; i--) out.push(S.addMonths(cur, -i));
    return out;
  }
  function monthEnd(month) { return `${month}-${String(S.daysInMonth(month)).padStart(2, "0")}`; }

  // Liquid total (the same accounts as the headline total) as of a date.
  function liquidAsOf(date) {
    const d = data();
    const ids = new Set(d.accounts.filter(a => !PF.accounts.EXCLUDED_FROM_TOTAL.includes(a.type)).map(a => a.id));
    let total = d.accounts.filter(a => ids.has(a.id)).reduce((s, a) => s + (a.openingBalance || 0), 0);
    for (const t of d.transactions) {
      if (t.date > date || PF.transactions.isCardRow(t)) continue;
      if (t.type === "income" && ids.has(t.accountId)) total += t.amount;
      else if (t.type === "expense" && ids.has(t.accountId)) total -= t.amount;
      else if (t.type === "transfer") {
        if (ids.has(t.fromAccountId)) total -= t.amount;
        if (ids.has(t.toAccountId)) total += t.amount;
      }
    }
    return round2(total);
  }

  // Where an expense belongs in "where did the money go".
  function classify(t, H) {
    if (t.type !== "expense" || S.isAdjustment(t)) return null;
    if (PF.household && PF.household.isHousehold(t)) return "household";
    if (t.installmentTotal) return "installments";
    if (t.loanId || H.isFixed(t)) return "fixed";
    if (t.amount >= S.LUMPY_THRESHOLD) return "big";
    return "everyday";
  }

  // ---- plan vs. actual ---------------------------------------------------------
  // The plan for a month: the snapshot saved at the start of that month if
  // there is one, otherwise what the same averages said the day before the
  // month started ("backtest" — the forecast run as if it were that day).
  function monthPlan(month) {
    const snap = S.state().snapshots[month];
    if (snap) return { ...snap, source: "snapshot" };
    const asOf = S.addDays(`${month}-01`, -1);
    const H = S.analyzeHistory(asOf);
    const historyRows = data().transactions.filter(t => t.type === "expense" && t.date <= asOf && t.date > S.addDays(asOf, -90)).length;
    return {
      source: "backtest", asOf, weak: historyRows < 60,
      expense: Object.fromEntries(Object.entries(H.byCategory).map(([k, s]) => [k, s.mean]).filter(([, v]) => v > 0)),
      lumpy: H.lumpyAll.mean,
      // Expected income comes from the forecast's own income lines (the
      // scholarship, work, tutoring) — known for this month, not for a past
      // month nobody saved a forecast for.
      income: month === S.currentMonth() ? forecastIncome() : null
    };
  }

  // The forecast's monthly income lines, by category.
  function forecastIncome() {
    let items = S.itemsFor(null);
    if (!items.length) items = S.refresh();
    const out = {};
    // Joint: your transfers are one row per run of months with the same
    // amount, so only the run of the current month counts.
    const cur = S.currentMonth();
    items.filter(it => it.kind === "income" && it.included && it.recurring !== false && (!PF.isJoint || S.itemAppliesInMonth(it, cur))).forEach(it => add(out, it.categoryId || "", it.amount));
    return out;
  }

  // What actually happened in a month, in the same shape as the plan.
  function monthActual(month, H) {
    H = H || S.analyzeHistory();
    const expense = {}, income = {};
    let lumpy = 0;
    const lumpyRows = [];
    data().transactions.forEach(t => {
      if (monthOf(t) !== month || S.isAdjustment(t)) return;
      if (t.type === "expense") {
        // Joint: Dolly's one-time costs (buying her, equipment) aren't part
        // of a normal month — the plan leaves them out too.
        if (PF.isJoint && PF.joint.dollyOneTime(t)) return;
        const c = classify(t, H);
        // Same as the plan: installments are planned per plan, household
        // purchases are the joint account's (see js/household.js).
        if (!c || c === "installments" || c === "household") return;
        if (c === "big") { lumpy += t.amount; lumpyRows.push(t); return; }
        add(expense, t.categoryId || "", t.amount);
      } else if (t.type === "income") {
        if (PF.transactions.isCardRow(t)) {
          const k = t.categoryId || "";
          if (expense[k]) expense[k] = Math.max(0, expense[k] - t.amount);
        } else add(income, t.categoryId || "", t.amount);
      }
    });
    return { expense, income, lumpy: round2(lumpy), lumpyRows };
  }

  // The last `n` months (the current one included, so far) with plan vs.
  // actual totals and the categories that differed the most.
  function planVsActual(n) {
    const H = S.analyzeHistory();
    const cur = S.currentMonth();
    const today = PF.todayStr();
    return lastMonths(n).map(month => {
      const plan = monthPlan(month);
      const actual = monthActual(month, H);
      const partial = month === cur;
      const pace = partial ? Number(today.slice(8, 10)) / S.daysInMonth(month) : 1;
      const cats = new Set([...Object.keys(plan.expense), ...Object.keys(actual.expense)]);
      const gaps = [...cats].map(k => ({ key: k, name: S.catName(k), plan: (plan.expense[k] || 0) * pace, actual: actual.expense[k] || 0 }))
        .concat([{ key: "_big", name: "הוצאות גדולות (500+)", plan: (plan.lumpy || 0) * pace, actual: actual.lumpy }])
        .map(g => ({ ...g, diff: round2(g.actual - g.plan) }))
        .filter(g => Math.abs(g.diff) >= 50)
        .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
      const planExpense = round2((sum(plan.expense) + (plan.lumpy || 0)) * pace);
      const actualExpense = round2(sum(actual.expense) + actual.lumpy);
      return {
        month, partial, pace, plan, actual, gaps,
        planExpense, actualExpense,
        planIncome: plan.income ? round2(sum(plan.income) * pace) : null, actualIncome: round2(sum(actual.income)),
        // Only next to a saved forecast: a balance rebuilt from history is
        // only as good as that history's coverage.
        endPredicted: !partial && plan.endLiquid != null ? plan.endLiquid : null,
        endActual: !partial && plan.endLiquid != null ? liquidAsOf(monthEnd(month)) : null
      };
    });
  }

  // Saves this month's plan once, early in the month (by the 10th), so it
  // can be compared with what actually happens. Lives in the data file.
  function ensureSnapshot() {
    const today = PF.todayStr();
    const month = today.slice(0, 7);
    const st = S.state();
    if (st.snapshots[month] || Number(today.slice(8, 10)) > 10) return;
    const plan = monthPlan(month); // no snapshot yet -> computed as of the month's start
    let endLiquid = null;
    try { endLiquid = S.projectTimeline(S.itemsFor(null), 0).timeline[0].liquid; } catch (e) { /* estimates not built yet */ }
    st.snapshots[month] = { takenAt: today, expense: plan.expense, lumpy: plan.lumpy, income: plan.income, endLiquid };
    // Keep two years.
    Object.keys(st.snapshots).filter(m => m < S.addMonths(month, -24)).forEach(m => delete st.snapshots[m]);
    S.save();
  }

  // ---- where the money went ------------------------------------------------------
  function monthlyFlows(n) {
    const d = data();
    const H = S.analyzeHistory();
    const shared = new Set(d.accounts.filter(a => a.type === "shared_bank").map(a => a.id));
    const external = new Set(d.accounts.filter(a => a.type === "external").map(a => a.id));
    const mine = new Set(d.accounts.filter(a => !shared.has(a.id) && !external.has(a.id)).map(a => a.id));
    const cov = coverage(n);
    return lastMonths(n).map((month, i) => {
      const f = { month, income: 0, fixed: 0, everyday: 0, big: 0, installments: 0, household: 0, toShared: 0, toOthers: 0 };
      d.transactions.forEach(t => {
        if (monthOf(t) !== month || S.isAdjustment(t)) return;
        if (t.type === "income") {
          if (PF.transactions.isCardRow(t)) f.everyday -= t.amount; // card refund
          else if (mine.has(t.accountId)) f.income += t.amount;
        } else if (t.type === "expense") {
          if (!mine.has(t.accountId) && !PF.transactions.isCardRow(t)) return; // spending from the joint account
          const c = classify(t, H);
          if (c) f[c] += t.amount;
        } else if (t.type === "transfer" && mine.has(t.fromAccountId)) {
          if (shared.has(t.toAccountId)) f.toShared += t.amount;
          else if (external.has(t.toAccountId)) f.toOthers += t.amount;
        }
      });
      Object.keys(f).forEach(k => { if (k !== "month") f[k] = round2(f[k]); });
      // Transfers to other people (a debt repaid, a loan, a gift) aren't
      // spending, and the forecast leaves them out too: shown on their own
      // (toOthers), not in "out" or "net".
      f.out = round2(f.fixed + f.everyday + f.big + f.installments + f.household + f.toShared);
      f.net = round2(f.income - f.out);
      f.partial = month === S.currentMonth();
      f.coverageWarning = cov.rows.filter(r => r.cells[i].missing).map(r => r.name);
      return f;
    });
  }

  // ---- this month so far ---------------------------------------------------------
  function monthSoFar() {
    const H = S.analyzeHistory();
    const month = S.currentMonth();
    const actual = monthActual(month, H);
    const pace = Number(PF.todayStr().slice(8, 10)) / S.daysInMonth(month);
    const cats = new Set([...Object.keys(H.byCategory).filter(k => H.byCategory[k].mean >= 20), ...Object.keys(actual.expense)]);
    const rows = [...cats].map(k => ({ key: k, name: S.catName(k), spent: round2(actual.expense[k] || 0), typical: (H.byCategory[k] || {}).mean || 0 }))
      .concat([{ key: "_big", name: "הוצאות גדולות (500+)", spent: actual.lumpy, typical: H.lumpyAll.mean, rows: actual.lumpyRows }])
      .filter(r => r.spent > 0 || r.typical > 0)
      .sort((a, b) => Math.max(b.spent, b.typical) - Math.max(a.spent, a.typical));
    return {
      month, pace, rows,
      totalSpent: round2(rows.reduce((s, r) => s + r.spent, 0)),
      totalTypical: round2(rows.reduce((s, r) => s + r.typical, 0)),
      incomeSoFar: round2(sum(actual.income)),
      incomeTypical: round2(sum(forecastIncome()))
    };
  }

  // ---- recurring charges -----------------------------------------------------------
  function subscriptions() {
    const d = data();
    const H = S.analyzeHistory();
    const sourceOf = f => (f.onCard ? ((PF.cards.byId(f.cardId) || {}).name || "כרטיס") : ((d.accounts.find(a => a.id === f.accountId) || {}).name || "").split(" - ")[0]);
    return H.fixed.map(f => ({ name: f.payee, amount: f.amount, perCharge: f.perCharge, count: f.count, day: f.day, lastDate: f.lastDate,
      source: sourceOf(f), categoryId: f.categoryId }))
      .concat(H.settleFixed.map(s => ({ name: s.label, amount: s.amount, perCharge: s.amount, count: s.count, day: s.day, lastDate: s.lastDate,
        source: "דף הבנק", categoryId: null })))
      .sort((a, b) => b.amount - a.amount);
  }

  // ---- alerts about charges ----------------------------------------------------------
  // trial:        a tiny first charge from a new merchant, then a much bigger
  //               one (the PDF Guru pattern) — or a tiny first charge alone;
  // newRecurring: a merchant first seen recently that charged the same
  //               amount again ~a month later (a new subscription);
  // jump:         a steady recurring charge that suddenly went up.
  // `incoming` (import review rows not yet saved) are checked against the
  // full history; only alerts about those rows are returned then.
  function chargeAlerts(incoming) {
    const today = PF.todayStr();
    const dismissed = new Set(S.state().dismissedAlerts);
    const rows = data().transactions.filter(t => t.type === "expense" && !S.isAdjustment(t) && !t.loanId)
      .concat((incoming || []).filter(r => r.type === "expense").map(r => ({ ...r, __incoming: true })));
    const groups = {};
    rows.forEach(t => { const k = S.normPayee(t.payee); if (k) (groups[k] = groups[k] || []).push(t); });
    // A merchant only counts as "new" if that card already had 45+ days of
    // data before its first charge — otherwise it's just where the data starts.
    const sourceOf = t => t.cardId || (t.viaCard ? "viaCard" : null);
    const sourceStart = {};
    data().transactions.forEach(t => {
      const s = sourceOf(t);
      // (Installment rows carry the ORIGINAL purchase date, so they don't count.)
      if (s && PF.transactions.isCardRow(t) && !t.installmentTotal && (!sourceStart[s] || t.date < sourceStart[s])) sourceStart[s] = t.date;
    });
    const isNewMerchant = first => {
      const s = sourceOf(first);
      return !!s && !!sourceStart[s] && S.daysBetween(sourceStart[s], first.date) >= 45;
    };
    const alerts = [];
    const money = n => (PF.ui ? PF.ui.money(n) : String(n));
    const push = (type, t, text) => {
      const id = `${type}|${S.normPayee(t.payee)}|${t.date}|${t.amount}`;
      if (dismissed.has(id)) return;
      if (incoming ? !t.__incoming : t.date < S.addDays(today, -90)) return;
      alerts.push({ id, type, payee: t.payee, amount: t.amount, date: t.date, text, incoming: !!t.__incoming, txn: t.__incoming ? null : t });
    };
    Object.values(groups).forEach(g => {
      g.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      const first = g[0];
      const isNew = isNewMerchant(first);
      if (isNew && first.amount < 10) {
        const big = g.find(t => t !== first && t.amount >= first.amount * 5 && S.daysBetween(first.date, t.date) <= 45);
        if (big) push("trial", big, `חיוב קטן של ${money(first.amount)} ב-${S.shortDate(first.date)} מבית עסק חדש, ואחריו חיוב של ${money(big.amount)}. ככה נראה ניסיון שהפך למנוי — בדוק שזה מנוי שרצית.`);
        // Alone, only for online/foreign merchants (English name) — a 9 ₪ coffee isn't a trial.
        else if (g.length === 1 && /[a-z]{3}/i.test(first.payee || "")) push("trial", first, `חיוב קטן של ${money(first.amount)} מבית עסק שלא הופיע קודם. לפעמים זו תחילת מנוי בתשלום.`);
        if (big) return;
      }
      // New recurring: same amount (±5%) charged again 20-45 days later, merchant new in the last ~75 days.
      for (let i = 1; isNew && i < g.length; i++) {
        const a = g[i - 1], b = g[i];
        const gap = S.daysBetween(a.date, b.date);
        if (gap >= 20 && gap <= 45 && Math.abs(b.amount - a.amount) <= a.amount * 0.05 && S.daysBetween(first.date, b.date) <= 75 && b.amount >= 5) {
          push("newRecurring", b, `חיוב חוזר חדש: ${money(b.amount)} ב-${S.shortDate(a.date)} ושוב ב-${S.shortDate(b.date)}. כנראה מנוי חדש.`);
          break;
        }
      }
      // Jump: the latest of a steady series is 30%+ higher.
      if (g.length >= 4) {
        const latest = g[g.length - 1];
        const prior = g.slice(-4, -1).map(t => t.amount);
        const steady = Math.max(...prior) / Math.min(...prior) <= 1.2;
        const typical = prior.slice().sort((x, y) => x - y)[1];
        if (steady && latest.amount > typical * 1.3 && latest.amount - typical >= 10) {
          push("jump", latest, `החיוב הקבוע עלה: בדרך כלל ${money(typical)}, הפעם ${money(latest.amount)}.`);
        }
      }
    });
    return alerts.sort((a, b) => (a.date < b.date ? 1 : -1));
  }

  function dismissAlert(id) {
    const st = S.state();
    if (!st.dismissedAlerts.includes(id)) st.dismissedAlerts.push(id);
    S.save();
  }

  // ---- data coverage -------------------------------------------------------------------
  // Rows per month for every card and account. A month with nothing between
  // months that do have rows is probably a statement that was never imported.
  function coverage(n) {
    const d = data();
    const months = lastMonths(n);
    const sources = d.cards.map(c => ({ name: c.name, match: t => t.cardId === c.id && PF.transactions.isCardRow(t) }))
      .concat([{ name: "כרטיס לא מזוהה", match: t => t.viaCard && !t.cardId, optional: true }])
      .concat(d.accounts.filter(a => a.type !== "external").map(a => ({
        name: a.name.split(" - ")[0] + (a.type === "shared_bank" ? " (משותף)" : ""),
        match: t => !PF.transactions.isCardRow(t) && (t.accountId === a.id || t.fromAccountId === a.id || t.toAccountId === a.id)
      })));
    const rows = sources.map(src => {
      const counts = months.map(m => d.transactions.filter(t => monthOf(t) === m && !S.isAdjustment(t) && src.match(t)).length);
      const active = counts.map((c, i) => i).filter(i => counts[i] > 0);
      const firstI = active.length ? active[0] : -1;
      const lastI = active.length ? active[active.length - 1] : -1;
      const nonzero = counts.filter(c => c > 0).sort((a, b) => a - b);
      const typical = nonzero.length ? nonzero[Math.floor(nonzero.length / 2)] : 0;
      const cells = counts.map((count, i) => ({
        count,
        // Gap inside the active period, or this card has gone quiet since.
        missing: !src.optional && active.length > 0 && count === 0 && i > firstI && (i < lastI || i >= months.length - 2 && i > lastI && i - lastI <= 2),
        low: !src.optional && count > 0 && typical >= 8 && count < typical * 0.3 && i < months.length - 1
      }));
      return { name: src.name, cells, total: counts.reduce((s, c) => s + c, 0), optional: !!src.optional };
    }).filter(r => r.total > 0 || !r.optional);
    return { months, rows };
  }

  return {
    liquidAsOf, monthPlan, monthActual, planVsActual, ensureSnapshot,
    monthlyFlows, monthSoFar, subscriptions, chargeAlerts, dismissAlert, coverage
  };
})();
