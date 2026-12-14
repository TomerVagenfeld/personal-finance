window.PF = window.PF || {};

// Private tutoring: the students (a small CRM in data.students) and what
// their payments add up to. A payment belongs to a student when the row says
// so (studentId), or when its payer text is one of the student's names
// (`aliases`: the student, a parent who pays by Bit, a spelling variant).
PF.tutoring = (function () {
  const CATEGORY = "שיעורים פרטיים";
  const NONE = "none";                       // "not a student", said explicitly
  const ESTIMATE_MARK = /טרם אושר/;          // rows filled in from the calendar
  const WEEKS_PER_MONTH = 30.44 / 7;

  const data = () => PF.store.data;
  const round2 = n => Math.round(n * 100) / 100;
  const sum = rows => round2(rows.reduce((s, t) => s + t.amount, 0));

  const DAY = 86400000;
  const toMs = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  const fromMs = ms => new Date(ms).toISOString().slice(0, 10);
  const addDays = (d, n) => fromMs(toMs(d) + n * DAY);
  const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
  // Weeks start on Sunday.
  const weekOf = d => addDays(d, -new Date(toMs(d)).getUTCDay());

  // "גאיה (רקפת 11)" and "גאיה" are the same payer.
  function norm(text) {
    return String(text || "").replace(/\([^)]*\)/g, " ").replace(/תלמידה|תלמיד/g, " ")
      .replace(/["'״׳.\-–—]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  // ---- students --------------------------------------------------------------
  function all() { return (data().students || []).slice().sort((a, b) => a.name.localeCompare(b.name, "he")); }
  function byId(id) { return (data().students || []).find(s => s.id === id) || null; }
  function byName(name) {
    const n = norm(name);
    if (!n) return null;
    const list = data().students || [];
    return list.find(s => norm(s.name) === n) || list.find(s => (s.aliases || []).includes(n)) || null;
  }

  function add(name, extra) {
    const clean = String(name || "").trim();
    if (!clean) return null;
    const existing = byName(clean);
    if (existing) return existing;
    const student = { id: PF.uid(), name: clean, aliases: [], ...extra };
    (data().students = data().students || []).push(student);
    PF.store.touch();
    return student;
  }

  function update(id, patch) {
    const s = byId(id);
    if (!s) return;
    Object.assign(s, patch);
    PF.store.touch();
  }

  function addAlias(student, text) {
    const n = norm(text);
    if (!n || n === norm(student.name) || byName(n)) return;
    student.aliases = (student.aliases || []).concat(n);
  }

  function removeAlias(id, alias) {
    update(id, { aliases: (byId(id).aliases || []).filter(a => a !== alias) });
  }

  // Deletes the student, not the money: their rows just have no student.
  function remove(id) {
    data().transactions.forEach(t => { if (t.studentId === id) delete t.studentId; });
    data().students = (data().students || []).filter(s => s.id !== id);
    PF.store.touch();
  }

  // Two entries that turned out to be one student.
  function merge(fromId, intoId) {
    const from = byId(fromId), into = byId(intoId);
    if (!from || !into || from === into) return;
    const rows = rowsOf(fromId);
    data().students = data().students.filter(s => s !== from);
    rows.forEach(t => { t.studentId = intoId; });
    [from.name].concat(from.aliases || []).forEach(a => addAlias(into, a));
    PF.store.touch();
  }

  // ---- payments --------------------------------------------------------------
  function categoryId() {
    const c = PF.categories.findByName(CATEGORY, "income");
    return c ? c.id : null;
  }
  function ensureCategory() {
    return (PF.categories.findByName(CATEGORY, "income") || PF.categories.add(CATEGORY, "income")).id;
  }

  function studentOf(t) {
    if (t.studentId) return t.studentId === NONE ? null : byId(t.studentId);
    return t.payee ? byName(t.payee) : null;
  }

  const isAdjustment = t => t.isAdjustment || /^התאמת/.test(t.payee || "");

  // A tutoring payment: income filed under tutoring, or not filed at all and
  // from a known student.
  function isLesson(t) {
    if (t.type !== "income" || isAdjustment(t)) return false;
    if (t.categoryId) return t.categoryId === categoryId();
    return !!studentOf(t);
  }

  const lessons = () => data().transactions.filter(isLesson).sort((a, b) => (a.date < b.date ? 1 : -1));
  const rowsOf = id => lessons().filter(t => { const s = studentOf(t); return s && s.id === id; });

  const isEstimate = t => !t.confirmed && ESTIMATE_MARK.test(t.notes || "");
  function confirm(rows) {
    rows.forEach(t => { const real = data().transactions.find(x => x.id === t.id); if (real) real.confirmed = true; });
    PF.store.touch();
  }

  // An unfiled income whose payer is a known student goes under tutoring.
  function categorize(row) {
    if (row.type === "income" && !row.categoryId && !isAdjustment(row) && studentOf(row)) row.categoryId = ensureCategory();
  }

  // Put a payment on a student (or NONE), remembering the payer's name so the
  // next one from them is matched by itself.
  function assign(rows, studentId) {
    const student = byId(studentId);
    const cat = student ? ensureCategory() : null;
    rows.forEach(row => {
      const t = data().transactions.find(x => x.id === row.id);
      if (!t) return;
      t.studentId = studentId || NONE;
      if (student) {
        t.categoryId = cat;
        addAlias(student, t.payee);
      }
    });
    // The name just learned may match other rows still without a category.
    if (student) data().transactions.forEach(categorize);
    PF.store.touch();
  }

  // Payments with no student yet, one group per payer, each with a guess:
  // an existing student with the same first name, or a new one's name.
  function unassigned() {
    const groups = new Map();
    lessons().filter(t => !t.studentId && !studentOf(t)).forEach(t => {
      const key = norm(t.payee) || "?";
      if (!groups.has(key)) groups.set(key, { key, payee: t.payee || "", rows: [] });
      groups.get(key).rows.push(t);
    });
    return [...groups.values()].map(g => {
      // "הדס (אמא של אורי תלמיד)": the student is the child, not the payer.
      const parentOf = /(?:אמא|אבא) של ([^\s)]+)/.exec(g.payee);
      const child = parentOf && !/^תלמיד/.test(parentOf[1]) ? parentOf[1] : null;
      const name = child || g.payee.replace(/\([^)]*\)/g, "").replace(/תלמידה|תלמיד/g, "").trim();
      const first = norm(name).split(" ")[0];
      const same = all().filter(s => norm(s.name).split(" ")[0] === first);
      return {
        ...g, total: sum(g.rows), suggestName: name, suggestId: same.length === 1 ? same[0].id : null,
        notes: [...new Set(g.rows.map(t => t.notes).filter(n => n && !ESTIMATE_MARK.test(n)))].slice(0, 3)
      };
    }).sort((a, b) => b.total - a.total);
  }

  // ---- numbers ---------------------------------------------------------------
  // Inactive: marked so, or (when not said either way) no payment for 45 days.
  const INACTIVE_AFTER = 45;
  function studentStats(today) {
    today = today || PF.todayStr();
    return all().map(s => {
      const rows = rowsOf(s.id);
      const first = rows.length ? rows[rows.length - 1].date : null;
      const last = rows.length ? rows[0].date : null;
      const since = last ? daysBetween(last, today) : null;
      const active = s.active !== undefined ? s.active : since != null && since <= INACTIVE_AFTER;
      // Over the time you've taught them (at least a month), so a new student's
      // first payments don't read as a huge pace.
      const span = first ? Math.max(30, daysBetween(first, today) + 1) : 30;
      return {
        student: s, rows, count: rows.length, total: sum(rows), first, last, since, active,
        avg: rows.length ? round2(sum(rows) / rows.length) : 0,
        perMonth: active ? round2(rows.length / span * 30.44) : 0,
        monthly: active ? round2(sum(rows) / span * 30.44) : 0
      };
    });
  }

  // Weekly totals from the first payment's week through the current one.
  function weeks(today) {
    today = today || PF.todayStr();
    const rows = lessons().filter(t => t.date <= today);
    if (!rows.length) return [];
    const out = [];
    for (let w = weekOf(rows[rows.length - 1].date); w <= today; w = addDays(w, 7)) {
      const inWeek = rows.filter(t => weekOf(t.date) === w);
      out.push({ start: w, total: sum(inWeek), count: inWeek.length, partial: addDays(w, 6) >= today });
    }
    return out;
  }

  // Averages from complete weeks (the last 8), and what next month may bring:
  // the average, give or take one standard deviation of a month's worth of
  // weeks. With under 4 weeks of history the range is simply ±50%.
  function summary(today) {
    today = today || PF.todayStr();
    const rows = lessons().filter(t => t.date <= today);
    const all8 = weeks(today);
    const full = all8.filter(w => !w.partial);
    const recent = full.slice(-8);
    const mean = arr => (arr.length ? arr.reduce((s, w) => s + w.total, 0) / arr.length : 0);
    const weekly = mean(recent);
    const sd = recent.length > 1 ? Math.sqrt(recent.reduce((s, w) => s + (w.total - weekly) ** 2, 0) / (recent.length - 1)) : 0;
    const expected = weekly * WEEKS_PER_MONTH;
    const half = recent.length < 4 ? expected * 0.5 : sd * Math.sqrt(WEEKS_PER_MONTH);

    const month = today.slice(0, 7);
    const monthRows = rows.filter(t => t.date.slice(0, 7) === month);
    const [y, m] = month.split("-").map(Number);
    const daysLeft = new Date(Date.UTC(y, m, 0)).getUTCDate() - Number(today.slice(8, 10));
    const soFar = sum(monthRows);

    const months = {};
    rows.forEach(t => {
      const k = t.date.slice(0, 7);
      const g = months[k] = months[k] || { month: k, total: 0, count: 0, students: new Set() };
      g.total = round2(g.total + t.amount);
      g.count++;
      const s = studentOf(t);
      if (s) g.students.add(s.id);
    });

    return {
      count: rows.length, total: sum(rows), first: rows.length ? rows[rows.length - 1].date : null,
      weeksOfData: full.length, weekly: round2(weekly),
      last4: full.length >= 4 ? round2(mean(full.slice(-4))) : null,
      prev4: full.length >= 8 ? round2(mean(full.slice(-8, -4))) : null,
      bestWeek: full.length ? Math.max(...full.map(w => w.total)) : 0,
      worstWeek: full.length ? Math.min(...full.map(w => w.total)) : 0,
      next: { expected: round2(expected), lo: round2(Math.max(0, expected - half)), hi: round2(expected + half) },
      month: { soFar, count: monthRows.length, daysLeft, projected: round2(soFar + weekly / 7 * daysLeft) },
      months: Object.values(months).map(g => ({ ...g, students: g.students.size })).sort((a, b) => (a.month < b.month ? 1 : -1)),
      estimates: rows.filter(isEstimate),
      weeks: all8
    };
  }

  return {
    CATEGORY, NONE, norm, all, byId, byName, add, update, remove, merge, removeAlias,
    categoryId, categorize, studentOf, isLesson, lessons, rowsOf, isEstimate, confirm, assign, unassigned,
    studentStats, weeks, summary
  };
})();
