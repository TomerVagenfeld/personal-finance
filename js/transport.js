window.PF = window.PF || {};

// Transport spending (personal Insights, "תחבורה" tab): fuel, public
// transport, parking, tolls, rides and the car itself, and how regularly
// you fill up.
//
// Rows are sorted by the store name, since the categories don't line up
// (a public-transport charge filed under "מוסדות", the car licence under
// "ארנונה ורשויות"). Fuel only counts from the transport category (or a
// manual "דלק" row), so "סופר אלונית" isn't fuel; a purchase at a fuel
// station under FILL_MIN is the station's shop, not a fill-up. Fill-ups on
// the same day count as one.
PF.transport = (function () {
  const S = () => PF.simulate;
  const r2 = n => Math.round(n * 100) / 100;
  const FILL_MIN = 80;
  const TRANSPORT_CAT = "תחבורה ואנרגיה";

  const GROUPS = [
    { key: "fuel", name: "דלק", icon: "⛽", color: "#f97316" },
    { key: "public", name: "תחבורה ציבורית", icon: "🚌", color: "#2563eb" },
    { key: "parking", name: "חניה", icon: "🅿️", color: "#7c3aed" },
    { key: "tolls", name: "כבישי אגרה", icon: "🛣️", color: "#0f766e" },
    { key: "rides", name: "מוניות ונסיעות", icon: "🚕", color: "#eab308" },
    { key: "car", name: "רכב: טיפולים ורישוי", icon: "🔧", color: "#64748b" },
    { key: "shop", name: "קניות בתחנות דלק", icon: "🥤", color: "#cbd5e1" }
  ];
  const FUEL = /(^|[\s\-])(פז|דלק|סונול|דור.?אלון|אלון|ten|yellow|delek|sonol|מיקה|דלקן|gas)/i;
  const RULES = [
    ["parking", /פנגו.?חני|פנגו חשבונית|סלופארק|cellopark|חניון|חנייה|חניה|אחוזת חוף/i],
    ["public", /רב.?פס|רב.?קו|rav.?kav|מוביט|moovit|רכבת|אגד|מטרופולין|אפיקים|סופרבוס|אקסטרה|קווים|electra afikim|תחבורה ציבורית/i],
    ["tolls", /דרך ארץ|כביש.?6|חוצה ישראל|נתיבי|מנהרות|נתיב מהיר/i],
    ["rides", /uber|gett|yango|bolt|מונית/i],
    ["car", /מוסך|שרותי רכב|שירותי רכב|טסט|רשיונות רכב|רישיונות רכב|רישוי רכב|ביטוח רכב|ביטוח חובה|צמיג|פנצ'ר|שטיפ/i]
  ];
  const NOT_TRANSPORT = /חשמל|electric|גז ביתי|סופרגז|אמישראגז/i;

  function transportCatId() {
    const c = PF.categories.findByName(TRANSPORT_CAT, "expense");
    return c ? c.id : null;
  }

  // Which group a row belongs to, or null if it isn't transport.
  function classify(t, catId) {
    if (t.type !== "expense" || S().isAdjustment(t)) return null;
    const payee = (t.payee || "").trim();
    if (NOT_TRANSPORT.test(payee)) return null;
    const inCat = catId && t.categoryId === catId;
    // A fuel brand: the pumps or the station's shop (only within the
    // transport category — "סופר אלונית" is groceries).
    if (inCat && FUEL.test(payee) && !/דרך ארץ/.test(payee)) return t.amount >= FILL_MIN ? "fuel" : "shop";
    for (const [key, re] of RULES) if (re.test(payee)) return key;
    return null;
  }

  function isCash(t) {
    const a = PF.store.data.accounts.find(x => x.id === t.accountId);
    return !!a && a.type === "cash";
  }

  // Every transport row, with its group.
  function rows() {
    const catId = transportCatId();
    return PF.store.data.transactions
      .map(t => ({ t, group: classify(t, catId) }))
      .filter(x => x.group)
      .sort((a, b) => (a.t.date < b.t.date ? -1 : 1));
  }

  // Fill-ups, one per day: {date, amount, method: "cash"|"card"|"mixed", rows, gap (days since the previous)}.
  function fillUps(all) {
    const byDay = new Map();
    (all || rows()).filter(x => x.group === "fuel").forEach(({ t }) => {
      const f = byDay.get(t.date) || { date: t.date, amount: 0, rows: [], cash: 0, card: 0 };
      f.amount = r2(f.amount + t.amount);
      f.rows.push(t);
      if (isCash(t)) f.cash++; else f.card++;
      byDay.set(t.date, f);
    });
    const list = [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
    list.forEach((f, i) => {
      f.method = f.cash && f.card ? "mixed" : f.cash ? "cash" : "card";
      f.gap = i ? S().daysBetween(list[i - 1].date, f.date) : null;
    });
    return list;
  }

  const median = xs => {
    if (!xs.length) return null;
    const s = xs.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  // Fuel cost per day over a run of fill-ups: what you put in, divided by
  // the days it lasted. With `nextDate` (the fill-up right after the run)
  // every fill-up in the run is used up by then; without it, the last one is
  // still in the tank, so it's left out and the run ends at it.
  function perDay(list, nextDate) {
    if (!list.length) return null;
    const used = nextDate ? list : list.slice(0, -1);
    const end = nextDate || list[list.length - 1].date;
    if (!used.length) return null;
    const days = S().daysBetween(list[0].date, end);
    if (days < 7) return null;
    return r2(used.reduce((s, f) => s + f.amount, 0) / days);
  }

  function summarize(fills) {
    const gaps = fills.map(f => f.gap).filter(g => g != null);
    const amounts = fills.map(f => f.amount);
    return {
      count: fills.length,
      avgAmount: amounts.length ? r2(amounts.reduce((s, a) => s + a, 0) / amounts.length) : null,
      medianGap: median(gaps),
      avgGap: gaps.length ? r2(gaps.reduce((s, g) => s + g, 0) / gaps.length) : null,
      minGap: gaps.length ? Math.min(...gaps) : null,
      maxGap: gaps.length ? Math.max(...gaps) : null
    };
  }

  function analyze() {
    const today = PF.todayStr();
    const all = rows();
    const fills = fillUps(all);
    const overall = { ...summarize(fills), perDay: perDay(fills) };
    const last = fills[fills.length - 1] || null;
    const nextExpected = last && overall.medianGap ? S().addDays(last.date, Math.round(overall.medianGap)) : null;
    const sinceLast = last ? S().daysBetween(last.date, today) : null;

    // Card vs cash: since your first cash fill-up, compared with before it.
    const firstCash = fills.findIndex(f => f.method !== "card");
    let compare = null;
    if (firstCash >= 0) {
      const before = fills.slice(0, firstCash);
      // The cash period's own intervals: not the gap from the last card fill-up.
      const after = fills.slice(firstCash).map((f, i) => (i ? f : { ...f, gap: null }));
      compare = {
        since: fills[firstCash].date,
        before: { ...summarize(before), perDay: perDay(before, fills[firstCash].date) },
        after: { ...summarize(after), perDay: perDay(after) },
        enough: after.length >= 3
      };
    }

    // By month and group, from the month of the first transport row.
    const months = [];
    if (all.length) {
      let m = all[0].t.date.slice(0, 7);
      const cur = S().currentMonth();
      while (m <= cur) { months.push(m); m = S().addMonths(m, 1); }
    }
    const byMonth = months.map(month => {
      const out = { month, total: 0, partial: month === S().currentMonth() };
      GROUPS.forEach(g => { out[g.key] = 0; });
      all.filter(x => x.t.date.slice(0, 7) === month).forEach(({ t, group }) => { out[group] = r2(out[group] + t.amount); out.total = r2(out.total + t.amount); });
      return out;
    });
    // A month only counts toward "a typical month" once it's over, and from
    // the first full month of data.
    const full = byMonth.filter((m, i) => !m.partial && (i > 0 || (all[0] && all[0].t.date.slice(8, 10) <= "05")));
    const avg = key => (full.length ? r2(full.reduce((s, m) => s + m[key], 0) / full.length) : null);
    const avgMonth = Object.fromEntries(GROUPS.map(g => [g.key, avg(g.key)]).concat([["total", avg("total")]]));

    return { rows: all, fills, overall, last, nextExpected, sinceLast, compare, byMonth, fullMonths: full.length, avgMonth, groups: GROUPS };
  }

  return { analyze, classify, GROUPS, FILL_MIN };
})();
