// Downloads Cal's "last 90 days, all cards" export (transactions-all) for
// each bank account in config.json, into that account's folder.
//
// It opens its own Chrome window (a separate profile, kept in
// %LOCALAPPDATA%\cal-fetch\profile) on Cal. If you're not logged in, it
// shows a notification and waits for you to log in yourself. It never types
// or stores a password: if you saved the Cal password in this window's
// Chrome, Chrome fills it in and you click "כניסה".
//
// After login, for each account: make it the selected account (Cal's account
// selector + its confirmation), open the transactions page by clicking inside
// the site (a reload resets Cal to its default account), click "ייצוא לאקסל",
// check every card in the file is one of that account's cards (config.json),
// save it as cal-<label>-<YYYY-MM-DD>.xlsx. On anything unexpected it stops
// with a screenshot and a log line in %LOCALAPPDATA%\cal-fetch rather than guess.
//
//   node cal-fetch.mjs                        run
//   node cal-fetch.mjs --keep-open            leave the window open at the end
//   node cal-fetch.mjs --check <file> <label> run the card check on a file, no browser
import { chromium } from "playwright-core";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const XLSX = require(path.join(here, "..", "..", "vendor", "xlsx.full.min.js"));

const BASE = "https://digital-web.cal-online.co.il";
const DATA_DIR = path.join(process.env.LOCALAPPDATA || here, "cal-fetch");
const PROFILE_DIR = path.join(DATA_DIR, "profile");
const LOG = path.join(DATA_DIR, "log.txt");
const KEEP_OPEN = process.argv.includes("--keep-open");

fs.mkdirSync(DATA_DIR, { recursive: true });
const config = JSON.parse(fs.readFileSync(path.join(here, "config.json"), "utf8"));
const today = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD, local time

