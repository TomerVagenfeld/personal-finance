window.PF = window.PF || {};

PF.views = PF.views || {};

PF.views.start = function (root) {
  const { h } = PF.ui;
  const P = PF.persistence;
  const warn = P.supportsFS ? null : h("p", { class: "empty-state" }, [
    "הדפדפן שלך לא תומך בשמירה ישירה לקובץ. ניתן לעבוד עם הדף ולהשתמש ב\"ייבוא/ייצוא קובץ\" כדי לשמור ולטעון נתונים."
  ]);
  const remembered = P.rememberedName();
  const pathNote = h("p", { class: "sim-note" }, ["קובץ הנתונים: ", h("bdi", { dir: "ltr" }, [P.DEFAULT_PATH])]);

  const card = h("div", { class: "card" }, [
    h("h2", {}, ["ברוך הבא"]),
    remembered
      ? h("p", {}, ["הדפדפן צריך את האישור שלך כדי לגשת שוב לקובץ הנתונים. לחיצה אחת:"])
      : P.supportsFS ? h("p", {}, ["פתח את קובץ הנתונים מ-Google Drive. מעכשיו הוא ייפתח מכאן אוטומטית."]) : null,
    P.supportsFS ? pathNote : null,
    warn,
    h("div", { class: "row" }, [
      remembered ? h("button", { class: "primary", onclick: onReopen }, [`פתח את ${remembered}`]) : null,
      P.supportsFS ? h("button", { class: remembered ? "ghost" : "primary", onclick: onOpen }, [remembered ? "בחר קובץ אחר" : "בחר את הקובץ"]) : null,
      // Joint app: the shared file already exists; a second one would split
      // your data in two.
      PF.isJoint && P.supportsFS ? null : h("button", { class: "ghost", onclick: onCreate }, ["צור קובץ נתונים חדש"]),
      !P.supportsFS ? h("label", { class: "ghost", style: "cursor:pointer" }, [
        "טען קובץ (fallback)",
        h("input", { type: "file", accept: "application/json", style: "display:none", onchange: onUpload })
      ]) : null
    ])
  ]);
  root.appendChild(card);

  async function onReopen() {
    try {
      await P.reopenRemembered();
      PF.ui.toast("הקובץ נטען בהצלחה");
      PF.app.navigate("dashboard");
    } catch (e) {
      if (e.name === "AbortError") return;
      PF.ui.toast("שגיאה: " + e.message);
      PF.app.render();
    }
  }

  async function onCreate() {
    try {
      await P.createNew();
      PF.ui.toast("נוצר קובץ נתונים חדש");
      PF.app.navigate("dashboard");
    } catch (e) { if (e.name !== "AbortError") PF.ui.toast("שגיאה: " + e.message); }
  }

  async function onOpen() {
    try {
      await P.openExisting();
      PF.ui.toast("הקובץ נטען בהצלחה");
      PF.app.navigate("dashboard");
    } catch (e) { if (e.name !== "AbortError") PF.ui.toast("שגיאה: " + e.message); }
  }

  function onUpload(ev) {
    const file = ev.target.files[0];
    if (!file) return;
    P.uploadJson(file).then(() => {
      PF.ui.toast("הקובץ נטען בהצלחה");
      PF.app.navigate("dashboard");
    });
  }
};
