window.PF = window.PF || {};

// The joint account app (joint.html): the two of you, what each of you puts
// in, the debt between you, and Dolly.
//
// Data (in the joint file, besides the usual accounts/transactions/...):
//   accounts: the joint bank account (type "bank"), and one "private" account
//     per person ({type: "private", person}) — the "account" a shared
//     purchase sits on when one of you paid it from your own money.
//   cards: Visa 1338 (Tomer) and Visa 1320 (Inbar), both charged to the
//     joint account ({type: "joint", person, last4}).
//   data.joint = {
//     split: {tomer: 0.5, inbar: 0.5},     each person's share of the transfers
//     cushionMonths: 1,                    months of spending to keep in the account
//     spreadMonths: 3,                     close a gap to the cushion over this many months
//     contributionCats: {tomer, inbar},    income category of each person's transfers
//     debtOpening: {date, from, to, amount, note} — the debt when tracking started
//     baseline: {bills: [{key, name, amount, day, note}], variable: {amount, note}, untilDays}
//     dolly: {categoryId, oneTimePatterns, items: [{key, name, amount, until, note}]}
//   }
//
// Kinds of rows:
//   - joint spending: expense on the joint account (directly or on a joint card)
//   - contribution: income into the joint account; whose it is comes from
//     t.person, else from its category (contributionCats)
//   - shared purchase paid privately: expense on a person's private account;
//     the other person owes half
//   - settling up between you: transfer from one private account to the other
//   - Dolly: any expense in Dolly's category; t.oneTime (or the payee rules)
//     says whether it's a one-time cost (buying her, equipment) or ongoing
PF.joint = (function () {
  const round2 = n => Math.round(n * 100) / 100;
  const DEFAULT_PEOPLE = [{ id: "tomer", name: "תומר" }, { id: "inbar", name: "ענבר" }];
  const people = () => PF.profile.people || DEFAULT_PEOPLE;
  const DOLLY = "דולי";
  const DEFAULT_ONE_TIME = ["גור לי"];
  // Payees that are Dolly's when nothing else says which category they are.
  const DEFAULT_DOLLY_PAYEES = ["מגה פט", "אניפט", "פט שופ", "אילוף", "וטרינר", "גור לי", "חיות"];

  const EXPENSE_CATS = [
    "מזון ומשקאות", "מסעדות ופנאי בילוי", DOLLY, "חשבונות הבית", "ביגוד", "ריהוט, בית וקניות אונליין",
    "רפואה ובריאות", "טיפוח אישי", "תחבורה ואנרגיה", "מתנות", "טיסות ונסיעות", "שונות"
  ];

  function emptyData() {
    const uid = PF.uid, now = PF.todayStr();
    const incomeCats = people().map(p => ({ id: uid(), name: `העברה מ${p.name}`, kind: "income" }));
    const other = { id: uid(), name: "זיכויים והחזרים", kind: "income" };
    const expenseCats = EXPENSE_CATS.map(name => ({ id: uid(), name, kind: "expense" }));
    return {
      schemaVersion: PF.SCHEMA_VERSION,
      app: "joint",
      accounts: [
        { id: uid(), name: "חשבון משותף", type: "bank", openingBalance: 0, openingDate: now },
        ...people().map(p => ({ id: uid(), name: `כסף פרטי - ${p.name}`, type: "private", person: p.id, openingBalance: 0, openingDate: now }))
      ],
      categories: [...incomeCats, other, ...expenseCats],
      cards: [
        { id: uid(), name: "ויזה 1338", type: "joint", person: "tomer", last4: "1338" },
        { id: uid(), name: "ויזה 1320", type: "joint", person: "inbar", last4: "1320" }
      ],
      transactions: [],
      importProfiles: [],
      payeeRules: {},
      loans: [],
      dismissedDuplicatePairs: [],
      categoryAliases: {},
      joint: {
        contributionCats: Object.fromEntries(people().map((p, i) => [p.id, incomeCats[i].id])),
        dolly: { categoryId: expenseCats.find(c => c.name === DOLLY).id }
      }
    };
  }

  // Fills in defaults; safe to call on every load.
  function migrate(data) {
    if (!PF.isJoint) return data;
    const j = data.joint = data.joint || {};
    j.split = j.split || Object.fromEntries(people().map(p => [p.id, round2(1 / people().length)]));
    if (j.cushionMonths == null) j.cushionMonths = 1;
    if (j.spreadMonths == null) j.spreadMonths = 3;
    j.contributionCats = j.contributionCats || {};
    // What a transfer into the joint account says about who sent it (bank
    // statement descriptions): Tomer's comes from Otzar HaHayal, Inbar's from Hapoalim.
    j.contributorPatterns = j.contributorPatterns || { tomer: ["אוצר החי"], inbar: ["בנק הפועלים"] };
    // Each person's "private money" account (shared purchases paid personally,
    // debt payments between you). A file made outside emptyData may lack them.
    const bank = data.accounts.find(a => a.type === "bank");
    people().forEach(p => {
      if (!data.accounts.some(a => a.type === "private" && a.person === p.id)) {
        data.accounts.push({ id: PF.uid(), name: `כסף פרטי - ${p.name}`, type: "private", person: p.id, openingBalance: 0,
          openingDate: (bank && bank.openingDate) || PF.todayStr() });
      }
    });
    j.baseline = j.baseline || { bills: [], variable: null, untilDays: 60 };
    j.baseline.bills = j.baseline.bills || [];
    if (j.baseline.untilDays == null) j.baseline.untilDays = 60;
    j.dolly = j.dolly || {};
    j.dolly.oneTimePatterns = j.dolly.oneTimePatterns || DEFAULT_ONE_TIME.slice();
    j.dolly.payeePatterns = j.dolly.payeePatterns || DEFAULT_DOLLY_PAYEES.slice();
    j.dolly.items = j.dolly.items || [];
    if (!j.dolly.categoryId) {
      let cat = data.categories.find(c => c.kind === "expense" && c.name === DOLLY);
      if (!cat) { cat = { id: PF.uid(), name: DOLLY, kind: "expense" }; data.categories.push(cat); }
      j.dolly.categoryId = cat.id;
    }
    return data;
  }

  function settings() { return PF.store.data.joint; }
  function person(id) { return people().find(p => p.id === id) || null; }
  function other(id) { return people().find(p => p.id !== id) || null; }

  // ---- accounts ------------------------------------------------------------
  function jointBank() { return PF.store.data.accounts.find(a => a.type === "bank") || null; }
  function privateAccount(personId) { return PF.store.data.accounts.find(a => a.type === "private" && a.person === personId) || null; }
  function personOfAccount(accId) { const a = PF.store.data.accounts.find(x => x.id === accId); return a && a.type === "private" ? a.person : null; }
  function isPrivate(t) {
    return !!(personOfAccount(t.accountId) || personOfAccount(t.fromAccountId) || personOfAccount(t.toAccountId));
  }

  // ---- contributions -------------------------------------------------------
  function contributor(t) {
    if (t.type !== "income" || isPrivate(t)) return null;
    if (t.person) return t.person;
    const cats = settings().contributionCats || {};
    return Object.keys(cats).find(p => cats[p] && cats[p] === t.categoryId) || null;
  }
  function isContribution(t) { return !!contributor(t); }

  // What each person put in during a month ("YYYY-MM").
  function contributions(month) {
    const out = Object.fromEntries(people().map(p => [p.id, 0]));
    PF.store.data.transactions.forEach(t => {
      const p = contributor(t);
      if (p && t.date.slice(0, 7) === month) out[p] = round2((out[p] || 0) + t.amount);
    });
    return out;
  }

  // ---- debt between you ----------------------------------------------------
  // Signed from the first person's side: positive = people[0] owes people[1].
  // Only rows from the opening date on count: the opening amount already
  // includes everything before it (the Gabbay app's balance).
  function debt() {
    const [A, B] = people();
    const open = settings().debtOpening;
    let d = 0;
    const rows = [];
    if (open && open.amount) d += open.from === A.id ? open.amount : -open.amount;
    const from = open ? open.date : null;
    PF.store.data.transactions.forEach(t => {
      if (from && t.date < from) return;
      let delta = 0;
      if (t.type === "expense" || t.type === "income") {
        const p = personOfAccount(t.accountId);
        if (!p || t.ownShare) return; // ownShare: the payer's own part — no one owes anything
        const half = t.amount / 2 * (t.type === "expense" ? 1 : -1);
        delta = p === B.id ? half : -half; // the other one owes the payer half
      } else if (t.type === "transfer") {
        const pf = personOfAccount(t.fromAccountId), pt = personOfAccount(t.toAccountId);
        if (!pf || !pt || pf === pt) return;
        delta = pf === A.id ? -t.amount : t.amount; // paying the other one back
      } else return;
      d += delta;
      rows.push({ t, delta: round2(delta) });
    });
    d = round2(d);
    const debtor = d > 0 ? A : d < 0 ? B : null;
    return {
      amount: Math.abs(d), signed: d,
      from: debtor ? debtor.id : null, to: debtor ? other(debtor.id).id : null,
      opening: open || null, rows: rows.sort((a, b) => (a.t.date < b.t.date ? 1 : -1))
    };
  }

  function debtLabel(dbt) {
    dbt = dbt || debt();
    if (!dbt.from || dbt.amount < 0.5) return "אתם מאוזנים — אף אחד לא חייב";
    return `${person(dbt.from).name} חייב/ת ל${person(dbt.to).name} ${PF.ui.money(dbt.amount)}`;
  }

  function setDebtOpening(open) { settings().debtOpening = open; PF.store.touch(); }

  // A purchase from private money where each of you paid your own part
  // (e.g. ₪1,500 each in cash): it's household spending, but no debt.
  function setOwnShare(id, on) {
    const t = PF.store.data.transactions.find(x => x.id === id);
    if (!t) return;
    if (on) t.ownShare = true; else delete t.ownShare;
    PF.store.touch();
  }

  // ---- Dolly ---------------------------------------------------------------
  function dollyCategoryId() { return settings().dolly.categoryId; }
  function isDolly(t) { return t.type === "expense" && !!t.categoryId && t.categoryId === dollyCategoryId(); }
  function dollyOneTime(t) {
    if (!isDolly(t)) return false;
    if (typeof t.oneTime === "boolean") return t.oneTime;
    const p = (t.payee || "").toLowerCase();
    return settings().dolly.oneTimePatterns.some(x => x && p.includes(x.toLowerCase()));
  }
  function setOneTime(id, value) {
    const t = PF.store.data.transactions.find(x => x.id === id);
    if (!t) return;
    if (value == null) delete t.oneTime; else t.oneTime = !!value;
    PF.store.touch();
  }
  // Category for a payee nothing else knows (import, manual entry): Dolly's
  // for pet shops, training and the vet.
  function suggestCategory(payee, type) {
    const p = (payee || "").toLowerCase();
    if (type === "income") { // a transfer in: whose contribution?
      const pats = settings().contributorPatterns || {}, cats = settings().contributionCats || {};
      const who = Object.keys(pats).find(id => cats[id] && (pats[id] || []).some(x => x && p.includes(x.toLowerCase())));
      return who ? cats[who] : null;
    }
    return p && settings().dolly.payeePatterns.some(x => x && p.includes(x.toLowerCase())) ? dollyCategoryId() : null;
  }

  // Dolly's spending by month: {month: {oneTime, ongoing}}.
  function dollyByMonth() {
    const out = {};
    PF.store.data.transactions.forEach(t => {
      if (!isDolly(t)) return;
      const m = t.date.slice(0, 7);
      const o = out[m] = out[m] || { oneTime: 0, ongoing: 0, rows: [] };
      o[dollyOneTime(t) ? "oneTime" : "ongoing"] = round2(o[dollyOneTime(t) ? "oneTime" : "ongoing"] + t.amount);
      o.rows.push(t);
    });
    return out;
  }

  // ---- forecast hooks --------------------------------------------------------
  // Rows the forecast's averages skip: shared purchases paid privately (they
  // never touch the joint account) and Dolly (forecast from her own plan, so
  // one-time costs don't inflate the usual month).
  function excludeFromAverages(t) { return isPrivate(t) || isDolly(t); }

  return {
    people, person, other, emptyData, migrate, settings,
    jointBank, privateAccount, personOfAccount, isPrivate,
    contributor, isContribution, contributions,
    debt, debtLabel, setDebtOpening, setOwnShare,
    DOLLY, dollyCategoryId, isDolly, dollyOneTime, setOneTime, dollyByMonth, suggestCategory,
    excludeFromAverages
  };
})();

if (PF.isJoint) {
  PF.profile.emptyData = PF.joint.emptyData;
  PF.profile.excludeFromAverages = PF.joint.excludeFromAverages;
}
