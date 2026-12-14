window.PF = window.PF || {};

PF.mobileApp = (function () {
  const { h, money, toast } = PF.ui;
  const root = document.getElementById("app");

  function render() {
    root.innerHTML = "";
    if (!PF.mobileSetup.isConfigured()) {
      root.appendChild(setupScreen());
    } else {
      root.appendChild(quickAddScreen());
    }
  }

  // --- One-time setup screen ------------------------------------------------
  function setupScreen() {
    const cfg = PF.mobileSetup.getConfig();
    const clientIdInput = h("input", { type: "text", placeholder: "Client ID (מסתיים ב-.apps.googleusercontent.com)", value: cfg.googleClientId || PF.mobileSetup.GOOGLE_CLIENT_ID || "" });
    const apiKeyInput = h("input", { type: "text", placeholder: "API Key", value: cfg.googleApiKey || PF.mobileSetup.GOOGLE_API_KEY || "" });
    const statusEl = h("p", { class: "status-banner", style: "display:none" });
    const connectBtn = h("button", { class: "primary", onclick: connect }, ["התחבר ובחר קובץ"]);

    // A bare pasted file id/link is NOT enough — the `drive.file` scope only
    // covers files the app created, or one the user explicitly selected
    // through Google's own Picker (confirmed: a pasted id 404s even for a
    // file the user owns). So this flow gets the token, THEN opens the
    // Picker so the user clicks their real personal-finance.json — that
    // click itself is what grants access, not just records an id.
    async function connect() {
      const clientId = clientIdInput.value.trim();
      const apiKey = apiKeyInput.value.trim();
      if (!clientId) { showStatus("יש להזין Client ID", "error"); return; }
      if (!apiKey) { showStatus("יש להזין API Key", "error"); return; }

      PF.mobileSetup.saveConfig({ googleClientId: clientId, googleApiKey: apiKey });
      showStatus("מתחבר ל-Google...", "syncing");
      try {
        const token = await PF.driveAuth.getToken({ interactive: true, clientId });
        if (!token) { showStatus("ההתחברות נכשלה", "error"); return; }

        showStatus("בחרו את קובץ personal-finance.json...", "syncing");
        const fileId = await PF.drivePicker.pickFile({ token, apiKey, clientId });
        if (!fileId) { showStatus("לא נבחר קובץ", "error"); return; }

        showStatus("בודק גישה לקובץ...", "syncing");
        const probe = await PF.driveApi.probeFile(fileId, token);
        if (!probe.ok) {
          showStatus(`לא ניתן לגשת לקובץ (${probe.status || ""}) גם אחרי הבחירה - נסו שוב.`, "error");
          return;
        }
        PF.mobileSetup.saveConfig({ driveFileId: fileId });
        showStatus("מחובר! מסנכרן נתונים ראשוניים...", "syncing");
        await PF.sync.run({ interactive: true });
        render();
      } catch (e) {
        showStatus("שגיאה: " + (e && e.message || e), "error");
      }
    }

    function showStatus(msg, kind) {
      statusEl.textContent = msg;
      statusEl.className = "status-banner " + kind;
      statusEl.style.display = "";
    }

    return h("div", {}, [
      h("div", { class: "card" }, [
        h("h1", {}, ["חיבור ל-Google Drive"]),
        h("p", { style: "font-size:13px; color:var(--muted)" }, [
          "חד-פעמי: הדביקו את ה-Client ID וה-API Key שיצרתם ב-Google Cloud Console, לחצו \"התחבר ובחר קובץ\", והתחברו דרך החלון של Google. ייפתח חלון בחירה של Drive - בחרו בו את personal-finance.json."
        ]),
        h("div", { class: "field" }, [h("label", {}, ["Google OAuth Client ID"]), clientIdInput]),
        h("div", { class: "field" }, [h("label", {}, ["Google API Key"]), apiKeyInput]),
        statusEl,
        connectBtn
      ])
    ]);
  }

  // --- Quick-add screen ------------------------------------------------------
  function quickAddScreen() {
    PF.store.data = PF.localMirror.toStoreData();
    const mirror = PF.localMirror.get();

    const container = h("div", {});
    const statusEl = h("p", { class: "status-banner", style: "display:none" });
    const queueBadge = h("span", { class: "queue-badge", style: "display:none" });

    // Set once the student picker exists; the status is drawn before that.
    let refreshStudents = () => {};
    PF.sync.onStatusChange(status => renderStatus(status));
    renderStatus(PF.sync.getStatus());
    refreshQueueBadge();

    const typeState = { value: "expense" };
    const incomeBtn = h("button", { class: "income" }, ["הכנסה"]);
    const expenseBtn = h("button", { class: "expense active" }, ["הוצאה"]);
    const transferBtn = h("button", { class: "transfer" }, ["העברה"]);
    incomeBtn.addEventListener("click", () => setType("income"));
    expenseBtn.addEventListener("click", () => setType("expense"));
    transferBtn.addEventListener("click", () => setType("transfer"));
    function setType(t) {
      typeState.value = t;
      if (t !== "income") restoreAccount();
      incomeBtn.classList.toggle("active", t === "income");
      expenseBtn.classList.toggle("active", t === "expense");
      transferBtn.classList.toggle("active", t === "transfer");
      const isTransfer = t === "transfer";
      accountWrap.style.display = isTransfer ? "none" : "";
      categoryWrap.style.display = isTransfer ? "none" : "";
      if (cardWrap) cardWrap.style.display = isTransfer ? "none" : "";
      transferWrap.style.display = isTransfer ? "" : "none";
      if (!isTransfer) categoryPicker.setKind(t, "");
      showStudent();
    }

    const dateInput = h("input", { type: "date", value: PF.ui.todayStr() });
    const amountInput = h("input", { type: "number", step: "0.01", placeholder: "0.00" });
    const payeeInput = h("input", { type: "text", placeholder: "תיאור / בית עסק" });
    const accountSelect = h("select", {}, PF.ui.accountOptions());
    // Which student paid: offered on every income. Picking one files it under
    // tutoring; picking another category drops the student.
    const categoryPicker = PF.ui.categoryPicker("expense", null, id => {
      if (id !== PF.tutoring.categoryId()) studentPicker.set("");
    }, "ללא קטגוריה");
    // Lessons are usually paid in cash, so picking a student moves the account
    // there (Bit stays if already chosen). The previous account comes back
    // after saving or on another type, so an expense isn't logged as cash.
    let accountBefore = null;
    function useCash() {
      const chosen = PF.accounts.all().find(a => a.id === accountSelect.value);
      const cash = PF.accounts.all().find(a => a.type === "cash");
      if (!cash || (chosen && (chosen.type === "cash" || chosen.type === "bit"))) return;
      accountBefore = accountSelect.value;
      accountSelect.value = cash.id;
    }
    function restoreAccount() {
      if (accountBefore) accountSelect.value = accountBefore;
      accountBefore = null;
    }
    accountSelect.addEventListener("change", () => { accountBefore = null; });
    const studentPicker = PF.ui.studentPicker(null, id => {
      if (!id && !studentPicker.isNew()) return;
      useCash();
      categoryPicker.setKind("income", PF.tutoring.categoryId());
      const student = id && PF.tutoring.byId(id);
      if (student && student.rate && !amountInput.value) amountInput.value = student.rate;
    });
    const studentWrap = h("div", { class: "field", style: "display:none" }, [h("label", {}, ["תלמיד/ה"]), studentPicker.el]);
    function showStudent() { studentWrap.style.display = typeState.value === "income" ? "" : "none"; }
    refreshStudents = () => { if (!studentPicker.isNew()) studentPicker.set(studentPicker.getValue()); };
    const cards = PF.cards.all();
    const cardSelect = cards.length ? h("select", {}, [h("option", { value: "" }, ["ללא כרטיס"]), ...PF.ui.cardOptions()]) : null;
    const fromSelect = h("select", {}, PF.ui.accountOptions());
    const toSelect = h("select", {}, PF.ui.accountOptions());

    const accountWrap = h("div", { class: "field" }, [h("label", {}, ["חשבון"]), accountSelect]);
    const categoryWrap = h("div", { class: "field" }, [h("label", {}, ["קטגוריה"]), categoryPicker.el]);
    const cardWrap = cardSelect ? h("div", { class: "field" }, [h("label", {}, ["כרטיס"]), cardSelect]) : null;
    const transferWrap = h("div", { style: "display:none" }, [
      h("div", { class: "field" }, [h("label", {}, ["מחשבון"]), fromSelect]),
      h("div", { class: "field" }, [h("label", {}, ["לחשבון"]), toSelect])
    ]);

    const submitBtn = h("button", { class: "primary", onclick: submit }, ["שמור"]);
    const syncBtn = h("button", { class: "ghost", onclick: () => PF.sync.run({ interactive: true }) }, ["סנכרן עכשיו", queueBadge]);
    const settingsLink = h("button", { class: "ghost", onclick: resetSetup }, ["שינוי חיבור ל-Drive"]);

    function resetSetup() {
      PF.mobileSetup.saveConfig({ driveFileId: null });
      render();
    }

    async function submit() {
      const amount = Number(amountInput.value);
      if (!amount || amount <= 0) { toast("יש להזין סכום"); return; }

      let txn;
      if (typeState.value === "transfer") {
        const fromId = fromSelect.value;
        const toId = toSelect.value;
        if (!fromId || !toId) { toast("אין חשבונות זמינים - יש לסנכרן קודם"); return; }
        if (fromId === toId) { toast("חשבון המקור והיעד חייבים להיות שונים"); return; }
        txn = {
          date: dateInput.value || PF.ui.todayStr(),
          amount, type: "transfer",
          payee: payeeInput.value.trim(),
          fromAccountId: fromId, toAccountId: toId
        };
      } else {
        const accountId = accountSelect.value;
        if (!accountId) { toast("אין חשבונות זמינים - יש לסנכרן קודם"); return; }
        const chosenCatId = categoryPicker.getValue();
        const chosenCat = chosenCatId ? PF.categories.byId(chosenCatId) : null;
        const income = typeState.value === "income";
        const known = income ? PF.tutoring.byId(studentPicker.getValue()) : null;
        const studentName = income ? (known ? known.name : studentPicker.newName()) : "";
        if (income && studentPicker.isNew() && !studentName) { toast("יש להזין שם תלמיד/ה"); return; }
        txn = {
          date: dateInput.value || PF.ui.todayStr(),
          amount, type: typeState.value,
          payee: payeeInput.value.trim() || studentName,
          studentName: studentName || null,
          accountId,
          // Stored by name/kind (not the possibly-offline-only id) so a
          // brand-new category typed in while offline resolves correctly
          // once a real sync runs against the fresh data — see sync.js.
          categoryName: chosenCat ? chosenCat.name : null,
          categoryKind: chosenCat ? chosenCat.kind : null,
          cardId: cardSelect ? (cardSelect.value || null) : null
        };
      }

      await PF.pendingQueue.add(txn);

      toast("נשמר - ימתין לסנכרון");
      amountInput.value = "";
      payeeInput.value = "";
      studentPicker.set("");
      restoreAccount();
      dateInput.value = PF.ui.todayStr();
      refreshQueueBadge();
      PF.sync.run({ interactive: false });
    }

    async function refreshQueueBadge() {
      const n = await PF.pendingQueue.count();
      queueBadge.textContent = n;
      queueBadge.style.display = n ? "" : "none";
    }

    function renderStatus(status) {
      // A sync may bring students added on the computer.
      if (status && status.state === "done") refreshStudents();
      if (!status || status.state === "idle") { statusEl.style.display = "none"; return; }
      const labels = {
        syncing: "syncing", error: "error", done: "done",
        needs_tap: "needs_tap", needs_setup: "needs_tap"
      };
      statusEl.className = "status-banner " + (labels[status.state] || "syncing");
      statusEl.textContent = status.message || (status.state === "syncing" ? "מסנכרן..." : "");
      statusEl.style.display = "";
      refreshQueueBadge();
    }

    container.appendChild(h("h1", {}, ["הוספת תנועה מהירה"]));
    container.appendChild(statusEl);
    container.appendChild(h("div", { class: "card" }, [
      h("div", { class: "type-toggle" }, [expenseBtn, incomeBtn, transferBtn]),
      h("div", { class: "field" }, [h("label", {}, ["תאריך"]), dateInput]),
      h("div", { class: "field" }, [h("label", {}, ["סכום"]), amountInput]),
      h("div", { class: "field" }, [h("label", {}, ["תיאור"]), payeeInput]),
      accountWrap, categoryWrap, studentWrap, cardWrap, transferWrap,
      submitBtn
    ]));
    container.appendChild(h("div", { class: "card" }, [
      syncBtn,
      mirror && mirror.syncedAt ? h("p", { style: "font-size:12px; color:var(--muted); text-align:center; margin:8px 0 0" }, [
        "סונכרן לאחרונה: " + new Date(mirror.syncedAt).toLocaleString("he-IL")
      ]) : null,
      settingsLink,
      versionLine()
    ]));

    return container;
  }

  // Which version this phone is running, so an update can be checked.
  function versionLine() {
    const el = h("p", { style: "font-size:11px; color:var(--muted); text-align:center; margin:8px 0 0" });
    if (window.caches) caches.keys().then(keys => {
      const versions = keys.map(k => Number((/^pf-mobile-shell-v(\d+)$/.exec(k) || [])[1] || 0));
      const v = Math.max(0, ...versions);
      if (v) el.textContent = "גרסה " + v;
    }).catch(() => {});
    return el;
  }

  // The app is served from a saved copy. When a newer one has been saved,
  // load it right away rather than on the next open — unless something is
  // half typed.
  function keepUpToDate() {
    const sw = navigator.serviceWorker;
    let updating = !!sw.controller; // not on the very first install
    sw.addEventListener("controllerchange", () => {
      const typed = [...document.querySelectorAll("input[type=number], input[type=text]")].some(i => i.value);
      if (updating && !typed) { updating = false; location.reload(); }
    });
    sw.register("sw.js", { updateViaCache: "none" }).then(reg => {
      // An app left open in the background only looks again if asked.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    }).catch(() => {});
  }

  function init() {
    if ("serviceWorker" in navigator) keepUpToDate();
    render();
    window.addEventListener("online", () => PF.sync.run({ interactive: false }));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && navigator.onLine) PF.sync.run({ interactive: false });
    });
  }

  return { init };
})();

document.addEventListener("DOMContentLoaded", PF.mobileApp.init);
