window.PF = window.PF || {};
PF.views = PF.views || {};

// Insights: learning from what already happened (see PF.insights). Top to
// bottom: charges worth checking, this month so far vs. a typical month,
// where each month's money went, plan vs. actual, recurring charges, and
// which months/cards have missing data.
PF.views.insights = function (root) {
  const { h, money } = PF.ui;
  const I = PF.insights;
  const S = PF.simulate;
  const signed = n => (n > 0 ? "+" : "") + money(n);
  const monthShort = m => S.monthLabel(m).replace(/ 20(\d\d)$/, " $1");

  if (!PF.store.data.transactions.length) {
    root.appendChild(h("div", { class: "card" }, [h("p", { class: "empty-state" }, ["אין עדיין תנועות."])]));
    return;
  }
  S.refresh();
  I.ensureSnapshot();

  // --- Alerts ------------------------------------------------------------------
  const alerts = I.chargeAlerts();
  if (alerts.length) {
    root.appendChild(h("div", { class: "card sim-banner sim-banner-bad" }, [
      h("h3", { style: "margin-top:0" }, [`⚠️ חיובים ששווה לבדוק (${alerts.length})`]),
      ...alerts.map(a => h("div", { class: "scenario-row" }, [
        h("span", { class: "grow" }, [h("b", {}, [`${a.payee} · ${money(a.amount)} · ${S.shortDate(a.date)}`]), h("span", { class: "sim-note", style: "font-size:13px" }, [a.text])]),
        h("button", { class: "small", onclick: () => { I.dismissAlert(a.id); PF.app.render(); } }, ["בדקתי, תקין"])
      ]))
    ]));
  }

  // --- Household purchases (see js/household.js) ---------------------------------
  root.appendChild(householdCard());

  function householdCard() {
    const HH = PF.household;
    const j = HH.sinceJoint();
    const today = PF.todayStr();
    const ex = HH.excludedIn(S.addDays(today, -90), today);
    const before = ex.rows.filter(t => !j.since || t.date < j.since);
    const claimBtn = t => h("button", { class: "small", onclick: () => { HH.setClaimed([t.id], !t.householdClaimed); PF.app.render(); } }, [t.householdClaimed ? "בטל" : "הוחזר לי"]);
    const personalBtn = t => h("button", { class: "small ghost", title: "לא קנייה לבית — להחזיר לחישוב ההוצאות שלך", onclick: () => { HH.setTag(t.id, false); PF.app.render(); } }, ["אישי"]);
    const rowOf = t => h("tr", {}, [
      h("td", {}, [S.shortDate(t.date)]),
      h("td", {}, [t.payee || "-", HH.byRule(t) ? h("span", { class: "sim-note" }, ["לפי שם החנות"]) : null]),
      h("td", { class: "amount" }, [money(t.amount)]),
      h("td", { style: "white-space:nowrap" }, [claimBtn(t), " ", personalBtn(t)])
    ]);
    return h("div", { class: "card" + (j.open.length ? " sim-banner sim-banner-bad" : "") }, [
      h("div", { class: "row", style: "justify-content:space-between; align-items:baseline" }, [
        h("h3", { style: "margin-top:0" }, ["🏠 קניות לבית מהכסף שלך"]),
        j.open.length ? h("span", { class: "sim-section-total" }, [`${money(j.openTotal)} לקבל מהמשותף`]) : null
      ]),
      h("p", { class: "sim-note", style: "font-size:13px" }, [
        j.since
          ? `מאז ${S.shortDate(j.since)} החשבון המשותף משלם על הבית. קניות לבית שעדיין יצאו מהכרטיס או מהמזומן שלך מופיעות כאן — את הכסף אפשר לקבל בחזרה מהמשותף. `
          : "עוד אין העברה לחשבון המשותף, אז אין ממתי לספור. ",
        `קנייה נחשבת "לבית" אם סימנת אותה ככזו ברשימת התנועות, או אם שם החנות ברשימה בהגדרות (סופרמרקטים). `,
        ex.total ? `התחזית לא סופרת קניות לבית: ב-90 הימים האחרונים ${money(ex.total)} (כ-${money(ex.total / 3)} לחודש), כי ההעברה החודשית למשותף כבר מכסה אותן.` : ""
      ]),
      j.open.length
        ? h("div", { class: "table-scroll" }, [h("table", {}, [
            h("thead", {}, [h("tr", {}, ["תאריך", "", "סכום", ""].map(t => h("th", {}, [t])))]),
            h("tbody", {}, j.open.map(rowOf))
          ])])
        : j.since ? h("p", { class: "empty-state", style: "margin:6px 0" }, ["✓ אין קניות לבית מהכסף שלך מאז שהמשותף נפתח."]) : null,
      j.open.length > 1 ? h("button", { class: "small", onclick: () => { HH.setClaimed(j.open.map(t => t.id), true); PF.app.render(); } }, [`סמן את כולן כהוחזרו (${money(j.openTotal)})`]) : null,
      j.claimed.length ? h("p", { class: "sim-note", style: "font-size:13px" }, [`כבר הוחזרו: ${j.claimed.map(t => `${t.payee} ${money(t.amount)}`).join(" · ")}`]) : null,
      before.length ? h("details", { style: "margin-top:8px" }, [
        h("summary", { style: "cursor:pointer" }, [`קניות לבית לפני המשותף שלא נספרות בתחזית (${before.length}, ${money(before.reduce((s, t) => s + t.amount, 0))})`]),
        h("div", { class: "table-scroll" }, [h("table", {}, [h("tbody", {}, before.sort((a, b) => (a.date < b.date ? 1 : -1)).map(t => h("tr", {}, [
          h("td", {}, [S.shortDate(t.date)]),
          h("td", {}, [t.payee || "-", HH.byRule(t) ? h("span", { class: "sim-note" }, ["לפי שם החנות"]) : null]),
          h("td", { class: "amount" }, [money(t.amount)]),
          h("td", {}, [personalBtn(t)])
        ])))])])
      ]) : null
    ]);
  }

  // --- This month so far -----------------------------------------------------------
  const so = I.monthSoFar();
  const pacePct = Math.round(so.pace * 100);
  const expectedByNow = so.totalTypical * so.pace;
  const bar = (spent, typical) => {
    const ratio = typical > 0 ? spent / typical : (spent > 0 ? 2 : 0);
    const over = spent > typical * so.pace * 1.1 && spent - typical * so.pace > 50;
    return h("div", { class: "ins-bar", title: `${Math.round(ratio * 100)}% מחודש רגיל` }, [
      h("div", { class: "ins-bar-fill" + (ratio > 1 ? " over" : over ? " warn" : ""), style: `width:${Math.min(100, ratio * 100)}%` }),
      h("div", { class: "ins-bar-pace", style: `inset-inline-start:${pacePct}%` })
    ]);
  };
  root.appendChild(h("div", { class: "card" }, [
    h("h3", {}, [`${S.monthLabel(so.month)} עד עכשיו`]),
    h("p", { class: "sim-intro" }, [
      `עברו ${pacePct}% מהחודש. הוצאת ${money(so.totalSpent)}; בחודש רגיל בשלב הזה ${money(expectedByNow)} (ובכל החודש ${money(so.totalTypical)}). `,
      `הכנסות עד עכשיו: ${money(so.incomeSoFar)}; לפי התחזית נכנסים כ-${money(so.incomeTypical)} בחודש. `,
      "\"חודש רגיל\" = ממוצע 90 הימים האחרונים. הקו האנכי בכל פס = איפה אמורים להיות היום. הוצאות בכרטיס מופיעות רק אחרי ייבוא קובץ הכרטיס."
    ]),
    h("div", { class: "table-scroll" }, [h("table", {}, [
      h("thead", {}, [h("tr", {}, ["קטגוריה", "עד עכשיו", "חודש רגיל", ""].map(t => h("th", {}, [t])))]),
      h("tbody", {}, so.rows.map(r => h("tr", {}, [
        h("td", {}, [r.name, r.rows && r.rows.length ? h("span", { class: "sim-note" }, [r.rows.map(t => `${t.payee} ${money(t.amount)}`).join(" · ")]) : null]),
        h("td", { class: "amount" }, [money(r.spent)]),
        h("td", { class: "amount sim-note", style: "font-size:13px" }, [money(r.typical)]),
        h("td", { style: "width:40%; min-width:140px" }, [bar(r.spent, r.typical)])
      ])))
    ])])
  ]));

  // --- Where the money went --------------------------------------------------------
  const flows = I.monthlyFlows(6);
  const PARTS = [
    ["fixed", "קבועים (מנויים, ביטוחים, הלוואה)", "#7c3aed"],
    ["everyday", "שוטפות", "#dc2626"],
    ["big", "גדולות (500+)", "#f97316"],
    ["installments", "תשלומים", "#a16207"],
    ["household", "קניות לבית מהכסף שלך", "#0f766e"],
    ["toShared", "לחשבון המשותף", "#64748b"],
    ["toOthers", "לאנשים אחרים", "#0ea5e9"]
  ];
  root.appendChild(h("div", { class: "card" }, [
    h("h3", {}, ["לאן הלך הכסף"]),
    h("p", { class: "sim-note", style: "font-size:13px" }, ["לפי תאריך הקנייה (לא היום שבו זה ירד מהבנק). הקו הירוק: כמה נכנס. מה שמעל הקו יצא יותר ממה שנכנס. ⚠ = חסרים נתונים בחודש הזה (ראו \"כיסוי נתונים\" למטה)."]),
    h("div", { class: "chart-wrap" }, [h("canvas", { id: "ins-flow-chart" })]),
    h("div", { class: "table-scroll", style: "margin-top:12px" }, [h("table", {}, [
      h("thead", {}, [h("tr", {}, ["", ...flows.map(f => monthShort(f.month) + (f.partial ? " (עד היום)" : "") + (f.coverageWarning.length ? " ⚠" : ""))].map(t => h("th", {}, [t])))]),
      h("tbody", {}, [
        h("tr", {}, [h("td", {}, [h("b", {}, ["נכנס"])]), ...flows.map(f => h("td", { class: "amount income" }, [money(f.income)]))]),
        ...PARTS.map(([k, label]) => h("tr", {}, [h("td", {}, [label]), ...flows.map(f => h("td", { class: "amount" }, [f[k] ? money(f[k]) : "—"]))])),
        h("tr", {}, [h("td", {}, [h("b", {}, ["נשאר / חסר"])]), ...flows.map(f => h("td", { class: "amount " + (f.net < 0 ? "expense" : "income") }, [signed(f.net)]))])
      ])
    ])])
  ]));

  // --- Plan vs actual -------------------------------------------------------------------
  const pva = I.planVsActual(4);
  root.appendChild(h("div", { class: "card" }, [
    h("h3", {}, ["תכנון מול ביצוע"]),
    h("p", { class: "sim-note", style: "font-size:13px" }, ["\"תוכנן\" = מה שהממוצעים אמרו בתחילת החודש: תחזית שנשמרה בתחילת החודש, ואם אין כזו — חישוב לאחור, כאילו התחזית רצה ביום שלפני החודש. מכאן והלאה תחזית נשמרת אוטומטית בכל תחילת חודש (עד ה-10). בלי הוצאות בתשלומים."]),
    h("div", { class: "table-scroll" }, [h("table", {}, [
      h("thead", {}, [h("tr", {}, ["חודש", "הוצאות: תוכנן", "בפועל", "הפרש", "הכנסות: תוכנן", "בפועל", "סה\"כ בסוף החודש: צפי / בפועל", "הפערים הגדולים"].map(t => h("th", {}, [t])))]),
      h("tbody", {}, pva.map(m => h("tr", {}, [
        h("td", {}, [monthShort(m.month) + (m.partial ? " (עד היום)" : ""),
          h("span", { class: "sim-note" }, [m.plan.source === "snapshot" ? `תחזית מ-${S.shortDate(m.plan.takenAt)}` : m.plan.weak ? "חישוב לאחור · מעט נתונים לפני החודש" : "חישוב לאחור"])]),
        h("td", { class: "amount" }, [money(m.planExpense)]),
        h("td", { class: "amount" }, [money(m.actualExpense)]),
        h("td", { class: "amount " + (m.actualExpense > m.planExpense ? "expense" : "income") }, [signed(m.actualExpense - m.planExpense)]),
        h("td", { class: "amount" }, [m.planIncome == null ? "—" : money(m.planIncome)]),
        h("td", { class: "amount" }, [money(m.actualIncome)]),
        h("td", { class: "amount" }, [m.endActual == null ? "—" : `${m.endPredicted == null ? "—" : money(m.endPredicted)} / ${money(m.endActual)}`]),
        h("td", { style: "white-space:normal; min-width:220px" }, [m.gaps.slice(0, 3).map(g => `${g.name} ${signed(g.diff)}`).join(" · ") || "—"])
      ])))
    ])])
  ]));

  // --- Recurring charges -----------------------------------------------------------------
  const subs = I.subscriptions();
  const subsTotal = subs.reduce((s, x) => s + x.amount, 0);
  root.appendChild(h("div", { class: "card" }, [
    h("div", { class: "row", style: "justify-content:space-between; align-items:baseline" }, [
      h("h3", {}, ["מנויים וחיובים קבועים"]),
      h("span", { class: "sim-section-total" }, [`${money(subsTotal)} לחודש`])
    ]),
    h("p", { class: "sim-note", style: "font-size:13px" }, ["זוהו אוטומטית: חיובים שחוזרים כל חודש בסכום דומה ב-90 הימים האחרונים (בלי הלוואות ותשלומים). חסר כאן משהו או שיש משהו מיותר? זה בדיוק מה שהתחזית מניחה."]),
    subs.length ? h("div", { class: "table-scroll" }, [h("table", {}, [
      h("thead", {}, [h("tr", {}, ["", "בחודש", "חיוב בודד", "מאיפה", "חיוב אחרון"].map(t => h("th", {}, [t])))]),
      h("tbody", {}, subs.map(s => h("tr", {}, [
        h("td", {}, [s.name]),
        h("td", { class: "amount" }, [money(s.amount)]),
        h("td", { class: "amount sim-note", style: "font-size:13px" }, [s.perCharge !== s.amount ? `${money(s.perCharge)} × ${Math.round(s.amount / s.perCharge)}` : ""]),
        h("td", {}, [s.source]),
        h("td", {}, [s.lastDate ? S.shortDate(s.lastDate) : ""])
      ])))
    ])]) : h("p", { class: "empty-state" }, ["לא זוהו חיובים קבועים."])
  ]));

  // --- Data coverage -----------------------------------------------------------------------
  const cov = I.coverage(6);
  const missingCount = cov.rows.reduce((s, r) => s + r.cells.filter(c => c.missing).length, 0);
  root.appendChild(h("div", { class: "card" }, [
    h("h3", {}, ["כיסוי נתונים"]),
    h("p", { class: "sim-note", style: "font-size:13px" }, [
      "כמה תנועות יש לכל כרטיס וחשבון בכל חודש. ",
      missingCount
        ? `אדום = חודש בלי תנועות באמצע תקופה שיש בה נתונים — כנראה קובץ שלא יובא (${missingCount}). כתום = הרבה פחות מהרגיל. ממוצעים מחודשים כאלה פחות אמינים.`
        : "לא נמצאו חורים בתקופה שיש בה נתונים."
    ]),
    h("div", { class: "table-scroll" }, [h("table", { class: "ins-coverage" }, [
      h("thead", {}, [h("tr", {}, ["", ...cov.months.map(monthShort)].map(t => h("th", {}, [t])))]),
      h("tbody", {}, cov.rows.map(r => h("tr", {}, [
        h("td", {}, [r.name]),
        ...r.cells.map(c => h("td", { class: c.missing ? "ins-missing" : c.low ? "ins-low" : "" }, [c.count ? String(c.count) : c.missing ? "חסר" : "—"]))
      ])))
    ])])
  ]));

  requestAnimationFrame(() => {
    PF.dashboard.renderOrUpdate("ins-flow-chart", {
      type: "bar",
      data: {
        labels: flows.map(f => monthShort(f.month) + (f.partial ? "*" : "") + (f.coverageWarning.length ? " ⚠" : "")),
        datasets: [
          { type: "line", label: "נכנס", data: flows.map(f => f.income), borderColor: "#16a34a", backgroundColor: "#16a34a", pointRadius: 4, tension: 0, order: 0 },
          ...PARTS.map(([k, label, color]) => ({ label, data: flows.map(f => Math.max(0, f[k])), backgroundColor: color, stack: "out", order: 1 }))
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        scales: { x: { stacked: true }, y: { stacked: true } },
        plugins: { tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${money(ctx.parsed.y)}` } } }
      }
    });
  });
};
