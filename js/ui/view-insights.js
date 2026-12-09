window.PF = window.PF || {};
PF.views = PF.views || {};

// Insights: learning from what already happened (see PF.insights), laid out
// like the Forecast page:
// - a hero: this month so far, spent vs. where a typical month would be by now;
// - "to handle": charges worth checking, household purchases to claim back
//   from the joint account, statements that look missing — or a single
//   "nothing to handle" line;
// - four stat cards, one number each, details on demand;
// - tabs for the deeper views: this month by category, where the money went,
//   plan vs. actual, recurring charges, and data coverage.
PF.views.insights = function (root) {
  const { h, money } = PF.ui;
  const I = PF.insights;
  const S = PF.simulate;
  const HH = PF.household;
  const monthShort = m => S.monthLabel(m).replace(/ 20(\d\d)$/, " $1");
  const num = text => h("span", { class: "fc-num" }, [text]);

  if (!PF.store.data.transactions.length) {
    root.appendChild(h("div", { class: "card" }, [h("p", { class: "empty-state" }, ["אין עדיין תנועות."])]));
    return;
  }
  S.refresh();
  I.ensureSnapshot();

  const persisted = PF.ui.persistentObject("pf_insights_prefs_v1", { tab: "month" });
  const prefs = persisted.state;
  const TABS = [
    ["month", "החודש לפי קטגוריה"],
    ["flows", "לאן הלך הכסף"],
    ["plan", "תכנון מול ביצוע"],
    ["subs", "חיובים קבועים"],
    ...(PF.isJoint ? [["dolly", "🐶 דולי"]] : []),
    ...(!PF.isJoint && PF.transport ? [["transport", "🚗 תחבורה"]] : []),
    ["coverage", "כיסוי נתונים"]
  ];
  // Joint app: the transfer plan, and whether "a normal month" still comes
  // from the Gabbay baseline (too little history of its own for averages).
  const jp = PF.isJoint ? PF.jointUI.currentPlan() : null;
  const baselineMode = !!(jp && jp.usesBaseline);
  const sinceMonth = PF.isJoint && PF.joint.jointBank() && PF.joint.jointBank().openingDate ? PF.joint.jointBank().openingDate.slice(0, 7) : "";
  if (!TABS.some(([k]) => k === prefs.tab)) prefs.tab = "month";

  // Everything the page shows, computed once.
  const so = I.monthSoFar();
  if (jp) {
    so.totalTypical = jp.routine;
    // The month the joint account opened: the pace runs from the opening day.
    if (sinceMonth === so.month) {
      const open = Number(PF.joint.jointBank().openingDate.slice(8, 10));
      so.pace = Math.max(0, Number(PF.todayStr().slice(8, 10)) - open + 1) / S.daysInMonth(so.month);
    }
  }
  const flows = I.monthlyFlows(6).filter(f => f.month >= sinceMonth);
  const pva = I.planVsActual(4).filter(m => m.month >= sinceMonth);
  const subs = I.subscriptions();
  const subsTotal = subs.reduce((s, x) => s + x.amount, 0);
  const cov = I.coverage(6);
  const alerts = I.chargeAlerts();
  const joint = HH.sinceJoint();
  const fullFlows = flows.filter(f => !f.partial);
  const lastFull = fullFlows[fullFlows.length - 1];
  const lastPva = pva.filter(m => !m.partial).pop();

  const PARTS = [
    ["fixed", "קבועים", "מנויים, ביטוחים, הלוואה", "#7c3aed"],
    ["everyday", "שוטפות", "", "#dc2626"],
    ["big", "גדולות", "500 ₪ ומעלה", "#f97316"],
    ["installments", "תשלומים", "", "#a16207"],
    ["household", "קניות לבית", "מהכסף שלך", "#0f766e"],
    ["toShared", "לחשבון המשותף", "", "#64748b"],
    ["toOthers", "לאנשים אחרים", "", "#0ea5e9"]
  ].filter(([k]) => !PF.isJoint || !["household", "toShared", "toOthers"].includes(k));

  root.appendChild(h("div", { class: "fc-head" }, [h("h2", {}, ["תובנות"])]));
  root.appendChild(hero());
  root.appendChild(todo());
  root.appendChild(stats());
  const tabsRoot = h("div", { class: "fc-tabs", role: "tablist" }, TABS.map(([k, label]) =>
    h("button", { role: "tab", onclick: () => showTab(k) }, [label, k === "coverage" && missingRows().length ? h("span", { class: "fc-count ins-tab-count" }, [String(missingRows().length)]) : null])));
  const panelRoot = h("div");
  root.appendChild(tabsRoot);
  root.appendChild(panelRoot);
  showTab(prefs.tab);

  // ---- hero: this month so far -------------------------------------------------------
  function hero() {
    const pacePct = Math.round(so.pace * 100);
    const expected = so.totalTypical * so.pace;
    const diff = so.totalSpent - expected;
    const tolerance = Math.max(150, expected * 0.05);
    const status = diff > tolerance
      ? h("span", { class: "fc-status bad" }, ["● מעל הקצב של חודש רגיל ב-", num(money(diff))])
      : diff < -tolerance
        ? h("span", { class: "fc-status ok" }, ["● מתחת לקצב של חודש רגיל ב-", num(money(-diff))])
        : h("span", { class: "fc-status ok" }, ["● בקצב של חודש רגיל"]);
    const incomeRatio = so.incomeTypical > 0 ? so.incomeSoFar / so.incomeTypical : 0;
    return h("div", { class: "card fc-hero" }, [
      h("div", { class: "fc-hero-top" }, [status]),
      h("div", { class: "fc-hero-label" }, [`הוצאות ב${S.monthLabel(so.month)} עד היום`]),
      h("div", { class: "fc-hero-value" }, [money(so.totalSpent)]),
      h("div", { class: "fc-hero-meta" }, [
        h("span", {}, [jp && sinceMonth === so.month ? `החשבון נפתח ב-${S.shortDate(PF.joint.jointBank().openingDate)}: ${pacePct}% מחודש` : `עברו ${pacePct}% מהחודש`]),
        h("span", {}, ["בחודש רגיל עד היום ", num(money(expected))]),
        h("span", {}, ["בכל החודש ", num(money(so.totalTypical))])
      ]),
      meter(so.totalSpent, so.totalTypical, so.pace, "big"),
      jp ? jointIncome() : h("div", { class: "ins-hero-income" }, [
        h("div", { class: "ins-hero-income-text" }, [
          h("span", { class: "fc-stat-label" }, ["הכנסות עד היום"]),
          h("span", {}, [h("b", { class: "fc-num" }, [money(so.incomeSoFar)]), " מתוך כ-", num(money(so.incomeTypical)), " בחודש"])
        ]),
        h("div", { class: "ins-meter income" }, [h("div", { class: "ins-meter-fill", style: `width:${Math.min(100, incomeRatio * 100)}%` })])
      ]),
      h("details", { class: "fc-details" }, [h("summary", {}, ["איך זה מחושב?"]),
        h("div", { class: "sim-note", style: "font-size:12.5px" }, jp ? [
          "\"חודש רגיל\" = ההוצאות של חודש רגיל לפי התחזית: חשבונות הבית, הקניות השוטפות ",
          baselineMode ? "(לפי גבאי, עד שיהיו חודשיים של נתונים כאן)" : "(ממוצע 90 הימים האחרונים)",
          " ודולי. הקו האנכי בפס = איפה אמורים להיות היום אם מוציאים בקצב קבוע. כולל קניות מכסף פרטי; בלי הוצאות חד-פעמיות של דולי. הוצאות בכרטיס מופיעות רק אחרי ייבוא קובץ הכרטיס."
        ] : [
          "\"חודש רגיל\" = ממוצע 90 הימים האחרונים לפי קטגוריה. הקו האנכי בפס = איפה אמורים להיות היום אם מוציאים בקצב קבוע. ",
          "הוצאות בכרטיס מופיעות רק אחרי ייבוא קובץ הכרטיס, וקניות לבית לא נספרות (המשותף משלם עליהן)."
        ])
      ])
    ]);
  }

  // Joint: this month's transfers in, per person, against the plan.
  function jointIncome() {
    const people = PF.joint.people();
    const cur = S.currentMonth();
    const paid = jp.contributed;
    const planned = jp.months.find(m => m.month === cur);
    return h("div", { class: "ins-hero-income" }, [
      h("div", { class: "ins-hero-income-text" }, [
        h("span", { class: "fc-stat-label" }, ["העברות החודש"]),
        h("span", {}, people.map((p, i) => [i ? " · " : "", `${p.name} `, h("b", { class: "fc-num" }, [paid[p.id] ? money(paid[p.id]) : "עוד לא"]),
          planned ? [" מתוך ", num(money(planned.perPerson[p.id]))] : []]).flat(2))
      ])
    ]);
  }

  // A progress bar: spent out of typical, with a marker where "by now" is.
  function meter(spent, typical, pace, size) {
    const ratio = typical > 0 ? spent / typical : (spent > 0 ? 2 : 0);
    const ahead = spent > typical * pace * 1.1 && spent - typical * pace > 50;
    return h("div", { class: "ins-meter" + (size ? " " + size : ""), title: `${Math.round(ratio * 100)}% מחודש רגיל` }, [
      h("div", { class: "ins-meter-fill" + (ratio > 1 ? " over" : ahead ? " warn" : ""), style: `width:${Math.min(100, ratio * 100)}%` }),
      pace != null ? h("div", { class: "ins-meter-pace", style: `inset-inline-start:${Math.round(pace * 100)}%` }) : null
    ]);
  }

  // ---- to handle -------------------------------------------------------------------------
  function missingRows() {
    return cov.rows.map(r => ({ name: r.name, months: cov.months.filter((m, i) => r.cells[i].missing) })).filter(r => r.months.length);
  }

  function todo() {
    const items = [];
    alerts.forEach(a => items.push(todoItem("⚠️", "bad",
      [a.payee, " · ", num(money(a.amount)), " · ", S.shortDate(a.date), a.txn ? PF.ui.comment(a.txn) : null], a.text,
      [h("button", { class: "small", onclick: () => { I.dismissAlert(a.id); PF.app.render(); } }, ["בדקתי, תקין"])])));

    if (jp) jointTodo(items);

    if (!PF.isJoint && joint.open.length) {
      const list = h("div", { class: "ins-todo-list", hidden: true }, joint.open.map(t => h("div", { class: "ins-todo-row" }, [
        h("span", { class: "ins-todo-date" }, [S.shortDate(t.date)]),
        h("span", { class: "grow" }, [t.payee || "-", HH.byRule(t) ? h("span", { class: "ins-chip" }, ["לפי שם החנות"]) : null, PF.ui.comment(t)]),
        h("b", { class: "fc-num" }, [money(t.amount)]),
        h("button", { class: "small", onclick: () => { HH.setClaimed([t.id], true); PF.app.render(); } }, ["הוחזר לי"]),
        h("button", { class: "small ghost", title: "לא קנייה לבית — להחזיר לחישוב ההוצאות שלך", onclick: () => { HH.setTag(t.id, false); PF.app.render(); } }, ["אישי"])
      ])));
      const toggle = h("button", { class: "small ghost", "aria-expanded": "false", onclick: () => {
        list.hidden = !list.hidden;
        toggle.setAttribute("aria-expanded", list.hidden ? "false" : "true");
        toggle.textContent = list.hidden ? "הצג" : "הסתר";
      } }, ["הצג"]);
      const n = joint.open.length;
      items.push(todoItem("🏠", "warn",
        [n === 1 ? "קנייה אחת לבית שילמת מהכסף שלך" : `${n} קניות לבית שילמת מהכסף שלך`, " · ", num(money(joint.openTotal)), " לקבל מהמשותף"],
        `מאז ${S.shortDate(joint.since)} החשבון המשותף משלם על הבית. אחרי שהעברת לעצמך את הכסף, סמן "הוחזר לי".`,
        [toggle, h("button", { class: "small", onclick: () => { HH.setClaimed(joint.open.map(t => t.id), true); PF.app.render(); } }, [n === 1 ? "הוחזר לי" : "כולן הוחזרו"])],
        list));
    }

    missingRows().forEach(r => items.push(todoItem("📄", "warn",
      [`חסרות תנועות: ${r.name}`],
      `אין תנועות ב${r.months.map(m => S.monthLabel(m)).join(", ")} — כנראה קובץ שלא יובא. ממוצעים מחודשים כאלה פחות אמינים.`,
      [h("button", { class: "small", onclick: () => PF.app.navigate("import") }, ["לייבוא"])])));

    if (!items.length) {
      return h("div", { class: "card ins-todo ins-todo-clear" }, [h("span", { class: "ins-todo-icon ok" }, ["✓"]), h("span", {}, [PF.isJoint ? "אין דברים לטיפול — שניכם העברתם, אין חוב פתוח, אין חיובים חשודים ולא חסרים קבצים." : "אין דברים לטיפול — אין חיובים חשודים, אין קניות לבית לקבל עליהן כסף, ולא חסרים קבצים."])]);
    }
    return h("div", { class: "card ins-todo" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["לטיפול ", h("span", { class: "fc-count" }, [String(items.length)])])]),
      ...items
    ]);
  }

  // Joint: transfers not made yet this month, the account dipping before the
  // money lands, the debt between you, rows without a category.
  function jointTodo(items) {
    const J = PF.joint;
    const cur = S.currentMonth();
    const today = Number(PF.todayStr().slice(8, 10));
    const paid = jp.contributed;
    const anyPaid = jp.paidThisMonth > 0;
    const planned = jp.months.find(m => m.month === cur);
    J.people().forEach(p => {
      if (paid[p.id] || (!anyPaid && today < jp.day)) return;
      const other = J.other(p.id);
      const amount = planned ? planned.perPerson[p.id] : paid[other.id];
      items.push(todoItem("💸", "warn", [`${p.name} עוד לא העביר/ה ב${S.monthLabel(cur)}`, amount ? [" · ", num(money(amount))] : ""].flat(),
        anyPaid ? `${other.name} כבר העביר/ה ${money(paid[other.id])}.` : `בדרך כלל אתם מעבירים עד ה-${jp.day} בחודש.`,
        [h("button", { class: "small", onclick: () => PF.app.navigate("dashboard") }, ["לרישום העברה"])]));
    });
    const f = jp.first;
    if (f && f.lowBeforeTransfer < 0) {
      items.push(todoItem("⚠️", "bad", [`ב-${PF.CARD_BILLING_DAY}/${Number(jp.startMonth.slice(5))} החשבון המשותף יורד ל`, num(money(f.lowBeforeTransfer))],
        `החיובים של ה-${PF.CARD_BILLING_DAY} יורדים לפני שההעברות מגיעות ב-${jp.day}. כדאי להעביר עד ה-${PF.CARD_BILLING_DAY - 1}.`,
        [h("button", { class: "small", onclick: () => PF.jointUI.setDay(PF.CARD_BILLING_DAY - 1) }, [`להעביר כל חודש ב-${PF.CARD_BILLING_DAY - 1}`])]));
    }
    const dbt = J.debt();
    if (dbt.from && dbt.amount >= 1) {
      items.push(todoItem("🤝", "warn", [J.debtLabel(dbt)],
        "קניות משותפות מכסף פרטי והחזרים ביניכם. כשמחזירים — רושמים \"החזר חוב\" ברישום המהיר.",
        [h("button", { class: "small", onclick: () => PF.app.navigate("dashboard") }, ["לרישום החזר"])]));
    }
    const unclassified = PF.store.data.transactions.filter(t => t.type !== "transfer" && !t.categoryId && !S.isAdjustment(t) && !PF.transactions.isCardRow(t));
    if (unclassified.length) {
      items.push(todoItem("🏷️", "warn", [unclassified.length === 1 ? "תנועה אחת בלי קטגוריה" : `${unclassified.length} תנועות בלי קטגוריה`],
        unclassified.slice(0, 3).map(t => `${S.shortDate(t.date)} ${t.payee || "-"} ${money(t.amount)}`).join(" · "),
        [h("button", { class: "small", onclick: () => PF.app.navigate("transactions") }, ["לתנועות"])]));
    }
  }

  function todoItem(icon, tone, title, text, actions, extra) {
    return h("div", { class: "ins-todo-item" }, [
      h("div", { class: "ins-todo-main" }, [
        h("span", { class: "ins-todo-icon " + tone }, [icon]),
        h("div", { class: "grow" }, [
          h("div", { class: "ins-todo-title" }, title),
          text ? h("div", { class: "ins-todo-text" }, [text]) : null
        ]),
        h("div", { class: "ins-todo-actions" }, actions)
      ]),
      extra || null
    ]);
  }

  // ---- stat cards -----------------------------------------------------------------------
  function stats() {
    const cards = [];
    if (lastFull) {
      cards.push(stat(`נשאר ב${S.monthLabel(lastFull.month)}`, signed(lastFull.net), lastFull.net < 0 ? "neg" : "pos",
        [h("span", {}, ["נכנס ", num(money(lastFull.income)), " · יצא ", num(money(lastFull.out))]),
          lastFull.toOthers ? h("span", {}, [`בנוסף ${money(lastFull.toOthers)} שהועברו לאנשים (לא נספר)`]) : null],
        PARTS.filter(([k]) => lastFull[k]).map(([k, label]) => line(label, money(lastFull[k]))
        )));
    }
    if (lastPva) {
      const d = lastPva.actualExpense - lastPva.planExpense;
      cards.push(stat(`הוצאות מול התכנון ב${S.monthLabel(lastPva.month)}`, signed(d), d > 0 ? "neg" : "pos",
        [h("span", {}, ["תוכנן ", num(money(lastPva.planExpense)), " · בפועל ", num(money(lastPva.actualExpense))])],
        lastPva.gaps.slice(0, 4).map(g => line(g.name, signed(g.diff)))));
    }
    cards.push(stat("חיובים קבועים בחודש", money(subsTotal), "",
      [subs.length === 1 ? "חיוב אחד שחוזר כל חודש" : `${subs.length} חיובים שחוזרים כל חודש`],
      subs.slice(0, 4).map(s => line(s.name, money(s.amount)))));
    if (fullFlows.length) {
      const avg = fullFlows.reduce((s, f) => s + f.net, 0) / fullFlows.length;
      cards.push(stat("נשאר בממוצע בחודש", signed(avg), avg < 0 ? "neg" : "pos",
        [`ב-${fullFlows.length} החודשים המלאים האחרונים`],
        fullFlows.map(f => line(S.monthLabel(f.month), signed(f.net)))));
    }
    return h("div", { class: "fc-stats" }, cards);
  }

  function stat(label, value, cls, captions, details) {
    return h("div", { class: "fc-stat" }, [
      h("div", { class: "fc-stat-label" }, [label]),
      h("div", { class: "fc-stat-value " + (cls || "") }, [value]),
      ...captions.filter(Boolean).map(t => h("div", { class: "fc-stat-cap" }, [t])),
      details && details.length ? h("details", { class: "fc-details" }, [h("summary", {}, ["פרטים"]), ...details]) : null
    ]);
  }
  function line(label, value) { return h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label]), h("b", { class: "fc-num" }, [value])]); }
  function howto(text) { return h("details", { class: "fc-details ins-howto" }, [h("summary", {}, ["איך זה מחושב?"]), h("div", { class: "sim-note", style: "font-size:12.5px" }, text)]); }

  // ---- tabs ---------------------------------------------------------------------------------
  function showTab(key) {
    prefs.tab = key;
    persisted.save();
    [...tabsRoot.children].forEach((b, i) => { const on = TABS[i][0] === key; b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
    const panel = { month: monthPanel, flows: flowsPanel, plan: planPanel, subs: subsPanel, dolly: dollyPanel, transport: transportPanel, coverage: coveragePanel }[key]();
    panelRoot.innerHTML = "";
    panelRoot.appendChild(panel.el);
    if (panel.after) requestAnimationFrame(panel.after);
  }

  // ---- tab: this month by category -------------------------------------------------------------
  function monthPanel() {
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [
        h("h3", {}, [`${S.monthLabel(so.month)} לפי קטגוריה`]),
        h("span", { class: "sim-note" }, [h("b", { class: "fc-num", style: "color:var(--c-navy)" }, [money(so.totalSpent)]), " מתוך ", num(money(so.totalTypical)), " בחודש רגיל"])
      ]),
      h("div", { class: "ins-legend" }, [
        h("span", {}, [h("i", { class: "ins-swatch" }), "עד היום"]),
        h("span", {}, [h("i", { class: "ins-swatch pace" }), "איפה חודש רגיל היה היום"]),
        h("span", {}, [h("i", { class: "ins-swatch warn" }), "מהר מהרגיל"]),
        h("span", {}, [h("i", { class: "ins-swatch over" }), "עבר חודש רגיל שלם"])
      ]),
      baselineMode ? h("p", { class: "sim-note", style: "font-size:12.5px; margin:0 0 10px" }, [
        `לחשבון המשותף יש עדיין רק ${jp.historyDays} ימים של נתונים, אז אין עדיין "חודש רגיל" לכל קטגוריה — רק סה"כ לפי גבאי. ההשוואה לפי קטגוריה תופיע אחרי חודשיים.`
      ]) : null,
      ...so.rows.filter(r => !baselineMode || r.spent > 0).map(r => {
        const payees = r.rows && r.rows.length ? r.rows.map(t => `${t.payee} ${money(t.amount)}`).join(" · ") : "";
        return h("div", { class: "ins-cat" }, [
          h("div", { class: "ins-cat-name" }, [r.name, payees ? h("div", { class: "fc-item-note", title: payees }, [payees]) : null]),
          h("div", { class: "ins-cat-amt" }, [h("b", { class: "fc-num" }, [money(r.spent)]), baselineMode ? null : h("span", { class: "ins-cat-typ" }, ["מתוך ", num(money(r.typical))])]),
          baselineMode ? h("div") : h("div", { class: "ins-cat-bar" }, [meter(r.spent, r.typical, so.pace)])
        ]);
      })
    ]);
    return { el };
  }

  // ---- tab: where the money went ---------------------------------------------------------------
  function flowsPanel() {
    const today = PF.todayStr();
    const ex = HH.excludedIn(S.addDays(today, -90), today);
    const before = ex.rows.filter(t => !joint.since || t.date < joint.since).sort((a, b) => (a.date < b.date ? 1 : -1));
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["לאן הלך הכסף"]), h("span", { class: "sim-note" }, ["6 חודשים אחרונים"])]),
      h("div", { class: "chart-wrap fc-chart", style: "height:280px" }, [h("canvas", { id: "ins-flow-chart" })]),
      h("div", { class: "table-scroll ins-scroll", style: "margin-top:14px" }, [h("table", { class: "ins-table" }, [
        h("thead", {}, [h("tr", {}, ["", ...flows.map(f => monthShort(f.month) + (f.partial ? " *" : "") + (f.coverageWarning.length ? " ⚠" : ""))].map(t => h("th", {}, [t])))]),
        h("tbody", {}, [
          h("tr", { class: "ins-row-strong" }, [h("td", {}, ["נכנס"]), ...flows.map(f => h("td", { class: "amount income" }, [money(f.income)]))]),
          ...PARTS.map(([k, label, hint, color]) => h("tr", {}, [
            h("td", {}, [h("i", { class: "ins-dot", style: `background:${color}` }), label, hint ? h("span", { class: "ins-hint" }, [hint]) : null]),
            ...flows.map(f => h("td", { class: "amount" }, [f[k] ? money(f[k]) : "—"]))
          ])),
          h("tr", { class: "ins-row-strong" }, [h("td", {}, ["נשאר / חסר"]), ...flows.map(f => h("td", { class: "amount " + (f.net < 0 ? "expense" : "income") }, [num(signed(f.net))]))])
        ])
      ])]),
      joint.claimed.length || before.length || ex.total ? h("details", { class: "fc-details", style: "margin-top:12px" }, [
        h("summary", {}, ["קניות לבית"]),
        h("div", { class: "sim-note", style: "font-size:12.5px; margin:4px 0" }, [
          ex.total ? `התחזית לא סופרת קניות לבית: ב-90 הימים האחרונים ${money(ex.total)} (כ-${money(ex.total / 3)} לחודש), כי ההעברה החודשית למשותף כבר מכסה אותן. ` : "",
          "קנייה נחשבת \"לבית\" אם סימנת אותה ככזו ברשימת התנועות, או אם שם החנות ברשימה בהגדרות."
        ]),
        joint.claimed.length ? h("div", { class: "sim-note", style: "font-size:12.5px; margin:4px 0" }, [`כבר הוחזרו: ${joint.claimed.map(t => `${t.payee} ${money(t.amount)}`).join(" · ")}`]) : null,
        ...before.map(t => h("div", { class: "ins-todo-row" }, [
          h("span", { class: "ins-todo-date" }, [S.shortDate(t.date)]),
          h("span", { class: "grow" }, [t.payee || "-", h("span", { class: "ins-chip" }, ["לפני המשותף"]), PF.ui.comment(t)]),
          h("b", { class: "fc-num" }, [money(t.amount)]),
          h("button", { class: "small ghost", title: "לא קנייה לבית — להחזיר לחישוב ההוצאות שלך", onclick: () => { HH.setTag(t.id, false); PF.app.render(); } }, ["אישי"])
        ]))
      ]) : null,
      howto(["לפי תאריך הקנייה (לא היום שבו זה ירד מהבנק). הקו הירוק: כמה נכנס; מה שמעליו = יצא יותר ממה שנכנס. * = החודש עדיין לא נגמר. ⚠ = חסרים נתונים בחודש (ראו \"כיסוי נתונים\")."])
    ]);
    const after = () => PF.dashboard.renderOrUpdate("ins-flow-chart", {
      type: "bar",
      data: {
        labels: flows.map(f => monthShort(f.month) + (f.partial ? " *" : "") + (f.coverageWarning.length ? " ⚠" : "")),
        datasets: [
          { type: "line", label: "נכנס", data: flows.map(f => f.income), borderColor: "#16a34a", backgroundColor: "#16a34a", pointRadius: 4, tension: 0, order: 0 },
          ...PARTS.map(([k, label, , color]) => ({ label, data: flows.map(f => Math.max(0, f[k])), backgroundColor: color, stack: "out", order: 1, borderRadius: 3 }))
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, ticks: { callback: tick } } },
        plugins: { legend: { position: "bottom", labels: { boxWidth: 12, usePointStyle: true } }, tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${money(ctx.parsed.y)}` } } }
      }
    });
    return { el, after };
  }

  // ---- tab: plan vs. actual ------------------------------------------------------------------------
  function planPanel() {
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["תכנון מול ביצוע"]), h("span", { class: "sim-note" }, ["הוצאות, בלי תשלומים"])]),
      h("div", { class: "chart-wrap fc-chart", style: "height:220px" }, [h("canvas", { id: "ins-pva-chart" })]),
      h("div", { class: "ins-pva" }, pva.slice().reverse().map(m => {
        const d = m.actualExpense - m.planExpense;
        return h("div", { class: "ins-pva-row" }, [
          h("div", { class: "ins-pva-month" }, [
            h("b", {}, [S.monthLabel(m.month)]), m.partial ? h("span", { class: "ins-chip" }, ["עד היום"]) : null,
            h("div", { class: "fc-item-note" }, [m.plan.source === "snapshot" ? `תחזית מ-${S.shortDate(m.plan.takenAt)}` : m.plan.weak ? "חישוב לאחור · מעט נתונים לפני החודש" : "חישוב לאחור"])
          ]),
          h("div", { class: "ins-pva-cell" }, [
            h("span", { class: "fc-stat-label" }, ["הוצאות"]),
            h("span", {}, [h("b", { class: "fc-num" }, [money(m.actualExpense)]), " מתוך ", num(money(m.planExpense))]),
            h("span", { class: "fc-delta " + (d > 0 ? "down" : "up") }, [num(signed(d))])
          ]),
          h("div", { class: "ins-pva-cell" }, [
            h("span", { class: "fc-stat-label" }, ["הכנסות"]),
            h("span", {}, [h("b", { class: "fc-num" }, [money(m.actualIncome)]), ...(m.planIncome == null ? [] : [" מתוך ", num(money(m.planIncome))])])
          ]),
          m.endActual == null ? h("div") : h("div", { class: "ins-pva-cell" }, [
            h("span", { class: "fc-stat-label" }, ["סה\"כ בסוף החודש"]),
            h("span", {}, [h("b", { class: "fc-num" }, [money(m.endActual)]), ...(m.endPredicted == null ? [] : [" · צפי ", num(money(m.endPredicted))])])
          ]),
          m.gaps.length ? h("div", { class: "ins-pva-gaps" }, m.gaps.slice(0, 3).map(g => h("span", { class: "ins-chip " + (g.diff > 0 ? "bad" : "good") }, [g.name, " ", num(signed(g.diff))]))) : null
        ]);
      })),
      howto(["\"תוכנן\" = מה שהממוצעים אמרו בתחילת החודש: תחזית שנשמרה בתחילת החודש, ואם אין כזו — חישוב לאחור, כאילו התחזית רצה ביום שלפני החודש. מכאן והלאה תחזית נשמרת אוטומטית בכל תחילת חודש (עד ה-10)."])
    ]);
    const after = () => PF.dashboard.renderOrUpdate("ins-pva-chart", {
      type: "bar",
      data: {
        labels: pva.map(m => monthShort(m.month) + (m.partial ? " *" : "")),
        datasets: [
          { label: "תוכנן", data: pva.map(m => m.planExpense), backgroundColor: "#cbd5e1", borderRadius: 4 },
          { label: "בפועל", data: pva.map(m => m.actualExpense), backgroundColor: pva.map(m => (m.actualExpense > m.planExpense ? "#dc2626" : "#16a34a")), borderRadius: 4 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        scales: { x: { grid: { display: false } }, y: { ticks: { callback: tick } } },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${money(ctx.parsed.y)}` } } }
      }
    });
    return { el, after };
  }

  // ---- tab: recurring charges ---------------------------------------------------------------------
  function subsPanel() {
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["חיובים קבועים ", h("span", { class: "fc-count" }, [String(subs.length)])]), h("span", { class: "fc-group-total" }, [`${money(subsTotal)} לחודש`])]),
      subs.length ? h("div", {}, subs.map(s => h("div", { class: "ins-sub" }, [
        h("div", { class: "ins-sub-icon" }, [(s.name || "?").trim().charAt(0).toUpperCase()]),
        h("div", { class: "grow", style: "min-width:0" }, [
          h("div", { class: "fc-item-name" }, [s.name]),
          h("div", { class: "fc-item-note" }, [[s.source, s.lastDate ? `אחרון ${S.shortDate(s.lastDate)}` : "", s.day ? `בערך ב-${s.day} לחודש` : ""].filter(Boolean).join(" · ")])
        ]),
        h("div", { class: "ins-sub-amt" }, [
          h("b", { class: "fc-num" }, [money(s.amount)]),
          s.perCharge !== s.amount ? h("div", { class: "fc-item-note" }, [`${money(s.perCharge)} × ${Math.round(s.amount / s.perCharge)}`]) : null
        ])
      ]))) : h("p", { class: "empty-state" }, ["לא זוהו חיובים קבועים."]),
      howto(["זוהו אוטומטית: חיובים שחוזרים כל חודש בסכום דומה ב-90 הימים האחרונים (בלי הלוואות ותשלומים). חסר כאן משהו או שיש משהו מיותר? זה בדיוק מה שהתחזית מניחה."])
    ]);
    return { el };
  }

  // ---- tab: Dolly (joint app) -----------------------------------------------------------------------
  // What she cost each month, ongoing vs one-time, her plan in the forecast,
  // and every purchase with a one-click one-time / ongoing switch.
  function dollyPanel() {
    const J = PF.joint;
    const byMonth = J.dollyByMonth();
    const months = Object.keys(byMonth).sort();
    const rows = PF.store.data.transactions.filter(t => J.isDolly(t)).sort((a, b) => (a.date < b.date ? 1 : -1));
    const total = rows.reduce((s, t) => s + t.amount, 0);
    const oneTime = rows.filter(t => J.dollyOneTime(t)).reduce((s, t) => s + t.amount, 0);
    const planRows = S.itemsFor(null).filter(it => /^dolly\|/.test(it.key) && it.included);
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["🐶 דולי"]), h("span", { class: "fc-group-total" }, [`${money(total)} עד היום`])]),
      h("div", { class: "fc-stats", style: "margin-bottom:14px" }, [
        stat("שוטף", money(total - oneTime), "", ["אוכל, אילוף, וטרינר — נכנס לחודש רגיל"], null),
        stat("חד-פעמי", money(oneTime), "", ["הקנייה שלה, ציוד — לא נכנס לחודש רגיל"], null),
        stat("בתחזית בחודש", money(planRows.reduce((s, it) => s + it.amount, 0)), "",
          planRows.map(it => `${it.label.replace(/^דולי: /, "")} ${money(it.amount)}${it.durationMonths ? ` עד ${monthShort(S.addMonths(it.month, it.durationMonths - 1))}` : ""}`), null)
      ]),
      months.length ? h("div", { class: "table-scroll ins-scroll" }, [h("table", { class: "ins-table" }, [
        h("thead", {}, [h("tr", {}, ["", ...months.map(monthShort)].map(t => h("th", {}, [t])))]),
        h("tbody", {}, [
          h("tr", {}, [h("td", {}, ["שוטף"]), ...months.map(m => h("td", { class: "amount" }, [byMonth[m].ongoing ? money(byMonth[m].ongoing) : "—"]))]),
          h("tr", {}, [h("td", {}, ["חד-פעמי"]), ...months.map(m => h("td", { class: "amount" }, [byMonth[m].oneTime ? money(byMonth[m].oneTime) : "—"]))])
        ])
      ])]) : null,
      h("div", { style: "margin-top:12px" }, rows.map(t => h("div", { class: "ins-todo-row" }, [
        h("span", { class: "ins-todo-date" }, [S.shortDate(t.date)]),
        h("span", { class: "grow" }, [t.payee || "-", t.installmentTotal ? h("span", { class: "ins-chip" }, [`תשלום ${t.installmentIndex || 1}/${t.installmentTotal}`]) : null, PF.ui.comment(t)]),
        h("b", { class: "fc-num" }, [money(t.amount)]),
        h("button", { class: "small" + (J.dollyOneTime(t) ? "" : " ghost"), title: "הוצאה חד-פעמית לא נכנסת לחודש רגיל",
          onclick: () => { J.setOneTime(t.id, !J.dollyOneTime(t)); PF.app.render(); } }, [J.dollyOneTime(t) ? "חד-פעמי" : "שוטף"])
      ]))),
      howto(["קנייה נכנסת לדולי לפי הקטגוריה. חד-פעמי או שוטף: לפי שם החנות (גור לי = חד-פעמי), ואפשר להחליף בלחיצה. האוכל בתחזית נלמד מהקניות אחרי חודשיים; עד אז לפי ההערכה בהגדרות."])
    ]);
    return { el };
  }

  // ---- tab: transport (personal app) ---------------------------------------------------------------
  // Fuel, public transport, parking, tolls, rides and the car; how often you
  // fill up, and whether paying cash (a set amount) costs less per day than
  // a full tank on the card.
  function transportPanel() {
    const T = PF.transport.analyze();
    const d = S.shortDate;
    const days = n => (n == null ? "—" : `${Math.round(n * 10) / 10} ימים`);
    const METHOD = { cash: "מזומן", card: "כרטיס", mixed: "כרטיס + מזומן" };
    const { overall: o, last, compare: cmp, avgMonth: avg } = T;
    if (!T.rows.length) {
      return { el: h("div", { class: "card" }, [h("h3", {}, ["🚗 תחבורה"]), h("p", { class: "empty-state" }, ["אין עדיין הוצאות תחבורה."])]) };
    }
    const everyday = avg.total != null ? avg.total - (avg.car || 0) : null;
    const late = last && o.maxGap && T.sinceLast > o.maxGap;

    // Card vs cash.
    let compareEl = null;
    if (cmp) {
      const side = (title, x) => h("div", { class: "ins-pva-cell" }, [
        h("span", { class: "fc-stat-label" }, [title]),
        h("span", {}, [h("b", { class: "fc-num" }, [x.count === 1 ? "מילוי אחד" : `${x.count} מילויים`]), x.avgAmount ? [" · ממוצע ", num(money(x.avgAmount))] : ""].flat()),
        h("span", { class: "fc-item-note" }, [x.medianGap != null ? `בערך כל ${days(x.medianGap)}` : "עוד אין מרווח בין מילויים"]),
        h("span", { class: "fc-item-note" }, [x.perDay != null ? `${money(x.perDay)} דלק ליום` : "עלות ליום: עוד אין מספיק נתונים"])
      ]);
      const diff = cmp.before.perDay != null && cmp.after.perDay != null ? cmp.after.perDay - cmp.before.perDay : null;
      const verdict = diff == null || !cmp.enough
        ? `צריך עוד ${Math.max(1, 3 - cmp.after.count)} מילויים במזומן כדי להשוות באמת. ההשוואה ההוגנת היא כמה דלק עולה ליום (הסכום חלקי הימים עד המילוי הבא) — במזומן ממלאים פחות בכל פעם, אז גם ממלאים יותר פעמים.`
        : diff < 0
          ? `במזומן יוצא ${money(-diff)} פחות ליום — בערך ${money(-diff * 30)} בחודש.`
          : `במזומן יוצא ${money(diff)} יותר ליום (בערך ${money(diff * 30)} בחודש) — אולי נסעת יותר, או שההנחה במזומן קטנה מהצפוי.`;
      compareEl = h("div", { style: "margin-top:16px" }, [
        h("h4", { style: "margin:0 0 8px" }, [`כרטיס מול מזומן (מזומן מאז ${d(cmp.since)})`]),
        h("div", { class: "ins-pva-row", style: "grid-template-columns:1fr 1fr" }, [side("בכרטיס, לפני", cmp.before), side("במזומן, מאז", cmp.after)]),
        h("p", { class: "sim-note", style: "font-size:12.5px; margin:6px 0 0" }, [verdict])
      ]);
    }

    const shown = T.groups.filter(g => T.byMonth.some(m => m[g.key]));
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["🚗 תחבורה"]),
        everyday != null ? h("span", { class: "fc-group-total" }, [`${money(everyday)} בחודש רגיל, בלי טיפולים ורישוי`]) : null]),
      h("div", { class: "fc-stats", style: "margin-bottom:14px" }, [
        stat("כל כמה זמן ממלאים דלק", o.medianGap != null ? `כל ~${days(o.medianGap)}` : "—", "",
          [`${o.count} מילויים מאז ${d(T.fills[0].date)}`, o.minGap != null ? `בין ${o.minGap} ל-${o.maxGap} ימים` : null], null),
        stat("המילוי הבא", T.nextExpected ? `בערך ${d(T.nextExpected)}` : "—", late ? "neg" : "",
          last ? [`האחרון לפני ${T.sinceLast} ימים: ${money(last.amount)} ב${METHOD[last.method]}`, late ? "עבר יותר זמן מהרגיל" : null] : [], null),
        // Per day × 30: a monthly sum depends on which day each fill-up fell.
        stat("דלק בחודש", o.perDay != null ? `~${money(o.perDay * 30)}` : avg.fuel != null ? money(avg.fuel) : "—", "",
          [o.perDay != null ? `${money(o.perDay)} ליום` : null, o.avgAmount ? `ממוצע ${money(o.avgAmount)} למילוי` : null], null),
        stat("רכב: טיפולים ורישוי", avg.car != null ? money(avg.car) : "—", "",
          ["ממוצע לחודש — בפועל לא כל חודש"],
          T.rows.filter(x => x.group === "car").map(({ t }) => line(h("span", {}, [`${d(t.date)} ${t.payee}`, PF.ui.comment(t)]), money(t.amount))))
      ]),
      h("div", { class: "chart-wrap fc-chart", style: "height:220px" }, [h("canvas", { id: "ins-fuel-chart" })]),
      compareEl,
      h("details", { class: "fc-details", style: "margin-top:14px" }, [
        h("summary", {}, ["כל המילויים"]),
        ...T.fills.slice().reverse().map(f => h("div", { class: "ins-todo-row" }, [
          h("span", { class: "ins-todo-date" }, [d(f.date)]),
          h("span", { class: "grow" }, [f.rows.map(t => t.payee).join(" + "), h("span", { class: "ins-chip" + (f.method === "cash" ? " good" : "") }, [METHOD[f.method]]),
            ...f.rows.map(t => PF.ui.comment(t))]),
          h("span", { class: "fc-item-note" }, [f.gap != null ? `${f.gap} ימים מהקודם` : "הראשון"]),
          h("b", { class: "fc-num" }, [money(f.amount)])
        ]))
      ]),
      h("h4", { style: "margin:16px 0 8px" }, ["לפי חודש"]),
      h("div", { class: "table-scroll ins-scroll" }, [h("table", { class: "ins-table" }, [
        h("thead", {}, [h("tr", {}, ["", ...T.byMonth.map(m => monthShort(m.month) + (m.partial ? " *" : ""))].map(t => h("th", {}, [t])))]),
        h("tbody", {}, [
          ...shown.map(g => h("tr", {}, [
            h("td", {}, [h("i", { class: "ins-dot", style: `background:${g.color}` }), `${g.icon} ${g.name}`]),
            ...T.byMonth.map(m => h("td", { class: "amount" }, [m[g.key] ? money(m[g.key]) : "—"]))
          ])),
          h("tr", { class: "ins-row-strong" }, [h("td", {}, ["סה\"כ"]), ...T.byMonth.map(m => h("td", { class: "amount" }, [num(money(m.total))]))])
        ])
      ])]),
      howto([
        `המילויים: קניות בתחנות דלק (פז, Yellow, אלון, סונול, דלק...) מקטגוריית "תחבורה ואנרגיה", מ-${money(PF.transport.FILL_MIN)} ומעלה — מתחת לזה זו כנראה החנות בתחנה. שני חיובים באותו יום = מילוי אחד. `,
        "כשמשלמים במזומן: לרשום הוצאה מ\"מזומן\" בקטגוריית \"תחבורה ואנרגיה\" עם \"דלק\" בתיאור. ",
        "\"המילוי הבא\" = המילוי האחרון + המרווח החציוני. \"דלק ליום\" = כל מה שמילאת חלקי הימים שזה הספיק (בלי המילוי האחרון, שעדיין במיכל). ",
        "חודש רגיל = ממוצע החודשים המלאים; החודש הראשון בנתונים לא נספר אם התחיל באמצעו. * = החודש עדיין לא נגמר."
      ])
    ].filter(Boolean));
    const after = () => PF.dashboard.renderOrUpdate("ins-fuel-chart", {
      type: "bar",
      data: {
        labels: T.fills.map(f => d(f.date)),
        datasets: [{ label: "מילוי", data: T.fills.map(f => f.amount), borderRadius: 4,
          backgroundColor: T.fills.map(f => (f.method === "card" ? "#f97316" : "#16a34a")) }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        scales: { x: { grid: { display: false } }, y: { ticks: { callback: tick } } },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: c => { const f = T.fills[c.dataIndex]; return `${money(f.amount)} · ${METHOD[f.method]}${f.gap != null ? ` · ${f.gap} ימים מהקודם` : ""}`; } } }
        }
      }
    });
    return { el, after };
  }

  // ---- tab: data coverage --------------------------------------------------------------------------
  function coveragePanel() {
    const missingCount = cov.rows.reduce((s, r) => s + r.cells.filter(c => c.missing).length, 0);
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["כיסוי נתונים"]),
        h("span", { class: "fc-status " + (missingCount ? "bad" : "ok") }, [missingCount ? `${missingCount} חודשים חסרים` : "✓ אין חורים"])]),
      h("p", { class: "sim-note", style: "font-size:12.5px; margin:4px 0 10px" }, ["כמה תנועות יש לכל כרטיס וחשבון בכל חודש."]),
      h("div", { class: "table-scroll ins-scroll" }, [h("table", { class: "ins-coverage ins-table" }, [
        h("thead", {}, [h("tr", {}, ["", ...cov.months.map(monthShort)].map(t => h("th", {}, [t])))]),
        h("tbody", {}, cov.rows.map(r => h("tr", {}, [
          h("td", {}, [r.name]),
          ...r.cells.map(c => h("td", {}, [h("span", { class: "ins-cov-cell" + (c.missing ? " ins-missing" : c.low ? " ins-low" : c.count ? "" : " empty") }, [c.count ? String(c.count) : c.missing ? "חסר" : "—"])]))
        ])))
      ])]),
      h("div", { class: "ins-legend", style: "margin-top:10px" }, [
        h("span", {}, [h("i", { class: "ins-swatch missing" }), "חודש בלי תנועות באמצע תקופה שיש בה נתונים — כנראה קובץ שלא יובא"]),
        h("span", {}, [h("i", { class: "ins-swatch low" }), "הרבה פחות מהרגיל"])
      ])
    ]);
    return { el };
  }

  function signed(n) { return (n > 0 ? "+" : n < 0 ? "−" : "") + money(Math.abs(n)); }
  function tick(v) { return "₪" + Math.round(v).toLocaleString("he-IL"); }
};
