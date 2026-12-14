window.PF = window.PF || {};
PF.views = PF.views || {};

// Simulation / forecast page, laid out like a modern cash-flow app:
// - a slim header: scenario picker, how far ahead, and a settings panel;
// - a hero: one status line, where the total ends up (with its range) and
//   the balance chart;
// - four stat cards, one number each, details on demand;
// - tabs for the deeper views: the coming days as a timeline, the
//   assumptions behind the forecast (editable), what-if scenarios, and a
//   month-by-month breakdown.
// Everything shown follows the current view: the estimates plus the scenario
// picked in the header (or none = the baseline).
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
  const HORIZONS = [[1, "חודש"], [3, "3 חודשים"], [6, "חצי שנה"], [12, "שנה"]];
  if (!HORIZONS.some(([n]) => n === prefs.horizon)) HORIZONS.splice(1, 0, [prefs.horizon, `${prefs.horizon} חודשים`]);
  const TABS = [
    ["upcoming", "מה צפוי"],
    ["assumptions", "ההנחות"],
    ["scenarios", "מה אם"],
    ["months", "לפי חודש"]
  ];
  if (!TABS.some(([k]) => k === prefs.tab)) prefs.tab = "upcoming";
  prefs.openGroups = prefs.openGroups || ["income"];
  const shortAcc = a => a.name.split(" - ")[0];
  const defaultLiquidIds = data.accounts.filter(a => !PF.accounts.EXCLUDED_FROM_TOTAL.includes(a.type)).map(a => a.id);
  const includeIds = () => prefs.includeAccountIds || defaultLiquidIds;

  const headRoot = h("div", { class: "fc-head" });
  const settingsRoot = h("div", { class: "card fc-settings", style: "display:none" });
  const heroRoot = h("div", { class: "card fc-hero" });
  const statsRoot = h("div", { class: "fc-stats" });
  const tabsRoot = h("div", { class: "fc-tabs", role: "tablist" });
  const panelRoot = h("div");
  const jointRoot = h("div"); // joint app: how much each of you transfers
  [headRoot, settingsRoot, jointRoot, heroRoot, statsRoot, tabsRoot, panelRoot].forEach(el => root.appendChild(el));

  let ctx = null;   // the latest projection, shared by every part of the page
  let panel = null; // { el, refresh(ctx) } of the open tab

  renderHead();
  renderTabs();
  showTab(prefs.tab);
  renderResults();

  // ---- header -------------------------------------------------------------------
  function renderHead() {
    headRoot.innerHTML = "";
    const active = S.activeScenario();
    const scSelect = h("select", { class: "fc-select", title: "תרחיש" }, [
      h("option", { value: "" }, ["בלי תרחיש"]),
      ...S.scenarios().map(sc => h("option", { value: sc.id, selected: !!active && sc.id === active.id }, [`תרחיש: ${sc.name}`]))
    ]);
    scSelect.addEventListener("change", () => selectScenario(scSelect.value || null));
    const seg = h("div", { class: "fc-seg", role: "group", "aria-label": "כמה זמן קדימה" }, HORIZONS.map(([n, label]) =>
      h("button", { class: n === prefs.horizon ? "on" : "", onclick: () => { prefs.horizon = n; S.savePrefs(); renderHead(); renderResults(); } }, [label])));
    const edited = estimates.filter(i => i.edited).length;
    const gear = h("button", { class: "ghost fc-gear", onclick: toggleSettings }, ["⚙ הגדרות" + (edited ? ` · ${edited === 1 ? "עריכה אחת" : `${edited} עריכות`}` : "")]);
    headRoot.append(h("h2", {}, ["תחזית"]), scSelect, seg, gear);
  }

  function selectScenario(id) {
    S.setActiveScenario(id);
    renderHead();
    if (prefs.tab === "scenarios") showTab("scenarios");
    renderResults();
  }

  function toggleSettings() {
    const open = settingsRoot.style.display === "none";
    if (open) renderSettings();
    settingsRoot.style.display = open ? "" : "none";
  }

  function renderSettings() {
    settingsRoot.innerHTML = "";
    const set = S.settings();
    const accountChecks = data.accounts.filter(a => a.type !== "external").map(a => {
      const cb = h("input", { type: "checkbox", checked: includeIds().includes(a.id) });
      cb.addEventListener("change", () => {
        const current = new Set(includeIds());
        if (cb.checked) current.add(a.id); else current.delete(a.id);
        prefs.includeAccountIds = Array.from(current);
        S.savePrefs();
        renderResults();
      });
      return h("label", { class: "fc-check" }, [cb, a.name]);
    });
    const bufferInput = h("input", { type: "number", min: "0", step: "100", value: set.buffer });
    bufferInput.addEventListener("change", () => { S.setSetting("buffer", Math.max(0, Number(bufferInput.value) || 0)); renderResults(); });
    const goalInput = h("input", { type: "number", min: "0", step: "500", value: set.goal || "", placeholder: "לדוגמה 10000" });
    goalInput.addEventListener("change", () => { S.setSetting("goal", Math.max(0, Number(goalInput.value) || 0)); renderResults(); });
    const edited = estimates.filter(i => i.edited).length;
    settingsRoot.append(
      h("div", { class: "fc-settings-grid" }, [
        h("div", {}, [h("div", { class: "fc-field-label" }, ["חשבונות שנספרים בסה\"כ"]), h("div", { class: "fc-checks" }, accountChecks)]),
        h("div", {}, [h("div", { class: "fc-field-label" }, ["כרית ביטחון — לא לרדת מתחת ל:"]), bufferInput]),
        h("div", {}, [h("div", { class: "fc-field-label" }, ["יעד חיסכון בסה\"כ"]), goalInput])
      ]),
      h("p", { class: "sim-intro", style: "margin:14px 0 0" }, ["איך זה מחושב: הכנסות קבועות, חיובים קבועים ותשלומים מהנתונים שלך, והוצאות משתנות לפי ממוצע 90 הימים האחרונים. קניות בכרטיס יורדות מהבנק ב-10 לחודש הבא. הטווח הסביר מבוסס על כמה כל שורה השתנתה בין החודשים. עריכות ותרחישים נשמרים בקובץ הנתונים."]),
      edited ? h("button", { class: "small", style: "margin-top:10px", onclick: () => {
        if (!confirm("לבטל את כל העריכות שעשית בהנחות ולחזור לחישוב מהנתונים?")) return;
        S.resetEstimates();
        PF.app.render();
      } }, [`בטל ${edited} עריכות בהנחות`]) : null
    );
  }

  // ---- projection + hero + stats --------------------------------------------------
  function renderResults() {
    const ids = includeIds();
    const horizon = prefs.horizon;
    const active = S.activeScenario();
    const items = S.itemsFor(active);
    const result = S.projectTimeline(items, horizon, ids);
    const baseline = S.projectTimeline(S.itemsFor(null), horizon, ids);
    const A = S.answers(result, items);
    ctx = { ids, horizon, active, items, result, baseline, A, R: A.routine, set: S.settings(), last: result.timeline[result.timeline.length - 1] };
    if (PF.isJoint) { jointRoot.innerHTML = ""; jointRoot.appendChild(PF.jointUI.transferCard(PF.jointUI.currentPlan(items), () => PF.app.render())); }
    renderHero(ctx);
    renderStats(ctx);
    if (panel) panel.refresh(ctx);
  }

  function renderHero(c) {
    const { result, A, last, active, set } = c;
    const fp = result.firstProblem;
    const status = fp
      ? h("span", { class: "fc-status bad" }, [`⚠ ${shortAcc(fp.account)} צפוי לרדת למינוס ${fp.day ? `ב-${fp.day}/${Number(fp.month.slice(5))}` : `ב${S.monthLabel(fp.month)}`}: `, h("span", { class: "fc-num" }, [money(fp.balance)])])
      : h("span", { class: "fc-status ok" }, [`✓ אף חשבון לא יורד למינוס עד סוף ${S.monthLabel(last.month)}`]);
    const delta = last.liquid - A.now;
    let goal = null;
    if (set.goal > 0) {
      const g = A.goal;
      goal = h("div", { class: "fc-goal" }, [`🎯 יעד ${money(set.goal)}: `,
        g.reached ? "כבר שם 🎉"
          : g.months == null ? `בקצב הנוכחי לא מתקרבים (חסרים ${money(g.gapPerMonth)} בחודש)`
          : `בעוד כ-${g.months} חודשים, ב${S.monthLabel(S.addMonths(S.currentMonth(), g.months))}`]);
    }
    heroRoot.innerHTML = "";
    heroRoot.append(...[
      h("div", { class: "fc-hero-top" }, [status, active ? h("span", { class: "fc-scn-tag" }, [`עם "${active.name}"`]) : null]),
      h("div", { class: "fc-hero-label" }, [`סה"כ צפוי בסוף ${S.monthLabel(last.month)}`]),
      h("div", { class: "fc-hero-value" + (last.liquid < 0 ? " neg" : "") }, [money(last.liquid)]),
      h("div", { class: "fc-hero-meta" }, [
        h("span", { class: "fc-delta " + (delta >= 0 ? "up" : "down") }, [`${delta >= 0 ? "▲" : "▼"} ${money(Math.abs(delta))} מהיום`]),
        h("span", {}, [`כנראה בין ${money(last.liquidLo)} ל-${money(last.liquidHi)}`]),
        h("span", {}, [`היום ${money(A.now)}`])
      ]),
      goal,
      h("div", { class: "chart-wrap fc-chart" }, [h("canvas", { id: "sim-balance-chart" })])
    ].filter(Boolean));
    requestAnimationFrame(() => drawBalanceChart(c));
  }

  function stat(label, value, cls, captions, details) {
    return h("div", { class: "fc-stat" }, [
      h("div", { class: "fc-stat-label" }, [label]),
      h("div", { class: "fc-stat-value " + (cls || "") }, [value]),
      ...captions.filter(Boolean).map(t => h("div", { class: "fc-stat-cap" }, [t])),
      details && details.filter(Boolean).length ? h("details", { class: "fc-details" }, [h("summary", {}, ["פרטים"]), ...details.filter(Boolean)]) : null
    ]);
  }
  function line(label, value) { return h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label]), h("b", {}, [value])]); }
  function note(text) { return h("div", { class: "sim-note", style: "font-size:12px; margin-top:6px" }, [text]); }

  function renderStats(c) {
    const { R, A, result, items } = c;
    const { minBank, minBankLo } = result;
    const monthShort = m => S.monthLabel(m).replace(/ 20(\d\d)$/, " $1");
    const householdMonthly = PF.household ? PF.household.excludedIn(S.addDays(PF.todayStr(), -90), PF.todayStr()).total / 3 : 0;
    const bill = S.cardBillEstimate();
    const billRows = items.filter(i => i.kind === "cardbill" && i.included);
    const billTotal = billRows.reduce((s, i) => s + i.amount, 0);
    const sign = n => (n < 0 ? "neg" : "pos");

    statsRoot.innerHTML = "";
    statsRoot.append(
      // Joint: money in is your transfers, sized by the plan above, so the
      // useful number is what a normal month costs.
      PF.isJoint ? stat("הוצאות בחודש רגיל", money(R.out), "",
        ["בלי הוצאות חד-פעמיות של דולי ובלי קניות מכסף פרטי"],
        [
          ...R.temporary.filter(t => t.amount > 0).map(t => line(`${t.label} (עד ${monthShort(t.end)})`, money(t.amount))),
          ...R.endingSoon.filter(t => !/^העברה מ/.test(t.label)).map(t => line(`לא נספר, מסתיים ב${monthShort(t.end)}: ${t.label}`, money(t.amount)))
        ]) :
      stat("חודש שגרתי", signed(R.net), sign(R.net),
        [`נכנס ${money(R.income)} · יוצא ${money(R.out)}`, R.irregular ? `עם הוצאות גדולות: ${signed(R.withIrregular)}` : null],
        [
          ...R.temporary.map(t => line(`${t.label} (עד ${monthShort(t.end)})`, money(t.amount))),
          R.temporary.length ? line("כשהתשלומים הזמניים יסתיימו", signed(R.afterTemporary)) : null,
          ...R.endingSoon.map(t => line(`לא נספר, מסתיים ב${monthShort(t.end)}: ${t.label}`, money(t.amount))),
          R.irregular ? line("הוצאות גדולות לא קבועות (ממוצע)", `−${money(R.irregular)}`) : null,
          R.irregular ? note("ממוצע כל ההוצאות מעל ₪500 ב-90 הימים האחרונים. חלקן שנתיות או פעם בסמסטר, אז בפועל כנראה פחות. אפשר לשנות בלשונית \"ההנחות\".") : null,
          !PF.isJoint && householdMonthly > 0 ? note(`🏠 קניות לבית (כ-${money(householdMonthly)} לחודש) לא נספרות — ההעברה למשותף מכסה אותן.`) : null,
          note(PF.isJoint ? "ההכנסות הן ההעברות שלכם בסכום המומלץ. הוצאות חד-פעמיות של דולי וקניות מכסף פרטי לא נספרות." : "כולל ההעברה החודשית לחשבון המשותף.")
        ]),
      stat(`הנקודה הנמוכה ב${shortAcc(bankAcc)}`, money(minBank.value), minBank.value < 0 ? "neg" : "",
        [minBank.date === PF.todayStr() ? "היום" : `ב-${dayLabel(minBank.date)}`,
          minBankLo.value < minBank.value - 1 ? `במקרה פחות טוב: ${money(minBankLo.value)}` : null],
        null),
      stat("פנוי להוצאה עכשיו", money(A.safeToSpend), A.safeToSpend > 0 ? "pos" : "",
        [A.safeToSpend > 0
          ? `בלי לרדת מתחת לכרית של ${money(A.buffer)}`
          : `אין מרווח: ב-${dayLabel(A.lowest.date)} הסה"כ יורד ל-${money(A.lowest.value)}`],
        [note(`כמה אפשר להוציא היום, מעבר למה שכבר בתחזית, כך שהסה"כ לא ירד מתחת לכרית (${money(A.buffer)}) עד סוף התקופה. את הכרית משנים ב"הגדרות".`)]),
      stat(`חיוב כרטיסים ${S.shortDate(bill.date)}`, billRows.length ? `~${money(billTotal)}` : "—", "",
        billRows.length ? [`ידוע ${money(bill.known)} · צפי עוד ${money(billTotal - bill.known)}`] : ["ייבאו קבצי כרטיס עדכניים"],
        null)
    );
  }

  // ---- tabs ---------------------------------------------------------------------------
  function renderTabs() {
    tabsRoot.innerHTML = "";
    TABS.forEach(([key, label]) => tabsRoot.appendChild(h("button", {
      role: "tab", class: key === prefs.tab ? "on" : "", "aria-selected": key === prefs.tab ? "true" : "false",
      onclick: () => showTab(key)
    }, [label])));
  }

  function showTab(key) {
    prefs.tab = key;
    S.savePrefs();
    [...tabsRoot.children].forEach((b, i) => { const on = TABS[i][0] === key; b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
    panel = { upcoming: upcomingPanel, assumptions: assumptionsPanel, scenarios: scenariosPanel, months: monthsPanel }[key]();
    panelRoot.innerHTML = "";
    panelRoot.appendChild(panel.el);
    if (ctx) panel.refresh(ctx);
  }

  // ---- tab: the coming days ---------------------------------------------------------
  function upcomingPanel() {
    const el = h("div", { class: "card" });
    let showAll = false;
    const WEEKDAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
    function refresh(c) {
      el.innerHTML = "";
      const until = S.addDays(PF.todayStr(), CALENDAR_DAYS);
      // Everything paid through the card bill on the same day becomes one row
      // (that's how it shows up in the bank), with the biggest parts listed.
      const events = [];
      c.result.dailyTrace.slice(1).filter(p => p.date <= until).forEach(p => {
        const prev = events[events.length - 1];
        if (p.viaCard && prev && prev.viaCard && prev.date === p.date) {
          prev.parts.push(p);
          Object.assign(prev, { amount: prev.amount + p.amount, value: p.value, bank: p.bank });
        } else events.push(p.viaCard ? { ...p, parts: [p] } : { ...p });
      });
      events.forEach(p => {
        if (!p.parts) return;
        if (p.parts.length === 1) { delete p.parts; return; }
        p.label = "חיוב כרטיסים";
        p.detail = p.parts.slice().sort((a, b) => b.amount - a.amount).slice(0, 4)
          .map(x => `${x.label.replace(/^חיוב כרטיסים [\d/]+ — /, "")} ${money(x.amount)}`).join(" · ") + (p.parts.length > 4 ? ` ועוד ${p.parts.length - 4}` : "");
      });
      const days = [];
      events.forEach(p => {
        const d = days[days.length - 1];
        if (d && d.date === p.date) { d.events.push(p); d.end = p; } else days.push({ date: p.date, events: [p], end: p });
      });
      const LIMIT = 8;
      const shown = showAll ? days : days.slice(0, LIMIT);
      el.append(
        h("div", { class: "fc-panel-head" }, [
          h("h3", {}, [`${CALENDAR_DAYS} הימים הקרובים`]),
          h("span", { class: "sim-note", style: "margin:0" }, ["היתרה מימין = בסוף אותו יום"])
        ]),
        days.length ? h("div", { class: "fc-timeline" }, shown.map(d => {
          const [y, m, dd] = d.date.split("-").map(Number);
          const wd = WEEKDAYS[new Date(y, m - 1, dd).getDay()];
          return h("div", { class: "fc-day" }, [
            h("div", { class: "fc-day-head" }, [
              h("span", { class: "fc-day-date" }, [`${wd} · ${dd}/${m}`]),
              h("span", { class: "fc-day-bal" }, [
                "בנק ", h("span", { class: "fc-num" + (d.end.bank < 0 ? " neg" : "") }, [money(d.end.bank)]), " · ",
                "סה\"כ ", h("span", { class: "fc-num" + (d.end.value < 0 ? " neg" : "") }, [money(d.end.value)])
              ])
            ]),
            ...d.events.map(p => {
              const kind = p.type === "income" ? "in" : p.type === "expense" ? "out" : "move";
              return h("div", { class: "fc-ev" }, [
                h("span", { class: "fc-ev-dot " + kind }),
                h("div", { class: "fc-ev-label" }, [
                  h("div", {}, [p.label, p.kind === "custom" ? h("span", { class: "fc-scn-tag small" }, ["תרחיש"]) : null]),
                  p.detail ? h("div", { class: "fc-ev-detail" }, [p.detail]) : null
                ]),
                h("span", { class: "fc-ev-amt " + kind }, [`${kind === "in" ? "+" : kind === "out" ? "−" : "⇄ "}${money(p.amount)}`])
              ]);
            })
          ]);
        })) : h("p", { class: "empty-state" }, ["אין אירועים צפויים."]),
        days.length > LIMIT ? h("button", { class: "ghost fc-show-more", onclick: () => { showAll = !showAll; refresh(c); } },
          [showAll ? "הצג פחות" : `הצג את כל ${days.length} הימים`]) : null
      );
    }
    return { el, refresh };
  }

  // ---- tab: assumptions (every estimated line, editable) ---------------------------
  function assumptionsPanel() {
    const SECTIONS = [
      ["income", "הכנסות", "מה שנכנס כל חודש."],
      ["fixed", "חיובים קבועים", "זוהו אוטומטית: חיובים שחוזרים כל חודש בסכום דומה, הלוואות והעברה למשותף."],
      ["cardbill", "חיוב הכרטיסים הקרוב", "מה שכבר ידוע מקבצי הכרטיס, וצפי להמשך המחזור."],
      ["installment", "תשלומים", "עסקאות בתשלומים — מסתיימות לבד."],
      ["expense", "הוצאות משתנות", "ממוצע 90 הימים האחרונים, לפי קטגוריה."],
      ["lumpy", "הוצאות גדולות", "ממוצע של הוצאות מעל ₪500 ושל העברות חד-פעמיות."]
    ];
    const totals = [];
    const el = h("div", {}, [
      h("p", { class: "sim-intro" }, ["כל מה שהתחזית מניחה. כבו שורה כדי להוציא אותה, או שנו סכום — הכל מתעדכן מיד ונשמר בקובץ. ⋯ = עוד אפשרויות."]),
      ...SECTIONS.map(([kind, title, hint]) => {
        const rows = estimates.filter(i => i.kind === kind);
        if (!rows.length) return null;
        const totalEl = h("span", { class: "fc-group-total" });
        totals.push({ kind, rows, el: totalEl });
        // One line per thing: a category paid both by card and in cash, or
        // the joint transfer's steps, open into their parts.
        const lines = bundle(rows);
        const lineEl = l => (l.rows.length > 1 ? bundleEl(l) : itemEl(l.rows[0]));
        const isOff = l => l.rows.every(r => !r.included);
        const on = lines.filter(l => !isOff(l)), off = lines.filter(isOff);
        const group = h("details", { class: "fc-group", open: prefs.openGroups.includes(kind) }, [
          h("summary", {}, [
            h("span", { class: "fc-chev" }, ["‹"]),
            h("span", { class: "fc-group-title" }, [title]),
            h("span", { class: "fc-count" }, [String(on.length)]),
            totalEl
          ]),
          h("div", { class: "fc-group-hint" }, [hint]),
          ...on.map(lineEl),
          off.length ? h("details", { class: "fc-offlist" }, [h("summary", {}, [`לא נכלל בתחזית (${off.length})`]), ...off.map(lineEl)]) : null
        ]);
        group.addEventListener("toggle", () => {
          prefs.openGroups = prefs.openGroups.filter(k => k !== kind).concat(group.open ? [kind] : []);
          S.savePrefs();
        });
        return group;
      })
    ]);
    function refresh() {
      totals.forEach(({ kind, rows, el: t }) => {
        // "A month" is next month: a later step of the joint transfer isn't
        // paid on top of the earlier one.
        const next = S.addMonths(S.currentMonth(), 1);
        const sum = rows.filter(r => r.included && (kind === "cardbill" || (r.recurring !== false && S.itemAppliesInMonth(r, next))))
          .reduce((s, r) => s + (r.amount || 0), 0);
        t.textContent = kind === "cardbill" ? money(sum) : `${money(sum)} לחודש`;
      });
    }
    return { el, refresh };
  }

  // Rows that belong on one line: a category's sources, a series' steps.
  function bundle(rows) {
    const map = new Map();
    rows.forEach(r => {
      const key = r.series || (r.kind === "expense" && /^var\|/.test(r.key) ? "cat|" + (r.categoryId || "") : r.key);
      if (!map.has(key)) map.set(key, { key, rows: [] });
      map.get(key).rows.push(r);
    });
    return [...map.values()];
  }

  function bundleEl(line) {
    const rows = line.rows;
    const series = !!rows[0].series;
    const month = m => S.monthLabel(m).replace(/\s*\d{4}$/, "");
    const source = r => (/^var\|acc\|/.test(r.key) ? (PF.store.data.accounts.find(a => a.id === r.accountId) || { name: "" }).name.split(" - ")[0] : "כרטיס");
    const when = r => (r.recurring === false ? `${month(r.month)} (החלק שנשאר)`
      : !r.durationMonths ? `מ${month(r.month)} ואילך`
      : r.durationMonths === 1 ? month(r.month)
      : `${month(r.month)}–${month(S.addMonths(r.month, r.durationMonths - 1))}`);
    const noteEl = h("div", { class: "fc-item-note fc-wrap" });
    const totalEl = h("span", { class: "fc-bundle-total" });
    const paint = () => {
      const live = rows.filter(r => r.included);
      const shown = series ? live[0] || rows[0] : null;
      totalEl.textContent = money(series ? shown.amount : live.reduce((s, r) => s + r.amount, 0));
      noteEl.textContent = rows.map(r => `${series ? when(r) : source(r)} ${money(r.amount)}${r.included ? "" : " (כבוי)"}`).join(" · ");
    };
    const parts = h("div", { class: "fc-parts", hidden: true }, rows.map(r =>
      itemEl(null, { item: r, noSwitch: series, label: series ? when(r) : source(r), onChange: () => { paint(); row.classList.toggle("off", !rows.some(x => x.included)); } })));
    const btn = h("button", { class: "fc-more-btn", title: "פירוט ועריכה", "aria-expanded": "false", onclick: () => {
      parts.hidden = !parts.hidden;
      btn.setAttribute("aria-expanded", parts.hidden ? "false" : "true");
    } }, ["⋯"]);
    const sw = switchEl(rows.some(r => r.included), v => {
      if (series) S.setSeriesIncluded(rows, v); else rows.forEach(r => S.setField(r, "included", v));
      PF.app.render();
    });
    const row = h("div", { class: "fc-item fc-bundle" + (rows.some(r => r.included) ? "" : " off") });
    row.append(
      sw,
      h("div", { class: "fc-item-label" }, [h("div", { class: "fc-item-name" }, [rows[0].label]), noteEl]),
      h("span", { class: "fc-when" }, [rows[0].series === "joint" ? "לפי התחזית בחשבון המשותף" : ""]),
      totalEl,
      btn,
      parts
    );
    paint();
    return row;
  }

  function switchEl(checked, onChange) {
    const input = h("input", { type: "checkbox", checked });
    input.addEventListener("change", () => onChange(input.checked));
    return h("label", { class: "fc-switch", title: "לכלול בתחזית" }, [input, h("span", {})]);
  }

  // `part` = one row inside a bundle: edits go to the real item, under a
  // short label.
  function itemEl(item, part) {
    const it = part ? part.item : item;
    const row = h("div", { class: "fc-item" + (it.included ? "" : " off") });
    const amountInput = h("input", { type: "number", step: "0.01", value: it.amount, class: "fc-amount", "aria-label": "סכום" });
    amountInput.addEventListener("input", () => { S.setField(it, "amount", Number(amountInput.value) || 0); changed(); });
    const whenText = h("span", { class: "fc-when" });
    const editedBtn = h("button", { class: "fc-edited", title: `חזרה להערכה מהנתונים (${money(it.estimated.amount)})`, onclick: e => { e.preventDefault(); S.resetItem(it); PF.app.render(); } }, ["↺ נערך"]);
    const sw = switchEl(it.included, v => { S.setField(it, "included", v); row.classList.toggle("off", !v); changed(); });

    // Everything else, behind "⋯".
    const dayInput = h("input", { type: "number", min: "1", max: "31", value: it.day || 1, style: "width:70px" });
    dayInput.addEventListener("input", () => { S.setField(it, "day", Math.min(31, Math.max(1, Number(dayInput.value) || 1))); changed(); });
    const occInput = it.kind === "income" ? h("input", { type: "number", min: "1", max: "30", value: it.occurrencesPerMonth || 1, style: "width:70px" }) : null;
    if (occInput) occInput.addEventListener("input", () => { S.setField(it, "occurrencesPerMonth", Math.min(30, Math.max(1, Number(occInput.value) || 1))); changed(); });
    const durInput = it.durationMonths ? h("input", { type: "number", min: "1", value: it.durationMonths, style: "width:70px" }) : null;
    if (durInput) durInput.addEventListener("input", () => { S.setField(it, "durationMonths", Math.max(1, Number(durInput.value) || 1)); changed(); });
    const isTransfer = it.type === "transfer";
    const accSelect = h("select", { style: "width:auto; max-width:260px" }, PF.ui.accountOptions(isTransfer ? it.toAccountId : it.accountId));
    accSelect.addEventListener("change", () => { S.setField(it, isTransfer ? "toAccountId" : "accountId", accSelect.value); changed(); });
    const more = h("div", { class: "fc-more", hidden: true }, [
      it.note ? h("div", { class: "fc-more-note" }, [it.note]) : null,
      h("label", { class: "fc-inline" }, ["יום בחודש", dayInput]),
      occInput ? h("label", { class: "fc-inline" }, ["פעמים בחודש", occInput]) : null,
      durInput ? h("label", { class: "fc-inline" }, ["חודשים שנותרו", durInput]) : null,
      h("label", { class: "fc-inline" }, [isTransfer ? "לחשבון" : "חשבון", accSelect])
    ]);
    const moreBtn = h("button", { class: "fc-more-btn", title: "עוד אפשרויות", "aria-expanded": "false", onclick: () => {
      more.hidden = !more.hidden;
      moreBtn.setAttribute("aria-expanded", more.hidden ? "false" : "true");
    } }, ["⋯"]);

    function paint() {
      editedBtn.style.display = it.edited ? "" : "none";
      const parts = [it.occurrencesPerMonth > 1 ? `${it.occurrencesPerMonth} פעמים בחודש` : `ב-${it.day || 1} לחודש`];
      if (it.durationMonths) parts.push(`עוד ${it.durationMonths} ח׳`);
      whenText.textContent = parts.join(" · ");
    }
    function changed() { paint(); renderResults(); if (part) part.onChange(); }
    paint();

    row.append(
      part && part.noSwitch ? h("span", {}) : sw,
      h("div", { class: "fc-item-label" }, [
        h("div", { class: "fc-item-name" }, [part ? part.label : it.label, editedBtn]),
        it.note ? h("div", { class: "fc-item-note", title: it.note }, [it.note]) : null
      ]),
      whenText,
      amountInput,
      moreBtn,
      more
    );
    return row;
  }

  // ---- tab: what-if scenarios --------------------------------------------------------
  function scenariosPanel() {
    const compareEl = h("div");
    const el = h("div", { class: "card" });
    const active = S.activeScenario();
    const list = S.scenarios();
    const chip = (label, sc, color) => h("button", {
      class: "sim-chip" + ((active ? active.id : null) === (sc ? sc.id : null) ? " active" : ""),
      style: color ? `--chip:${color}` : "",
      onclick: () => selectScenario(sc ? sc.id : null)
    }, [label]);
    el.append(
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["מה אם..."])]),
      h("p", { class: "sim-intro" }, ["תרחיש = רשימת שינויים שבודקים: קנייה גדולה, הכנסה חדשה, מלגה שנגמרת. בוחרים תרחיש כאן או בראש העמוד, וכל העמוד מתעדכן. כל התרחישים מוצגים יחד בגרף ובטבלה למטה."]),
      h("div", { class: "sim-chips" }, [
        chip("בסיס", null),
        ...list.map((sc, i) => chip(sc.name, sc, SCENARIO_COLORS[i % SCENARIO_COLORS.length])),
        h("button", { class: "small primary", onclick: () => { const sc = S.addScenario(); selectScenario(sc ? sc.id : (S.activeScenario() || {}).id || null); } }, ["+ תרחיש חדש"])
      ])
    );
    if (active) {
      const nameInput = h("input", { type: "text", value: active.name, style: "width:200px" });
      nameInput.addEventListener("change", () => { S.renameScenario(active, nameInput.value.trim() || active.name); renderHead(); showTab("scenarios"); renderResults(); });
      const compareCb = h("input", { type: "checkbox", checked: active.compare !== false });
      compareCb.addEventListener("change", () => { active.compare = compareCb.checked; S.save(); renderResults(); });
      el.append(
        h("div", { class: "fc-scn-bar" }, [
          h("label", { class: "fc-inline" }, ["שם", nameInput]),
          h("label", { class: "fc-check" }, [compareCb, "להציג בהשוואה"]),
          h("span", { style: "flex:1" }),
          h("button", { class: "small", onclick: () => { S.addScenario(`${active.name} (עותק)`, active); renderHead(); showTab("scenarios"); renderResults(); } }, ["שכפל"]),
          h("button", { class: "small", onclick: () => {
            if (!confirm(`למחוק את התרחיש "${active.name}"?`)) return;
            S.deleteScenario(active); renderHead(); showTab("scenarios"); renderResults();
          } }, ["מחק"])
        ]),
        active.items.length ? h("div", {}, active.items.map(it => customRowEl(active, it))) : h("p", { class: "empty-state", style: "padding:16px 0" }, ["אין עדיין שינויים בתרחיש הזה."]),
        h("button", { class: "small primary", onclick: () => addCustom(active) }, ["+ הוסף שינוי"])
      );
    }
    el.append(compareEl);
    function refresh(c) { compareEl.innerHTML = ""; renderCompare(compareEl, c); }
    return { el, refresh };
  }

  function customRowEl(sc, it) {
    const monthList = S.horizonMonths(S.currentMonth(), 13);
    const set = (field, value) => { S.setField(it, field, value); renderResults(); };
    const labelInput = h("input", { type: "text", value: it.label, placeholder: "תיאור (לדוגמה: מחשב חדש)", style: "flex:1 1 180px; width:auto" });
    const typeSelect = h("select", { style: "width:auto; min-width:0" }, [
      h("option", { value: "expense", selected: it.type === "expense" }, ["הוצאה"]),
      h("option", { value: "income", selected: it.type === "income" }, ["הכנסה"]),
      h("option", { value: "transfer", selected: it.type === "transfer" }, ["העברה"])
    ]);
    const amountInput = h("input", { type: "number", step: "0.01", value: it.amount, class: "fc-amount" });
    const recurringSelect = h("select", { style: "width:auto; min-width:0" }, [
      h("option", { value: "once", selected: !it.recurring }, ["חד-פעמי"]),
      h("option", { value: "recurring", selected: it.recurring }, ["כל חודש"])
    ]);
    const monthLabelSpan = h("span", {}, [it.recurring ? "מתחיל ב" : "בחודש"]);
    const monthSelect = h("select", { style: "width:auto; min-width:0" }, monthList.map(m => h("option", { value: m, selected: m === it.month }, [S.monthLabel(m)])));
    const DURATION_OPTIONS = [1, 2, 3, 6, 12, 18, 24];
    const durationSelect = h("select", { style: "width:auto; min-width:0" }, [
      h("option", { value: "0", selected: !it.durationMonths }, ["ללא הגבלה"]),
      ...DURATION_OPTIONS.map(n => h("option", { value: String(n), selected: it.durationMonths === n }, [`${n} חודשים`]))
    ]);
    const durationWrap = h("label", { class: "fc-inline", style: it.recurring ? "" : "display:none" }, ["למשך", durationSelect]);
    const dayInput = h("input", { type: "number", min: "1", max: "31", value: it.day || 1, style: "width:64px" });
    const accSelect = h("select", { style: "width:auto; max-width:240px" }, PF.ui.accountOptions(it.accountId));
    const fromSelect = h("select", { style: "width:auto; max-width:200px" }, PF.ui.accountOptions(it.fromAccountId));
    const toSelect = h("select", { style: "width:auto; max-width:200px" }, PF.ui.accountOptions(it.toAccountId));
    const accWrap = h("label", { class: "fc-inline", style: it.type === "transfer" ? "display:none" : "" }, ["חשבון", accSelect]);
    const transferWrap = h("span", { class: "fc-inline", style: it.type === "transfer" ? "" : "display:none" }, [fromSelect, "→", toSelect]);
    const sw = switchEl(it.included, v => set("included", v));

    typeSelect.addEventListener("change", () => {
      accWrap.style.display = typeSelect.value === "transfer" ? "none" : "";
      transferWrap.style.display = typeSelect.value === "transfer" ? "" : "none";
      set("type", typeSelect.value);
    });
    amountInput.addEventListener("input", () => set("amount", Number(amountInput.value) || 0));
    labelInput.addEventListener("input", () => S.setField(it, "label", labelInput.value));
    labelInput.addEventListener("change", () => renderResults());
    recurringSelect.addEventListener("change", () => {
      monthLabelSpan.textContent = recurringSelect.value === "recurring" ? "מתחיל ב" : "בחודש";
      durationWrap.style.display = recurringSelect.value === "recurring" ? "" : "none";
      set("recurring", recurringSelect.value === "recurring");
    });
    monthSelect.addEventListener("change", () => set("month", monthSelect.value));
    durationSelect.addEventListener("change", () => set("durationMonths", Number(durationSelect.value) || null));
    dayInput.addEventListener("input", () => set("day", Math.min(31, Math.max(1, Number(dayInput.value) || 1))));
    accSelect.addEventListener("change", () => set("accountId", accSelect.value));
    fromSelect.addEventListener("change", () => set("fromAccountId", fromSelect.value));
    toSelect.addEventListener("change", () => set("toAccountId", toSelect.value));

    const removeBtn = h("button", { class: "small", onclick: () => { S.removeItem(sc, it); showTab("scenarios"); renderResults(); } }, ["מחק"]);
    return h("div", { class: "fc-scn-item" }, [
      h("div", { class: "fc-scn-line" }, [sw, labelInput, typeSelect, amountInput, removeBtn]),
      h("div", { class: "fc-scn-line muted" }, [
        recurringSelect, h("label", { class: "fc-inline" }, [monthLabelSpan, monthSelect]), durationWrap,
        h("label", { class: "fc-inline" }, ["יום", dayInput]), accWrap, transferWrap
      ])
    ]);
  }

  function addCustom(sc) {
    S.addItem(sc, {
      type: "expense", label: "", amount: 0,
      accountId: bankAcc.id,
      fromAccountId: bankAcc.id, toAccountId: (data.accounts.find(a => a.type === "shared_bank") || bankAcc).id
    });
    showTab("scenarios");
    renderResults();
  }

  // Side-by-side table: the baseline and every scenario.
  function renderCompare(el, c) {
    const list = S.scenarios();
    if (!list.length) return;
    const lastOf = r => r.timeline[r.timeline.length - 1];
    const base = lastOf(c.baseline);
    const rows = [{ name: "בסיס", r: c.baseline }].concat(list.map(sc => ({ name: sc.name, r: S.projectTimeline(S.itemsFor(sc), c.horizon, c.ids) })));
    el.appendChild(h("h3", { style: "margin-top:20px" }, ["השוואה"]));
    el.appendChild(h("div", { class: "table-scroll" }, [h("table", {}, [
      h("thead", {}, [h("tr", {}, ["", `סה"כ בסוף ${S.monthLabel(base.month)}`, "לעומת הבסיס", "טווח סביר", "הנקודה הנמוכה בבנק", "מינוס ראשון"].map(t => h("th", {}, [t])))]),
      h("tbody", {}, rows.map(({ name, r }) => {
        const end = lastOf(r);
        const fp = r.firstProblem;
        return h("tr", {}, [
          h("td", {}, [name]),
          h("td", { class: "amount " + (end.liquid < 0 ? "expense" : "income") }, [money(end.liquid)]),
          h("td", { class: "amount" }, [r === c.baseline ? "—" : signed(Math.round((end.liquid - base.liquid) * 100) / 100)]),
          h("td", { class: "sim-note", style: "white-space:nowrap" }, [`${money(end.liquidLo)} – ${money(end.liquidHi)}`]),
          h("td", { class: "amount " + (r.minBank.value < 0 ? "expense" : "") }, [`${money(r.minBank.value)} (${dayLabel(r.minBank.date)})`]),
          h("td", {}, [fp ? `${shortAcc(fp.account)}, ${fp.day}/${Number(fp.month.slice(5))}` : "אין"])
        ]);
      }))
    ])]));
  }

  // ---- tab: month by month ---------------------------------------------------------------
  function monthsPanel() {
    const tableWrap = h("div", { class: "table-scroll" });
    const noteEl = h("p", { class: "sim-note", style: "font-size:12px" });
    const el = h("div", { class: "card" }, [
      h("div", { class: "fc-panel-head" }, [h("h3", {}, ["נכנס מול יוצא בכל חודש"])]),
      noteEl,
      h("div", { class: "chart-wrap" }, [h("canvas", { id: "sim-flow-chart" })]),
      h("h3", { style: "margin-top:22px" }, ["סוף כל חודש, לפי חשבון"]),
      tableWrap
    ]);
    function refresh(c) {
      const { months, timeline, monthMinLiquid, flows } = c.result;
      noteEl.textContent = `${S.monthLabel(months[0])}: רק מהיום והלאה. "העברות" = כסף שיוצא מהחשבונות הנספרים (למשל לחשבון המשותף).`;
      const shownAccounts = data.accounts.filter(a => a.type !== "external");
      tableWrap.innerHTML = "";
      tableWrap.appendChild(h("table", {}, [
        h("thead", {}, [h("tr", {}, ["חודש", "סה\"כ", "טווח סביר", "שפל באמצע החודש", ...shownAccounts.map(shortAcc)].map(t => h("th", {}, [t])))]),
        h("tbody", {}, timeline.map((snap, i) => h("tr", {}, [
          h("td", {}, [S.monthLabel(snap.month)]),
          h("td", { class: "amount " + (snap.liquid < 0 ? "expense" : "income") }, [money(snap.liquid)]),
          h("td", { class: "sim-note", style: "white-space:nowrap" }, [`${money(snap.liquidLo)} – ${money(snap.liquidHi)}`]),
          h("td", { class: "amount " + (monthMinLiquid[i].value < 0 ? "expense" : "") },
            [`${money(monthMinLiquid[i].value)} ${monthMinLiquid[i].day ? `(${monthMinLiquid[i].day} לחודש)` : ""}`]),
          ...shownAccounts.map(a => h("td", { class: snap.balances[a.id] < 0 ? "amount expense" : "" }, [money(snap.balances[a.id])]))
        ])))
      ]));
      requestAnimationFrame(() => PF.dashboard.renderOrUpdate("sim-flow-chart", {
        type: "bar",
        data: {
          labels: months.map(S.monthLabel),
          datasets: [
            { label: "נכנס", data: flows.map(f => f.income), backgroundColor: "#16a34a", stack: "in", borderRadius: 6 },
            { label: "נכנס (תרחיש)", data: flows.map(f => f.customIncome), backgroundColor: "#86efac", stack: "in", borderRadius: 6 },
            { label: "יוצא", data: flows.map(f => f.expense), backgroundColor: "#dc2626", stack: "out", borderRadius: 6 },
            { label: "יוצא (תרחיש)", data: flows.map(f => f.customExpense), backgroundColor: "#fca5a5", stack: "out", borderRadius: 6 },
            { label: "העברות", data: flows.map(f => f.transfer + f.customTransfer), backgroundColor: "#64748b", stack: "out", borderRadius: 6 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true } },
          plugins: { tooltip: { callbacks: { label: ctx2 => `${ctx2.dataset.label}: ${money(ctx2.parsed.y)}` } } }
        }
      }));
    }
    return { el, refresh };
  }

  // ---- balance chart ----------------------------------------------------------------------
  function drawBalanceChart(c) {
    const { result, baseline, active, horizon, ids } = c;
    const dailyTrace = result.dailyTrace;
    const others = S.scenarios().map((sc, i) => ({ sc, color: SCENARIO_COLORS[i % SCENARIO_COLORS.length] }))
      .filter(x => x.sc !== active && x.sc.compare !== false)
      .map(x => ({ ...x, result: S.projectTimeline(S.itemsFor(x.sc), horizon, ids) }));
    const traces = [dailyTrace, ...(active ? [baseline.dailyTrace] : []), ...others.map(o => o.result.dailyTrace)];
    const allDates = Array.from(new Set(traces.flatMap(t => t.map(p => p.date)))).sort();
    const fillSeries = (trace, field) => {
      const byDate = new Map();
      trace.forEach(p => byDate.set(p.date, p[field])); // last event of the day wins
      let lastVal = trace.length ? trace[0][field] : 0;
      return allDates.map(d => { if (byDate.has(d)) lastVal = byDate.get(d); return lastVal; });
    };
    const events = new Map();
    dailyTrace.forEach(p => {
      if (!p.label) return;
      if (!events.has(p.date)) events.set(p.date, []);
      events.get(p.date).push({ type: p.type, amount: p.amount, label: p.label });
    });
    const activeColor = active ? SCENARIO_COLORS[S.scenarios().indexOf(active) % SCENARIO_COLORS.length] : "#662249";
    const datasets = [
      { label: "_lo", data: fillSeries(dailyTrace, "lo"), borderWidth: 0, pointRadius: 0, pointHitRadius: 0, fill: false, stepped: true },
      { label: "טווח סביר", data: fillSeries(dailyTrace, "hi"), borderWidth: 0, pointRadius: 0, pointHitRadius: 0, fill: "-1",
        backgroundColor: hexA(activeColor, 0.12), stepped: true },
      { label: active ? active.name : "צפי", data: fillSeries(dailyTrace, "value"), borderColor: activeColor, backgroundColor: activeColor,
        borderWidth: 2.5, stepped: true, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 10, main: true }
    ];
    if (active) datasets.push({ label: "בסיס", data: fillSeries(baseline.dailyTrace, "value"), borderColor: "#9a7f7b",
      borderDash: [6, 4], stepped: true, pointRadius: 0, pointHitRadius: 6, backgroundColor: "#9a7f7b" });
    others.forEach(o => datasets.push({ label: o.sc.name, data: fillSeries(o.result.dailyTrace, "value"), borderColor: o.color,
      backgroundColor: o.color, stepped: true, pointRadius: 0, pointHitRadius: 6, borderWidth: 1.5 }));
    const zero = { label: "_zero", data: allDates.map(() => 0), borderColor: "rgba(220,38,38,0.45)", borderWidth: 1, borderDash: [3, 3], pointRadius: 0, pointHitRadius: 0, fill: false };
    PF.dashboard.renderOrUpdate("sim-balance-chart", {
      type: "line",
      data: { labels: allDates.map(dayLabel), datasets: datasets.concat([zero]) },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }, y: { ticks: { maxTicksLimit: 6 } } },
        plugins: {
          legend: { display: datasets.length > 3, labels: { filter: item => !item.text.startsWith("_") && item.text !== "טווח סביר" } },
          // Drawn in HTML (below): the canvas tooltip can't align Hebrew with amounts.
          tooltip: { enabled: false, external: ({ chart, tooltip }) => balanceTooltip(chart, tooltip, datasets, allDates, events) }
        }
      }
    });
  }

  // The balance chart's tooltip: the date, the expected total, the other
  // lines, then that day's movements — name on the right, amount in its own
  // column on the left, extra detail small under the name.
  function balanceTooltip(chart, tooltip, datasets, allDates, events) {
    const wrap = chart.canvas.parentNode;
    let tip = wrap.querySelector(".sim-tip");
    if (!tip) { tip = h("div", { class: "sim-tip", dir: "rtl" }); wrap.appendChild(tip); }
    const point = tooltip.dataPoints && tooltip.dataPoints[0];
    if (!tooltip.opacity || !point) { tip.style.opacity = "0"; return; }
    const i = point.dataIndex;
    const amount = (n, cls) => h("bdi", { dir: "ltr", class: "sim-tip-amount " + (cls || "") }, [n]);
    const main = datasets.find(d => d.main);
    const [lo, hi, value] = [datasets[0].data[i], datasets[1].data[i], main.data[i]];
    const [y, m, d] = allDates[i].split("-").map(Number);

    tip.innerHTML = "";
    tip.append(
      h("div", { class: "sim-tip-date" }, [new Date(y, m - 1, d).toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" })]),
      h("div", { class: "sim-tip-total" }, [h("span", {}, [main.label === "צפי" ? "צפי בסוף היום" : main.label]), amount(money(value), value < 0 ? "neg" : "")])
    );
    if (Math.abs(hi - lo) >= 1) tip.append(h("div", { class: "sim-tip-range" }, [h("span", {}, ["טווח סביר"]), amount(`${money(lo)} – ${money(hi)}`)]));
    datasets.forEach((ds, n) => {
      if (n < 2 || ds.main || ds.label.startsWith("_")) return;
      tip.append(h("div", { class: "sim-tip-range" }, [
        h("span", {}, [h("i", { class: "sim-tip-dot", style: `background:${ds.borderColor}` }), ds.label]), amount(money(ds.data[i]))]));
    });
    // Money in first, then the biggest charges. A crowded day (card bills on
    // the 10th) shows six lines and sums the rest, so it stays on screen.
    const all = (events.get(allDates[i]) || []).slice()
      .sort((a, b) => (a.type === "expense") - (b.type === "expense") || b.amount - a.amount);
    const list = all.length > 7 ? all.slice(0, 6) : all;
    const rest = all.slice(list.length);
    if (list.length) {
      const rows = list.map(e => {
        // "name (detail)" / "name — detail" -> two lines; "הלוואה: הלוואה - x" says it once.
        const label = e.label.replace(/^הלוואה: (?=הלוואה)/, "");
        const parts = label.match(/^(.*?)\s*(?:\((.*)\)|— (.*))$/);
        const sign = e.type === "expense" ? "−" : e.type === "income" ? "+" : "⇄ ";
        return h("div", { class: "sim-tip-row" }, [
          h("div", {}, [parts ? parts[1] : label, parts ? h("div", { class: "sim-tip-sub" }, [parts[2] || parts[3]]) : null]),
          amount(sign + money(e.amount), e.type === "income" ? "pos" : e.type === "expense" ? "neg" : "")
        ]);
      });
      if (rest.length) {
        const sum = rest.reduce((s, e) => s + (e.type === "income" ? e.amount : e.type === "expense" ? -e.amount : 0), 0);
        rows.push(h("div", { class: "sim-tip-row sim-tip-rest" }, [h("div", {}, [`ועוד ${rest.length} חיובים קטנים יותר`]),
          amount((sum < 0 ? "−" : "+") + money(Math.abs(sum)), sum < 0 ? "neg" : "pos")]));
      }
      tip.append(h("div", { class: "sim-tip-rows" }, rows));
    }

    // Beside the hovered day, on whichever side has room, kept inside the chart's width.
    const gap = 14, w = tip.offsetWidth, hgt = tip.offsetHeight, x = chart.canvas.offsetLeft + tooltip.caretX;
    let left = x + gap;
    if (left + w > wrap.clientWidth) left = x - gap - w;
    left = Math.max(0, Math.min(left, wrap.clientWidth - w));
    const top = Math.max(0, Math.min(tooltip.caretY - hgt / 2, wrap.clientHeight - hgt));
    tip.style.left = left + "px";
    tip.style.top = top + "px";
    tip.style.opacity = "1";
  }

  // ---- helpers ---------------------------------------------------------------------------
  function dayLabel(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return `${d}/${m}/${String(y).slice(2)}`;
  }
  function signed(n) { return (n > 0 ? "+" : n < 0 ? "−" : "") + money(Math.abs(n)); }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
};
