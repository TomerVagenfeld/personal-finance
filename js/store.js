window.PF = window.PF || {};

// Reads/writes the single JSON data file. Prefers the File System Access API
// (Chrome/Edge) so the app writes straight back to the same file on disk —
// point it at a Google-Drive-Desktop-synced folder and syncing is free.
// Falls back to manual download/upload for other browsers.
//
// Overwrite guard: the file can change under this tab — another tab, another
// computer through Google Drive, or (in the joint app) the other person.
// Before every save, and whenever the tab comes back into focus, the file on
// disk is checked; if it changed, it's merged with what this tab has
// (PF.merge.threeWay) instead of being overwritten.
PF.persistence = (function () {
  let fileHandle = null;
  let pendingHandle = null; // remembered file still waiting for a click to allow access
  let saveTimer = null;
  let baseText = null;      // the file's text as this tab last read or wrote it
  let baseMtime = null;     // and its lastModified at that time
  let writing = false, writeAgain = false;
  // Where the real data file lives (synced by Google Drive for Desktop). A web
  // page can't open a path by itself, so this is shown to guide the picker.
  const DEFAULT_PATH = PF.profile.defaultPath;
  const FILE_NAME = PF.profile.fileName;
  const LAST_KEY = PF.profile.handleKey;
  const HANDLE_DB = "pf_handle_db";
  const HANDLE_STORE = "handles";

  const supportsFS = typeof window.showOpenFilePicker === "function";

  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(HANDLE_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(HANDLE_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, value) {
    try {
      const db = await idbOpen();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(HANDLE_STORE, "readwrite");
        tx.objectStore(HANDLE_STORE).put(value, key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { /* non-fatal */ }
  }

  async function idbGet(key) {
    try {
      const db = await idbOpen();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(HANDLE_STORE, "readonly");
        const req = tx.objectStore(HANDLE_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      return null;
    }
  }

  async function createNew() {
    if (!supportsFS) {
      PF.store.set(PF.migrate(PF.emptyData()));
      return { mode: "fallback" };
    }
    const handle = await window.showSaveFilePicker({
      id: PF.profile.pickerId,
      suggestedName: FILE_NAME,
      types: [{ description: "JSON", accept: { "application/json": [".json"] } }]
    });
    fileHandle = handle;
    pendingHandle = null;
    baseText = null;
    baseMtime = null;
    await idbSet(LAST_KEY, handle);
    const data = PF.migrate((PF.profile.emptyData || PF.emptyData)());
    PF.store.set(data);
    await writeNow();
    return { mode: "fs", name: handle.name };
  }

  // The picker opens where the data file was last picked (Chrome remembers
  // the folder per `id`, and `startIn` points it at the remembered file).
  async function pickFile() {
    const base = { id: PF.profile.pickerId, types: [{ description: "JSON", accept: { "application/json": [".json"] } }] };
    const last = await idbGet(LAST_KEY);
    try {
      return (await window.showOpenFilePicker(last ? { ...base, startIn: last } : base))[0];
    } catch (e) {
      if (e.name === "AbortError" || !last) throw e;
      return (await window.showOpenFilePicker(base))[0]; // remembered file gone
    }
  }

  async function openExisting() {
    if (!supportsFS) throw new Error("הדפדפן שלך לא תומך בפתיחת קובץ ישירות. השתמש בייבוא קובץ.");
    const handle = await pickFile();
    fileHandle = handle;
    pendingHandle = null;
    await idbSet(LAST_KEY, handle);
    return await loadFromHandle(handle);
  }

  async function loadFromHandle(handle) {
    const file = await handle.getFile();
    const text = await file.text();
    const data = PF.migrate(JSON.parse(text));
    baseText = text;
    baseMtime = file.lastModified;
    PF.store.set(data);
    return { mode: "fs", name: handle.name };
  }

  // If the file on disk changed since this tab last read or wrote it, merge
  // it into the data in memory (in place, so views holding PF.store.data keep
  // working). Returns true when anything came in from the disk copy.
  async function syncFromDisk() {
    if (!fileHandle || !PF.store.data || baseText == null) return null;
    const file = await fileHandle.getFile();
    if (file.lastModified === baseMtime) return null;
    const text = await file.text();
    if (text === baseText) { baseMtime = file.lastModified; return null; }
    let theirs;
    try { theirs = PF.migrate(JSON.parse(text)); } catch (e) { return null; } // half-written or broken: ours wins
    const base = PF.migrate(JSON.parse(baseText));
    const { data, changedByThem } = PF.merge.threeWay(base, PF.store.data, theirs);
    const target = PF.store.data;
    Object.keys(target).forEach(k => { if (!(k in data)) delete target[k]; });
    Object.assign(target, data);
    baseText = text;
    baseMtime = file.lastModified;
    return changedByThem;
  }

  // Called when the tab comes back into focus: pick up changes made
  // elsewhere while this tab was in the background.
  async function checkForChanges() {
    if (writing || saveTimer) return false;
    try {
      const res = await syncFromDisk();
      if (res && PF.app && PF.app.onExternalChange) PF.app.onExternalChange();
      return res;
    } catch (e) { return false; }
  }

  // On startup: if the browser still allows access to the remembered file,
  // load it straight away. Otherwise keep it as `pendingHandle` — Chrome only
  // lets a page ask for file access from a click, so the start screen shows a
  // one-click "open" button for it (reopenRemembered) instead of the picker.
  async function tryReopenLast() {
    if (!supportsFS) return null;
    const handle = await idbGet(LAST_KEY);
    if (!handle) return null;
    try {
      const perm = await handle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") { pendingHandle = handle; return null; }
      fileHandle = handle;
      return await loadFromHandle(handle);
    } catch (e) {
      pendingHandle = handle;
      return null;
    }
  }

  // Must run from a click.
  async function reopenRemembered() {
    const handle = pendingHandle;
    if (!handle) return openExisting();
    const perm = await handle.requestPermission({ mode: "readwrite" });
    if (perm !== "granted") throw new Error("לא ניתנה הרשאה לקובץ");
    try {
      await handle.getFile();
    } catch (e) {
      pendingHandle = null;
      throw new Error("הקובץ השמור לא נמצא (הועבר או נמחק?) — בחר אותו מחדש.");
    }
    fileHandle = handle;
    pendingHandle = null;
    return await loadFromHandle(handle);
  }

  async function writeNow() {
    saveTimer = null;
    if (!fileHandle || !PF.store.data) return;
    if (writing) { writeAgain = true; return; }
    writing = true;
    try {
      let merged = null;
      try { merged = await syncFromDisk(); } catch (e) { console.error("שגיאה בבדיקת הקובץ", e); }
      let text = JSON.stringify(PF.store.data, null, 2);
      if (text !== baseText) {
        if (PF.profile.beforeSave) {
          PF.profile.beforeSave(PF.store.data);
          text = JSON.stringify(PF.store.data, null, 2);
        }
        const writable = await fileHandle.createWritable();
        await writable.write(text);
        await writable.close();
        baseText = text;
        baseMtime = (await fileHandle.getFile()).lastModified;
      }
      if (merged && PF.app && PF.app.onExternalChange) PF.app.onExternalChange();
    } catch (e) {
      console.error("שגיאה בשמירת הקובץ", e);
    } finally {
      writing = false;
      if (writeAgain) { writeAgain = false; writeNow(); }
    }
  }

  function scheduleSave() {
    if (!fileHandle) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(writeNow, 400);
  }

  function downloadJson() {
    const blob = new Blob([JSON.stringify(PF.store.data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = FILE_NAME;
    a.click();
    URL.revokeObjectURL(url);
  }

  function uploadJson(file) {
    return file.text().then(text => {
      const data = PF.migrate(JSON.parse(text));
      PF.store.set(data);
    });
  }

  return {
    supportsFS,
    DEFAULT_PATH,
    createNew,
    openExisting,
    tryReopenLast,
    reopenRemembered,
    rememberedName: () => (pendingHandle ? pendingHandle.name : null),
    currentName: () => (fileHandle ? fileHandle.name : null),
    writeNow,
    scheduleSave,
    checkForChanges,
    idbGet,
    idbSet,
    downloadJson,
    uploadJson,
    hasHandle: () => !!fileHandle
  };
})();
