window.PF = window.PF || {};

// Personal app only: reads the joint file (read-only — this app never writes
// to it) for the summary the joint app keeps inside it (data.summary, see
// PF.jointPlan.summary): how much you should transfer each month, and the
// debt between you. Used by the forecast's "transfer to the joint account"
// row and by the dashboard card.
//
// The file handle is remembered in IndexedDB under its own key. Chrome only
// grants file access from a click, so when it's missing the dashboard shows a
// one-click "refresh" button; until then the last summary read on this
// computer (kept in localStorage) is used.
PF.jointLink = (function () {
  const KEY = "joint-link";
  const JOINT_APP_KEY = "joint-last"; // the joint app's own handle (joint.html's handleKey)
  const CACHE = "pf_joint_link_cache_v1";
  const STALE_DAYS = 45;
  let handle = null;
  let status = "none"; // none | needs-permission | ok | error
  let cache = null;    // { summary, people, readAt, fileName }

  try { cache = JSON.parse(localStorage.getItem(CACHE) || "null"); } catch (e) { cache = null; }

  const me = () => PF.JOINT_PERSON || null;

  async function read() {
    const file = await handle.getFile();
    const data = JSON.parse(await file.text());
    if (!data.joint) throw new Error("זה לא קובץ החשבון המשותף");
    const next = { summary: data.summary || null, readAt: PF.todayStr(), fileName: file.name };
    const changed = JSON.stringify(next.summary) !== JSON.stringify(cache && cache.summary);
    cache = next;
    try { localStorage.setItem(CACHE, JSON.stringify(cache)); } catch (e) { /* the in-memory copy still works */ }
    status = "ok";
    return changed;
  }

  // On startup: read the file if access is still allowed.
  async function init() {
    if (typeof window.showOpenFilePicker !== "function") return false;
    // Your own pick, or else the file the joint app opened in this browser
    // (both pages run from file://, so they share the same remembered handles).
    handle = (await PF.persistence.idbGet(KEY)) || (await PF.persistence.idbGet(JOINT_APP_KEY));
    if (!handle) { status = "none"; return false; }
    try {
      if ((await handle.queryPermission({ mode: "read" })) !== "granted") { status = "needs-permission"; return false; }
      return await read();
    } catch (e) { status = "error"; return false; }
  }

  // When the tab comes back into focus: re-read (quietly).
  async function check() {
    if (!handle || status !== "ok") return false;
    try { return await read(); } catch (e) { status = "error"; return false; }
  }

  // From a click: pick the joint file (first time, or a different one).
  async function pick() {
    const [h] = await window.showOpenFilePicker({ id: "pf-joint-link", types: [{ description: "JSON", accept: { "application/json": [".json"] } }] });
    handle = h;
    await PF.persistence.idbSet(KEY, h);
    await read();
  }

  // From a click: allow access again to the remembered file.
  async function allow() {
    if (!handle) return pick();
    if ((await handle.requestPermission({ mode: "read" })) !== "granted") throw new Error("לא ניתנה הרשאה לקובץ");
    await read();
  }

  function summary() { return cache && cache.summary ? cache.summary : null; }
  function ageDays() {
    const s = summary();
    return s ? Math.round((new Date(PF.todayStr()) - new Date(s.asOf)) / 86400000) : null;
  }
  // The summary, if recent enough to plan by.
  function fresh() { const s = summary(); return s && ageDays() <= STALE_DAYS ? s : null; }

  // Your recommended transfer per month: [{month, amount}] from the summary.
  function myMonths() {
    const s = fresh();
    if (!s || !me()) return null;
    return s.byMonth.map(m => ({ month: m.month, amount: m[me()] || 0 }));
  }
  function personName(id) {
    const s = summary();
    const p = s && s.people ? s.people.find(x => x.id === id) : null;
    return p ? p.name : id;
  }

  return { init, check, pick, allow, summary, fresh, ageDays, myMonths, me, personName, status: () => status, STALE_DAYS, fileName: () => (cache ? cache.fileName : null) };
})();
