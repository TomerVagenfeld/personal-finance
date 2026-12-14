window.PF = window.PF || {};
PF.views = PF.views || {};

// Private tutoring: log a payment, see how it's going and what to expect, and
// keep the students (see js/tutoring.js).
PF.views.tutoring = function (root) {
  const { h, money, toast, studentPicker } = PF.ui;
  const T = PF.tutoring;
  const prefs = PF.ui.persistentObject("pf_tutoring_state_v1", { open: null, showInactive: false });
  const rerender = () => { prefs.save(); PF.app.render(); };

  const today = PF.todayStr();
  const S = T.summary(today);
  const stats = T.studentStats(today);
  const groups = T.unassigned();
  const dm = d => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
  const monthName = m => new Date(m + "-15").toLocaleDateString("he-IL", { month: "long", year: "numeric" });
  const whole = n => money(Math.round(n));
  const field = (label, el) => h("div", { class: "field" }, [h("label", {}, [label]), el]);
  const stat = (label, value, ...lines) => h("div", { class: "fc-stat" }, [
    h("span", { class: "fc-stat-label" }, [label]), h("span", { class: "fc-stat-value" }, [value]),
    ...lines.filter(Boolean).map(l => h("div", { class: "sim-note", style: "font-size:12px" }, [l]))]);

  root.appendChild(h("div", { class: "fc-head" }, [h("h2", {}, ["שיעורים פרטיים"])]));
  root.appendChild(logCard());
  if (S.count) {
    root.appendChild(statsRow());
    const honesty = dataNote();
    if (honesty) root.appendChild(honesty);
    root.appendChild(chartCard());
  }
  if (groups.length) root.appendChild(unassignedCard());
  root.appendChild(studentsCard());
  if (S.months.length) root.appendChild(monthsCard());
  if (S.count) drawChart();

  // ---- log a payment -------------------------------------------------------------
  function logCard() {
    const accounts = PF.accounts.all().filter(a => a.type === "cash" || a.type === "bit");
    const account = h("select", {}, (accounts.length ? accounts : PF.accounts.all()).map(a => h("option", { value: a.id }, [a.name])));
    const amount = h("input", { type: "number", step: "1", min: "0" });
    const date = h("input", { type: "date", value: today });
    const payer = h("input", { type: "text", placeholder: "אם לא התלמיד/ה (הורה)" });
    // Picking a student fills in their usual price and how they pay.
    const picker = studentPicker(null, id => {
      const s = T.byId(id), last = id ? T.rowsOf(id)[0] : null;
      if (!s) return;
      amount.value = s.rate || (last ? last.amount : "");
      if (last && last.accountId) account.value = last.accountId;
    });
    function save() {
      const value = Number(amount.value);
      if (!value || value <= 0) { toast("יש להזין סכום"); return; }
      const s = picker.resolve();
      if (!s) { toast("בחרו תלמיד/ה"); return; }
      const t = PF.transactions.add({ type: "income", amount: value, date: date.value || today, accountId: account.value,
        payee: payer.value.trim() || s.name, studentId: s.id });
      T.assign([t], s.id);
      toast(`נרשם: ${s.name} ${money(value)}`);
      rerender();
    }
    return h("div", { class: "card" }, [
      h("h3", {}, ["רישום תשלום"]),
      h("div", { class: "row tut-row" }, [
        field("תלמיד/ה", picker.el), field("סכום", amount), field("תאריך", date), field("איפה", account), field("שם המשלם", payer)
      ]),
      h("button", { class: "primary", onclick: save }, ["שמור"])
    ]);
  }

  // ---- how it's going ------------------------------------------------------------
  function statsRow() {
    const trend = S.prev4 ? Math.round((S.last4 - S.prev4) / S.prev4 * 100) : null;
    const active = stats.filter(s => s.active);
    const byStudents = active.reduce((s, x) => s + x.monthly, 0);
    const top = active.slice().sort((a, b) => b.monthly - a.monthly).slice(0, 3);
    return h("div", { class: "fc-stats" }, [
      stat("החודש עד עכשיו", money(S.month.soFar), `${S.month.count} תשלומים`,
        S.month.daysLeft ? `בקצב הרגיל, בסוף החודש: כ-${whole(S.month.projected)}` : null),
      stat("צפי לחודש רגיל", whole(S.next.expected), `טווח סביר: ${whole(S.next.lo)} עד ${whole(S.next.hi)}`,
        `לפי ${Math.min(8, S.weeksOfData)} השבועות האחרונים`),
      stat("ממוצע לשבוע", whole(S.weekly), `מהחלש ${whole(S.worstWeek)} לחזק ${whole(S.bestWeek)}`,
        trend != null ? `4 שבועות אחרונים מול הקודמים: ${trend > 0 ? "+" : ""}${trend}%` : null),
      stat("לפי התלמידים הפעילים", active.length ? whole(byStudents) : "—",
        active.length ? `${active.length} פעילים, כל אחד לפי הקצב שלו` : "יופיע אחרי שתשייכו תשלומים לתלמידים",
        active.length > 3 && byStudents ? `${top.length} הגדולים: ${Math.round(top.reduce((s, x) => s + x.monthly, 0) / byStudents * 100)}% מההכנסה` : null,
        active.length && groups.length ? `בלי ${groups.reduce((s, g) => s + g.rows.length, 0)} תשלומים שעוד לא שויכו` : null)
    ]);
  }

  function dataNote() {
    const parts = [];
    if (S.weeksOfData < 12) parts.push(`יש רק ${S.weeksOfData} שבועות מלאים של נתונים (מאז ${dm(S.first)}), אז הצפי עוד גס.`);
    if (S.estimates.length) parts.push(`${S.estimates.length} מתוך ${S.count} התשלומים הם הערכה מהיומן שלא אושרה (${whole(S.estimates.reduce((s, t) => s + t.amount, 0))}).`);
    if (!parts.length) return null;
    return h("div", { class: "card tut-note" }, [
      h("span", {}, [parts.join(" ")]),
      S.estimates.length ? h("button", { class: "small", onclick: () => {
        if (!window.confirm(`לאשר ${S.estimates.length} תשלומים כפי שנרשמו?`)) return;
        T.confirm(S.estimates);
        rerender();
      } }, ["הסכומים נכונים, אשר הכל"]) : null
    ]);
  }

  function chartCard() {
    return h("div", { class: "card" }, [
      h("h3", {}, ["הכנסה לפי שבוע"]),
      h("div", { class: "tut-chart" }, [h("canvas", { id: "tut-weeks" })])
    ]);
  }

  function drawChart() {
    if (!window.Chart) return;
    const list = S.weeks.slice(-16);
    // The average of the 4 complete weeks up to each one.
    const moving = list.map((w, i) => {
      const win = list.slice(Math.max(0, i - 3), i + 1).filter(x => !x.partial);
      return w.partial || !win.length ? null : Math.round(win.reduce((s, x) => s + x.total, 0) / win.length);
    });
    new Chart(document.getElementById("tut-weeks"), {
      data: {
        labels: list.map(w => dm(w.start) + (w.partial ? " (עד היום)" : "")),
        datasets: [
          { type: "line", label: "ממוצע נע, 4 שבועות", data: moving, borderColor: "#662249", backgroundColor: "#662249", tension: 0.3, pointRadius: 2 },
          { type: "bar", label: "בשבוע", data: list.map(w => w.total), backgroundColor: list.map(w => (w.partial ? "#e9bcb9" : "#a34054")), borderRadius: 5 }
        ]
      },
      options: {
        maintainAspectRatio: false,
        scales: { x: { reverse: true }, y: { position: "right", beginAtZero: true } },
        plugins: { legend: { rtl: true, position: "bottom" }, tooltip: { rtl: true, callbacks: { label: c => `${c.dataset.label}: ${money(c.parsed.y)}` } } }
      }
    });
  }

  // ---- payments with no student yet ----------------------------------------------
  function unassignedCard() {
    return h("div", { class: "card" }, [
      h("h3", {}, [`תשלומים בלי תלמיד/ה (${groups.length})`]),
      h("p", { class: "sim-note" }, ["בחרו למי שייך כל משלם. השם נזכר, והתשלום הבא ממנו ישויך לבד."]),
      ...groups.map(g => {
        const picker = studentPicker(g.suggestId, null, { newName: g.suggestId ? null : g.suggestName });
        return h("div", { class: "tut-group" }, [
          h("div", { class: "tut-grow" }, [
            h("div", { class: "fc-item-name" }, [g.payee || "בלי שם"]),
            h("div", { class: "sim-note", style: "font-size:12px" }, [
              `${g.rows.length} תשלומים · ${money(g.total)} · אחרון ${dm(g.rows[0].date)}` + (g.notes.length ? ` · ${g.notes.join(", ")}` : "")])
          ]),
          picker.el,
          h("button", { class: "small", onclick: () => {
            const s = picker.resolve();
            if (!s) { toast("בחרו תלמיד/ה"); return; }
            T.assign(g.rows, s.id);
            toast(`שויך ל${s.name}`);
            rerender();
          } }, ["שייך"]),
          h("button", { class: "small", title: "לא תשלום של תלמיד", onclick: () => { T.assign(g.rows, T.NONE); rerender(); } }, ["לא תלמיד"])
        ]);
      })
    ]);
  }

  // ---- students ------------------------------------------------------------------
  function studentsCard() {
    const list = stats.filter(s => prefs.state.showInactive || s.active || !s.count)
      .sort((a, b) => b.monthly - a.monthly || (a.student.name < b.student.name ? -1 : 1));
    const hidden = stats.length - list.length;
    const name = h("input", { type: "text", placeholder: "שם תלמיד/ה חדש/ה" });
    const create = () => {
      const s = T.add(name.value);
      if (!s) return;
      prefs.state.open = s.id;
      rerender();
    };
    name.addEventListener("keydown", e => { if (e.key === "Enter") create(); });
    return h("div", { class: "card" }, [
      h("h3", {}, [`תלמידים (${stats.length})`]),
      h("div", { class: "tut-new" }, [name, h("button", { class: "small", onclick: create }, ["+ הוסף"])]),
      list.length ? h("div", {}, list.map(studentEl)) : h("p", { class: "empty-state" }, ["אין עדיין תלמידים"]),
      hidden || prefs.state.showInactive ? h("button", { class: "small", onclick: () => { prefs.state.showInactive = !prefs.state.showInactive; rerender(); } },
        [prefs.state.showInactive ? "הסתר לא פעילים" : `הצג לא פעילים (${hidden})`]) : null
    ]);
  }

  function studentEl(x) {
    const s = x.student;
    const open = prefs.state.open === s.id;
    const quiet = x.active && x.since > 21;
    const head = h("button", { class: "tut-student" + (x.active || !x.count ? "" : " off"), "aria-expanded": String(open),
      onclick: () => { prefs.state.open = open ? null : s.id; rerender(); } }, [
      h("span", { class: "tut-grow" }, [
        h("span", { class: "fc-item-name" }, [s.name]),
        h("span", { class: "sim-note" }, [x.count ? `${x.count} תשלומים · ממוצע ${whole(x.avg)} · אחרון ${dm(x.last)}` : "עוד אין תשלומים"]),
        quiet ? h("span", { class: "badge" }, [`${x.since} ימים בלי תשלום`]) : null,
        x.active || !x.count ? null : h("span", { class: "badge" }, ["לא פעיל/ה"])
      ]),
      h("span", { class: "tut-figures" }, [h("b", { class: "fc-num" }, [money(x.total)]), h("span", { class: "sim-note" }, [x.active && x.count ? `כ-${whole(x.monthly)} בחודש` : ""])])
    ]);
    return h("div", { class: "tut-entry" }, [head, open ? detailsEl(x) : null]);
  }

  function detailsEl(x) {
    const s = x.student;
    const input = (key, type, placeholder) => {
      const el = h("input", { type, value: s[key] || "", placeholder: placeholder || "" });
      el.addEventListener("change", () => { T.update(s.id, { [key]: type === "number" ? Number(el.value) || null : el.value.trim() }); rerender(); });
      return el;
    };
    const nameEl = h("input", { type: "text", value: s.name });
    nameEl.addEventListener("change", () => { if (nameEl.value.trim()) { T.update(s.id, { name: nameEl.value.trim() }); rerender(); } });
    const status = h("select", {}, [["", "אוטומטי"], ["1", "פעיל/ה"], ["0", "לא פעיל/ה"]].map(([v, label]) =>
      h("option", { value: v, selected: v === (s.active === undefined ? "" : s.active ? "1" : "0") }, [label])));
    status.addEventListener("change", () => { T.update(s.id, { active: status.value === "" ? undefined : status.value === "1" }); rerender(); });
    const others = T.all().filter(o => o.id !== s.id);
    const mergeInto = h("select", {}, [h("option", { value: "" }, ["אותו תלמיד כמו..."]), ...others.map(o => h("option", { value: o.id }, [o.name]))]);
    mergeInto.addEventListener("change", () => {
      const into = T.byId(mergeInto.value);
      if (!into || !window.confirm(`לאחד את ${s.name} לתוך ${into.name}?`)) { mergeInto.value = ""; return; }
      T.merge(s.id, into.id);
      prefs.state.open = into.id;
      rerender();
    });
    return h("div", { class: "tut-details" }, [
      h("div", { class: "row tut-row" }, [field("שם", nameEl), field("טלפון", input("phone", "text")), field("מחיר לשיעור", input("rate", "number")), field("סטטוס", status)]),
      field("הערות", input("notes", "text", "כיתה, מקצוע, מתי לומדים...")),
      (s.aliases || []).length ? h("div", { class: "tut-aliases" }, [h("span", { class: "sim-note" }, ["משלמים גם בשם:"]),
        ...s.aliases.map(a => h("button", { class: "small", title: "הסר שם", onclick: () => { T.removeAlias(s.id, a); rerender(); } }, [`${a} ✕`]))]) : null,
      x.rows.length ? h("table", {}, [h("tbody", {}, x.rows.map(t => h("tr", {}, [
        h("td", {}, [dm(t.date)]),
        h("td", {}, [t.payee || "-", PF.ui.comment(t)]),
        h("td", {}, [(PF.store.data.accounts.find(a => a.id === t.accountId) || {}).name || ""]),
        h("td", { class: "amount income" }, [money(t.amount)]),
        h("td", { style: "white-space:nowrap" }, [
          T.isEstimate(t) ? h("button", { class: "small", title: "הערכה מהיומן. לחצו אם הסכום נכון", onclick: () => { T.confirm([t]); rerender(); } }, ["הערכה ✓?"]) : null,
          h("button", { class: "small", title: "הוצא מהתלמיד/ה", onclick: () => { T.assign([t], T.NONE); rerender(); } }, ["הסר"])
        ])
      ])))]) : null,
      h("div", { class: "tut-actions" }, [
        others.length ? mergeInto : null,
        h("button", { class: "small", onclick: () => {
          if (!window.confirm(`למחוק את ${s.name}? התשלומים נשארים, בלי שיוך.`)) return;
          T.remove(s.id);
          prefs.state.open = null;
          rerender();
        } }, ["מחק תלמיד/ה"])
      ])
    ]);
  }

  // ---- by month --------------------------------------------------------------------
  function monthsCard() {
    return h("div", { class: "card" }, [
      h("h3", {}, ["לפי חודש"]),
      h("table", {}, [
        h("thead", {}, [h("tr", {}, ["חודש", "הכנסה", "תשלומים", "תלמידים", "ממוצע לתשלום"].map(t => h("th", {}, [t])))]),
        h("tbody", {}, S.months.map(m => h("tr", {}, [
          h("td", {}, [monthName(m.month) + (m.month === today.slice(0, 7) ? " (עד היום)" : "")]),
          h("td", { class: "amount income" }, [money(m.total)]),
          h("td", {}, [String(m.count)]),
          h("td", {}, [String(m.students)]),
          h("td", {}, [money(m.total / m.count)])
        ])))
      ])
    ]);
  }
};
