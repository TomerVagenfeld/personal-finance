window.PF = window.PF || {};
PF.views = PF.views || {};

PF.views.dashboard = function (root) {
  const { h, money } = PF.ui;
  const data = PF.store.data;

  if (!data.accounts.length) {
    root.appendChild(h("div", { class: "card" }, [h("p", { class: "empty-state" }, ["אין עדיין חשבונות. עברו ל\"חשבונות\" כדי להוסיף."])]));
    return;
  }

  // --- Total balance + per-account balances --------------------------------
  // "יתרה כוללת" is money you count as yours — personal bank, cash, Bit,
  // investments. Loan debt (not an account — see PF.loans) and the shared
  // account (not solely yours) are each tracked on their own instead,
  // deliberately kept OUT of this headline number by design — see
  // PF.accounts.balance()/PF.loans.totalRemaining()/PF.accounts.sharedTotal().
  // A loan payment still lowers this total, same as any other expense.
  //
  // Deliberately just the plain ledger number, kept accurate by manual
  // reconciliation (see view-accounts.js) rather than any automatic
  // "pending card charges" estimate — that was tried and repeatedly produced
  // wrong numbers once spending got untidy.
  const loanTotal = PF.loans.totalRemaining();
  const sharedTotal = PF.accounts.sharedTotal();

  // Charges worth checking (new subscription, trial that became a charge,
  // a recurring charge that went up) — details on the Insights page.
  const chargeAlerts = PF.insights ? PF.insights.chargeAlerts() : [];
  if (chargeAlerts.length) {
    root.appendChild(h("div", { class: "card sim-banner sim-banner-bad", style: "display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap" }, [
      h("span", {}, [h("strong", {}, [`⚠️ ${chargeAlerts.length} חיובים ששווה לבדוק: `]), chargeAlerts.slice(0, 3).map(a => a.payee).join(", ")]),
      h("button", { class: "small", onclick: () => PF.app.navigate("insights") }, ["לתובנות"])
    ]));
  }
  const statsGrid = h("div", { class: "grid cols-2 kpi-grid" });

  const KPI_ICONS = {
    total: '<path d="M3 7h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><path d="M15 12h3"/><path d="M3 7l2-3h10l2 3"/>',
    loan: '<path d="M4 10h16"/><path d="M6 10V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v4"/><rect x="4" y="10" width="16" height="8" rx="2"/>',
    shared: '<circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2.6"/><path d="M3 20c0-3 2.5-5 5-5s5 2 5 5"/><path d="M13.5 15.2c2 .3 3.5 2 3.5 4.3"/>',
    cash: '<rect x="3" y="7" width="18" height="11" rx="2"/><circle cx="12" cy="12.5" r="2.6"/>',
    bit: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
    cardbill: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/><path d="M7 15h4"/>'
  };
  function kpiIconSvg(name) {
    return `<svg class="kpi-icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${KPI_ICONS[name] || ""}</svg>`;
  }

  // "יתרה כוללת" with its own components listed right underneath — except
  // cash and Bit, which already get their own tiles below, so listing them
  // here too would just repeat the same numbers twice.
  const liquidAccounts = data.accounts.filter(a => !PF.accounts.EXCLUDED_FROM_TOTAL.includes(a.type));
  const totalBreakdown = liquidAccounts.filter(a => a.type !== "cash" && a.type !== "bit");
  const liquidTotal = PF.accounts.liquidTotal();
  statsGrid.appendChild(kpiTile("total", "יתרה כוללת", liquidTotal,
    totalBreakdown.length ? totalBreakdown.map(a => [a.name, PF.accounts.balance(a.id)]) : null));

  // The coming card bill: what the card companies already reported on their
  // current-cycle statements, plus an estimate for the rest of the cycle (see
  // PF.simulate.cardBillEstimate()). Only shown once a statement from after
  // the last billing day has been imported.
  const bill = PF.simulate.cardBillEstimate();
  if (bill.known > 0) {
    const billingDay = Number(bill.date.slice(8, 10));
    const billingMonthName = PF.simulate.monthLabel(bill.date.slice(0, 7)).split(" ")[0];
    const row = (label, amount, muted) => h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label]), h(muted ? "span" : "b", {}, [money(amount)])]);
    statsGrid.appendChild(h("div", { class: "kpi-tile" }, [
      h("div", { class: "kpi-icon kpi-icon-cardbill", html: kpiIconSvg("cardbill") }),
      h("div", { class: "kpi-body" }, [
        h("span", { class: "label" }, [`חיוב קרוב בכרטיסים (${billingDay} ב${billingMonthName})`]),
        h("span", { class: "value negative" }, [`~${money(bill.total)}`]),
        h("div", { class: "kpi-breakdown" }, [
          row(`ידוע עד כה (${PF.simulate.shortDate(bill.asOf)})`, bill.known),
          ...bill.cards.map(c => row(`  ${c.name}`, c.amount, true)),
          bill.rest > 0 ? row("צפי עד סגירת המחזור", bill.rest) : null
        ])
      ])
    ]));
  }

  // Loan debt, broken down the same way if there's more than one loan.
  const loans = PF.loans.all();
  if (loans.length) {
    statsGrid.appendChild(kpiTile("loan", "סך חוב בהלוואות", -loanTotal,
      loans.length > 1 ? loans.map(l => [l.name, PF.loans.remaining(l.id)]) : null));
  }

  // Cash isn't part of any of the groupings above but still deserves its own
  // quick-glance tile (it's already visible in the total's breakdown, this is
  // just for at-a-glance balance without doing the math).
  const cashAcc = data.accounts.find(a => a.type === "cash");
  if (cashAcc) statsGrid.appendChild(kpiTile("cash", cashAcc.name, PF.accounts.balance(cashAcc.id)));

  // The shared account's total and how much of it is YOUR OWN transfers in —
  // one tile, two figures side by side, instead of two separate tiles.
  if (data.accounts.some(a => a.type === "shared_bank")) {
    const sharedAcc = data.accounts.find(a => a.type === "shared_bank");
    statsGrid.appendChild(h("div", { class: "kpi-tile kpi-tile-wide" }, [
      h("div", { class: "kpi-icon kpi-icon-shared", html: kpiIconSvg("shared") }),
      h("div", { class: "kpi-body" }, [
        h("span", { class: "label" }, ["חשבון משותף"]),
        h("div", { class: "kpi-pair" }, [
          h("div", {}, [h("span", { class: "kpi-sublabel" }, ["יתרה כוללת"]), h("span", { class: "value" }, [money(sharedTotal)])]),
          h("div", {}, [h("span", { class: "kpi-sublabel" }, ["מזה, הועברתי על ידי"]), h("span", { class: "value" }, [money(PF.accounts.transfersIn(sharedAcc.id))])])
        ])
      ])
    ]));
  }

  const bitAcc = data.accounts.find(a => a.type === "bit");
  if (bitAcc) statsGrid.appendChild(kpiTile("bit", bitAcc.name, PF.accounts.balance(bitAcc.id)));

  root.appendChild(h("div", { class: "card" }, [h("h2", {}, ["סקירה כללית"]), statsGrid]));
  const jointCard = jointLinkCard();
  if (jointCard) root.appendChild(jointCard);

  // The joint account, as its own app plans it (PF.jointLink): what you
  // transferred this month, what's recommended next, the debt between you.
  function jointLinkCard() {
    const L = PF.jointLink;
    const shared = data.accounts.find(a => a.type === "shared_bank");
    if (!L || !shared || !PF.persistence.supportsFS) return null;
    const rerender = () => PF.app.render();
    const act = fn => () => fn().then(rerender).catch(e => { if (e.name !== "AbortError") PF.ui.toast("שגיאה: " + e.message); });
    const card = h("div", { class: "card" }, [h("h3", {}, ["חשבון משותף"])]);
    const safety = transferSafety(shared);
    if (safety) card.appendChild(safetyBlock(safety));
    const s = L.summary();
    if (!s) {
      card.append(...[
        h("p", { class: "sim-note", style: "margin-top:" + (safety ? "12px" : "0") }, [
          L.status() === "needs-permission" ? "הדפדפן צריך אישור כדי לקרוא שוב את קובץ החשבון המשותף. " : "",
          "חבר את קובץ החשבון המשותף (joint-finance.json) כדי שהתחזית שלך תשתמש בסכום שהוא ממליץ לך להעביר. הקובץ נקרא בלבד — לא נכתב מכאן."]),
        L.status() === "needs-permission" ? h("button", { class: "primary", onclick: act(L.allow) }, ["אשר גישה לקובץ החשבון המשותף"]) : null,
        h("button", { class: L.status() === "needs-permission" ? "ghost" : "primary", onclick: act(L.pick) }, ["בחר את קובץ החשבון המשותף"])
      ].filter(Boolean));
      return card;
    }
    const me = L.me();
    const cur = PF.simulate.currentMonth();
    const label = m => PF.simulate.monthLabel(m);
    const mine = data.transactions.filter(t => t.type === "transfer" && t.toAccountId === shared.id).sort((a, b) => (a.date < b.date ? 1 : -1));
    const paidNow = mine.filter(t => t.date.slice(0, 7) === cur).reduce((sum, t) => sum + t.amount, 0);
    const last = mine[0];
    const byMonth = s.byMonth.map(m => ({ month: m.month, amount: m[me] || 0 }));
    const due = (s.dueNow || {})[me] || (byMonth.find(m => m.month === cur) || {}).amount || 0;
    const next = byMonth.find(m => m.month > cur);
    const rows = [];
    rows.push(h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label(cur)]),
      h("b", {}, [paidNow ? `העברת ${money(paidNow)}` : due ? `עוד לא העברת — מומלץ ${money(due)} עד ה-${s.day}` : "—"])]));
    if (next) rows.push(h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label(next.month)]), h("b", {}, [money(next.amount)])]));
    const upcoming = !paidNow && due ? due : next ? next.amount : 0;
    const rise = last && upcoming > last.amount * 1.1 ? upcoming - last.amount : 0;
    const dbt = s.debt || {};
    if (safety) rows.unshift(h("div", { style: "height:12px" }));
    card.append(...[
      ...rows,
      rise ? h("div", { class: "sim-banner sim-banner-bad", style: "margin-top:10px" }, [`⚠ ההעברה המומלצת עולה ב-${money(rise)} לעומת ההעברה האחרונה שלך (${money(last.amount)} ב-${PF.simulate.shortDate(last.date)}).`]) : null,
      dbt.from && dbt.amount >= 1 ? h("p", { class: "sim-note", style: "margin:10px 0 0" }, [`${L.personName(dbt.from)} חייב/ת ל${L.personName(dbt.to)} ${money(dbt.amount)}`]) : null,
      h("p", { class: "sim-note", style: "font-size:12px; margin:8px 0 0" }, [
        `לפי התחזית בחשבון המשותף, עודכן ${PF.simulate.shortDate(s.asOf)}.`,
        L.ageDays() > L.STALE_DAYS ? ` ישן מ-${L.STALE_DAYS} ימים — התחזית שלך חוזרת להעברה האחרונה עד שהחשבון המשותף ייפתח שוב.` : " התחזית שלך משתמשת בסכומים האלה."
      ]),
      L.status() === "needs-permission" || L.status() === "error"
        ? h("button", { class: "small", style: "margin-top:8px", onclick: act(L.allow) }, ["רענן מהחשבון המשותף"])
        : null
    ].filter(Boolean));
    return card;
  }

  // Can you pay the next transfer to the joint account? From the forecast
  // (whose transfer rows follow the joint plan): your bank right before and
  // after it, and the lowest point from then until the transfer after it.
  function transferSafety(shared) {
    const S = PF.simulate;
    const res = S.projectTimeline(S.refresh(), 2);
    const tr = res.dailyTrace;
    const isJointTransfer = e => e.type === "transfer" && e.toAccountId === shared.id;
    const i = tr.findIndex((e, k) => k > 0 && isJointTransfer(e));
    if (i < 0) return null;
    const ev = tr[i];
    const fromBank = ev.fromAccountId === res.bankId;
    const j = tr.findIndex((e, k) => k > i && isJointTransfer(e));
    const end = j < 0 ? tr.length : j;
    let low = { value: ev.bank, date: ev.date }, lowLo = ev.bank;
    for (let k = i; k < end; k++) {
      if (tr[k].bank < low.value) low = { value: tr[k].bank, date: tr[k].date };
      if (tr[k].bankLo < lowLo) lowLo = tr[k].bankLo;
    }
    // Before the transfer too: a dip on the way there matters just as much.
    let lowBefore = { value: tr[0].bank, date: tr[0].date };
    for (let k = 1; k < i; k++) if (tr[k].bank < lowBefore.value) lowBefore = { value: tr[k].bank, date: tr[k].date };
    const bank = data.accounts.find(a => a.id === res.bankId);
    return {
      date: ev.date, amount: ev.amount, fromBank, after: ev.bank, before: fromBank ? ev.bank + ev.amount : ev.bank,
      low, lowLo, lowBefore, nextDate: j < 0 ? null : tr[j].date, buffer: S.settings().buffer || 0,
      bankName: bank ? bank.name.split(" - ")[0] : "הבנק"
    };
  }

  function safetyBlock(x) {
    const d = PF.simulate.shortDate;
    const row = (label, value) => h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label]), h("b", {}, [value])]);
    const worst = Math.min(x.low.value, x.lowBefore.value);
    // The most you could transfer and still stay at 0 (rounded down to ₪50).
    const maxSafe = Math.max(0, Math.floor((x.amount + x.low.value) / 50) * 50);
    const verdict = worst < 0
      ? h("div", { class: "sim-banner sim-banner-bad", style: "margin-top:10px" }, [
        x.lowBefore.value < 0
          ? `⚠ לא בטוח: עוד לפני ההעברה ${x.bankName} יורד ל${money(x.lowBefore.value)} ב-${d(x.lowBefore.date)}.`
          : `⚠ לא בטוח: אחרי ההעברה ${x.bankName} יורד ל${money(x.low.value)} ב-${d(x.low.date)}. ` +
            (maxSafe ? `כדי לא לרדת למינוס אפשר להעביר עד ${money(maxSafe)} (חסרים ${money(x.amount - maxSafe)}) — או לדבר על זה בחשבון המשותף.` : "")
      ])
      : worst < x.buffer
        ? h("div", { class: "sim-banner", style: "margin-top:10px" }, [`בסדר, אבל צפוף: ${x.bankName} נשאר מעל ₪0 אבל יורד מתחת לכרית שלך (${money(x.buffer)}) — הכי נמוך ${money(x.low.value)} ב-${d(x.low.date)}.`])
        : h("div", { class: "fc-status ok", style: "margin-top:10px; display:inline-block" }, [`✓ בטוח: גם אחרי ההעברה נשאר מעל הכרית שלך (${money(x.buffer)})`]);
    return h("div", {}, [
      h("div", { class: "fc-stat-label" }, ["ההעברה הבאה שלך"]),
      h("div", { style: "font-size:22px; font-weight:700; margin:2px 0 8px" }, [`${money(x.amount)} ב-${d(x.date)}`]),
      row(`ב${x.bankName} לפני ההעברה`, money(x.before)),
      row("אחרי ההעברה", money(x.after)),
      row(`הכי נמוך עד ${x.nextDate ? `ההעברה שאחריה (${d(x.nextDate)})` : "סוף החודש הבא"}`, `${money(x.low.value)} ב-${d(x.low.date)}`),
      x.lowLo < x.low.value - 1 ? row("במקרה פחות טוב", money(x.lowLo)) : null,
      verdict
    ]);
  }

  function kpiTile(iconName, label, value, breakdown) {
    return h("div", { class: "kpi-tile" }, [
      h("div", { class: `kpi-icon kpi-icon-${iconName}`, html: kpiIconSvg(iconName) }),
      h("div", { class: "kpi-body" }, [
        h("span", { class: "label" }, [label]),
        h("span", { class: "value " + (value >= 0 ? "positive" : "negative") }, [money(value)]),
        breakdown ? h("div", { class: "kpi-breakdown" },
          breakdown.map(([name, val]) => h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [name]), h("b", {}, [money(val)])]))
        ) : null
      ])
    ]);
  }

  function statCard(label, value, big, sub, breakdown) {
    return h("div", { class: "stat" }, [
      h("span", { class: "label" }, [label + (sub ? ` · ${sub}` : "")]),
      h("span", { class: "value " + (value >= 0 ? "positive" : "negative"), style: big ? "font-size:28px" : "" }, [money(value)]),
      breakdown ? h("div", { style: "margin-top:2px; display:flex; flex-direction:column; gap:2px" },
        breakdown.map(([name, val]) => h("span", { style: "font-size:12px; color:var(--muted)" }, [`${name}: ${money(val)}`]))
      ) : null
    ]);
  }

  // --- Quick-add income templates ------------------------------------------
  const quickCard = h("div", { class: "card" });
  quickCard.appendChild(h("h3", {}, ["הוספת הכנסה מהירה"]));
  PF.INCOME_TEMPLATES.forEach(tpl => {
    const amountInput = h("input", { type: "number", step: "0.01", value: tpl.amount != null ? tpl.amount : "", style: "width:110px", placeholder: tpl.amount == null ? "סכום החודש" : "" });
    const row = h("div", { class: "income-template-row" }, [
      h("span", {}, [tpl.category + (tpl.fixed ? " (קבוע)" : tpl.amount != null ? " (בקירוב)" : " (משתנה)")]),
      h("div", { class: "row", style: "flex:0 0 auto; align-items:center; gap:8px" }, [
        amountInput,
        h("button", { class: "small primary", onclick: () => addQuickIncome(tpl.category, amountInput) }, ["הוסף"])
      ])
    ]);
    quickCard.appendChild(row);
  });
  root.appendChild(quickCard);

  function addQuickIncome(categoryName, amountInput) {
    const amount = Number(amountInput.value);
    if (!amount) { PF.ui.toast("יש להזין סכום"); return; }
    const cat = PF.categories.findByName(categoryName, "income") || PF.categories.add(categoryName, "income");
    const defaultAccount = data.accounts.find(a => a.type === "bank") || data.accounts[0];
    PF.transactions.add({
      date: PF.ui.todayStr(), amount, type: "income",
      accountId: defaultAccount.id, categoryId: cat.id, payee: categoryName
    });
    PF.ui.toast(`נוספה הכנסה: ${categoryName} · ${money(amount)}`);
    PF.app.render();
  }

  // --- Monthly income vs expense (last 6 months) ---------------------------
  const months = PF.dashboard.lastMonths(6);
  const totals = PF.dashboard.monthlyTotals(months);
  const chartsGrid = h("div", { class: "grid cols-2" });

  const monthlyCard = h("div", { class: "card" }, [
    h("h3", {}, ["הכנסות, הוצאות והעברות - 6 חודשים אחרונים"]),
    h("div", { class: "chart-wrap" }, [h("canvas", { id: "chart-monthly" })])
  ]);
  chartsGrid.appendChild(monthlyCard);

  root.appendChild(chartsGrid);

  // --- Flexible group-by chart: pick a dimension + a measure, with the same
  // filters as the Transactions page. Covers things like "how much did I
  // spend per credit card", "spending trend by month", or "which categories
  // cost the most" — all the same tool, just a different grouping/measure.
  root.appendChild(groupByCard());

  // --- Loan summary, if a loan exists ---------------------------------------
  if (loans.length) {
    const nowMonth = months[months.length - 1];
    const monthFrom = nowMonth + "-01";
    const monthTo = nowMonth + "-31";
    const loanPaymentsThisMonth = PF.dashboard.loanPayments(monthFrom, monthTo);
    const totalPaidThisMonth = loanPaymentsThisMonth.reduce((s, t) => s + t.amount, 0);
    const grid = h("div", { class: "grid cols-3" });
    loans.forEach(l => grid.appendChild(statCard(l.name, PF.loans.remaining(l.id), false, "יתרת הלוואה")));
    grid.appendChild(statCard(`תשלומי הלוואה - ${nowMonth}`, -totalPaidThisMonth, false));
    root.appendChild(h("div", { class: "card" }, [h("h3", {}, ["הלוואות"]), grid]));
  }

  requestAnimationFrame(() => {
    PF.dashboard.renderOrUpdate("chart-monthly", {
      type: "bar",
      data: {
        labels: months,
        datasets: [
          { label: "הכנסות", data: months.map(m => totals[m].income), backgroundColor: "#16a34a" },
          { label: "הוצאות", data: months.map(m => totals[m].expense), backgroundColor: "#dc2626" },
          { label: "העברות", data: months.map(m => totals[m].transfer), backgroundColor: "#64748b" }
        ]
      },
      options: { responsive: true, maintainAspectRatio: false }
    });
  });

  if (!months.some(m => totals[m].income || totals[m].expense || totals[m].transfer)) {
    root.appendChild(h("p", { class: "empty-state" }, ["אין עדיין תנועות החודש. הוסיפו תנועה ידנית או ייבאו קובץ כדי לראות נתונים."]));
  }

  // --- The group-by card itself --------------------------------------------
  const TYPE_COLORS = { income: "#16a34a", expense: "#dc2626", transfer: "#64748b" };
  const TYPE_LABELS = { income: "הכנסה", expense: "הוצאה", transfer: "העברה" };
  const MIXED_COLOR = "#662249";

  function groupByCard() {
    // Filters + grouping/measure survive a refresh and switching tabs and back
    // (browser-only UI state, never written into the real data file).
    const persisted = PF.ui.persistentObject("pf_dashboard_groupby_v1", {
      from: "", to: "", accountId: "", categoryId: "", type: "expense", cardIds: [], unclassified: false, search: "",
      groupBy: "category", measure: "amount"
    });
    const filters = persisted.state;

    const groupBySelect = h("select", {}, [
      ["category", "קטגוריה"], ["month", "חודש"], ["card", "כרטיס"],
      ["account", "חשבון"], ["payee", "תיאור/בית עסק"], ["type", "סוג תנועה"]
    ].map(([val, label]) => h("option", { value: val, selected: val === filters.groupBy }, [label])));
    groupBySelect.addEventListener("change", () => { filters.groupBy = groupBySelect.value; renderChart(); });

    const measureSelect = h("select", {}, [
      ["amount", "סכום"], ["count", "מספר תנועות"]
    ].map(([val, label]) => h("option", { value: val, selected: val === filters.measure }, [label])));
    measureSelect.addEventListener("change", () => { filters.measure = measureSelect.value; renderChart(); });

    const fromInput = h("input", { type: "date", value: filters.from });
    fromInput.addEventListener("change", () => { filters.from = fromInput.value; renderChart(); });
    const toInput = h("input", { type: "date", value: filters.to });
    toInput.addEventListener("change", () => { filters.to = toInput.value; renderChart(); });
    const accSelect = h("select", {}, [h("option", { value: "" }, ["כל החשבונות"]), ...PF.ui.accountOptions(filters.accountId)]);
    accSelect.addEventListener("change", () => { filters.accountId = accSelect.value; renderChart(); });
    const typeSelect = h("select", {}, [
      h("option", { value: "", selected: !filters.type }, ["כל הסוגים"]),
      h("option", { value: "income", selected: filters.type === "income" }, ["הכנסה"]),
      h("option", { value: "expense", selected: filters.type === "expense" }, ["הוצאה"]),
      h("option", { value: "transfer", selected: filters.type === "transfer" }, ["העברה"])
    ]);
    typeSelect.addEventListener("change", () => { filters.type = typeSelect.value; renderChart(); });
    const allCats = [...PF.categories.all("income"), ...PF.categories.all("expense")];
    const catSelect = h("select", {}, [
      h("option", { value: "", selected: !filters.categoryId }, ["כל הקטגוריות"]),
      ...allCats.map(c => h("option", { value: c.id, selected: c.id === filters.categoryId }, [c.name]))
    ]);
    catSelect.addEventListener("change", () => { filters.categoryId = catSelect.value; renderChart(); });
    const searchInput = h("input", { type: "text", placeholder: "חיפוש חופשי (תיאור / הערות)", value: filters.search });
    searchInput.addEventListener("input", () => { filters.search = searchInput.value; renderChart(); });
    const unclassifiedCb = h("label", { style: "display:flex; align-items:center; gap:6px; white-space:nowrap" }, [
      h("input", { type: "checkbox", checked: filters.unclassified, onchange: e => { filters.unclassified = e.target.checked; renderChart(); } }),
      "רק לא מסווג"
    ]);

    // Filters, group-by and card checkboxes all live in a narrow sidebar
    // instead of a full-width toolbar, so the chart itself gets most of the
    // card's width. In this RTL layout the first flex child sits on the
    // right, so the sidebar (declared first in the row below) lands to the
    // right of the chart.
    const filterCol = h("div", { style: "display:flex; flex-direction:column; gap:8px" }, [fromInput, toInput, accSelect, typeSelect, catSelect, searchInput, unclassifiedCb]);
    const groupCol = h("div", { style: "margin-top:8px; display:flex; flex-direction:column; gap:8px" }, [
      h("div", { class: "field" }, [h("label", {}, ["קבץ לפי"]), groupBySelect]),
      h("div", { class: "field" }, [h("label", {}, ["מדד"]), measureSelect])
    ]);

    const cardFilterCol = h("div", { style: "display:flex; flex-direction:column; gap:6px; margin-top:8px" });
    if (PF.cards.all().length) {
      cardFilterCol.appendChild(h("span", { style: "font-weight:600" }, ["כרטיסים:"]));
      PF.cards.all().forEach(c => {
        const cb = h("input", { type: "checkbox", checked: filters.cardIds.includes(c.id) });
        cb.addEventListener("change", () => {
          filters.cardIds = filters.cardIds.filter(id => id !== c.id);
          if (cb.checked) filters.cardIds.push(c.id);
          renderChart();
        });
        cardFilterCol.appendChild(h("label", { style: "display:flex; align-items:center; gap:4px" }, [cb, c.name]));
      });
    }

    const chartWrap = h("div", { class: "chart-wrap" }, [h("canvas", { id: "chart-groupby" })]);
    const listWrap = h("div", {});
    const titleEl = h("h3", {}, ["ניתוח לפי קבוצה"]);

    const sidebar = h("div", { style: "flex:0 0 220px" }, [filterCol, groupCol, cardFilterCol]);
    const main = h("div", { style: "flex:1 1 auto; min-width:0" }, [chartWrap, listWrap]);

    // One sortable value + a color per group. groupKey() decides which
    // bucket a row falls into; colorForTypes() decides the bar's color from
    // the mix of transaction types that fed it — a pure bucket (e.g.
    // grouping by category with the type filter set to "הוצאה") gets its
    // type's color (red here), a genuinely mixed one falls back to blue.
    function groupKey(t) {
      switch (filters.groupBy) {
        case "month": return t.date.slice(0, 7);
        case "category": {
          if (t.type === "transfer") return "(העברה)";
          const cat = t.categoryId ? PF.categories.byId(t.categoryId) : null;
          return cat ? cat.name : (t.isAdjustment ? "התאמת יתרה" : "לא מסווג");
        }
        case "card": return t.cardId ? (PF.cards.byId(t.cardId) || {}).name || "לא ידוע" : "ללא כרטיס";
        case "account": {
          if (t.type === "transfer") return PF.transactions.transferLabel(t);
          const acc = data.accounts.find(a => a.id === t.accountId);
          return acc ? acc.name : "?";
        }
        case "payee": return (t.payee || "").trim() || "(ללא תיאור)";
        case "type": return TYPE_LABELS[t.type] || t.type;
        default: return "?";
      }
    }

    function colorForTypes(byType) {
      const present = Object.keys(byType).filter(k => byType[k]);
      if (present.length === 1) return TYPE_COLORS[present[0]] || MIXED_COLOR;
      return MIXED_COLOR;
    }

    function renderChart() {
      persisted.save(); // single choke point — every filter/group/measure change lands here
      const rows = PF.transactions.filter(filters);
      const groups = {};
      rows.forEach(t => {
        const key = groupKey(t);
        groups[key] = groups[key] || { sum: 0, count: 0, byType: { income: 0, expense: 0, transfer: 0 } };
        groups[key].sum += t.amount;
        groups[key].count += 1;
        groups[key].byType[t.type] = (groups[key].byType[t.type] || 0) + t.amount;
      });
      let entries = Object.entries(groups).map(([key, g]) => [key, filters.measure === "amount" ? g.sum : g.count, colorForTypes(g.byType)]);
      // A month grouping is a trend — keep it chronological. Everything else
      // is a ranking, so the biggest/most-frequent group belongs on top.
      if (filters.groupBy === "month") entries.sort((a, b) => a[0] < b[0] ? -1 : 1);
      else entries.sort((a, b) => b[1] - a[1]);
      const TOP_N = 20;
      const shown = entries.slice(0, TOP_N);

      listWrap.innerHTML = "";
      if (!shown.length) {
        listWrap.appendChild(h("p", { class: "empty-state" }, ["אין תנועות התואמות לסינון."]));
      } else {
        const list = h("table");
        list.appendChild(h("tbody", {}, shown.map(([key, val]) =>
          h("tr", {}, [h("td", {}, [filters.groupBy === "month" ? PF.simulate.monthLabel(key) : key]),
            h("td", { class: "amount" }, [filters.measure === "amount" ? money(val) : String(val)])])
        )));
        listWrap.appendChild(list);
        if (entries.length > TOP_N) listWrap.appendChild(h("p", { class: "empty-state" }, [`+ עוד ${entries.length - TOP_N} קבוצות`]));
      }

      PF.dashboard.renderOrUpdate("chart-groupby", {
        type: "bar",
        data: {
          labels: shown.map(([key]) => filters.groupBy === "month" ? PF.simulate.monthLabel(key) : key),
          datasets: [{
            label: filters.measure === "amount" ? "סכום" : "מספר תנועות",
            data: shown.map(([, val]) => val),
            backgroundColor: shown.map(([, , color]) => color)
          }]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          indexAxis: filters.groupBy === "month" ? "x" : "y",
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: c => filters.measure === "amount" ? money(c.parsed[filters.groupBy === "month" ? "y" : "x"]) : c.parsed[filters.groupBy === "month" ? "y" : "x"] } }
          }
        }
      });
    }

    const card = h("div", { class: "card" }, [
      titleEl,
      h("div", { class: "row", style: "align-items:flex-start" }, [sidebar, main])
    ]);
    requestAnimationFrame(renderChart);
    return card;
  }
};