function log(msg) {
  const line = `${new Date().toLocaleString("sv-SE")}  ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG, line + "\n");
}

// A Windows notification (tray balloon), without extra packages. The script
// goes through -EncodedCommand so Hebrew survives Windows PowerShell 5.
function notify(title, text) {
  const q = s => "'" + String(s).replace(/'/g, "''") + "'";
  const ps = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing;
    $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true;
    $n.ShowBalloonTip(15000, ${q(title)}, ${q(text)}, 'Info'); Start-Sleep -Seconds 16; $n.Dispose()`;
  try {
    spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")],
      { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch (e) { log("notification failed: " + e.message); }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(check, timeoutMs, everyMs = 1000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if (await check()) return true; } catch { /* page still changing */ }
    await sleep(everyMs);
  }
  return false;
}

class Stop extends Error {}

async function main() {
  log(`start — accounts: ${config.accounts.map(a => a.label).join(", ")}`);
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: "chrome", headless: false, acceptDownloads: true, viewport: null, args: ["--start-maximized"]
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  let failed = false;
  try {
    await run(page);
    notify("כאל: העסקאות ירדו", `נשמרו ${config.accounts.length} קבצים. בדף הייבוא באפליקציה: "קבצים חדשים מכאל".`);
  } catch (e) {
    failed = true;
    const shot = path.join(DATA_DIR, `error-${Date.now()}.png`);
    await page.screenshot({ path: shot }).catch(() => {});
    log(`STOPPED: ${e.message} (screenshot: ${shot})`);
    notify("כאל: ההורדה נעצרה", e.message);
  } finally {
    if (KEEP_OPEN) { log("--keep-open: close the window to finish"); await new Promise(r => ctx.on("close", r)); }
    else await ctx.close().catch(() => {});
  }
  log(failed ? "end (failed)" : "end (ok)");
  process.exitCode = failed ? 1 : 0;
}

const selectedAccount = page => page.locator(".account-name.selected-bg").first().innerText().then(s => s.trim());
const isLoggedIn = async page => !/\/login/i.test(page.url()) && await page.locator(".account-name.selected-bg").first().isVisible();

async function run(page) {
  await page.goto(BASE + "/transactions-all", { waitUntil: "domcontentloaded" });
  if (!(await waitFor(() => isLoggedIn(page), 8000))) {
    log("waiting for you to log in");
    await page.bringToFront();
    notify("כאל: צריך להתחבר", "נפתח חלון כרום של כאל. התחבר/י, והעסקאות יורדו לבד.");
    await chooseUsernameLogin(page);
    const minutes = config.loginTimeoutMinutes || 10;
    if (!(await waitFor(() => isLoggedIn(page), minutes * 60000, 2000))) throw new Stop(`לא התחברת תוך ${minutes} דקות`);
    log("logged in");
    await sleep(2000);
  }
  // After login Cal may land on its dashboard; any page with the account
  // selector will do — the loop below opens the transactions page itself.
  const done = new Set();
  for (let round = 0; round < config.accounts.length; round++) {
    const current = await selectedAccount(page);
    let acc = config.accounts.find(a => !done.has(a) && current.includes(a.match));
    if (acc) {
      await openTransactions(page, false);
    } else {
      acc = config.accounts.find(a => !done.has(a));
      await switchAccount(page, acc);
      await openTransactions(page, true);
    }
    const now = await selectedAccount(page);
    if (!now.includes(acc.match)) throw new Stop(`החשבון בכאל הוא ${now}, ציפיתי ל-${acc.match}`);
    await exportAccount(page, acc);
    done.add(acc);
  }
}

// Cal shows pop-ups after login and after an account switch (e.g. "שנשלח לך
// עדכונים ב-WhatsApp…?"). They block clicks and hide the page from screen
// readers. Close them without agreeing to anything: Esc, then the ✕ (a button
// with no text, or one labeled "close"), then "לא, תודה". Never "אישור". A
// pop-up none of these closes stops the run, with its text in the log.
async function dismissPopups(page) {
  for (let i = 0; i < 4; i++) {
    const dlg = page.locator('[role="dialog"].show, .modal.show').locator("visible=true").first();
    if (!(await dlg.isVisible().catch(() => false))) return;
    const text = (await dlg.innerText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 80);
    await page.keyboard.press("Escape");
    await sleep(800);
    if (!(await dlg.isVisible().catch(() => false))) { log(`closed a pop-up (Esc): ${text}`); continue; }
    const candidates = [
      dlg.locator('button[aria-label*="סגור"], button[aria-label*="סגיר"], button[aria-label*="close" i], button.close'),
      dlg.locator("button").filter({ hasNotText: /\S/ }),
      dlg.getByText(/^\s*לא,?\s*תודה\s*$/)
    ];
    let closed = false;
    for (const c of candidates) {
      const el = c.locator("visible=true").first();
      if (await el.isVisible().catch(() => false)) {
        await el.click({ timeout: 5000 }).catch(() => {});
        await sleep(800);
        if (!(await dlg.isVisible().catch(() => false))) { closed = true; break; }
      }
    }
    if (!closed) throw new Stop(`חלון קופץ בכאל שלא הצלחתי לסגור: "${text}"`);
    log(`closed a pop-up: ${text}`);
  }
}

// Cal's login opens on "כניסה מהירה" (one-time code by SMS). Switch to
// "כניסה עם שם משתמש", the form Chrome can fill from a saved password; you
// still click "כניסה" yourself. The form may sit in a frame, so look in all.
async function chooseUsernameLogin(page) {
  const found = await waitFor(async () => {
    for (const frame of page.frames()) {
      const tab = frame.getByText("כניסה עם שם משתמש", { exact: true }).first();
      if (await tab.isVisible().catch(() => false)) { await tab.click(); return true; }
    }
    return false;
  }, 20000);
  log(found ? "opened the username login" : "username-login tab not found — pick it yourself");
}

async function switchAccount(page, acc) {
  log(`switching to ${acc.label}`);
  await dismissPopups(page);
  await page.locator(".account-name.selected-bg").first().click();
  const option = page.getByText(acc.match).locator("visible=true").first();
  if (!(await waitFor(() => option.isVisible(), 10000))) throw new Stop(`החשבון ${acc.match} לא מופיע ברשימת החשבונות`);
  await option.click();
  const confirm = page.locator("button", { hasText: "להחלפת חשבון" }).locator("visible=true").first();
  if (await waitFor(() => confirm.isVisible(), 10000)) await confirm.click();
  if (!(await waitFor(async () => (await selectedAccount(page)).includes(acc.match), 30000))) throw new Stop(`ההחלפה לחשבון ${acc.match} לא הצליחה`);
  await sleep(3000); // pop-ups tend to appear a moment after the dashboard loads
  await dismissPopups(page);
}

// The 90-day transactions page. Without an account switch a normal page
// load is fine (it opens on the selected account); after a switch, navigate
// inside the site instead: a link on the page, else Angular's router via
// history (a full reload would put Cal back on its default account).
async function openTransactions(page, afterSwitch) {
  const exportBtn = exportButton(page);
  await dismissPopups(page);
  if (/\/transactions-all/.test(page.url()) && await exportBtn.isVisible().catch(() => false)) return;
  if (!afterSwitch) {
    await page.goto(BASE + "/transactions-all", { waitUntil: "domcontentloaded" });
  } else {
    const link = page.getByText("לצפייה בכל העסקאות").locator("visible=true").first();
    if (await waitFor(() => link.isVisible(), 8000)) {
      await dismissPopups(page);
      await link.click({ timeout: 10000 }).catch(() => {});
    }
    if (!(await waitFor(() => /\/transactions-all/.test(page.url()), 8000))) {
      await page.evaluate(() => { history.pushState({}, "", "/transactions-all"); dispatchEvent(new PopStateEvent("popstate")); });
    }
  }
  if (!(await waitFor(() => exportBtn.isVisible(), 30000))) throw new Stop("דף העסקאות לא נפתח (אין כפתור ייצוא)");
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  await dismissPopups(page);
}

// By attribute, not by accessibility role: Cal sometimes hides the page from
// screen readers (a pop-up, its accessibility widget), and a role lookup then
// finds nothing although the button is right there.
const exportButton = page => page.locator('button[aria-label="ייצוא לאקסל"]').locator("visible=true").first();

async function exportAccount(page, acc) {
  log(`exporting ${acc.label}`);
  await dismissPopups(page);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 60000 }),
    exportButton(page).click()
  ]);
  const tmp = path.join(DATA_DIR, `download-${acc.label}.xlsx`);
  await download.saveAs(tmp);
  // Which account a file belongs to shows in its cards, not its title (the
  // title names your main account even for the other account's card).
  const { rows, cards } = readExport(tmp);
  const unknown = cards.filter(c => !acc.cards.includes(c));
  if (unknown.length) {
    throw new Stop(`בקובץ של ${acc.label} יש כרטיס ${unknown.join(", ")} שלא ברשימה שלו ב-config.json (${acc.cards.join(", ")}). ` +
      "אם ההחלפה בין החשבונות לא עבדה — זה המקרה; אם זה כרטיס חדש, להוסיף אותו שם.");
  }
  if (rows && !cards.length) throw new Stop(`לא מצאתי בקובץ של ${acc.label} לאיזה כרטיס שייכות העסקאות`);
  fs.mkdirSync(acc.folder, { recursive: true });
  const target = path.join(acc.folder, `cal-${acc.label}-${today}.xlsx`);
  fs.copyFileSync(tmp, target);
  fs.rmSync(tmp, { force: true });
  log(`saved ${rows} rows → ${target}`);
}

