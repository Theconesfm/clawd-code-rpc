// Presence daemon: watches sessions/ (written by hook.js) and shows it on your Discord profile.
// Layout follows claude-rpc (MIT, github.com/rar-file/claude-rpc); the large images are
// claude-rpc's hosted GIFs. Started by hook.js; exits on its own when Claude closes.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { DiscordIPC } = require("./discord-ipc");
const { sessionStats, lifetimeStats } = require("./stats");
const { claim, beat, release } = require("./pidfile");

const DIR = __dirname;
const SESSIONS = path.join(DIR, "sessions");
const LOG = path.join(DIR, "daemon.log");
const config = JSON.parse(fs.readFileSync(path.join(DIR, "config.json"), "utf8"));

const STALE_MS = 15 * 60 * 1000; // no hook event or transcript write for 15 min: session is gone
const STUCK_MS = 5 * 60 * 1000; // any busy status with no activity for 5 min: treat as idle
const PRUNE_MS = 24 * 60 * 60 * 1000; // delete session files untouched for a day
const LOG_MAX = 256 * 1024; // trim the log to its last quarter at startup when larger than this
const EXIT_AFTER_IDLE_MS = 5 * 60 * 1000; // if Claude's process can't be seen: exit when nothing is active for 5 min
const CLAUDE_CHECK_MS = 10000;
// Optional: exit when you haven't sent a prompt for this long and Claude isn't working (config.afkMinutes, default off).
const AFK_MS = (Number.isFinite(config.afkMinutes) ? config.afkMinutes : 0) * 60 * 1000;
const MIN_UPDATE_MS = 5000; // Discord allows about 5 updates per 20 s
const IDLE_ROTATE_MS = 20000;
const LIFETIME_REFRESH_MS = 30 * 60 * 1000;

const GIF = {
  working: "https://cdn.qualit.ly/clawd-working-building.gif",
  thinking: "https://cdn.qualit.ly/clawd-working-typing.gif",
  notification: "https://cdn.qualit.ly/clawd-notification.gif",
  idle: "https://cdn.qualit.ly/clawd-sleeping.gif",
};
const DOT = { working: "status_working", thinking: "status_thinking", notification: "status_waiting", idle: "status_idle" };
const DOT_TEXT = { working: "Working", thinking: "Thinking", notification: "Waiting on you", idle: "Idle" };

