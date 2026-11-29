window.PF = window.PF || {};

// What's yours alone — income sources and amounts, personal import rules.
// The personal app only: index.html loads this right after state.js;
// joint.html does not, so it is never published to the shared Drive folder
// (see tools/publish-joint.ps1).

// Import renames, applied before dedupe (see normalizeRow in
// js/ui/view-import.js): the ₪430 PayBox charge is a recurring personal
// payment to שרי, not a merchant purchase.
PF.IMPORT_RENAMES = [
  { payee: /^paybox$/i, amount: 430, rename: "שרי", category: "העברות אישיות" }
];

// Who you are in the joint file (PF.jointLink reads your share of the plan).
PF.JOINT_PERSON = "tomer";

// Expected monthly university-work pay (from Dec 2026 on); used by quick-add
// and by the forecast.
PF.UNIVERSITY_WORK_AMOUNT = 2973.6;

// The scholarship, in two parts (keys keep your forecast edits).
PF.SCHOLARSHIP_PARTS = [
  { key: "inc|scholarship-a", label: "מלגה (חלק א')", amount: 3000, day: 1 },
  { key: "inc|scholarship-b", label: "מלגה (חלק ב')", amount: 4500, day: PF.CARD_BILLING_DAY }
];

// Income templates for quick-add (amounts per your actual sources).
PF.INCOME_TEMPLATES = [
  { category: "מלגה", amount: 7500, fixed: true },
  { category: "עבודה באוניברסיטה", amount: PF.UNIVERSITY_WORK_AMOUNT, fixed: false },
  { category: "שיעורים פרטיים", amount: null, fixed: false }
];