function readExport(file) {
  const wb = XLSX.read(fs.readFileSync(file), { type: "buffer" });
  const sheet = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: "" });
  const title = String((sheet[0] || [])[0] || "");
  const body = sheet.filter(r => /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(String(r[0]).trim()));
  // All-cards layout: a "כרטיס" column ("ויזה 3256"). One-card layout: the
  // card is in the title ("…לכרטיס ויזה 1338").
  const header = sheet.find(r => r.some(c => /שם בית עסק/.test(String(c)))) || [];
  const cardCol = header.findIndex(c => String(c).replace(/\s+/g, " ").trim() === "כרטיס");
  const cards = new Set();
  if (cardCol >= 0) body.forEach(r => { const m = String(r[cardCol]).match(/(\d{4})\s*$/); if (m) cards.add(m[1]); });
  else { const m = title.match(/לכרטיס\D*(\d{4})/); if (m) cards.add(m[1]); }
  return { title, rows: body.length, cards: [...cards] };
}

if (process.argv[2] === "--check") {
  const [file, label] = process.argv.slice(3);
  const acc = config.accounts.find(a => a.label === label);
  if (!acc || !file) { console.log("usage: --check <file> <label>"); process.exit(2); }
  const { rows, cards } = readExport(file);
  const unknown = cards.filter(c => !acc.cards.includes(c));
  console.log(`${label}: ${rows} rows, cards ${cards.join(", ") || "(none)"} → ${unknown.length || (rows && !cards.length) ? "FAIL" : "ok"}`);
  process.exitCode = unknown.length ? 1 : 0;
} else {
  main();
}
