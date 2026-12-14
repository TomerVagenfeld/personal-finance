window.PF = window.PF || {};
PF.views = PF.views || {};

PF.views.import = function (root) {
  const { h, money } = PF.ui;
  const batches = []; // { fileName, profileLabel, accountId, rows: [...] }

  const fileInput = h("input", { type: "file", accept: ".xlsx,.xls,.csv", multiple: true, onchange: onFiles });
  root.appendChild(h("div", { class: "card" }, [
    h("h2", {}, ["ייבוא קבצים"]),
    h("p", {}, ["ניתן לבחור כמה קבצים בבת אחת: פירוט עסקאות כרטיס אשראי (כאל / ישראכרט) או תנועות בנק. הקבצים מזוהים אוטומטית לפי המבנה שלהם."]),
    fileInput
  ]));

  const calBox = calFolderBox();
  if (calBox) root.appendChild(calBox);

  const resultsRoot = h("div", {});
  root.appendChild(resultsRoot);

  async function onFiles(ev) {
    await addFiles(Array.from(ev.target.files || []));
  }

  // fromFolder: the files came from the Cal downloads folder (see
  // calFolderBox) — each batch remembers its file so a committed import
  // marks it as done there.
  async function addFiles(files, fromFolder) {
    for (const file of files) {
      const before = batches.length;
      try {
        const wb = await PF.importParse.readWorkbook(file);
        const profile = PF.importProfiles.detectProfile(wb);
        if (!profile) {
          batches.push({ fileName: file.name, profileLabel: "לא זוהה פורמט - נדרשת קטגוריה ידנית", rows: [], unrecognized: true, accountId: PF.accounts.all()[0]?.id });
          continue;
        }
        const parsed = profile.parse(wb).map(normalizeRow);
        const guessAccount = guessDefaultAccount(profile.id);
        const annotated = PF.dedupe.annotate(parsed, guessAccount);
        const rows = annotated.map(r => ({
          ...r,
          include: !r.isDuplicate,
          resolvedCategoryId: resolveCategory(r),
          resolvedCardId: resolveCard(r)
        }));
        batches.push({
          fileName: file.name, profileLabel: profile.label, profileId: profile.id, accountId: guessAccount, rows,
          cardId: profile.cardInfo ? cardForStatement(profile.cardInfo(wb)) : null,
          billTotal: profile.billTotal ? profile.billTotal(wb) : null,
          statementBalance: profile.statementBalance ? profile.statementBalance(wb) : null
        });
      } catch (e) {
        PF.ui.toast(`שגיאה בקריאת ${file.name}: ${e.message}`);
      }
      if (fromFolder && batches.length > before) batches[batches.length - 1].calFile = { name: file.name, lastModified: file.lastModified };
    }
    fileInput.value = "";
    renderBatches();
  }

  // ---- Cal downloads folder ---------------------------------------------------------------
  // tools/cal-fetch downloads Cal's 90-day export for each account into a
  // "cal-imports" folder on a schedule. Pick that folder once; new files are
  // listed here and load into the usual preview. Overlapping days are already
  // in the file, so the duplicate check skips them. Which files were imported
  // is remembered per browser.
  function calFolderBox() {
    if (!window.showDirectoryPicker) return null;
    const KEY = (PF.profile.id || "personal") + "-cal-dir";
    const box = h("div", { class: "card" });
    let dir = null;
    const ctl = h("div", { class: "cal-ctl" });
    const filesEl = h("div", {});
    let fresh = [];

    async function paint() {
      box.innerHTML = "";
      box.appendChild(h("h3", {}, ["📥 קבצים חדשים מכאל"]));
      if (!dir) dir = await PF.store.idbGet(KEY).catch(() => null);
      if (!dir) {
        box.append(h("p", { class: "sim-note" }, ["הסקריפט שמוריד את העסקאות מכאל שומר אותן בתיקייה cal-imports. בחרו אותה פעם אחת, ומאז הקבצים החדשים יופיעו כאן."]),
          h("button", { class: "primary", onclick: pick }, ["בחירת התיקייה"]));
        return;
      }
      const perm = await dir.queryPermission({ mode: "read" }).catch(() => "denied");
      if (perm !== "granted") {
        box.append(h("p", { class: "sim-note" }, [`התיקייה ${dir.name}: הדפדפן צריך אישור כדי לקרוא אותה.`]),
          h("button", { class: "primary", onclick: async () => { if ((await dir.requestPermission({ mode: "read" })) === "granted") paint(); } }, ["אפשר גישה"]),
          " ", h("button", { class: "small ghost", onclick: pick }, ["תיקייה אחרת"]));
        return;
      }
      if (!PF.isJoint) { box.append(ctl); refreshControl(); }
      box.append(filesEl);
      await paintFiles();
    }

    async function paintFiles() {
      filesEl.innerHTML = "";
      const files = [];
      try {
        for await (const entry of dir.values()) {
          if (entry.kind === "file" && /\.xlsx$/i.test(entry.name)) files.push(await entry.getFile());
        }
      } catch (e) {
        filesEl.append(h("p", { class: "sim-note" }, [`לא הצלחתי לקרוא את ${dir.name}: ${e.message}`]), h("button", { class: "small", onclick: pick }, ["בחירה מחדש"]));
        return;
      }
      files.sort((a, b) => b.lastModified - a.lastModified);
      const done = imported();
      fresh = files.filter(f => done[f.name] !== f.lastModified);
      filesEl.append(h("p", { class: "sim-note", style: "margin-top:10px" }, [
        `תיקייה: ${dir.name} · `,
        files.length ? `הקובץ האחרון: ${files[0].name} (${new Date(files[0].lastModified).toLocaleDateString("he-IL")})` : "עדיין אין בה קבצים",
        " · ", h("button", { class: "small ghost", onclick: pick }, ["החלפה"])
      ]));
      if (!fresh.length) { filesEl.append(h("p", {}, [files.length ? "✓ הכל כבר יובא." : "הקבצים יגיעו בהורדה הבאה מכאל."])); return; }
      filesEl.append(
        h("div", {}, fresh.map(f => h("div", { class: "ins-todo-row" }, [
          h("span", { class: "grow" }, [f.name]),
          h("span", { class: "ins-todo-date" }, [new Date(f.lastModified).toLocaleDateString("he-IL")])
        ]))),
        h("button", { class: "primary", style: "margin-top:10px", onclick: () => addFiles(fresh, true) },
          [fresh.length === 1 ? "טען לתצוגה מקדימה" : `טען ${fresh.length} קבצים לתצוגה מקדימה`]));
    }

    // ---- the cal-fetch helper (tools/cal-fetch/helper.mjs), personal app only ----
    // It runs on this computer; the app reaches it on 127.0.0.1 with the token
    // the helper writes into this folder (".cal-fetch-token"). Download now,
    // progress, the last run, and the automatic schedule. A download started
    // here loads its new files into the preview when it ends.
    const HELPER = "http://127.0.0.1:" + (PF.CAL_HELPER_PORT || 47811);
    const ACC = { personal: "החשבון האישי", joint: "החשבון המשותף" };
    const DAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
    let token = null, pollTimer = null, autoLoad = false, wasRunning = false, schedOpen = false;

    async function call(method, p, body, retried) {
      if (!token) token = (await (await (await dir.getFileHandle(".cal-fetch-token")).getFile()).text()).trim();
      const r = await fetch(HELPER + p, { method, headers: { "X-Cal-Token": token, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      if (r.status === 403 && !retried) { token = null; return call(method, p, body, true); } // helper restarted with a new token
      if (!r.ok && r.status !== 409) throw new Error("helper " + r.status);
      return r.json();
    }

    async function refreshControl() {
      clearTimeout(pollTimer);
      let st;
      try { st = await call("GET", "/status"); } catch (e) { token = null; paintControl(null); return; }
      paintControl(st);
      // Every 2s during a download; every 30s otherwise, so a scheduled one shows up too.
      pollTimer = setTimeout(() => { if (box.isConnected) refreshControl(); }, st.running ? 2000 : 30000);
      if (st.running) {
        wasRunning = true;
      } else if (wasRunning) {
        wasRunning = false;
        await paintFiles();
        if (autoLoad && st.lastRun && st.lastRun.ok && fresh.length) { autoLoad = false; addFiles(fresh, true); }
        autoLoad = false;
      }
    }

    const when = iso => new Date(iso).toLocaleString("he-IL", { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
    function lastRunText(lr) {
      if (!lr) return "עוד לא הייתה הורדה.";
      if (!lr.ok) return `הורדה אחרונה (${when(lr.endedAt)}) נעצרה: ${lr.message || "שגיאה"}`;
      const parts = (lr.files || []).map(f => { const l = (f.name.match(/^cal-([^-]+)-/) || [])[1]; return `${ACC[l] || l} ${f.rows} שורות`; });
      return `הורדה אחרונה: ${when(lr.endedAt)} ✓ ${parts.join(" · ")}`;
    }

    function paintControl(st) {
      ctl.innerHTML = "";
      if (!st) {
        ctl.append(h("p", { class: "sim-note", style: "margin-top:0" }, [
          "ההורדה האוטומטית מכאל לא פעילה במחשב הזה (העוזר המקומי לא עונה). להפעלה: tools\\cal-fetch\\setup.ps1. ",
          h("button", { class: "small ghost", onclick: refreshControl }, ["בדוק שוב"])
        ]));
        return;
      }
      if (st.running) {
        const s = st.step || {}, acc = ACC[s.account] || s.account;
        const text = s.key === "login" ? "נפתח חלון של כאל — התחבר/י שם (לחיצה על \"כניסה\")."
          : s.key === "switching" ? `עובר ל${acc}…` : s.key === "exporting" ? `מוריד את ${acc}…` : s.key === "saved" ? "שומר…" : s.key === "loggedin" ? "מחובר לכאל, ממשיך…" : "פותח את כאל…";
        ctl.append(h("div", { class: "cal-run" }, [h("span", { class: "cal-spin", "aria-hidden": "true" }), h("span", { class: "grow" }, [text]),
          h("button", { class: "small ghost", onclick: async () => { await call("POST", "/stop").catch(() => {}); refreshControl(); } }, ["עצור"])]));
      } else {
        ctl.append(h("div", { class: "cal-run" }, [
          h("button", { class: "primary", onclick: async () => {
            autoLoad = true;
            try { await call("POST", "/run"); } catch (e) { PF.ui.toast("לא הצלחתי להתחיל את ההורדה"); }
            refreshControl();
          } }, ["⬇ הורד עכשיו מכאל"]),
          h("span", { class: "sim-note grow" }, [lastRunText(st.lastRun)])
        ]));
      }
      ctl.append(scheduleEl(st));
    }

    function scheduleEl(st) {
      const s = st.schedule;
      const summary = !s.enabled ? "כבויה"
        : [s.weekdays.length ? "בימי " + s.weekdays.map(d => DAYS[d]).join(", ") : null, s.monthDays.length ? "ב-" + s.monthDays.join(", ") + " בחודש" : null]
          .filter(Boolean).join(" וגם ") + ` בשעה ${s.time}` + (st.nextRun ? ` · הבאה: ${when(st.nextRun)}` : "");
      const en = h("input", { type: "checkbox" }); en.checked = s.enabled;
      const dayBoxes = DAYS.map((d, i) => { const cb = h("input", { type: "checkbox" }); cb.checked = s.weekdays.includes(i); return { cb, el: h("label", { class: "cal-day" }, [cb, d]) }; });
      const md = h("input", { type: "text", value: s.monthDays.join(", "), placeholder: "למשל 9", style: "width:110px" });
      const tm = h("input", { type: "time", value: s.time });
      const save = h("button", { class: "small", onclick: async () => {
        const monthDays = md.value.split(/[,\s]+/).filter(Boolean).map(Number);
        if (monthDays.some(n => !Number.isInteger(n) || n < 1 || n > 31)) { PF.ui.toast("ימים בחודש: מספרים בין 1 ל-31"); return; }
        const body = { enabled: en.checked, weekdays: dayBoxes.map((x, i) => (x.cb.checked ? i : -1)).filter(i => i >= 0), monthDays, time: tm.value || "09:00" };
        try { await call("POST", "/settings", body); PF.ui.toast("נשמר"); } catch (e) { PF.ui.toast("לא נשמר"); }
        refreshControl();
      } }, ["שמור"]);
      const det = h("details", { class: "fc-details cal-sched" }, [
        h("summary", {}, [`⏰ הורדה אוטומטית: ${summary}`]),
        h("div", { class: "cal-sched-body" }, [
          h("label", { class: "cal-day" }, [en, "פעילה"]),
          h("div", {}, [h("span", { class: "cal-lbl" }, ["בימים"]), ...dayBoxes.map(x => x.el)]),
          h("div", {}, [h("span", { class: "cal-lbl" }, ["ובתאריכים"]), md, h("span", { class: "sim-note" }, [" בכל חודש (מופרדים בפסיק)"])]),
          h("div", {}, [h("span", { class: "cal-lbl" }, ["בשעה"]), tm]),
          h("div", {}, [save]),
          h("p", { class: "sim-note", style: "margin:4px 0 0" }, ["בכל הורדה נפתח חלון של כאל ומחכה שתלחץ/י \"כניסה\". אם המחשב כבוי או ישן בשעה הזו, ההורדה תרוץ כשהוא חוזר."])
        ])
      ]);
      det.open = schedOpen;
      det.addEventListener("toggle", () => { schedOpen = det.open; });
      return det;
    }

    async function pick() {
      try {
        dir = await window.showDirectoryPicker({ id: "pf-cal-imports", mode: "read" });
        await PF.store.idbSet(KEY, dir);
        paint();
      } catch (e) { /* cancelled */ }
    }

    paint();
    calFolderBox.repaint = paint;
    return box;
  }

  function imported() {
    try { return JSON.parse(localStorage.getItem(PF.profile.prefsPrefix + "cal_imported") || "{}"); } catch (e) { return {}; }
  }
  function markImported(file) {
    const all = imported();
    all[file.name] = file.lastModified;
    try { localStorage.setItem(PF.profile.prefsPrefix + "cal_imported", JSON.stringify(all)); } catch (e) { /* private mode */ }
    if (calFolderBox.repaint) calFolderBox.repaint();
  }

  // Known renames applied BEFORE dedupe hashing, so a re-import of the same
  // period still matches what's already stored under the new name. The
  // rules themselves are personal (PF.IMPORT_RENAMES, js/personal-only.js).
  function normalizeRow(row) {
    const payee = (row.payee || "").trim();
    const rule = (PF.IMPORT_RENAMES || []).find(r => r.payee.test(payee) && (r.amount == null || Math.abs(row.amount) === r.amount));
    return rule ? { ...row, payee: rule.rename, categoryNameSuggestion: rule.category } : row;
  }

  // The card named in a single-card statement's title (last 4 digits), found
  // among existing cards or created — so the batch's card is pre-selected
  // instead of defaulting to "ללא שיוך".
  function cardForStatement(info) {
    if (!info) return null;
    const existing = PF.cards.all().find(c => c.name.includes(info.digits));
    if (existing) return existing.id;
    return PF.cards.add(`${info.network || "כרטיס"} ${info.digits}`, PF.isJoint ? "joint" : "personal").id;
  }

  function guessDefaultAccount(profileId) {
    const accs = PF.accounts.all();
    const bank = accs.find(a => a.type === "bank");
    return (bank || accs[0] || {}).id;
  }

  // A row tagged suggestBitTransfer is really a transfer between two of your
  // own tracked accounts (money moving from Bit into the bank), not new
  // income — this finds the "other side" of that transfer by account type.
  function linkedAccountFor(row) {
    if (row.suggestBitTransfer) return PF.store.data.accounts.find(a => a.type === "bit");
    return null;
  }

  // A row tagged suggestLoanPayment is real spending (a loan isn't an
  // account — see PF.loans), so it isn't a transfer at all: it resolves to
  // whichever loan it should be tagged against.
  function linkedLoanFor(row) {
    return row.suggestLoanPayment ? (PF.loans.all()[0] || null) : null;
  }

  function resolveCategory(row) {
    if (row.suggestTransfer || row.suggestBitTransfer) return null; // handled as an inter-account transfer instead
    const loan = linkedLoanFor(row);
    if (loan) {
      const loanCat = PF.categories.findByName("הלוואה", "expense") || PF.categories.add("הלוואה", "expense");
      return loanCat.id;
    }
    if (row.type === "income" && PF.tutoring && PF.tutoring.byName(row.payee)) {
      return (PF.categories.findByName(PF.tutoring.CATEGORY, "income") || PF.categories.add(PF.tutoring.CATEGORY, "income")).id;
    }
    if (row.categoryNameSuggestion) {
      const kind = row.type === "income" ? "income" : "expense";
      // findByNameOrAlias, not findByName — the card issuer's own category
      // suggestion (e.g. Cal's "ענף") is a fixed string with no idea a
      // category of that name got merged into another one on your end; this
      // is what stops it from silently recreating the merged-away category
      // the next time that branch name shows up (see PF.categories.merge()).
      const cat = PF.categories.findByNameOrAlias(row.categoryNameSuggestion, kind) || PF.categories.add(row.categoryNameSuggestion, kind);
      return cat.id;
    }
    const learned = PF.payeeRules.lookup(row.payee);
    if (learned) return learned;
    if (PF.isJoint) return PF.joint.suggestCategory(row.payee, row.type); // pet shops -> Dolly; a transfer in -> its sender's contribution
    return null;
  }

  // A row from a multi-card file (cardNameSuggestion set) is tagged with
  // whichever physical card it was really on - find-or-create a matching
  // PF.cards entry for it ("אני לא יודע לאיזה כרטיס זה שייך" never happens).
  // New cards default to "personal"; recategorize to joint in Settings if
  // it's actually the shared one.
  function resolveCard(row) {
    if (!row.cardNameSuggestion) return null;
    // Same card under a slightly different name ("ויזה 1338" / "1338"): match the last 4 digits.
    const digits = (row.cardNameSuggestion.match(/\d{4}/) || [])[0];
    const card = PF.cards.findByName(row.cardNameSuggestion) ||
      (digits && PF.cards.all().find(c => c.name.includes(digits))) ||
      PF.cards.add(row.cardNameSuggestion, PF.isJoint ? "joint" : "personal");
    return card.id;
  }

  function renderBatches() {
    resultsRoot.innerHTML = "";
    batches.forEach((batch, idx) => resultsRoot.appendChild(batchCard(batch, idx)));
  }

  // Single-card-per-file profiles: one batch-level selector covers every row.
  const SINGLE_CARD_PROFILE_IDS = ["cal_card", "cal_card_account", "isracard_card"];
  // Multi-card-per-file profiles: each row already names its own card
  // (resolvedCardId, from cardNameSuggestion) - no batch-level selector needed.
  const MULTI_CARD_PROFILE_IDS = ["cal_all_cards"];

  function batchCard(batch, idx) {
    const isSingleCardFile = SINGLE_CARD_PROFILE_IDS.includes(batch.profileId);
    const header = h("div", { class: "row", style: "justify-content:space-between; align-items:center" }, [
      h("div", {}, [h("strong", {}, [batch.fileName]), h("div", { class: "pill" }, [batch.profileLabel]),
        batch.statementBalance ? h("div", { class: "sim-note" }, [`היתרה בבנק${batch.statementBalance.asOf ? " ב-" + batch.statementBalance.asOf : ""}: ${money(batch.statementBalance.amount)} — מתוך הקובץ, לא מחושבת מהשורות`]) : null]),
      !batch.unrecognized ? h("div", { class: "row", style: "flex:0 0 auto; gap:10px" }, [
        h("div", { class: "field", style: "max-width:260px; margin:0" }, [
          h("label", {}, ["חשבון יעד"]),
          h("select", { onchange: e => { batch.accountId = e.target.value; } }, PF.ui.accountOptions(batch.accountId))
        ]),
        isSingleCardFile && PF.cards.all().length ? h("div", { class: "field", style: "max-width:220px; margin:0" }, [
          h("label", {}, ["כרטיס"]),
          h("select", { onchange: e => { batch.cardId = e.target.value || null; } }, [
            h("option", { value: "" }, ["ללא שיוך"]),
            ...PF.ui.cardOptions(batch.cardId)
          ])
        ]) : null
      ]) : null
    ]);

    if (batch.unrecognized) {
      return h("div", { class: "card" }, [header, h("p", { class: "empty-state" }, ["מבנה הקובץ לא מוכר. בקשו מיפוי ידני (פתח בקשה), או בדקו שזה קובץ כרטיס/בנק נתמך."])]);
    }

    const table = h("table", {}, [
      h("thead", {}, [h("tr", {}, ["", "תאריך", "תיאור", "סכום", "סוג", "קטגוריה / העברה", "כרטיס", ""].map(t => h("th", {}, [t])))]),
      h("tbody", {}, batch.rows.map(r => rowEl(r, batch)))
    ]);

    const dupCount = batch.rows.filter(r => r.isDuplicate).length;
    const suspectedCount = batch.rows.filter(r => r.isSuspectedDuplicate).length;
    // New-charge alerts (trial that turned into a charge, new subscription,
    // a recurring charge that went up) — checked against your whole history.
    const fresh = batch.rows.filter(r => !r.isDuplicate);
    const chargeAlerts = PF.insights ? PF.insights.chargeAlerts(fresh.map(r => ({ ...r, cardId: r.resolvedCardId || batch.cardId || null }))) : [];
    fresh.forEach(r => {
      const a = chargeAlerts.find(x => x.date === r.date && x.amount === r.amount && x.payee === r.payee);
      r.chargeAlert = a ? a.text : null;
    });
    const commitBtn = h("button", { class: "primary", onclick: () => commitBatch(batch, idx) }, [`ייבא ${batch.rows.filter(r => r.include).length} תנועות`]);

    return h("div", { class: "card" }, [
      header,
      dupCount ? h("p", {}, [h("span", { class: "badge" }, [`${dupCount} שורות זוהו כבר קיימות בנתונים ולא מסומנות`])]) : null,
      // Fuzzy match, not exact — e.g. the same purchase entered by hand
      // earlier with a slightly different description. Left INCLUDED by
      // default (unlike confirmed duplicates) since it's only a guess -
      // review the badge on each row and uncheck if it really is the same one.
      suspectedCount ? h("p", {}, [h("span", { class: "badge", style: "background:#fdeacb; color:#8a5a1a" }, [`${suspectedCount} שורות דומות לתנועות קיימות - בדקו לפני ייבוא`])]) : null,
      chargeAlerts.length ? h("div", { class: "sim-banner sim-banner-bad" }, [
        h("strong", {}, [`⚠️ ${chargeAlerts.length} חיובים ששווה לבדוק:`]),
        h("ul", { style: "margin:6px 0 0; padding-inline-start:18px" }, chargeAlerts.map(a => h("li", {}, [`${a.payee} (${PF.simulate.shortDate(a.date)}): ${a.text}`])))
      ]) : null,
      h("div", { class: "table-scroll" }, [table]),
      h("div", { style: "margin-top:10px" }, [commitBtn])
    ]);
  }

  function rowEl(r, batch) {
    const includeCb = h("input", { type: "checkbox", checked: r.include || false, onchange: e => { r.include = e.target.checked; } });
    const categoryCell = h("div", {});

    if (r.suggestTransfer) {
      // Credit-card-company settlement line (the monthly card bill, or the
      // card company paying a credit back). Imported as a card settlement:
      // it's what moves the bank balance for card spending, since the card
      // purchases themselves don't (see PF.transactions.isCardRow()) — and
      // it's never counted as an expense, so nothing is double-counted.
      categoryCell.appendChild(h("span", { class: "badge transfer" }, [
        r.type === "expense" ? "חיוב כרטיסי אשראי (לא נספר כהוצאה)" : "זיכוי מחברת האשראי (לא נספר כהכנסה)"
      ]));
    }
    if (r.suggestBitTransfer) {
      const linked = linkedAccountFor(r);
      const note = linked
        ? h("span", { class: "badge transfer" }, [`העברה מ-Bit → ${linked.name}`])
        : h("span", { class: "badge" }, ["העברה מ-Bit (אין חשבון מתאים - ייובא כרגיל)"]);
      categoryCell.appendChild(note);
    }
    if (r.suggestLoanPayment) {
      const loan = linkedLoanFor(r);
      const note = loan
        ? h("span", { class: "badge transfer" }, [`תשלום הלוואה → ${loan.name}`])
        : h("span", { class: "badge" }, ["תשלום הלוואה (אין הלוואה מתאימה - ייובא כהוצאה רגילה)"]);
      categoryCell.appendChild(note);
    }
    const catSlot = h("div", {});
    categoryCell.appendChild(catSlot);

    const cardCell = h("td", {});
    if (r.cardNameSuggestion) {
      const cardSelect = h("select", {}, PF.ui.cardOptions(r.resolvedCardId));
      cardSelect.addEventListener("change", () => { r.resolvedCardId = cardSelect.value; });
      cardCell.appendChild(cardSelect);
    } else {
      cardCell.textContent = "-";
    }

    const wrapper = h("tr", { class: (r.isDuplicate ? "is-duplicate " : "") + (r.suggestTransfer || r.suggestLoanPayment || r.suggestBitTransfer ? "is-transfer" : "") }, [
      h("td", {}, [includeCb]),
      h("td", {}, [r.date]),
      h("td", {}, [r.payee || "-"]),
      h("td", { class: "amount " + (r.type === "income" ? "income" : "expense") }, [money(r.amount)]),
      h("td", {}, [{ income: "הכנסה", expense: "הוצאה" }[r.type]]),
      h("td", {}, [categoryCell]),
      cardCell,
      h("td", {}, [
        r.isDuplicate ? h("span", { class: "badge" }, ["כפילות"])
          : r.isSuspectedDuplicate ? h("span", { class: "badge", style: "background:#fdeacb; color:#8a5a1a" }, ["דומה לקיימת?"])
          : null,
        r.chargeAlert ? h("span", { class: "badge", style: "background:#fee2e2; color:#991b1b", title: r.chargeAlert }, ["⚠️ חיוב לבדיקה"]) : null
      ])
    ]);

    renderCat();
    function renderCat() {
      catSlot.innerHTML = "";
      if (r.suggestTransfer) return;
      // Loan/Bit transfers go straight to the linked account when one exists —
      // no category to pick. Only show a category picker as a fallback when
      // there's no matching account to transfer into (so the money isn't
      // silently dropped), or for ordinary rows.
      if (r.suggestBitTransfer && linkedAccountFor(r)) return;
      if (r.suggestLoanPayment && linkedLoanFor(r)) return;
      const kind = r.type === "income" ? "income" : "expense";
      const picker = PF.ui.categoryPicker(kind, r.resolvedCategoryId, val => { r.resolvedCategoryId = val || null; }, "לא מסווג");
      catSlot.appendChild(picker.el);
    }
    return wrapper;
  }

  function commitBatch(batch, idx) {
    const toCommit = batch.rows.filter(r => r.include);
    const isCardFile = SINGLE_CARD_PROFILE_IDS.includes(batch.profileId) || MULTI_CARD_PROFILE_IDS.includes(batch.profileId);
    const toAdd = toCommit.map(r => {
      if (r.suggestTransfer) {
        // Card settlement: only the bank side is a real account.
        const moneyLeavesBank = r.type === "expense";
        return {
          date: r.date, amount: r.amount, type: "transfer", cardSettlement: true,
          fromAccountId: moneyLeavesBank ? batch.accountId : undefined,
          toAccountId: moneyLeavesBank ? undefined : batch.accountId,
          payee: r.payee, notes: r.notes, importHash: r.hash
        };
      }
      const linked = r.suggestBitTransfer ? linkedAccountFor(r) : null;
      if (linked) {
        // Bit transfer: money moved FROM Bit INTO the bank account (income-type
        // row); Bit is a real tracked account, so this really is a transfer.
        const moneyLeavesBank = r.type === "expense";
        return {
          date: r.date, amount: r.amount, type: "transfer",
          fromAccountId: moneyLeavesBank ? batch.accountId : linked.id,
          toAccountId: moneyLeavesBank ? linked.id : batch.accountId,
          payee: r.payee, notes: r.notes, importHash: r.hash
        };
      }
      const loan = linkedLoanFor(r);
      const cardId = MULTI_CARD_PROFILE_IDS.includes(batch.profileId)
        ? (r.resolvedCardId || null)
        : (SINGLE_CARD_PROFILE_IDS.includes(batch.profileId) ? (batch.cardId || null) : null);
      return {
        date: r.date, amount: r.amount, type: r.type,
        accountId: batch.accountId, categoryId: r.resolvedCategoryId || null,
        loanId: loan ? loan.id : undefined,
        cardId,
        // From a card file but no card picked: still a card purchase, so it
        // must stay out of the bank balance (see PF.transactions.isCardRow()).
        viaCard: isCardFile && !cardId ? true : undefined,
        installmentIndex: r.installmentIndex, installmentTotal: r.installmentTotal,
        payee: r.payee, notes: r.notes, importHash: r.hash
      };
    });
    PF.transactions.addMany(toAdd);
    // A cal_card file is always that card's CURRENT open-cycle statement (its
    // total matches the card issuer's own "amount due next billing" exactly,
    // even though most rows in it are usually already-imported duplicates) —
    // so its total is recorded as that card's live "upcoming bill" figure,
    // independent of which specific rows were newly added here. See
    // PF.accounts.upcomingCardBill().
    if (batch.profileId === "cal_card" && batch.cardId) {
      // Prefer the statement's own stated total; the row sum is the fallback.
      const cycleTotal = batch.billTotal != null ? batch.billTotal
        : Math.round(batch.rows.reduce((s, r) => s + (r.type === "income" ? -r.amount : r.amount), 0) * 100) / 100;
      PF.cards.update(batch.cardId, { pendingAmount: cycleTotal, pendingAsOf: PF.todayStr() });
    } else if (batch.profileId !== "cal_card" && batch.cardId && batch.billTotal != null) {
      // Other one-card statements that state their coming bill.
      PF.cards.update(batch.cardId, { pendingAmount: batch.billTotal, pendingAsOf: PF.todayStr() });
    }
    PF.ui.toast(`יובאו ${toAdd.length} תנועות מ-${batch.fileName}`);
    if (batch.calFile) markImported(batch.calFile);
    batches.splice(idx, 1);
    // Local re-render only (not PF.app.render()): a full remount would throw
    // away any OTHER files still queued up and awaiting review in this batch.
    renderBatches();
  }
};
