window.PF = window.PF || {};
PF.views = PF.views || {};

// Simulation / forecast page. Top to bottom: plain answers (a normal month,
// the lowest point, where you'll end up and how sure that is, how much you
// can spend beyond the plan, the savings goal), the upcoming-bills calendar
// with running balances, named scenarios compared side by side, the charts,
// and finally every estimated item, editable.
// Everything shown follows the "current view": the estimates plus the
// scenario you picked (or no scenario = the baseline).
PF.views.simulate = function (root) {
  const { h, money } = PF.ui;
  const data = PF.store.data;
  const S = PF.simulate;

  if (!data.accounts.length) {
    root.appendChild(h("div", { class: "card" }, [h("p", { class: "empty-state" }, ["אין עדיין חשבונות."])]));
    return;
  }

  const bankAcc = data.accounts.find(a => a.type === "bank") || data.accounts[0];
  const estimates = S.refresh();
  if (PF.insights) PF.insights.ensureSnapshot();
  const prefs = S.prefs;
  const CALENDAR_DAYS = 45;
  const SCENARIO_COLORS = ["#2563eb", "#d97706", "#059669", "#7c3aed", "#db2777"];
  const shortAcc = a => a.name.split(" - ")[0];

  // --- Header: horizon + which accounts count as "total" --------------------
  const horizonSelect = h("select", {}, [1, 2, 3, 6, 12].map(n =>
    h("option", { value: n, selected: n === prefs.horizon }, [`${n} חודשים`])
  ));
  horizonSelect.addEventListener("change", () => { prefs.horizon = Number(horizonSelect.value); S.savePrefs(); renderResults(); });

  const defaultLiquidIds = data.accounts.filter(a => !PF.accounts.EXCLUDED_FROM_TOTAL.includes(a.type)).map(a => a.id);
  const includeIds = () => prefs.includeAccountIds || defaultLiquidIds;
  const accountChecks = data.accounts.filter(a => a.type !== "external").map(a => {
    const cb = h("input", { type: "checkbox", checked: includeIds().includes(a.id) });
    cb.addEventListener("change", () => {
      const current = new Set(includeIds());
      if (cb.checked) current.add(a.id); else current.delete(a.id);
      prefs.includeAccountIds = Array.from(current);
      S.savePrefs();
      renderResults();
    });
    return h("label", { style: "display:flex; align-items:center; gap:6px; font-weight:500; color:var(--text)" }, [cb, a.name]);
  });
  const editedCount = estimates.filter(i => i.edited).length;

  root.appendChild(h("div", { class: "card" }, [
    h("div", { class: "row", style: "justify-content:space-between; align-items:center" }, [
      h("h2", { style: "margin:0" }, ["תחזית"]),
      editedCount ? h("button", { class: "ghost", onclick: resetEdits }, [`בטל ${editedCount} עריכות בהערכות`]) : null
    ]),
    h("p", { class: "sim-intro" }, ["מהיום והלאה, לפי הנתונים האמיתיים שלך: הכנסות קבועות, חיובים קבועים, תשלומים, והוצאות משתנות לפי ממוצע 90 הימים האחרונים. הוצאות בכרטיס יורדות מהבנק ב-10 לחודש הבא. הטווח מבוסס על כמה כל שורה השתנתה בין החודשים האחרונים. העריכות והתרחישים נשמרים בקובץ הנתונים."]),
    h("div", { class: "row" }, [
      h("div", { class: "field" }, [h("label", {}, ["כמה חודשים קדימה"]), horizonSelect])
    ]),
    h("div", { class: "field" }, [
      h("label", {}, ["אילו חשבונות נספרים ב\"סה\"כ\""]),
      h("div", { style: "display:flex; flex-wrap:wrap; gap:14px" }, accountChecks)
    ])
  ]));

  const answersRoot = h("div", {});
  const calendarRoot = h("div", {});
  const scenariosRoot = h("div", {});
  const chartsRoot = h("div", {});
  root.appendChild(answersRoot);
  root.appendChild(scenariosRoot);
  root.appendChild(calendarRoot);
  root.appendChild(chartsRoot);

  // --- Every estimated item, grouped -------------------------------------------
  const SECTIONS = [
    ["income", "הכנסות צפויות"],
    ["fixed", "חיובים קבועים (זוהו אוטומטית)"],
    ["cardbill", "חיוב הכרטיסים הקרוב"],
    ["installment", "תשלומים (מסתיימים לבד)"],
    ["expense", "הוצאות משתנות (ממוצע 90 יום)"],
    ["lumpy", "הוצאות גדולות וחד-פעמיות"]
  ];
  const sectionTotals = {};
  SECTIONS.forEach(([kind, title]) => {
    const rows = estimates.filter(i => i.kind === kind);
    if (!rows.length) return;
    const totalEl = h("span", { class: "sim-section-total" });
    sectionTotals[kind] = { rows, el: totalEl };
    root.appendChild(h("div", { class: "card" }, [
      h("div", { class: "row", style: "justify-content:space-between; align-items:baseline" }, [h("h3", {}, [title]), totalEl]),
      h("div", {}, rows.map(rowEl))
    ]));
  });

  const tableRoot = h("div", {});
  root.appendChild(tableRoot);

  renderScenarios();
  renderResults();

  // ---------------------------------------------------------------------------
  function resetEdits() {
    if (!confirm("לבטל את כל העריכות שעשית בשורות ההערכה ולחזור לחישוב מהנתונים?")) return;
    S.resetEstimates();
    PF.app.render();
  }

  function updateSectionTotals() {
    Object.entries(sectionTotals).forEach(([kind, { rows, el }]) => {
      if (kind === "cardbill") { el.textContent = ""; return; }
      const total = rows.filter(r => r.included && r.recurring !== false).reduce((s, r) => s + (r.amount || 0), 0);
      el.textContent = `${money(total)} לחודש`;
    });
  }

  function rowEl(it) {
    const cb = h("input", { type: "checkbox", checked: it.included, onchange: e => { S.setField(it, "included", e.target.checked); changed(); } });
    const amountInput = h("input", { type: "number", step: "0.01", value: it.amount, style: "width:110px" });
    amountInput.addEventListener("input", () => { S.setField(it, "amount", Number(amountInput.value) || 0); changed(); });
    const many = it.occurrencesPerMonth > 1;
    const dayInput = h("input", { type: "number", min: "1", max: "31", value: it.day || 1, style: "width:60px", title: "יום בחודש" });
    dayInput.addEventListener("input", () => { S.setField(it, "day", Math.min(31, Math.max(1, Number(dayInput.value) || 1))); changed(); });
    const dayWrap = h("span", { class: "sim-inline", style: many ? "display:none" : "" }, [h("span", {}, ["יום"]), dayInput]);
    const occurrencesInput = it.kind === "income"
      ? h("input", { type: "number", min: "1", max: "30", value: it.occurrencesPerMonth || 1, style: "width:55px", title: "לפצל לכמה תשלומים לאורך החודש" })
      : null;
    if (occurrencesInput) occurrencesInput.addEventListener("input", () => {
      S.setField(it, "occurrencesPerMonth", Math.min(30, Math.max(1, Number(occurrencesInput.value) || 1)));
      dayWrap.style.display = it.occurrencesPerMonth > 1 ? "none" : "";
      changed();
    });
    const isTransfer = it.type === "transfer";
    const accSelect = h("select", { style: "max-width:230px" }, PF.ui.accountOptions(isTransfer ? it.toAccountId : it.accountId));
    accSelect.addEventListener("change", () => { S.setField(it, isTransfer ? "toAccountId" : "accountId", accSelect.value); changed(); });
    const durationInput = it.durationMonths
      ? h("input", { type: "number", min: "1", value: it.durationMonths, style: "width:60px", title: "חודשים שנותרו" })
      : null;
    if (durationInput) durationInput.addEventListener("input", () => { S.setField(it, "durationMonths", Math.max(1, Number(durationInput.value) || 1)); changed(); });
    const editedBadge = h("button", {
      class: "small ghost", title: `חזרה להערכה מהנתונים (${money(it.estimated.amount)})`, style: it.edited ? "" : "display:none",
      onclick: () => { S.resetItem(it); PF.app.render(); }
    }, ["↺ נערך"]);
    function changed() { editedBadge.style.display = it.edited ? "" : "none"; renderResults(); }
    return h("div", { class: "scenario-row" }, [
      h("label", { class: "grow", style: "display:flex; align-items:flex-start; gap:8px" }, [
        cb,
        h("span", {}, [it.label, it.note ? h("span", { class: "sim-note" }, [it.note]) : null])
      ]),
      editedBadge,
      amountInput,
      dayWrap,
      occurrencesInput ? h("span", { class: "sim-inline" }, [h("span", {}, ["תשלומים בחודש"]), occurrencesInput]) : null,
      durationInput ? h("span", { class: "sim-inline" }, [h("span", {}, ["חודשים"]), durationInput]) : null,
      isTransfer ? h("span", {}, ["→"]) : null,
      accSelect
    ]);
  }

  // --- Scenarios ----------------------------------------------------------------
  function renderScenarios() {
    scenariosRoot.innerHTML = "";
    const active = S.activeScenario();
    const list = S.scenarios();
    const chip = (label, sc, color) => h("button", {
      class: "sim-chip" + ((active ? active.id : null) === (sc ? sc.id : null) ? " active" : ""),
      style: color ? `--chip:${color}` : "",
      onclick: () => { S.setActiveScenario(sc ? sc.id : null); renderScenarios(); renderResults(); }
    }, [label]);
    const chips = h("div", { class: "sim-chips" }, [
      chip("בסיס (בלי תרחיש)", null),
      ...list.map((sc, i) => chip(sc.name, sc, SCENARIO_COLORS[i % SCENARIO_COLORS.length])),
      h("button", { class: "small primary", onclick: () => { S.addScenario(); renderScenarios(); renderResults(); } }, ["+ תרחיש חדש"])
    ]);

    const body = [];
    if (!active) {
      body.push(h("p", { class: "sim-note", style: "font-size:13px" }, [
        "תרחיש = רשימה של שינויים שאתה בודק: קנייה גדולה, הכנסה חדשה, מלגה שנגמרת, הוצאה קבועה חדשה. בחר תרחיש כדי לראות את התחזית איתו, או צור חדש. כל התרחישים מוצגים יחד בטבלת ההשוואה ובגרף."
      ]));
    } else {
      const nameInput = h("input", { type: "text", value: active.name, style: "width:200px" });
      nameInput.addEventListener("change", () => { S.renameScenario(active, nameInput.value.trim() || active.name); renderScenarios(); renderResults(); });
      const compareCb = h("input", { type: "checkbox", checked: active.compare !== false });
      compareCb.addEventListener("change", () => { active.compare = compareCb.checked; S.save(); renderResults(); });
      body.push(h("div", { class: "scenario-row", style: "border:none" }, [
        h("span", {}, ["שם:"]), nameInput,
        h("label", { style: "display:flex; align-items:center; gap:6px; margin:0" }, [compareCb, "להציג בהשוואה"]),
        h("button", { class: "small", onclick: () => { S.addScenario(`${active.name} (עותק)`, active); renderScenarios(); renderResults(); } }, ["שכפל"]),
        h("button", { class: "small", onclick: () => {
          if (!confirm(`למחוק את התרחיש "${active.name}"?`)) return;
          S.deleteScenario(active); renderScenarios(); renderResults();
        } }, ["מחק תרחיש"])
      ]));
      if (!active.items.length) body.push(h("p", { class: "empty-state" }, ["אין עדיין שינויים בתרחיש הזה."]));
      active.items.forEach(it => body.push(customRowEl(active, it)));
      body.push(h("button", { class: "small primary", onclick: () => addCustom(active) }, ["+ הוסף שינוי"]));
    }

    scenariosRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, ["תרחישים: מה אם..."]),
      chips,
      ...body,
      h("div", { id: "sim-compare" })
    ]));
  }

  function customRowEl(sc, it) {
    const monthList = S.horizonMonths(S.currentMonth(), 13);
    const set = (field, value) => { S.setField(it, field, value); renderResults(); };
    const labelInput = h("input", { type: "text", value: it.label, placeholder: "תיאור (לדוגמה: מחשב חדש)", style: "width:170px" });
    const typeSelect = h("select", { style: "width:100px" }, [
      h("option", { value: "expense", selected: it.type === "expense" }, ["הוצאה"]),
      h("option", { value: "income", selected: it.type === "income" }, ["הכנסה"]),
      h("option", { value: "transfer", selected: it.type === "transfer" }, ["העברה"])
    ]);
    const amountInput = h("input", { type: "number", step: "0.01", value: it.amount, style: "width:100px" });
    const recurringSelect = h("select", { style: "width:150px" }, [
      h("option", { value: "once", selected: !it.recurring }, ["חד-פעמי"]),
      h("option", { value: "recurring", selected: it.recurring }, ["קבוע (כל חודש)"])
    ]);
    const monthLabelSpan = h("span", {}, [it.recurring ? "מתחיל ב:" : "בחודש:"]);
    const monthSelect = h("select", { style: "width:140px" }, monthList.map(m =>
      h("option", { value: m, selected: m === it.month }, [S.monthLabel(m)])
    ));
    const DURATION_OPTIONS = [1, 2, 3, 6, 12, 18, 24];
    const durationSelect = h("select", { style: "width:170px" }, [
      h("option", { value: "0", selected: !it.durationMonths }, ["ללא הגבלה"]),
      ...DURATION_OPTIONS.map(n => h("option", { value: String(n), selected: it.durationMonths === n }, [`למשך ${n} חודשים`]))
    ]);
    const durationWrap = h("span", { style: it.recurring ? "" : "display:none" }, [h("span", {}, ["למשך:"]), durationSelect]);
    const dayInput = h("input", { type: "number", min: "1", max: "31", value: it.day || 1, style: "width:60px" });
    const accSelect = h("select", { style: "width:220px" }, PF.ui.accountOptions(it.accountId));
    const fromSelect = h("select", { style: "width:170px" }, PF.ui.accountOptions(it.fromAccountId));
    const toSelect = h("select", { style: "width:170px" }, PF.ui.accountOptions(it.toAccountId));
    const accWrap = h("span", { style: it.type === "transfer" ? "display:none" : "" }, [accSelect]);
    const transferWrap = h("span", { style: it.type === "transfer" ? "" : "display:none" }, [fromSelect, h("span", { style: "margin:0 4px" }, ["→"]), toSelect]);
    const includeCb = h("input", { type: "checkbox", checked: it.included });

    typeSelect.addEventListener("change", () => {
      accWrap.style.display = typeSelect.value === "transfer" ? "none" : "";
      transferWrap.style.display = typeSelect.value === "transfer" ? "" : "none";
      set("type", typeSelect.value);
    });
    amountInput.addEventListener("input", () => set("amount", Number(amountInput.value) || 0));
    labelInput.addEventListener("input", () => S.setField(it, "label", labelInput.value));
    labelInput.addEventListener("change", () => renderResults());
    recurringSelect.addEventListener("change", () => {
      monthLabelSpan.textContent = recurringSelect.value === "recurring" ? "מתחיל ב:" : "בחודש:";
      durationWrap.style.display = recurringSelect.value === "recurring" ? "" : "none";
      set("recurring", recurringSelect.value === "recurring");
    });
    monthSelect.addEventListener("change", () => set("month", monthSelect.value));
    durationSelect.addEventListener("change", () => set("durationMonths", Number(durationSelect.value) || null));
    dayInput.addEventListener("input", () => set("day", Math.min(31, Math.max(1, Number(dayInput.value) || 1))));
    accSelect.addEventListener("change", () => set("accountId", accSelect.value));
    fromSelect.addEventListener("change", () => set("fromAccountId", fromSelect.value));
    toSelect.addEventListener("change", () => set("toAccountId", toSelect.value));
    includeCb.addEventListener("change", () => set("included", includeCb.checked));

    const removeBtn = h("button", { class: "small", onclick: () => { S.removeItem(sc, it); renderScenarios(); renderResults(); } }, ["מחק"]);

    return h("div", { class: "scenario-row", style: "flex-direction:column; align-items:stretch" }, [
      h("div", { class: "scenario-row", style: "padding:0; border:none" }, [includeCb, labelInput, typeSelect, amountInput, removeBtn]),
      h("div", { class: "scenario-row", style: "padding:0; border:none" }, [
        h("span", {}, ["תזמון:"]), recurringSelect, monthLabelSpan, monthSelect, durationWrap,
        h("span", {}, ["יום בחודש:"]), dayInput,
        h("span", {}, ["חשבון:"]), accWrap, transferWrap
      ])
    ]);
  }

  function addCustom(sc) {
    S.addItem(sc, {
      type: "expense", label: "", amount: 0,
      accountId: bankAcc.id,
      fromAccountId: bankAcc.id, toAccountId: (data.accounts.find(a => a.type === "shared_bank") || bankAcc).id
    });
    renderScenarios();
    renderResults();
  }

  function dayLabel(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return `${d}/${m}/${String(y).slice(2)}`;
  }

  function tile(label, value, sub, negative) {
    return h("div", { class: "kpi-tile" }, [
      h("div", { class: "kpi-body" }, [
        h("span", { class: "label" }, [label]),
        h("span", { class: "value " + (negative ? "negative" : "") }, [value]),
        sub ? h("div", { class: "kpi-breakdown" }, (Array.isArray(sub) ? sub : [sub]).filter(Boolean)) : null
      ])
    ]);
  }
  function line(label, value) { return h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label]), h("b", {}, [value])]); }
  function signed(n) { return (n > 0 ? "+" : "") + money(n); }

  // --- Results ------------------------------------------------------------------
  function renderResults() {
    updateSectionTotals();
    answersRoot.innerHTML = "";
    calendarRoot.innerHTML = "";
    chartsRoot.innerHTML = "";
    tableRoot.innerHTML = "";
    const ids = includeIds();
    const horizon = prefs.horizon;
    const active = S.activeScenario();
    const items = S.itemsFor(active);
    const result = S.projectTimeline(items, horizon, ids);
    const baseline = S.projectTimeline(S.itemsFor(null), horizon, ids);
    const { months, timeline, firstProblem, monthMinLiquid, dailyTrace, flows, minBank, minBankLo } = result;
    const A = S.answers(result, items);
    const R = A.routine;
    const set = S.settings();
    const last = timeline[timeline.length - 1];
    const viewName = active ? `עם "${active.name}"` : "בלי תרחיש";

    // --- Answers -------------------------------------------------------------
    const bill = S.cardBillEstimate();
    const billRows = items.filter(i => i.kind === "cardbill" && i.included);
    const billTotal = billRows.reduce((s, i) => s + i.amount, 0);
    const grid = h("div", { class: "grid cols-3 kpi-grid" });
    const monthShort = m => S.monthLabel(m).replace(/ 20(\d\d)$/, " $1");
    const tempTotal = R.temporary.reduce((s, t) => s + t.amount, 0);
    const householdMonthly = PF.household ? PF.household.excludedIn(S.addDays(PF.todayStr(), -90), PF.todayStr()).total / 3 : 0;
    grid.appendChild(tile(
      "חודש שגרתי (בלי הוצאות גדולות)",
      signed(R.net),
      [line("נכנס", money(R.income)), line("יוצא (כולל העברה לחשבון המשותף)", money(R.out)),
        R.temporary.length ? line(`מזה תשלומים זמניים`, money(tempTotal)) : null,
        R.temporary.length ? h("span", { class: "sim-note" }, [R.temporary.map(t => `${t.label} ${money(t.amount)} עד ${monthShort(t.end)}`).join(" · ")]) : null,
        R.temporary.length ? line("כשכולם יסתיימו", signed(R.afterTemporary)) : null,
        R.endingSoon.length ? h("span", { class: "sim-note" }, [`לא נספר (מסתיים בקרוב): ${R.endingSoon.map(t => `${t.label} ${money(t.amount)} ב${monthShort(t.end)}`).join(" · ")}`]) : null,
        householdMonthly > 0 ? h("span", { class: "sim-note" }, [`🏠 קניות לבית (כ-${money(householdMonthly)} לחודש לפי 90 הימים האחרונים) לא נספרות — ההעברה למשותף מכסה אותן.`]) : null],
      R.net < 0
    ));
    grid.appendChild(tile(
      "הוצאות גדולות לא קבועות",
      R.irregular ? `−${money(R.irregular)}` : money(0),
      R.irregular
        ? [line("חודש שגרתי כולל אותן", signed(R.withIrregular)),
           h("span", { class: "sim-note" }, ["ממוצע לחודש של כל ההוצאות מעל ₪500 ב-90 הימים האחרונים. חלקן שנתיות או פעם בסמסטר (רישיון רכב, טיפול, שכר לימוד), אז בפועל זה כנראה פחות. אפשר לשנות את הסכום בשורה \"הוצאות גדולות\" למטה."])]
        : h("span", {}, ["אין הוצאות גדולות ב-90 הימים האחרונים, או שהשורה כבויה."]),
      R.withIrregular < 0
    ));
    grid.appendChild(tile(
      `הנקודה הנמוכה ב${shortAcc(bankAcc)}`,
      money(minBank.value),
      [h("span", {}, [minBank.date === PF.todayStr() ? "היום" : `ב-${dayLabel(minBank.date)}`]),
        minBankLo.value < minBank.value - 1 ? line("אם החודשים יהיו פחות טובים", money(minBankLo.value)) : null],
      minBank.value < 0
    ));
    grid.appendChild(tile(
      `סה"כ בסוף ${S.monthLabel(last.month)}`,
      money(last.liquid),
      [line("כנראה בין", `${money(last.liquidLo)} ל-${money(last.liquidHi)}`),
        h("span", {}, [`היום: ${money(A.now)} · שינוי: ${signed(last.liquid - A.now)}`])],
      last.liquid < 0
    ));
    grid.appendChild(tile(
      "אפשר להוציא עכשיו מעבר לתוכנית",
      money(A.safeToSpend),
      A.safeToSpend > 0
        ? h("span", {}, [`והסה"כ עדיין לא ירד מתחת ל-${money(A.buffer)} עד סוף ${S.monthLabel(last.month)}`])
        : h("span", {}, [`אין מרווח: ב-${dayLabel(A.lowest.date)} הסה"כ צפוי לרדת ל-${money(A.lowest.value)}, מתחת לכרית של ${money(A.buffer)}`]),
      A.safeToSpend <= 0
    ));
    grid.appendChild(tile(
      `חיוב הכרטיסים הבא (${S.shortDate(bill.date)})`,
      billRows.length ? `~${money(billTotal)}` : "אין נתון עדכני",
      billRows.length
        ? [line("ידוע עד כה", money(bill.known)), line("צפי עד סגירת המחזור", money(billTotal - bill.known))]
        : h("span", {}, ["ייבאו את קבצי הכרטיסים העדכניים כדי לראות את החיוב הקרוב"]),
      true
    ));
    let goalText;
    if (!(set.goal > 0)) goalText = "הגדר יעד למטה כדי לראות מתי תגיע אליו.";
    else if (A.goal.reached) goalText = "כבר שם 🎉";
    else if (A.goal.months == null) goalText = `בקצב הנוכחי לא מתקרבים — צריך עוד ${money(A.goal.gapPerMonth)} בחודש רק כדי לא לרדת.`;
    else goalText = `בעוד כ-${A.goal.months} חודשים (${S.monthLabel(S.addMonths(S.currentMonth(), A.goal.months))}), בקצב של ${signed(A.monthNet)} בחודש (כולל הוצאות גדולות).`;

    const bufferInput = h("input", { type: "number", min: "0", step: "100", value: set.buffer, style: "width:110px" });
    bufferInput.addEventListener("change", () => { S.setSetting("buffer", Math.max(0, Number(bufferInput.value) || 0)); renderResults(); });
    const goalInput = h("input", { type: "number", min: "0", step: "500", value: set.goal || "", placeholder: "לדוגמה 10000", style: "width:120px" });
    goalInput.addEventListener("change", () => { S.setSetting("goal", Math.max(0, Number(goalInput.value) || 0)); renderResults(); });

    answersRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, [`בקצרה (${viewName})`]),
      grid,
      h("div", { class: "scenario-row", style: "border:none; padding-bottom:0" }, [
        h("span", {}, ["כרית ביטחון (לא לרדת מתחת):"]), bufferInput,
        h("span", {}, ["יעד חיסכון בסה\"כ:"]), goalInput,
        h("span", { class: "sim-note", style: "font-size:13px; margin:0" }, [goalText])
      ])
    ]));

    const dayNote = firstProblem && firstProblem.day ? ` (${firstProblem.day} לחודש)` : "";
    answersRoot.appendChild(firstProblem
      ? h("div", { class: "card sim-banner sim-banner-bad" }, [
          h("strong", {}, [`⚠️ ${firstProblem.account.name} צפוי לרדת למינוס ב${S.monthLabel(firstProblem.month)}${dayNote}: `]),
          money(firstProblem.balance)
        ])
      : h("div", { class: "card sim-banner sim-banner-ok" }, [
          h("strong", {}, [`✓ אף חשבון לא צפוי לרדת למינוס עד סוף ${S.monthLabel(last.month)}, גם לא באמצע החודש.`])
        ]));

    renderCompare(baseline, ids, horizon);

    // --- Upcoming calendar ---------------------------------------------------
    const until = S.addDays(PF.todayStr(), CALENDAR_DAYS);
    // Everything paid through the card bill on the same day becomes one row
    // (that's how it shows up in the bank), with the biggest parts listed.
    const upcoming = [];
    dailyTrace.slice(1).filter(p => p.date <= until).forEach(p => {
      const prev = upcoming[upcoming.length - 1];
      if (p.viaCard && prev && prev.viaCard && prev.date === p.date) {
        prev.parts.push(p);
        Object.assign(prev, { amount: prev.amount + p.amount, value: p.value, bank: p.bank });
      } else {
        upcoming.push(p.viaCard ? { ...p, parts: [p] } : p);
      }
    });
    upcoming.forEach(p => {
      if (!p.parts) return;
      if (p.parts.length === 1) { delete p.parts; return; }
      p.label = `חיוב כרטיסים ${S.shortDate(p.date)}`;
      p.detail = p.parts.slice().sort((a, b) => b.amount - a.amount).slice(0, 5)
        .map(x => `${x.label.replace(/^חיוב כרטיסים [\d/]+ — /, "")} ${money(x.amount)}`).join(" · ") + (p.parts.length > 5 ? ` ועוד ${p.parts.length - 5}` : "");
    });
    const calRows = [];
    let lastDate = null;
    upcoming.forEach(p => {
      const sign = p.type === "income" ? "+" : p.type === "expense" ? "−" : "⇄";
      const cls = p.type === "income" ? "income" : p.type === "expense" ? "expense" : "";
      calRows.push(h("tr", { class: p.date !== lastDate ? "sim-cal-newday" : "" }, [
        h("td", {}, [p.date !== lastDate ? dayLabel(p.date) : ""]),
        h("td", {}, [p.label + (p.kind === "custom" ? " (תרחיש)" : ""), p.detail ? h("span", { class: "sim-note" }, [p.detail]) : null]),
        h("td", { class: "amount " + cls }, [`${sign}${money(p.amount)}`]),
        h("td", { class: "amount " + (p.bank < 0 ? "expense" : "") }, [money(p.bank)]),
        h("td", { class: "amount " + (p.value < 0 ? "expense" : "") }, [money(p.value)])
      ]));
      lastDate = p.date;
    });
    calendarRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, [`מה צפוי ב-${CALENDAR_DAYS} הימים הקרובים`]),
      upcoming.length
        ? h("div", { class: "table-scroll" }, [h("table", { class: "sim-calendar" }, [
            h("thead", {}, [h("tr", {}, ["תאריך", "מה", "סכום", "בבנק אחרי", "סה\"כ אחרי"].map(t => h("th", {}, [t])))]),
            h("tbody", {}, calRows)
          ])])
        : h("p", { class: "empty-state" }, ["אין אירועים צפויים."])
    ]));

    // --- Charts -------------------------------------------------------------
    chartsRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, ["יתרה צפויה לאורך זמן (סה\"כ)"]),
      h("p", { class: "sim-note" }, ["הקו: הצפי. האזור הצבוע: הטווח הסביר, לפי כמה ההוצאות וההכנסות השתנו בין החודשים האחרונים. קווים צבעוניים: תרחישים להשוואה. רחפו על נקודה כדי לראות מה נכנס או יצא באותו יום."]),
      h("div", { class: "chart-wrap" }, [h("canvas", { id: "sim-balance-chart" })])
    ]));
    chartsRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, ["תזרים חודשי: נכנס מול יוצא"]),
      h("p", { class: "sim-note" }, [`${S.monthLabel(months[0])}: רק מהיום והלאה. "העברות" = כסף שיוצא מהחשבונות הנספרים (למשל לחשבון המשותף).`]),
      h("div", { class: "chart-wrap" }, [h("canvas", { id: "sim-flow-chart" })])
    ]));

    // --- Month × account table -----------------------------------------------
    const shownAccounts = data.accounts.filter(a => a.type !== "external");
    tableRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, [`פירוט לפי חשבון וחודש (סוף חודש, ${viewName})`]),
      h("div", { class: "table-scroll" }, [h("table", {}, [
        h("thead", {}, [h("tr", {}, ["חודש", "סה\"כ", "טווח סביר", "שפל באמצע החודש", ...shownAccounts.map(a => a.name)].map(t => h("th", {}, [t])))]),
        h("tbody", {}, timeline.map((snap, i) => h("tr", {}, [
          h("td", {}, [S.monthLabel(snap.month)]),
          h("td", { class: "amount " + (snap.liquid < 0 ? "expense" : "income") }, [money(snap.liquid)]),
          h("td", { class: "sim-note", style: "white-space:nowrap" }, [`${money(snap.liquidLo)} – ${money(snap.liquidHi)}`]),
          h("td", { class: "amount " + (monthMinLiquid[i].value < 0 ? "expense" : "") },
            [`${money(monthMinLiquid[i].value)} ${monthMinLiquid[i].day ? `(${monthMinLiquid[i].day} לחודש)` : ""}`]),
          ...shownAccounts.map(a => h("td", { class: snap.balances[a.id] < 0 ? "amount expense" : "" }, [money(snap.balances[a.id])]))
        ])))
      ])])
    ]));

    // Balance chart: one point per event day, every line forward-filled.
    const others = S.scenarios().map((sc, i) => ({ sc, color: SCENARIO_COLORS[i % SCENARIO_COLORS.length] }))
      .filter(x => x.sc !== active && x.sc.compare !== false)
      .map(x => ({ ...x, result: S.projectTimeline(S.itemsFor(x.sc), horizon, ids) }));
    const traces = [dailyTrace, ...(active ? [baseline.dailyTrace] : []), ...others.map(o => o.result.dailyTrace)];
    const allDates = Array.from(new Set(traces.flatMap(t => t.map(p => p.date)))).sort();
    function fillSeries(trace, field) {
      const byDate = new Map();
      trace.forEach(p => byDate.set(p.date, p[field])); // last event of the day wins
      let lastVal = trace.length ? trace[0][field] : 0;
      return allDates.map(d => { if (byDate.has(d)) lastVal = byDate.get(d); return lastVal; });
    }
    function eventsByDate(trace) {
      const map = new Map();
      trace.forEach(p => {
        if (!p.label) return;
        if (!map.has(p.date)) map.set(p.date, []);
        map.get(p.date).push(`${p.type === "expense" ? "−" : p.type === "income" ? "+" : "⇄"}${money(p.amount)} ${p.label}`);
      });
      return map;
    }
    const mainEvents = eventsByDate(dailyTrace);
    const activeColor = active ? SCENARIO_COLORS[S.scenarios().indexOf(active) % SCENARIO_COLORS.length] : "#662249";

    requestAnimationFrame(() => {
      const datasets = [
        { label: "_lo", data: fillSeries(dailyTrace, "lo"), borderWidth: 0, pointRadius: 0, pointHitRadius: 0, fill: false, stepped: true },
        { label: "טווח סביר", data: fillSeries(dailyTrace, "hi"), borderWidth: 0, pointRadius: 0, pointHitRadius: 0, fill: "-1",
          backgroundColor: hexA(activeColor, 0.13), stepped: true },
        { label: active ? active.name : "צפי", data: fillSeries(dailyTrace, "value"), borderColor: activeColor, backgroundColor: activeColor,
          stepped: true, pointRadius: 2, pointHoverRadius: 6, pointHitRadius: 10, main: true }
      ];
      if (active) datasets.push({ label: "בסיס (בלי תרחיש)", data: fillSeries(baseline.dailyTrace, "value"), borderColor: "#9a7f7b",
        borderDash: [6, 4], stepped: true, pointRadius: 0, pointHitRadius: 6, backgroundColor: "#9a7f7b" });
      others.forEach(o => datasets.push({ label: o.sc.name, data: fillSeries(o.result.dailyTrace, "value"), borderColor: o.color,
        backgroundColor: o.color, stepped: true, pointRadius: 0, pointHitRadius: 6, borderWidth: 1.5 }));
      PF.dashboard.renderOrUpdate("sim-balance-chart", {
        type: "line",
        data: { labels: allDates.map(dayLabel), datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: "index", intersect: false },
          plugins: {
            legend: { labels: { filter: item => item.text !== "_lo" } },
            tooltip: {
              filter: item => item.dataset.label !== "_lo",
              callbacks: {
                label: ctx => {
                  if (ctx.dataset.label === "טווח סביר") return `טווח סביר: ${money(datasets[0].data[ctx.dataIndex])} – ${money(ctx.parsed.y)}`;
                  const lines = [`${ctx.dataset.label}: ${money(ctx.parsed.y)}`];
                  return ctx.dataset.main ? lines.concat(mainEvents.get(allDates[ctx.dataIndex]) || []) : lines;
                }
              }
            }
          }
        }
      });

      PF.dashboard.renderOrUpdate("sim-flow-chart", {
        type: "bar",
        data: {
          labels: months.map(S.monthLabel),
          datasets: [
            { label: "נכנס", data: flows.map(f => f.income), backgroundColor: "#16a34a", stack: "in" },
            { label: "נכנס (תרחיש)", data: flows.map(f => f.customIncome), backgroundColor: "#86efac", stack: "in" },
            { label: "יוצא", data: flows.map(f => f.expense), backgroundColor: "#dc2626", stack: "out" },
            { label: "יוצא (תרחיש)", data: flows.map(f => f.customExpense), backgroundColor: "#fca5a5", stack: "out" },
            { label: "העברות", data: flows.map(f => f.transfer + f.customTransfer), backgroundColor: "#64748b", stack: "out" }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          scales: { x: { stacked: true }, y: { stacked: true } },
          plugins: { tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${money(ctx.parsed.y)}` } } }
        }
      });
    });
  }

  // Side-by-side table: the baseline and every scenario.
  function renderCompare(baseline, ids, horizon) {
    const el = document.getElementById("sim-compare");
    if (!el) return;
    el.innerHTML = "";
    const list = S.scenarios();
    if (!list.length) return;
    const lastOf = r => r.timeline[r.timeline.length - 1];
    const base = lastOf(baseline);
    const rows = [{ name: "בסיס (בלי תרחיש)", r: baseline }].concat(list.map(sc => ({ name: sc.name, r: S.projectTimeline(S.itemsFor(sc), horizon, ids) })));
    el.appendChild(h("div", { class: "table-scroll", style: "margin-top:12px" }, [h("table", {}, [
      h("thead", {}, [h("tr", {}, ["", `סה"כ בסוף ${S.monthLabel(base.month)}`, "לעומת הבסיס", "טווח סביר", "הנקודה הנמוכה בבנק", "מינוס ראשון"].map(t => h("th", {}, [t])))]),
      h("tbody", {}, rows.map(({ name, r }) => {
        const end = lastOf(r);
        const fp = r.firstProblem;
        return h("tr", {}, [
          h("td", {}, [name]),
          h("td", { class: "amount " + (end.liquid < 0 ? "expense" : "income") }, [money(end.liquid)]),
          h("td", { class: "amount" }, [r === baseline ? "—" : signed(Math.round((end.liquid - base.liquid) * 100) / 100)]),
          h("td", { class: "sim-note", style: "white-space:nowrap" }, [`${money(end.liquidLo)} – ${money(end.liquidHi)}`]),
          h("td", { class: "amount " + (r.minBank.value < 0 ? "expense" : "") }, [`${money(r.minBank.value)} (${dayLabel(r.minBank.date)})`]),
          h("td", {}, [fp ? `${shortAcc(fp.account)}, ${fp.day}/${Number(fp.month.slice(5))}` : "אין"])
        ]);
      }))
    ])]));
  }

  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
};
