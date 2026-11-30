// The local helper behind the app's "הורדה מכאל" controls. Started hidden at
// Windows logon (setup.ps1). It
//   - runs cal-fetch.mjs on demand (POST /run) and on a schedule you set in
//     the app (POST /settings), and reports progress (GET /status);
//   - keeps its schedule in %LOCALAPPDATA%\cal-fetch\helper-state.json. A run
//     that was due while the computer was off or asleep runs when it's back
//     (once, not once per missed day). A failed or skipped run isn't retried
//     until the next due time.
//
// Access: it listens on 127.0.0.1 only, and every request must carry the
// token it writes at startup into the personal cal-imports folder
// (".cal-fetch-token"). The app reads it through the folder you picked; a
// web page elsewhere can't, so it can't start a run or read the status.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(here, "config.json"), "utf8"));
const PORT = config.helperPort || 47811;
const DATA_DIR = path.join(process.env.LOCALAPPDATA || here, "cal-fetch");
const STATE_FILE = path.join(DATA_DIR, "helper-state.json");
const LOG = path.join(DATA_DIR, "helper-log.txt");
const TOKEN_FOLDER = config.controlFolder || config.accounts[0].folder;
const TOKEN_FILE = path.join(TOKEN_FOLDER, ".cal-fetch-token");
fs.mkdirSync(DATA_DIR, { recursive: true });

const log = msg => fs.appendFileSync(LOG, `${new Date().toLocaleString("sv-SE")}  ${msg}\n`);

// ---- state --------------------------------------------------------------------------------------
const DEFAULT_SCHEDULE = { enabled: true, weekdays: [0], monthDays: [9], time: "09:00" }; // Sundays + the 9th
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { return {}; }
}
const state = Object.assign({ schedule: DEFAULT_SCHEDULE, lastRun: null, lastDueHandled: null }, loadState());
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

// ---- schedule -----------------------------------------------------------------------------------
function dueOn(day, s) {
  return s.weekdays.includes(day.getDay()) || s.monthDays.includes(day.getDate());
}
function atTime(day, s) {
  const [hh, mm] = s.time.split(":").map(Number);
  const d = new Date(day); d.setHours(hh, mm, 0, 0); return d;
}
// The latest due time at or before `now` (looking back up to 40 days).
function lastDue(now, s) {
  for (let i = 0; i <= 40; i++) {
    const day = new Date(now); day.setDate(day.getDate() - i);
    const t = atTime(day, s);
    if (t <= now && dueOn(day, s)) return t;
  }
  return null;
}
function nextDue(now, s) {
  if (!s.enabled || (!s.weekdays.length && !s.monthDays.length)) return null;
  for (let i = 0; i <= 40; i++) {
    const day = new Date(now); day.setDate(day.getDate() + i);
    const t = atTime(day, s);
    if (t > now && dueOn(day, s)) return t;
  }
  return null;
}
// On first start, a due time from before the helper existed doesn't count.
if (!state.lastDueHandled) { const d = lastDue(new Date(), state.schedule); state.lastDueHandled = d ? d.toISOString() : new Date().toISOString(); saveState(); }

setInterval(() => {
  const s = state.schedule;
  if (!s.enabled || run.active) return;
  const due = lastDue(new Date(), s);
  if (due && due.toISOString() > state.lastDueHandled) {
    state.lastDueHandled = due.toISOString(); saveState();
    log(`scheduled run (due ${due.toLocaleString("sv-SE")})`);
    startRun("schedule");
  }
}, 30000);

