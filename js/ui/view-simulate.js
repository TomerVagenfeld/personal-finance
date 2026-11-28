window.PF = window.PF || {};
PF.views = PF.views || {};

// Simulation / forecast page. Top to bottom: what matters this month (the
// coming card bill, the lowest bank point, where you'll end up), the
// upcoming-bills calendar with running balances, your own "what if"
// scenarios, the charts, and finally every estimated item, editable.
// All estimates come from PF.simulate (rebuilt from your data each time).
PF.views.simulate = function (root) {
  const { h, money } = PF.ui;
  const data = PF.store.data;
  const S = PF.simulate;

  if (!data.accounts.length) {
    root.appendChild(h("div", { class: "card" }, [h("p", { class: "empty-state" }, ["אין עדיין חשבונות."])]));
    return;
  }

  const bankAcc = data.accounts.find(a => a.type === "bank") || data.accounts[0];
  const items = S.refresh();
  const CALENDAR_DAYS = 45;

  // --- Header: horizon + which accounts count as "total" --------------------
  const horizonSelect = h("select", {}, [1, 2, 3, 6, 12].map(n =>
    h("option", { value: n, selected: n === S.scenario.horizon }, [`${n} חודשים`])
  ));
  horizonSelect.addEventListener("change", () => { S.scenario.horizon = Number(horizonSelect.value); S.persist(); renderResults(); });

  const defaultLiquidIds = data.accounts.filter(a => !PF.accounts.EXCLUDED_FROM_TOTAL.includes(a.type)).map(a => a.id);
  const accountChecks = data.accounts.filter(a => a.type !== "external").map(a => {
    const cb = h("input", { type: "checkbox", checked: (S.scenario.includeAccountIds || defaultLiquidIds).includes(a.id) });
    cb.addEventListener("change", () => {
      const current = new Set(S.scenario.includeAccountIds || defaultLiquidIds);
      if (cb.checked) current.add(a.id); else current.delete(a.id);
      S.scenario.includeAccountIds = Array.from(current);
      S.persist();
      renderResults();
    });
    return h("label", { style: "display:flex; align-items:center; gap:6px; font-weight:500; color:var(--text)" }, [cb, a.name]);
  });

  root.appendChild(h("div", { class: "card" }, [
    h("div", { class: "row", style: "justify-content:space-between; align-items:center" }, [
      h("h2", { style: "margin:0" }, ["תחזית"]),
      h("button", { class: "ghost", onclick: resetAll }, ["אפס שינויים"])
    ]),
    h("p", { class: "sim-intro" }, ["מהיום והלאה, לפי הנתונים האמיתיים שלך: הכנסות קבועות, חיובים קבועים, תשלומים, והוצאות משתנות לפי ממוצע 90 הימים האחרונים. הוצאות בכרטיס יורדות מהבנק ב-10 לחודש הבא. כל שורה למטה ניתנת לעריכה, והשינויים נשמרים."]),
    h("div", { class: "row" }, [
      h("div", { class: "field" }, [h("label", {}, ["כמה חודשים קדימה"]), horizonSelect])
    ]),
    h("div", { class: "field" }, [
      h("label", {}, ["אילו חשבונות נספרים ב\"סה\"כ\""]),
      h("div", { style: "display:flex; flex-wrap:wrap; gap:14px" }, accountChecks)
    ])
  ]));

  const resultsRoot = h("div", {});
  root.appendChild(resultsRoot);

  // --- Your own scenarios ----------------------------------------------------
  const customRoot = h("div", {});
  root.appendChild(h("div", { class: "card" }, [
    h("div", { class: "row", style: "justify-content:space-between; align-items:center" }, [
      h("h3", { style: "margin:0" }, ["תרחישים שלך (מה אם...)"]),
      h("button", { class: "small primary", onclick: addCustom }, ["+ הוסף תרחיש"])
    ]),
    h("p", {}, ["לדוגמה: קנייה חד-פעמית של ₪3,000, הכנסה חדשה, או הוצאה קבועה שמתחילה בחודש מסוים. הקו המלא בגרף כולל אותם, הקו המקווקו לא."]),
    customRoot
  ]));
  renderCustom();

  const chartsRoot = h("div", {});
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
  SECTIONS.forEach(([kind, title]) => {
    const rows = items.filter(i => i.kind === kind);
    if (!rows.length) return;
    const total = rows.filter(r => r.included && r.recurring !== false).reduce((s, r) => s + (r.amount || 0), 0);
    root.appendChild(h("div", { class: "card" }, [
      h("div", { class: "row", style: "justify-content:space-between; align-items:baseline" }, [
        h("h3", {}, [title]),
        kind !== "cardbill" ? h("span", { class: "sim-section-total" }, [`${money(total)} לחודש`]) : null
      ]),
      h("div", {}, rows.map(rowEl))
    ]));
  });

  const tableRoot = h("div", {});
  root.appendChild(tableRoot);

  renderResults();

  function resetAll() {
    S.resetScenario();
    PF.app.render();
  }

  function rowEl(it) {
    const cb = h("input", { type: "checkbox", checked: it.included, onchange: e => { S.setField(it, "included", e.target.checked); renderResults(); } });
    const amountInput = h("input", { type: "number", step: "0.01", value: it.amount, style: "width:110px" });
    amountInput.addEventListener("input", () => { S.setField(it, "amount", Number(amountInput.value) || 0); renderResults(); });
    const many = it.occurrencesPerMonth > 1;
    const dayInput = h("input", { type: "number", min: "1", max: "31", value: it.day || 1, style: "width:60px", title: "יום בחודש" });
    dayInput.addEventListener("input", () => { S.setField(it, "day", Math.min(31, Math.max(1, Number(dayInput.value) || 1))); renderResults(); });
    const dayWrap = h("span", { class: "sim-inline", style: many ? "display:none" : "" }, [h("span", {}, ["יום"]), dayInput]);
    const occurrencesInput = it.kind === "income"
      ? h("input", { type: "number", min: "1", max: "30", value: it.occurrencesPerMonth || 1, style: "width:55px", title: "לפצל לכמה תשלומים לאורך החודש" })
      : null;
    if (occurrencesInput) occurrencesInput.addEventListener("input", () => {
      S.setField(it, "occurrencesPerMonth", Math.min(30, Math.max(1, Number(occurrencesInput.value) || 1)));
      dayWrap.style.display = it.occurrencesPerMonth > 1 ? "none" : "";
      renderResults();
    });
    const isTransfer = it.type === "transfer";
    const accSelect = h("select", { style: "max-width:230px" }, PF.ui.accountOptions(isTransfer ? it.toAccountId : it.accountId));
    accSelect.addEventListener("change", () => { S.setField(it, isTransfer ? "toAccountId" : "accountId", accSelect.value); renderResults(); });
    const durationInput = it.durationMonths
      ? h("input", { type: "number", min: "1", value: it.durationMonths, style: "width:60px", title: "חודשים שנותרו" })
      : null;
    if (durationInput) durationInput.addEventListener("input", () => { S.setField(it, "durationMonths", Math.max(1, Number(durationInput.value) || 1)); renderResults(); });
    return h("div", { class: "scenario-row" }, [
      h("label", { class: "grow", style: "display:flex; align-items:flex-start; gap:8px" }, [
        cb,
        h("span", {}, [it.label, it.note ? h("span", { class: "sim-note" }, [it.note]) : null])
      ]),
      amountInput,
      dayWrap,
      occurrencesInput ? h("span", { class: "sim-inline" }, [h("span", {}, ["תשלומים בחודש"]), occurrencesInput]) : null,
      durationInput ? h("span", { class: "sim-inline" }, [h("span", {}, ["חודשים"]), durationInput]) : null,
      isTransfer ? h("span", {}, ["→"]) : null,
      accSelect
    ]);
  }

  function renderCustom() {
    customRoot.innerHTML = "";
    const customItems = S.scenario.custom;
    if (!customItems.length) {
      customRoot.appendChild(h("p", { class: "empty-state" }, ["אין תרחישים עדיין."]));
      return;
    }
    customItems.forEach(it => customRoot.appendChild(customRowEl(it)));
  }

  function customRowEl(it) {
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

    const removeBtn = h("button", { class: "small", onclick: () => { S.removeItem(it); PF.app.render(); } }, ["מחק"]);

    return h("div", { class: "scenario-row", style: "flex-direction:column; align-items:stretch" }, [
      h("div", { class: "scenario-row", style: "padding:0; border:none" }, [includeCb, labelInput, typeSelect, amountInput, removeBtn]),
      h("div", { class: "scenario-row", style: "padding:0; border:none" }, [
        h("span", {}, ["תזמון:"]), recurringSelect, monthLabelSpan, monthSelect, durationWrap,
        h("span", {}, ["יום בחודש:"]), dayInput,
        h("span", {}, ["חשבון:"]), accWrap, transferWrap
      ])
    ]);
  }

  function addCustom() {
    S.addCustomItem({
      type: "expense", label: "", amount: 0,
      accountId: bankAcc.id,
      fromAccountId: bankAcc.id, toAccountId: (data.accounts.find(a => a.type === "shared_bank") || bankAcc).id
    });
    PF.app.render();
  }

  function dayLabel(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return `${d}/${m}/${String(y).slice(2)}`;
  }

  function summaryTile(label, value, sub, negative) {
    return h("div", { class: "kpi-tile" }, [
      h("div", { class: "kpi-body" }, [
        h("span", { class: "label" }, [label]),
        h("span", { class: "value " + (negative ? "negative" : "") }, [value]),
        sub ? h("div", { class: "kpi-breakdown" }, Array.isArray(sub) ? sub : [sub]) : null
      ])
    ]);
  }

  function renderResults() {
    resultsRoot.innerHTML = "";
    chartsRoot.innerHTML = "";
    tableRoot.innerHTML = "";
    const includeIds = S.scenario.includeAccountIds || defaultLiquidIds;
    const horizon = S.scenario.horizon;
    const result = S.projectTimeline(items, horizon, includeIds);
    const baselineItems = items.filter(it => it.kind !== "custom");
    const baseline = S.projectTimeline(baselineItems, horizon, includeIds);
    const { months, timeline, firstProblem, monthMinLiquid, dailyTrace, flows, minBank } = result;
    const liquidAccounts = data.accounts.filter(a => includeIds.includes(a.id));

    // --- Summary -----------------------------------------------------------
    const bill = S.cardBillEstimate();
    const billRows = items.filter(i => i.kind === "cardbill" && i.included);
    const billTotal = billRows.reduce((s, i) => s + i.amount, 0);
    const last = timeline[timeline.length - 1];
    const grid = h("div", { class: "grid cols-3 kpi-grid" });
    grid.appendChild(summaryTile(
      `חיוב הכרטיסים הבא (${S.shortDate(bill.date)})`,
      billRows.length ? `~${money(billTotal)}` : "אין נתון עדכני",
      billRows.length
        ? [h("div", { class: "kpi-breakdown-row" }, [h("span", {}, ["ידוע עד כה"]), h("b", {}, [money(bill.known)])]),
           h("div", { class: "kpi-breakdown-row" }, [h("span", {}, ["צפי עד סגירת המחזור"]), h("b", {}, [money(billTotal - bill.known)])])]
        : h("span", {}, ["ייבאו את קבצי הכרטיסים העדכניים כדי לראות את החיוב הקרוב"]),
      true
    ));
    grid.appendChild(summaryTile(
      `הנקודה הנמוכה ב${bankAcc.name.split(" - ")[0]}`,
      money(minBank.value),
      h("span", {}, [minBank.date === PF.todayStr() ? "היום" : `ב-${dayLabel(minBank.date)}`]),
      minBank.value < 0
    ));
    grid.appendChild(summaryTile(
      `סה"כ בסוף ${S.monthLabel(last.month)}`,
      money(last.liquid),
      h("span", {}, [`היום: ${money(dailyTrace[0].value)} · שינוי: ${money(last.liquid - dailyTrace[0].value)}`]),
      last.liquid < 0
    ));
    resultsRoot.appendChild(h("div", { class: "card" }, [h("h3", {}, ["בקצרה"]), grid]));

    const dayNote = firstProblem && firstProblem.day ? ` (${firstProblem.day} לחודש)` : "";
    resultsRoot.appendChild(firstProblem
      ? h("div", { class: "card sim-banner sim-banner-bad" }, [
          h("strong", {}, [`⚠️ ${firstProblem.account.name} צפוי לרדת למינוס ב${S.monthLabel(firstProblem.month)}${dayNote}: `]),
          money(firstProblem.balance)
        ])
      : h("div", { class: "card sim-banner sim-banner-ok" }, [
          h("strong", {}, [`✓ אף חשבון לא צפוי לרדת למינוס עד סוף ${S.monthLabel(last.month)}, גם לא באמצע החודש.`])
        ]));

    // --- Upcoming calendar ---------------------------------------------------
    const until = (() => { const d = new Date(); d.setDate(d.getDate() + CALENDAR_DAYS); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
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
    resultsRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, [`מה צפוי ב-${CALENDAR_DAYS} הימים הקרובים`]),
      upcoming.length
        ? h("div", { class: "table-scroll" }, [h("table", { class: "sim-calendar" }, [
            h("thead", {}, [h("tr", {}, ["תאריך", "מה", "סכום", "בבנק אחרי", "סה\"כ אחרי"].map(t => h("th", {}, [t])))]),
            h("tbody", {}, calRows)
          ])])
        : h("p", { class: "empty-state" }, ["אין אירועים צפויים."])
    ]));

    // --- Charts -------------------------------------------------------------
    const hasScenarios = S.scenario.custom.some(it => it.included && it.amount);
    chartsRoot.appendChild(h("div", { class: "card" }, [
      h("h3", {}, ["יתרה צפויה לאורך זמן"]),
      h("p", { class: "sim-note" }, [hasScenarios
        ? "הקו המקווקו: בלי התרחישים שלך. הקו המלא: איתם. הפער ביניהם הוא ההשפעה שלהם."
        : "רחפו על נקודה כדי לראות מה נכנס או יצא באותו יום."]),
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
      h("h3", {}, ["פירוט לפי חשבון וחודש (סוף חודש)"]),
      h("div", { class: "table-scroll" }, [h("table", {}, [
        h("thead", {}, [h("tr", {}, ["חודש", "סה\"כ", "שפל באמצע החודש", ...shownAccounts.map(a => a.name)].map(t => h("th", {}, [t])))]),
        h("tbody", {}, timeline.map((snap, i) => h("tr", {}, [
          h("td", {}, [S.monthLabel(snap.month)]),
          h("td", { class: "amount " + (snap.liquid < 0 ? "expense" : "income") }, [money(snap.liquid)]),
          h("td", { class: "amount " + (monthMinLiquid[i].value < 0 ? "expense" : "") },
            [`${money(monthMinLiquid[i].value)} ${monthMinLiquid[i].day ? `(${monthMinLiquid[i].day} לחודש)` : ""}`]),
          ...shownAccounts.map(a => h("td", { class: snap.balances[a.id] < 0 ? "amount expense" : "" }, [money(snap.balances[a.id])]))
        ])))
      ])])
    ]));

    // Balance chart: one point per event day, both lines forward-filled.
    const allDates = Array.from(new Set([...dailyTrace.map(p => p.date), ...baseline.dailyTrace.map(p => p.date)])).sort();
    function fillSeries(trace) {
      const byDate = new Map();
      trace.forEach(p => byDate.set(p.date, p.value)); // last event of the day wins
      let lastVal = trace.length ? trace[0].value : 0;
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
    const scenarioEvents = eventsByDate(dailyTrace);
    const baselineEvents = eventsByDate(baseline.dailyTrace);

    requestAnimationFrame(() => {
      const datasets = [{
        label: "יתרה צפויה", data: fillSeries(dailyTrace),
        borderColor: "#662249", backgroundColor: "#662249", tension: 0, pointRadius: 3, pointHoverRadius: 6, pointHitRadius: 10
      }];
      if (hasScenarios) datasets.unshift({
        label: "בלי התרחישים שלך", data: fillSeries(baseline.dailyTrace),
        borderColor: "#c2a4a0", backgroundColor: "#c2a4a0", borderDash: [6, 4], tension: 0, pointRadius: 2, pointHoverRadius: 5, pointHitRadius: 10
      });
      PF.dashboard.renderOrUpdate("sim-balance-chart", {
        type: "line",
        data: { labels: allDates.map(dayLabel), datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: "nearest", intersect: false },
          plugins: {
            tooltip: {
              callbacks: {
                label: ctx => {
                  const isBaseline = hasScenarios && ctx.datasetIndex === 0;
                  const lines = [`${ctx.dataset.label}: ${money(ctx.parsed.y)}`];
                  return lines.concat((isBaseline ? baselineEvents : scenarioEvents).get(allDates[ctx.dataIndex]) || []);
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
            { label: "נכנס (תרחישים)", data: flows.map(f => f.customIncome), backgroundColor: "#86efac", stack: "in" },
            { label: "יוצא", data: flows.map(f => f.expense), backgroundColor: "#dc2626", stack: "out" },
            { label: "יוצא (תרחישים)", data: flows.map(f => f.customExpense), backgroundColor: "#fca5a5", stack: "out" },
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
};
