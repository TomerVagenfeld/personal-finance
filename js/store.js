window.PF = window.PF || {};

// Reads/writes the single JSON data file. Prefers the File System Access API
// (Chrome/Edge) so the app writes straight back to the same file on disk —
// point it at a Google-Drive-Desktop-synced folder and syncing is free.
// Falls back to manual download/upload for other browsers.
PF.persistence = (function () {
  let fileHandle = null;
  let pendingHandle = null; // remembered file still waiting for a click to allow access
  let saveTimer = null;
  // Where the real data file lives (synced by Google Drive for Desktop). A web
  // page can't open a path by itself, so this is shown to guide the picker.
  const DEFAULT_PATH = "G:\\My Drive\\finance\\personal-finance.json";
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
      suggestedName: "personal-finance.json",
      types: [{ description: "JSON", accept: { "application/json": [".json"] } }]
    });
    fileHandle = handle;
    pendingHandle = null;
    await idbSet("last", handle);
    const data = PF.migrate(PF.emptyData());
    PF.store.set(data);
    await writeNow();
    return { mode: "fs", name: handle.name };
  }

  // The picker opens where the data file was last picked (Chrome remembers
  // the folder per `id`, and `startIn` points it at the remembered file).
  async function pickFile() {
    const base = { id: "pf-data", types: [{ description: "JSON", accept: { "application/json": [".json"] } }] };
    const last = await idbGet("last");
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
    await idbSet("last", handle);
    return await loadFromHandle(handle);
  }

  async function loadFromHandle(handle) {
    const file = await handle.getFile();
    const text = await file.text();
    const data = PF.migrate(JSON.parse(text));
    PF.store.set(data);
    return { mode: "fs", name: handle.name };
  }

  // On startup: if the browser still allows access to the remembered file,
  // load it straight away. Otherwise keep it as `pendingHandle` — Chrome only
  // lets a page ask for file access from a click, so the start screen shows a
  // one-click "open" button for it (reopenRemembered) instead of the picker.
  async function tryReopenLast() {
    if (!supportsFS) return null;
    const handle = await idbGet("last");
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
    if (!fileHandle || !PF.store.data) return;
    try {
      const writable = await fileHandle.createWritable();
      await writable.write(JSON.stringify(PF.store.data, null, 2));
      await writable.close();
    } catch (e) {
      console.error("שגיאה בשמירת הקובץ", e);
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
    a.download = "personal-finance.json";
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
    downloadJson,
    uploadJson,
    hasHandle: () => !!fileHandle
  };
})();