// ---- runs ---------------------------------------------------------------------------------------
const run = { active: false, startedAt: null, by: null, lines: [], child: null };
function startRun(by) {
  if (run.active) return false;
  Object.assign(run, { active: true, startedAt: new Date().toISOString(), by, lines: [] });
  const child = spawn(process.execPath, [path.join(here, "cal-fetch.mjs")], { cwd: here, windowsHide: true });
  run.child = child;
  let buf = "";
  const onData = chunk => {
    buf += chunk.toString("utf8");
    const parts = buf.split(/\r?\n/); buf = parts.pop();
    parts.forEach(l => { if (l.trim()) { run.lines.push(l); if (run.lines.length > 200) run.lines.shift(); } });
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("close", code => {
    const files = run.lines.map(l => (l.match(/saved (\d+) rows → (.+)$/) || [])).filter(m => m[0]).map(m => ({ rows: Number(m[1]), path: m[2], name: path.basename(m[2]) }));
    const stop = run.lines.find(l => /STOPPED:/.test(l));
    state.lastRun = { startedAt: run.startedAt, endedAt: new Date().toISOString(), by: run.by, ok: code === 0,
      message: stop ? stop.replace(/^.*STOPPED:\s*/, "").replace(/\s*\(screenshot:.*$/, "") : null, files };
    saveState();
    log(`run ${code === 0 ? "ok" : "failed"} (${run.by})${stop ? ": " + state.lastRun.message : ""}`);
    Object.assign(run, { active: false, child: null });
  });
  log(`run started (${by})`);
  return true;
}

// What the run is doing now, from cal-fetch's log lines.
function step() {
  const last = [...run.lines].reverse().find(l => /waiting for you to log in|logged in|switching to|exporting|saved|closed a pop-up/.test(l)) || "";
  if (/waiting for you to log in/.test(last)) return { key: "login" };
  if (/logged in/.test(last)) return { key: "loggedin" };
  const m = last.match(/(?:switching to|exporting) (\S+)/);
  if (m) return { key: /switching/.test(last) ? "switching" : "exporting", account: m[1] };
  if (/saved/.test(last)) return { key: "saved" };
  return { key: "starting" };
}

// ---- HTTP ---------------------------------------------------------------------------------------
const token = crypto.randomBytes(24).toString("hex");
fs.mkdirSync(TOKEN_FOLDER, { recursive: true });
fs.writeFileSync(TOKEN_FILE, token);

function send(res, code, body, origin) {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Headers": "Content-Type, X-Cal-Token",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Private-Network": "true",
    "Vary": "Origin"
  });
  res.end(body == null ? "" : JSON.stringify(body));
}
function status() {
  return {
    running: run.active, startedAt: run.active ? run.startedAt : null, by: run.active ? run.by : null, step: run.active ? step() : null,
    lastRun: state.lastRun, schedule: state.schedule, nextRun: (nextDue(new Date(), state.schedule) || {}).toISOString?.() || null,
    accounts: config.accounts.map(a => a.label)
  };
}
function validSchedule(s) {
  const days = (a, lo, hi) => Array.isArray(a) && a.every(n => Number.isInteger(n) && n >= lo && n <= hi);
  return s && typeof s.enabled === "boolean" && days(s.weekdays, 0, 6) && days(s.monthDays, 1, 31) && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.time);
}

http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (req.method === "OPTIONS") return send(res, 204, null, origin);
  if (req.headers["x-cal-token"] !== token) return send(res, 403, { error: "bad token" }, origin);
  const url = new URL(req.url, "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/status") return send(res, 200, status(), origin);
  if (req.method === "POST" && url.pathname === "/run") return send(res, startRun("app") ? 200 : 409, status(), origin);
  if (req.method === "POST" && url.pathname === "/stop") {
    // The whole tree: cal-fetch and the Chrome window it opened.
    if (run.child) { run.lines.push("STOPPED: עצרת את ההורדה"); spawn("taskkill", ["/pid", String(run.child.pid), "/T", "/F"], { windowsHide: true }); }
    return send(res, 200, status(), origin);
  }
  if (req.method === "POST" && url.pathname === "/settings") {
    let body = "";
    req.on("data", c => { body += c; if (body.length > 10000) req.destroy(); });
    req.on("end", () => {
      let s; try { s = JSON.parse(body); } catch { return send(res, 400, { error: "bad json" }, origin); }
      if (!validSchedule(s)) return send(res, 400, { error: "bad schedule" }, origin);
      state.schedule = { enabled: s.enabled, weekdays: [...new Set(s.weekdays)].sort(), monthDays: [...new Set(s.monthDays)].sort((a, b) => a - b), time: s.time };
      // Changing the schedule never triggers a run for a time already past.
      const d = lastDue(new Date(), state.schedule);
      if (d && d.toISOString() > state.lastDueHandled) state.lastDueHandled = d.toISOString();
      saveState();
      log(`schedule: ${JSON.stringify(state.schedule)}`);
      send(res, 200, status(), origin);
    });
    return;
  }
  send(res, 404, { error: "not found" }, origin);
}).listen(PORT, "127.0.0.1", () => log(`helper listening on 127.0.0.1:${PORT}`))
  .on("error", e => { log(`helper failed to start: ${e.message}`); process.exit(1); });