function log(msg) {
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`);
  } catch {}
}

function trimLog() {
  try {
    const buf = fs.readFileSync(LOG);
    if (buf.length > LOG_MAX) fs.writeFileSync(LOG, buf.subarray(buf.indexOf(10, buf.length - LOG_MAX / 4) + 1));
  } catch {}
}

let lastPrompt = Date.now(); // newest prompt in any session; kept here because ended sessions are deleted
function readSessions() {
  const out = [];
  for (const f of fs.readdirSync(SESSIONS)) {
    const file = path.join(SESSIONS, f);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > PRUNE_MS) fs.unlinkSync(file);
      else if (f.endsWith(".json")) out.push(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {} // being replaced or removed right now; the next tick reads it
  }
  for (const s of out) lastPrompt = Math.max(lastPrompt, s.lastPrompt || 0);
  return out;
}

// Last sign of life: the latest hook event or transcript write, whichever is newer.
function lastActive(s) {
  let t = s.updated || 0;
  try {
    if (s.transcript) t = Math.max(t, fs.statSync(s.transcript).mtimeMs);
  } catch {}
  return t;
}

function currentSession() {
  const now = Date.now();
  const live = [];
  for (const s of readSessions()) {
    const active = lastActive(s);
    if (now - active > STALE_MS) continue; // closed without a SessionEnd event
    // An interrupted turn never fires Stop, so a quiet session is really idle.
    const status = now - active > STUCK_MS ? "idle" : s.status;
    live.push({ ...s, status, active });
  }
  // Show a session that is doing something before an idle one, then the most recently active.
  const busy = (s) => (s.status === "idle" ? 0 : 1);
  live.sort((a, b) => busy(b) - busy(a) || b.active - a.active);
  return { session: live[0], count: live.length };
}

function projectLabel(name) {
  const mode = (config.projects && config.projects[name]) || config.defaultProjectVisibility || "show";
  if (mode === "hide") return "a private project";
  if (config.rename && config.rename[name]) return config.rename[name];
  // Claude desktop "No folder" sessions run in temp folders like scratch-2026-11-25-60225c
  if (/^scratch-\d{4}-\d{2}-\d{2}-/.test(name)) return config.scratchName || "a scratch project";
  return name;
}

const join = (...parts) => parts.filter(Boolean).join(" · ");
const fit = (s) => (s && s.length > 128 ? s.slice(0, 127) + "…" : s);

let lifetime = null;
let lifetimeAt = 0;
function getLifetime() {
  if (!lifetime || Date.now() - lifetimeAt > LIFETIME_REFRESH_MS) {
    lifetime = lifetimeStats();
    lifetimeAt = Date.now();
  }
  return lifetime;
}

function idleFrame(project, live) {
  const L = getLifetime();
  const frames = [];
  if (L) {
    if (L.streak > 0) frames.push([`${L.streak}-day streak`, `Day ${L.dayN} · ${L.sessions.toLocaleString("en-US")} sessions all-time`]);
    frames.push([`${L.prompts.toLocaleString("en-US")} prompts all-time`, `${L.activeDays} active days`]);
  }
  frames.push([`Idle in ${project}`, join(live.model, live.prompts ? `${live.prompts} prompts` : null, live.tokens && `${live.tokens} tokens`)]);
  return frames[Math.floor(Date.now() / IDLE_ROTATE_MS) % frames.length];
}

function buildActivity({ session, count }) {
  if (!session) return null;
  const status = GIF[session.status] ? session.status : "idle";
  const project = projectLabel(session.project);
  const live = sessionStats(session.transcript);
  const tokens = live.tokens && `${live.tokens} tokens`;
  const prompts = live.prompts ? `${live.prompts} prompt${live.prompts === 1 ? "" : "s"}` : null;
  let details, state;

  if (status === "working") {
    const file = config.showFiles !== false && session.file && project !== "a private project" ? path.basename(session.file) : null;
    details = `Working in ${project}`;
    state = join(session.tool, file, tokens);
  } else if (status === "thinking") {
    details = `Thinking in ${project}`;
    state = join(live.model, prompts, tokens);
  } else if (status === "notification") {
    details = `Waiting on you · ${project}`;
    state = join(live.model, session.note || "needs your input");
  } else {
    [details, state] = idleFrame(project, live);
  }
  if (count > 1) state = join(state, `${count} open now`);

  const activity = {
    details: fit(details),
    state: fit(state || "Claude Code"),
    timestamps: { start: session.start },
    assets: {
      large_image: GIF[status],
      large_text: fit(join(live.model, "Claude Code")),
      small_image: DOT[status],
      small_text: DOT_TEXT[status],
    },
  };
  if (Array.isArray(config.buttons) && config.buttons.length) activity.buttons = config.buttons.slice(0, 2);
  return activity;
}

let rpc = null;
let lastSent = "";
let lastSentAt = 0;
let idleSince = Date.now();
let pending = null;
let busy = false;
let exiting = false;
let lastSession = null;
let claudeOpen = false;
let claudeCheckedAt = 0;

// Exit when Claude (the desktop app or the CLI) closes. An npm install on Windows runs as node.exe and is
// never seen here, so "not running" only counts once a Claude process has been seen.
function checkClaude() {
  if (Date.now() - claudeCheckedAt < CLAUDE_CHECK_MS) return;
  claudeCheckedAt = Date.now();
  const win = process.platform === "win32";
  const [cmd, args] = win ? ["tasklist", ["/FI", "IMAGENAME eq claude.exe", "/FO", "CSV", "/NH"]] : ["pgrep", ["-ix", "claude"]];
  execFile(cmd, args, { windowsHide: true, timeout: 5000 }, (err, out) => {
    if (err && (win || err.code !== 1)) return; // the check itself failed; pgrep exits 1 for "none found"
    const open = win ? /claude\.exe/i.test(out) : !err;
    if (claudeOpen && !open) shutdown("Claude was closed");
    claudeOpen = open;
  });
}
let connectError = "";

async function ensureConnected() {
  if (rpc && rpc.ready) return true;
  try {
    rpc = new DiscordIPC(config.clientId);
    rpc.onClose = () => {
      log("Discord connection closed");
      lastSent = "";
    };
    rpc.onError = (data) => {
      log("Discord rejected the update: " + JSON.stringify(data));
      lastSent = "";
    };
    rpc.onAck = (data) => {
      if (process.env.RPC_DEBUG) log("Discord accepted: " + JSON.stringify(data && { details: data.details, state: data.state }));
    };
    const user = await rpc.connect();
    log(`connected to Discord as ${user ? user.username : "unknown"}`);
    lastSent = connectError = "";
    return true;
  } catch (e) {
    if (e.message !== connectError) log("connect failed: " + e.message); // retried every 5 s, so log it once
    connectError = e.message;
    rpc = null;
    return false;
  }
}

async function tick() {
  if (busy || exiting) return; // one at a time, or a slow Discord would get a new connection per tick
  busy = true;
  try {
    await update();
  } catch (e) {
    log("update failed: " + e.message);
  } finally {
    busy = false;
  }
}

async function update() {
  if (!beat()) return shutdown("another daemon took over");
  checkClaude();
  let cur = currentSession();
  if (cur.session) lastSession = cur.session;
  else if (claudeOpen && lastSession) cur = { session: { ...lastSession, status: "idle" }, count: 0 }; // stay on as idle
  if (cur.session) idleSince = Date.now();
  else if (Date.now() - idleSince > EXIT_AFTER_IDLE_MS) return shutdown("no active sessions");
  const working = cur.session && (cur.session.status === "working" || cur.session.status === "thinking");
  if (AFK_MS > 0 && !working && Date.now() - lastPrompt > AFK_MS) return shutdown(`AFK: no prompt for ${config.afkMinutes} min`);

  if (!(await ensureConnected())) return;
  const activity = buildActivity(cur);
  const key = JSON.stringify(activity);
  if (key === lastSent) return;
  const wait = MIN_UPDATE_MS - (Date.now() - lastSentAt);
  if (wait > 0) {
    if (!pending) pending = setTimeout(() => ((pending = null), tick()), wait);
    return;
  }
  rpc.setActivity(activity);
  lastSent = key;
  lastSentAt = Date.now();
}

function shutdown(reason) {
  if (exiting) return;
  exiting = true;
  log("exiting: " + reason);
  try {
    if (rpc) rpc.setActivity(null);
  } catch {}
  setTimeout(() => {
    release();
    process.exit(0);
  }, 300);
}

module.exports = { buildActivity, currentSession }; // for testing

if (require.main === module) {
  if (!config.clientId || !/^\d{15,22}$/.test(String(config.clientId))) {
    log("no valid clientId in config.json; exiting");
    process.exit(1);
  }
  if (!claim()) process.exit(0); // already running
  fs.mkdirSync(SESSIONS, { recursive: true });
  trimLog();
  log("daemon started, pid " + process.pid);
  fs.watchFile(SESSIONS, { interval: 1000 }, () => tick());
  setInterval(tick, IDLE_ROTATE_MS / 4); // idle rotation, Discord restarts, stale sessions
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  tick();
}
