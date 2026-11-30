window.PF = window.PF || {};
PF.views = PF.views || {};

// Joint-app pages and pieces: the dashboard, "how much to transfer" (also
// shown on the forecast page), the quick forms for what only the joint app
// has (a transfer in, a shared purchase paid privately, paying each other
// back), and the extra badges on transaction rows.
PF.jointUI = (function () {
  const { h, money } = PF.ui;
  const J = () => PF.joint;
  const monthLabel = m => PF.simulate.monthLabel(m);
  const shortDate = d => PF.simulate.shortDate(d);
  const num = text => h("span", { class: "fc-num" }, [text]);

  function stat(label, value, cls, captions, details) {
    return h("div", { class: "fc-stat" }, [
      h("div", { class: "fc-stat-label" }, [label]),
      h("div", { class: "fc-stat-value " + (cls || "") }, [value]),
      ...captions.filter(Boolean).map(t => h("div", { class: "fc-stat-cap" }, [t])),
      details && details.filter(Boolean).length ? h("details", { class: "fc-details" }, [h("summary", {}, ["פרטים"]), ...details.filter(Boolean)]) : null
    ]);
  }
  function line(label, value) { return h("div", { class: "kpi-breakdown-row" }, [h("span", {}, [label]), h("b", {}, [value])]); }

  // ---- how much to transfer ------------------------------------------------------
  function currentPlan(items) {
    if (items) return PF.jointPlan.plan(items);
    PF.simulate.refresh();
    return PF.jointPlan.last();
  }

  function setDay(day, onChange) {
    J().settings().transferDay = day || null;
    PF.store.touch();
    PF.ui.toast(day ? `מעכשיו ההעברות מחושבות ל-${day} בחודש` : "יום ההעברה לפי ההעברה האחרונה");
    (onChange || (() => PF.app.render()))();
  }
  function daySelect(plan, onChange) {
    const cur = J().settings().transferDay || "";
    const sel = h("select", { class: "j-day", title: "באיזה יום בחודש אתם מעבירים", onchange: () => setDay(Number(sel.value) || null, onChange) }, [
      h("option", { value: "", selected: !cur }, ["לפי ההעברה האחרונה"]),
      ...Array.from({ length: 28 }, (_, i) => h("option", { value: i + 1, selected: cur === i + 1 }, [`כל ${i + 1} בחודש`]))
    ]);
    return sel;
  }

  // The cushion: how much to keep in the account (in months of a normal
  // month's spending), and how fast to build it up when it's short.
  const CUSHION_OPTIONS = [[0, "בלי כרית"], [0.25, "רבע חודש הוצאות"], [0.5, "חצי חודש הוצאות"], [0.75, "שלושה רבעים מחודש הוצאות"],
    [1, "חודש הוצאות"], [1.5, "חודש וחצי הוצאות"], [2, "חודשיים הוצאות"]];
  const SPREAD_OPTIONS = [[1, "חודש אחד"], [2, "חודשיים"], [3, "3 חודשים"], [4, "4 חודשים"], [6, "חצי שנה"], [9, "9 חודשים"], [12, "שנה"]];
  function settingSelect(key, options, onChange) {
    const cur = J().settings()[key];
    const opts = options.some(([v]) => v === cur) ? options : options.concat([[cur, String(cur)]]);
    const sel = h("select", { class: "j-day", onchange: () => {
      J().settings()[key] = Number(sel.value);
      PF.store.touch();
      (onChange || (() => PF.app.render()))();
    } }, opts.map(([v, label]) => h("option", { value: v, selected: v === cur }, [label])));
    return sel;
  }

  function transferCard(plan, onChange) {
    const card = h("div", { class: "card fc-hero j-transfer" });
    if (!plan) { card.appendChild(h("p", { class: "empty-state" }, ["אין עדיין חשבון משותף בקובץ."])); return card; }
    const people = J().people();
    const f = plan.first;
    const cur = PF.simulate.currentMonth();
    const paid = plan.contributed;
    const equal = people.every(p => f.perPerson[p.id] === f.perPerson[people[0].id]);
    const status = plan.paidThisMonth > 0
      ? h("span", { class: "fc-status ok" }, [`✓ ${monthLabel(cur)}: ` + people.map(p => `${p.name} ${paid[p.id] ? money(paid[p.id]) : "עוד לא"}`).join(" · ")])
      : h("span", { class: "fc-status bad" }, [`עוד לא הועבר כסף ב${monthLabel(cur)}`]);
    const dip = f.lowBeforeTransfer < 0;
    const fix = dip ? Math.ceil(-f.lowBeforeTransfer / people.length / 50) * 50 : 0;
    const next = plan.months.slice(1, 6);
    const parts = [
      h("div", { class: "fc-hero-top" }, [status]),
      h("div", { class: "fc-hero-label" }, [`כמה להעביר ב${monthLabel(plan.startMonth)}`]),
      h("div", { class: "fc-hero-value" }, [equal ? `${money(f.perPerson[people[0].id])} כל אחד` : people.map(p => `${p.name} ${money(f.perPerson[p.id])}`).join(" · ")]),
      h("div", { class: "fc-hero-meta" }, [
        h("span", {}, [`ביחד ${money(f.total)}`]),
        h("span", {}, [`עד ה-${plan.day} בחודש`, plan.daySet ? "" : " (היום שבו העברתם בפעם האחרונה)", " · ", daySelect(plan, onChange)])
      ]),
      dip ? h("div", { class: "sim-banner sim-banner-bad", style: "margin-top:12px" }, [
        `⚠ ב-${PF.CARD_BILLING_DAY}/${Number(plan.startMonth.slice(5))} יורדים מהחשבון ${money(f.early)} (בעיקר חיוב הכרטיסים) לפני שההעברות מגיעות ב-${plan.day}, והחשבון יגיע ל`,
        num(money(f.lowBeforeTransfer)), `. כדי שזה לא יקרה, כל אחד צריך להעביר לפחות ${money(fix)} מהסכום עד ה-${PF.CARD_BILLING_DAY - 1} לחודש. `,
        h("button", { class: "small", onclick: () => setDay(PF.CARD_BILLING_DAY - 1, onChange) }, [`להעביר מעכשיו כל חודש ב-${PF.CARD_BILLING_DAY - 1}`])
      ]) : null,
      h("div", { class: "j-why" }, [
        line("הוצאות החשבון המשותף בחודש רגיל", money(plan.routine)),
        line(h("span", {}, ["כרית ביטחון: ", settingSelect("cushionMonths", CUSHION_OPTIONS, onChange)]), money(plan.cushion)),
        line("יש בחשבון היום", money(plan.balanceNow)),
        plan.cushion > 0 ? line(h("span", {}, [plan.cushion > plan.balanceNow ? "את מה שחסר משלימים תוך " : "אם חסר, משלימים תוך ", settingSelect("spreadMonths", SPREAD_OPTIONS, onChange)]),
          plan.cushion > plan.balanceNow ? money(plan.cushion - plan.balanceNow) : "—") : null
      ]),
      h("details", { class: "fc-details" }, [
        h("summary", {}, ["החודשים הבאים ואיך זה מחושב"]),
        ...next.map(m => line(monthLabel(m.month), equal ? `${money(m.perPerson[people[0].id])} כל אחד` : people.map(p => `${p.name} ${money(m.perPerson[p.id])}`).join(" · "))),
        h("p", { class: "sim-note", style: "font-size:12px; margin:8px 0 0" }, [
          "הסכום השווה הקטן ביותר שמשאיר בחשבון לפחות את הכרית בכל סוף חודש, ב-6 החודשים הקדימה, ומספיק לחיובים שיורדים לפני היום שבו אתם מעבירים. את הכרית ואת הקצב שבו משלימים אותה בוחרים למעלה. " +
          (plan.usesBaseline ? `עד שיהיו חודשיים של נתונים בחשבון המשותף (עוד ${Math.max(0, J().settings().baseline.untilDays - plan.historyDays)} ימים) ההוצאות השוטפות לפי מה שנרשם בגבאי. ` : "ההוצאות השוטפות לפי ממוצע 90 הימים האחרונים בחשבון המשותף. ") +
          "דולי לפי התוכנית שלה (אילוף בתשלומים, אוכל), בלי הוצאות חד-פעמיות. הכל ניתן לעריכה בלשונית \"ההנחות\" בעמוד הסימולציה."
        ])
      ])
    ];
    card.append(...parts.filter(Boolean));
    return card;
  }

  // ---- quick forms ---------------------------------------------------------------
  function personSelect(selected) {
    return h("select", {}, J().people().map(p => h("option", { value: p.id, selected: p.id === selected || false }, [p.name])));
  }
  function field(label, el) { return h("div", { class: "field" }, [h("label", {}, [label]), el]); }

  function quickForms(onDone, plan) {
    const people = J().people();
    const tabs = [["in", "העברה לחשבון"], ["private", "קנייה משותפת מכסף פרטי"], ["settle", "החזר חוב ביניכם"]];
    let tab = "in";
    const body = h("div", {});
    const seg = h("div", { class: "fc-seg", style: "margin-bottom:14px" });
    function renderSeg() {
      seg.innerHTML = "";
      tabs.forEach(([k, label]) => seg.appendChild(h("button", { class: k === tab ? "on" : "", onclick: () => { tab = k; renderSeg(); render(); } }, [label])));
    }
    function done(msg) { PF.ui.toast(msg); onDone(); }

    function render() {
      body.innerHTML = "";
      const date = h("input", { type: "date", value: PF.todayStr() });
      const amount = h("input", { type: "number", step: "0.01", min: "0" });
      if (tab === "in") {
        const who = personSelect(people[0].id);
        const setDefault = () => { if (plan && plan.first) amount.value = plan.first.perPerson[who.value] || ""; };
        who.addEventListener("change", setDefault);
        setDefault();
        body.append(h("div", { class: "row" }, [field("מי העביר", who), field("סכום", amount), field("תאריך", date)]),
          h("button", { class: "primary", onclick: () => {
            const a = Number(amount.value);
            if (!(a > 0)) { PF.ui.toast("יש להזין סכום חיובי"); return; }
            const p = who.value;
            PF.transactions.add({ date: date.value || PF.todayStr(), amount: a, type: "income", accountId: J().jointBank().id, person: p,
              categoryId: J().settings().contributionCats[p] || null, payee: `העברה מ${PF.profile.personName(p)}` });
            done("ההעברה נרשמה");
          } }, ["שמור העברה"]));
      } else if (tab === "private") {
        const who = personSelect(people[0].id);
        const payee = h("input", { type: "text", placeholder: "איפה / מה" });
        const cat = PF.ui.categoryPicker("expense", null);
        const hint = h("div", { class: "sim-note", style: "margin:-4px 0 10px" });
        const own = h("input", { type: "checkbox" });
        const ownLabel = h("label", { style: "display:flex; align-items:center; gap:6px; margin:0 0 8px; font-size:13px" },
          [own, "רק החלק שלי (כל אחד שילם את החלק שלו) — בלי חוב"]);
        const updateHint = () => {
          const a = Number(amount.value) || 0;
          const other = J().other(who.value);
          hint.textContent = own.checked ? "נרשם כהוצאה של הבית, בלי חוב ביניכם."
            : a > 0 ? `${other.name} חייב/ת ל${PF.profile.personName(who.value)} חצי: ${money(a / 2)}` : "שולם מכסף פרטי (לא מהחשבון המשותף): השני/ה חייב/ת חצי.";
        };
        amount.addEventListener("input", updateHint);
        who.addEventListener("change", updateHint);
        own.addEventListener("change", updateHint);
        payee.addEventListener("change", () => {
          const id = PF.payeeRules.lookup(payee.value) || J().suggestCategory(payee.value);
          if (id) cat.setKind("expense", id);
        });
        updateHint();
        body.append(h("div", { class: "row" }, [field("מי שילם", who), field("סכום", amount), field("תאריך", date)]),
          h("div", { class: "row" }, [field("תיאור", payee), field("קטגוריה", cat.el)]), ownLabel, hint,
          h("button", { class: "primary", onclick: () => {
            const a = Number(amount.value);
            if (!(a > 0)) { PF.ui.toast("יש להזין סכום חיובי"); return; }
            PF.transactions.add({ date: date.value || PF.todayStr(), amount: a, type: "expense", accountId: J().privateAccount(who.value).id,
              categoryId: cat.getValue() || null, payee: payee.value.trim(), ...(own.checked ? { ownShare: true } : {}) });
            done("נרשם — " + J().debtLabel());
          } }, ["שמור קנייה"]));
      } else {
        const dbt = J().debt();
        const from = personSelect(dbt.from || people[0].id);
        const to = personSelect(dbt.to || people[1].id);
        if (dbt.amount) amount.value = dbt.amount;
        body.append(h("p", { class: "sim-note", style: "margin-top:0" }, [J().debtLabel(dbt)]),
          h("div", { class: "row" }, [field("מי שילם", from), field("למי", to), field("סכום", amount), field("תאריך", date)]),
          h("button", { class: "primary", onclick: () => {
            const a = Number(amount.value);
            if (!(a > 0)) { PF.ui.toast("יש להזין סכום חיובי"); return; }
            if (from.value === to.value) { PF.ui.toast("צריך שני אנשים שונים"); return; }
            PF.transactions.add({ date: date.value || PF.todayStr(), amount: a, type: "transfer",
              fromAccountId: J().privateAccount(from.value).id, toAccountId: J().privateAccount(to.value).id, payee: "החזר חוב" });
            done("נרשם — " + J().debtLabel());
          } }, ["שמור החזר"]));
      }
    }
    renderSeg();
    render();
    return h("div", { class: "card" }, [h("h3", {}, ["רישום מהיר"]), seg, body]);
  }

  // ---- transaction rows: what only the joint app shows ------------------------------
  function rowBadges(t, rerender) {
    const out = [];
    const badge = (text, style, title) => h("div", { class: "badge", style: "width:fit-content; margin-top:2px;" + (style || ""), title: title || "" }, [text]);
    const p = J().contributor(t);
    if (p) out.push(badge(`💸 העברה מ${PF.profile.personName(p)}`, "background:#dff1ec; color:#1f5e55"));
    const payer = J().personOfAccount(t.accountId);
    if (payer && t.type === "income") {
      out.push(badge(`זיכוי לכסף פרטי של ${PF.profile.personName(payer)}`, "background:#fdf1dc; color:#7a4b12"));
    } else if (payer && t.type === "expense") {
      const other = J().other(payer), name = PF.profile.personName(payer), own = !!t.ownShare;
      out.push(h("div", { style: "display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:2px" }, [
        badge(own ? `שולם מכסף פרטי של ${name} · החלק של ${name}, בלי חוב` : `שולם מכסף פרטי של ${name} · ${other.name} חייב/ת ${money(t.amount / 2)}`,
          "background:#fdf1dc; color:#7a4b12"),
        h("button", { class: "small", title: own ? `לחלק חצי-חצי: ${other.name} חייב/ת ${money(t.amount / 2)}` : `כל אחד שילם את החלק שלו — ${other.name} לא חייב/ת כלום`,
          onclick: () => { J().setOwnShare(t.id, !own); PF.ui.toast(own ? `${other.name} חייב/ת חצי` : "בלי חוב"); rerender(); } }, [own ? "לחלק חצי" : "בלי חוב"])
      ]));
    }
    if (J().isDolly(t)) {
      const one = J().dollyOneTime(t);
      out.push(h("div", { style: "display:flex; gap:6px; align-items:center; margin-top:2px" }, [
        badge(one ? "🐶 דולי · חד-פעמי" : "🐶 דולי · שוטף", "background:#efe6fb; color:#5b2a86"),
        h("button", { class: "small", title: one ? "לספור כהוצאה שוטפת של דולי" : "הוצאה חד-פעמית (קנייה, ציוד) — לא נספרת בחודש רגיל",
          onclick: () => { J().setOneTime(t.id, !one); PF.ui.toast(one ? "סומן כהוצאה שוטפת" : "סומן כחד-פעמי"); rerender(); } }, [one ? "שוטף" : "חד-פעמי"])
      ]));
    }
    return out;
  }

  // ---- dashboard -------------------------------------------------------------------
  function dashboard(root) {
    const data = PF.store.data;
    const bank = J().jointBank();
    if (!bank) { root.appendChild(h("div", { class: "card" }, [h("p", { class: "empty-state" }, ["אין חשבון משותף בקובץ."])])); return; }
    PF.jointPlan.keepSummaryFresh();
    const plan = currentPlan();
    const cur = PF.simulate.currentMonth();
    const balance = PF.accounts.balance(bank.id);
    const bill = PF.accounts.upcomingCardBill(bank.id);
    const dbt = J().debt();

    // This month's household spending: the joint account (cards included) and
    // shared purchases paid privately.
    const monthRows = data.transactions.filter(t => t.date.slice(0, 7) === cur && t.type === "expense" && !t.isAdjustment);
    const spent = monthRows.reduce((s, t) => s + t.amount, 0);
    const privateSpent = monthRows.filter(t => J().isPrivate(t)).reduce((s, t) => s + t.amount, 0);
    const byCat = {};
    monthRows.forEach(t => { const k = t.categoryId || ""; byCat[k] = (byCat[k] || 0) + t.amount; });
    const dolly = J().dollyByMonth()[cur] || { oneTime: 0, ongoing: 0, rows: [] };

    root.appendChild(h("div", { class: "fc-head" }, [h("h2", {}, ["החשבון המשותף"])]));
    root.appendChild(transferCard(plan));
    root.appendChild(h("div", { class: "fc-stats" }, [
      stat("יתרה בחשבון המשותף", h("span", {}, [money(balance)]), balance < 0 ? "neg" : "",
        [bill ? `חיוב כרטיסים ${shortDate(PF.accounts.nextCardBillingDate())}: ${money(bill.total)} (ידוע עד ${shortDate(bill.asOf)})` : null],
        bill ? bill.cards.map(c => line(c.name, money(c.amount))) : null),
      stat("מי חייב למי", h("span", {}, [dbt.from ? money(dbt.amount) : "—"]), "",
        [J().debtLabel(dbt)],
        [
          dbt.opening ? line(`פתיחה (${shortDate(dbt.opening.date)}): ${dbt.opening.note || ""}`, money(dbt.opening.amount)) : null,
          ...dbt.rows.slice(0, 8).map(r => line(h("span", {}, [`${shortDate(r.t.date)} ${r.t.payee || (r.t.type === "transfer" ? "החזר חוב" : "")}`, PF.ui.comment(r.t)]), (r.delta > 0 ? "+" : "−") + money(Math.abs(r.delta)))),
          h("div", { class: "sim-note", style: "font-size:12px; margin-top:6px" }, ["קנייה משותפת מכסף פרטי: השני/ה חייב/ת חצי (אלא אם סומן \"בלי חוב\" — כל אחד שילם את החלק שלו). קניות מהחשבון המשותף ומהכרטיסים 1338/1320 לא יוצרות חוב."])
        ]),
      stat(`הוצאות ב${monthLabel(cur)}`, h("span", {}, [money(spent)]), "",
        [plan ? `חודש רגיל: כ-${money(plan.routine)}` : null, privateSpent ? `מזה ${money(privateSpent)} מכסף פרטי` : null],
        Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => line(k ? (PF.categories.byId(k) || {}).name || "?" : "לא מסווג", money(v)))),
      stat(`🐶 דולי ב${monthLabel(cur)}`, h("span", {}, [money(dolly.ongoing + dolly.oneTime)]), "",
        [`שוטף ${money(dolly.ongoing)} · חד-פעמי ${money(dolly.oneTime)}`],
        dolly.rows.map(t => line(h("span", {}, [`${shortDate(t.date)} ${t.payee}${J().dollyOneTime(t) ? " (חד-פעמי)" : ""}`, PF.ui.comment(t)]), money(t.amount))))
    ]));
    root.appendChild(quickForms(() => PF.app.render(), plan));

    const recent = PF.transactions.all().slice(0, 10);
    root.appendChild(h("div", { class: "card" }, [
      h("h3", {}, ["תנועות אחרונות"]),
      recent.length ? h("div", { class: "table-scroll" }, [h("table", {}, [
        h("tbody", {}, recent.map(t => {
          const cat = t.categoryId ? PF.categories.byId(t.categoryId) : null;
          const card = t.cardId ? PF.cards.byId(t.cardId) : null;
          const cls = t.type === "income" ? "income" : t.type === "expense" ? "expense" : "";
          return h("tr", {}, [
            h("td", {}, [shortDate(t.date)]),
            h("td", {}, [t.payee || "-", ...rowBadges(t, () => PF.app.render()), PF.ui.comment(t)]),
            h("td", {}, [t.type === "transfer" ? PF.transactions.transferLabel(t) : (cat ? cat.name : "לא מסווג")]),
            h("td", {}, [card ? card.name : ""]),
            h("td", { class: "amount " + cls }, [money(t.amount)])
          ]);
        }))
      ])]) : h("p", { class: "empty-state" }, ["אין עדיין תנועות."]),
      h("button", { class: "small", style: "margin-top:10px", onclick: () => PF.app.navigate("transactions") }, ["לכל התנועות"])
    ]));
  }

  return { transferCard, quickForms, rowBadges, dashboard, currentPlan, setDay };
})();

PF.views.joint_dashboard = PF.jointUI.dashboard;
