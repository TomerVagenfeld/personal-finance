window.PF = window.PF || {};

// The joint app's forecast: what the joint account will pay, and how much
// each of you should transfer in every month. Plugs into PF.simulate through
// three hooks on PF.profile (see buildEstimates in js/simulate.js):
//
//   adjustEstimates   while the joint account has less than `untilDays` (60)
//                     days of history, its own 90-day averages mean little:
//                     the per-category spending rows are replaced by the
//                     Gabbay baseline (the household bills + what you really
//                     spent together, from the Gabbay log). Dolly's plan
//                     (training payments, food) is added either way.
//   finalizeEstimates adds your transfers in, per person, at the amounts
//                     plan() recommends (editable like any other row).
//
// plan(): the smallest equal amount each month that keeps the joint account
// at or above the cushion (cushionMonths × a routine month of spending),
// built up over `spreadMonths`, looking 6 months ahead from each month.
// Split by data.joint.split and rounded up to ₪50 per person.
PF.jointPlan = (function () {
  const r2 = n => Math.round(n * 100) / 100;
  const LOOKAHEAD = 6;
  const HORIZON = 12;
  let last = null;

  const S = () => PF.simulate;
  const J = () => PF.joint.settings();
  const bank = () => PF.joint.jointBank();

  function historyDays() {
    const b = bank();
    return b && b.openingDate ? S().daysBetween(b.openingDate, PF.todayStr()) : 0;
  }
  function usesBaseline() { return historyDays() < (J().baseline.untilDays || 60); }

  // Dolly's ongoing spending that no other Dolly plan row explains (e.g.
  // food, not training): its monthly average once there are 60 days of it.
  function dollyLearned(item) {
    const others = J().dolly.items.filter(d => d !== item && d.payeePattern).map(d => d.payeePattern.toLowerCase());
    const rows = PF.store.data.transactions.filter(t => PF.joint.isDolly(t) && !PF.joint.dollyOneTime(t) &&
      !others.some(p => (t.payee || "").toLowerCase().includes(p)));
    if (!rows.length) return null;
    const first = rows.reduce((m, t) => (t.date < m ? t.date : m), rows[0].date);
    const days = S().daysBetween(first, PF.todayStr()) + 1;
    if (days < 60) return null;
    return { amount: r2(rows.reduce((s, t) => s + t.amount, 0) / days * 30), first, count: rows.length };
  }

  function adjustEstimates(out, c) {
    const j = J();
    const mk = it => ({ included: true, recurring: true, month: c.cur, accountId: c.bank.id, ...it });
    let items = out;
    const rows = [];
    if (usesBaseline()) {
      const left = Math.max(0, (j.baseline.untilDays || 60) - historyDays());
      const until = ` · עד שיהיו חודשיים של נתונים בחשבון המשותף (עוד ${left} ימים)`;
      items = out.filter(it => !/^var\|/.test(it.key) && it.key !== "lumpy");
      const billsCat = PF.categories.findByName("חשבונות הבית", "expense");
      j.baseline.bills.forEach(b => rows.push(mk({
        key: "base|bill|" + b.key, kind: "fixed", type: "expense", label: b.name, amount: b.amount, day: b.day || PF.CARD_BILLING_DAY,
        categoryId: billsCat ? billsCat.id : null, note: (b.note || "מגבאי") + until
      })));
      const v = j.baseline.variable;
      if (v && v.amount) {
        rows.push(mk({
          key: "base|var", kind: "expense", type: "expense", label: "קניות שוטפות (לפי גבאי)", amount: v.amount,
          day: PF.CARD_BILLING_DAY, month: c.cardStart, spread: [0.8, 1.2], note: (v.note || "") + until
        }));
        // The rest of the current card cycle, at the same pace.
        const rest = items.find(it => it.key === "card|rest");
        if (rest && c.bill && c.bill.daysLeft != null) {
          rest.amount = r2(v.amount * c.bill.daysLeft / 30);
          rest.note = `${c.bill.daysLeft} ימים עד סגירת המחזור × קצב הקניות לפי גבאי`;
        }
      }
    }
    const dollyCat = PF.joint.dollyCategoryId();
    j.dolly.items.forEach(d => {
      let amount = d.amount, note = d.note || "";
      if (d.learn) {
        const l = dollyLearned(d);
        if (l) { amount = l.amount; note = `ממוצע חודשי מאז ${S().shortDate(l.first)} (${l.count} קניות)`; }
      }
      const start = d.from || c.cardStart;
      const months = d.until ? S().monthDiff(start, d.until) + 1 : null;
      if (months != null && months <= 0) return;
      if (!amount) return;
      rows.push(mk({
        key: "dolly|" + d.key, kind: d.until ? "fixed" : "expense", type: "expense", label: `דולי: ${d.name}`, amount,
        day: PF.CARD_BILLING_DAY, month: start, durationMonths: months || undefined, categoryId: dollyCat,
        spread: d.learn ? [0.7, 1.4] : null, note
      }));
    });
    return items.concat(rows);
  }

  // ---- how much to transfer ----------------------------------------------------
  const isContributionRow = it => /^inc\|joint\|/.test(it.key || "");

  // Money in (+) / out (−) of the joint bank account from one item.
  function effect(it, bankId) {
    if (it.type === "income") return it.accountId === bankId ? it.amount : 0;
    if (it.type === "expense") return it.accountId === bankId ? -it.amount : 0;
    if (it.type === "transfer") return (it.toAccountId === bankId ? it.amount : 0) - (it.fromAccountId === bankId ? it.amount : 0);
    return 0;
  }

  // The day of the month you transfer: the setting if you picked one (e.g.
  // the 9th, so the money is in before the card bill on the 10th), else the
  // day of your last transfer.
  function contributionDay() {
    if (J().transferDay) return J().transferDay;
    const rows = PF.store.data.transactions.filter(t => PF.joint.isContribution(t)).sort((a, b) => (a.date < b.date ? 1 : -1));
    return rows.length ? Number(rows[0].date.slice(8, 10)) : 1;
  }

  function plan(items) {
    const sim = S();
    const j = J();
    const b = bank();
    if (!b) return null;
    const people = PF.joint.people();
    const today = PF.todayStr(), cur = sim.currentMonth(), todayDay = Number(today.slice(8, 10));
    const base = items.filter(it => it.included && it.amount && !isContributionRow(it));
    // What the account needs in month m (net of other money coming in).
    const need = (m, afterDay, beforeDay) => r2(-base.filter(it => sim.itemAppliesInMonth(it, m) &&
      (afterDay == null || (it.day || 1) > afterDay) && (beforeDay == null || (it.day || 1) < beforeDay))
      .reduce((s, it) => s + effect(it, b.id), 0));
    const day = contributionDay();

    const contributed = PF.joint.contributions(cur);
    const paidThisMonth = Object.values(contributed).reduce((s, v) => s + v, 0);
    const startMonth = paidThisMonth > 0 ? sim.addMonths(cur, 1) : cur;
    const balanceNow = PF.accounts.balance(b.id);
    let bal = balanceNow;
    const restOfMonth = startMonth !== cur ? need(cur, todayDay) : 0;
    bal = r2(bal - restOfMonth);

    const routineInfo = sim.routineMonth(base, [b.id]);
    const routine = r2(Math.max(0, -routineInfo.net));
    const cushion = r2((j.cushionMonths || 0) * routine);
    const spread = Math.max(1, j.spreadMonths || 1);

    const monthsAll = sim.horizonMonths(startMonth, HORIZON + LOOKAHEAD);
    const needs = monthsAll.map(m => need(m, m === cur ? todayDay : null));
    // Paid before your transfers land that month (e.g. the card bill on the
    // 10th when you transfer on the 19th): the month must start with at
    // least this much, or the account dips below zero before the transfer.
    const early = monthsAll.map(m => Math.max(0, need(m, m === cur ? todayDay : null, day)));
    const months = [];
    for (let i = 0; i < HORIZON; i++) {
      let T = 0;
      let sum = 0;
      for (let k = 1; k <= LOOKAHEAD; k++) {
        sum += needs[i + k - 1];
        const target = Math.max(cushion * Math.min(1, (i + k) / spread), early[i + k] || 0);
        T = Math.max(T, (target + sum - bal) / k);
      }
      T = Math.max(0, T);
      const perPerson = {};
      people.forEach(p => { perPerson[p.id] = Math.ceil(T * (j.split[p.id] || 0) / 50) * 50; });
      const total = Object.values(perPerson).reduce((s, v) => s + v, 0);
      const startBal = bal;
      bal = r2(bal + total - needs[i]);
      // Lowest point before the transfer arrives.
      const low = r2(startBal - early[i]);
      months.push({ month: monthsAll[i], need: needs[i], early: early[i], total, perPerson, startBalance: r2(startBal), lowBeforeTransfer: low, endBalance: bal });
    }
    return {
      startMonth, balanceNow, restOfMonth, contributed, paidThisMonth, routine, cushion, spread, day,
      months, first: months[0], usesBaseline: usesBaseline(), historyDays: historyDays(), daySet: !!j.transferDay
    };
  }

  // Your transfers in, as forecast rows: one row per person for each run of
  // months with the same recommended amount (the last one keeps going).
  function finalizeEstimates(items, c) {
    const p = plan(items);
    last = p;
    if (!p) return items;
    const j = J();
    const rows = [];
    PF.joint.people().forEach(person => {
      const runs = [];
      p.months.forEach(m => {
        const amt = m.perPerson[person.id];
        const r = runs[runs.length - 1];
        if (r && r.amount === amt) r.len++; else runs.push({ start: m.month, amount: amt, len: 1 });
      });
      runs.forEach((r, i) => {
        if (!r.amount) return;
        const lastRun = i === runs.length - 1;
        rows.push(c.finish({
          key: `inc|joint|${person.id}|${r.start}`, series: "joint|" + person.id, kind: "income", type: "income", included: true, recurring: true,
          label: `העברה מ${person.name}`, amount: r.amount, day: p.day, month: r.start,
          durationMonths: lastRun ? undefined : r.len, accountId: c.bank.id, categoryId: j.contributionCats[person.id] || null,
          note: "הסכום המומלץ, לפי ההוצאות הצפויות וכרית של " + (j.cushionMonths || 0) + " חודשי הוצאות"
        }));
      });
    });
    return items.concat(rows);
  }

  // ---- summary for the personal app ----------------------------------------------
  // Saved inside the joint file (data.summary) so each personal app can read
  // its owner's share without opening the whole joint app:
  //   byMonth  what each of you should transfer, month by month (from the
  //            first month not yet paid);
  //   dueNow   this month, for whoever hasn't transferred while the other
  //            already did (their share of what the other put in);
  //   paid     what each of you transferred this month; debt between you.
  function summary() {
    S().refresh();
    const p = last;
    if (!p) return null;
    const people = PF.joint.people();
    const dbt = PF.joint.debt();
    const cur = S().currentMonth();
    const dueNow = {};
    if (p.paidThisMonth > 0) {
      people.forEach(person => {
        if (p.contributed[person.id]) return;
        const others = people.filter(o => o.id !== person.id);
        const paidByOthers = others.reduce((s, o) => s + (p.contributed[o.id] || 0), 0);
        const shareOthers = others.reduce((s, o) => s + (J().split[o.id] || 0), 0);
        if (paidByOthers && shareOthers) dueNow[person.id] = r2(paidByOthers * (J().split[person.id] || 0) / shareOthers);
      });
    }
    return {
      asOf: PF.todayStr(), day: p.day, startMonth: p.startMonth,
      people: people.map(x => ({ id: x.id, name: x.name })),
      byMonth: p.months.map(m => ({ month: m.month, ...m.perPerson })),
      dueNow, paid: { month: cur, ...p.contributed },
      debt: { from: dbt.from, to: dbt.to, amount: dbt.amount },
      routine: p.routine, cushion: p.cushion
    };
  }
  // Called before every save of the joint file.
  function beforeSave(data) {
    try { const s = summary(); if (s) data.summary = s; } catch (e) { console.error("summary", e); }
  }
  // When opening the app: refresh a summary that's out of date (from another
  // day, or numbers changed since), so the personal app never reads a stale one.
  function keepSummaryFresh() {
    if (!PF.persistence.hasHandle()) return;
    const s = summary();
    if (!s) return;
    const old = PF.store.data.summary;
    const strip = x => JSON.stringify({ ...x, asOf: null });
    if (!old || old.asOf !== s.asOf || strip(old) !== strip(s)) { PF.store.data.summary = s; PF.store.touch(); }
  }

  return { plan, adjustEstimates, finalizeEstimates, usesBaseline, historyDays, isContributionRow, summary, beforeSave, keepSummaryFresh, last: () => last };
})();

if (PF.isJoint) {
  PF.profile.adjustEstimates = PF.jointPlan.adjustEstimates;
  PF.profile.finalizeEstimates = PF.jointPlan.finalizeEstimates;
  PF.profile.beforeSave = PF.jointPlan.beforeSave;
}
