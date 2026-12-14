window.PF = window.PF || {};

// Cal/Isracard note text for an installment purchase looks like "תשלום 1
// מתוך 12" (payment 1 of 12) — this pulls that out into real fields so the
// app can reason about "how many payments are left", instead of it being
// inert free text. Returns null for anything that doesn't match.
const INSTALLMENT_NOTE_RE = /תשלום\s*(\d+)\s*מתוך\s*(\d+)/;
function parseInstallment(notes) {
  const m = INSTALLMENT_NOTE_RE.exec(notes || "");
  if (!m) return null;
  return { index: Number(m[1]), total: Number(m[2]) };
}

PF.transactions = {
  all() {
    return PF.store.data.transactions.slice().sort((a, b) => (a.date < b.date ? 1 : -1));
  },

  // cardIds: when provided (non-empty array), keep only rows whose cardId is
  // in the list - used to filter to "just some of the cards" rather than one.
  // unclassified: when true, keep only income/expense rows with no category.
  filter({ from, to, accountId, categoryId, type, cardIds, unclassified, search } = {}) {
    const q = search ? search.trim().toLowerCase() : "";
    return PF.transactions.all().filter(t => {
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      if (accountId && t.accountId !== accountId && t.fromAccountId !== accountId && t.toAccountId !== accountId) return false;
      if (categoryId && t.categoryId !== categoryId) return false;
      if (type && t.type !== type) return false;
      if (cardIds && cardIds.length && !cardIds.includes(t.cardId || "")) return false;
      // Adjustments show "התאמת יתרה" in the category column (so the row
      // isn't blank), but that's not a real category - without this they
      // looked "already classified" and leaked into this filter.
      if (unclassified && (t.type === "transfer" || t.categoryId || t.isAdjustment)) return false;
      if (q && !`${t.payee || ""} ${t.notes || ""} ${t.comment || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  },

  add(txn) {
    const full = {
      id: PF.uid(),
      source: "manual",
      notes: "",
      payee: "",
      categoryId: null,
      ...txn
    };
    const installment = parseInstallment(full.notes);
    if (installment) { full.installmentIndex = installment.index; full.installmentTotal = installment.total; }
    if (PF.tutoring) PF.tutoring.categorize(full);
    full.importHash = full.importHash || PF.transactions.hash(full);
    PF.store.data.transactions.push(full);
    if (full.payee && full.categoryId) PF.payeeRules.learn(full.payee, full.categoryId);
    PF.store.touch();
    return full;
  },

  update(id, patch) {
    const t = PF.store.data.transactions.find(x => x.id === id);
    if (!t) return;
    Object.assign(t, patch);
    if (t.payee && t.categoryId) PF.payeeRules.learn(t.payee, t.categoryId);
    PF.store.touch();
  },

  // Your own comment on a row ("what was this?"). Kept apart from `notes`,
  // which comes from the imported file and is read for installments.
  setComment(id, text) {
    const t = PF.store.data.transactions.find(x => x.id === id);
    if (!t) return;
    const v = String(text || "").trim();
    if ((t.comment || "") === v) return;
    if (v) t.comment = v; else delete t.comment;
    PF.store.touch();
  },

  remove(id) {
    PF.store.data.transactions = PF.store.data.transactions.filter(t => t.id !== id);
    PF.store.touch();
  },

  addMany(txns) {
    for (const t of txns) {
      const full = { id: PF.uid(), source: "import", notes: "", payee: "", categoryId: null, ...t };
      const installment = parseInstallment(full.notes);
      if (installment) { full.installmentIndex = installment.index; full.installmentTotal = installment.total; }
      if (PF.tutoring) PF.tutoring.categorize(full);
      full.importHash = full.importHash || PF.transactions.hash(full);
      PF.store.data.transactions.push(full);
    }
    PF.store.touch();
  },

  parseInstallment,

  // A purchase/refund made ON A CREDIT CARD. It still counts as spending in
  // every category report, but it does NOT move the bank balance on its own
  // date: the bank only pays the card company once a month, and that
  // monthly payment line on the bank statement is what lowers the balance
  // (a `cardSettlement` transfer, see below). This is what keeps the app's
  // bank balance equal to the bank's own website. `viaCard` covers rows
  // imported from a card file without a specific card picked.
  isCardRow(t) {
    return (t.type === "income" || t.type === "expense") && !!(t.cardId || t.viaCard);
  },

  // "From ← To" label for a transfer. A `cardSettlement` transfer is the
  // bank-statement line where a card company collects its monthly bill
  // ("עפ"י הרשאה כאל", "ישראכרט בע"מ - 7801") or pays a credit back
  // ("כרטיסי אשראי לישראל"): only its bank side is a real account — it moves
  // the bank balance but isn't an expense of its own, since the purchases it
  // pays for are already counted one by one. Its other side is labeled as
  // the card company instead of "?".
  transferLabel(t) {
    const accounts = PF.store.data.accounts;
    const name = id => { const a = accounts.find(x => x.id === id); return a ? a.name : null; };
    const other = t.cardSettlement ? "חיוב כרטיסי אשראי" : "?";
    return `${name(t.fromAccountId) || other} ← ${name(t.toAccountId) || other}`;
  },

  // Hash used for duplicate detection across imports (and re-imports of the same file).
  hash(t) {
    const key = [t.date, t.amount.toFixed(2), (t.payee || "").trim(), t.accountId || "", t.type].join("|");
    let h = 0;
    for (let i = 0; i < key.length; i++) {
      h = (h * 31 + key.charCodeAt(i)) >>> 0;
    }
    return h.toString(36);
  },

  // Both the hash stored at import time AND a fresh hash of the row as it
  // looks now. The stored one alone isn't enough: it's frozen at whatever
  // shape the row had when it was first imported, and rows get reshaped
  // later — e.g. PF.migrate() turned old loan-payment transfers into plain
  // expenses without touching importHash, so re-importing the same bank
  // report no longer matched them and every loan payment came in twice.
  // The stored one is still kept so a row whose payee you renamed by hand
  // still matches its original statement line.
  existingHashes() {
    const set = new Set();
    PF.store.data.transactions.forEach(t => {
      if (t.importHash) set.add(t.importHash);
      if (t.date && typeof t.amount === "number" && t.type) set.add(PF.transactions.hash(t));
    });
    return set;
  }
};
