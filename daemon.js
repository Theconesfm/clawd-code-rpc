// Presence daemon: watches state.json (written by hook.js) and shows it on your Discord profile.
// Layout follows claude-rpc (MIT, github.com/rar-file/claude-rpc); the large images are
// claude-rpc's hosted GIFs. Started by hook.js; exits on its own when no session is active.
"use strict";
const fs = require("fs");
const path = require("path");
const { DiscordIPC } = require("./discord-ipc");
const { sessionStats, lifetimeStats } = require("./stats");

const DIR = __dirname;
const STATE = path.join(DIR, "state.json");
const PIDFILE = path.join(DIR, "daemon.pid");
const LOG = path.join(DIR, "daemon.log");
const config = JSON.parse(fs.readFileSync(path.join(DIR, "config.json"), "utf8"));

const STALE_MS = 15 * 60 * 1000; // no hook event or transcript write for 15 min: session is gone
const STUCK_MS = 5 * 60 * 1000; // "thinking"/"working" with no activity for 5 min: treat as idle
const EXIT_AFTER_IDLE_MS = 5 * 60 * 1000; // exit when nothing is active for 5 min
// Exit when you haven't sent a prompt for this long (config.afkMinutes, default 5; 0 turns it off).
const AFK_MS = (Number.isFinite(config.afkMinutes) ? config.afkMinutes : 5) * 60 * 1000;
const STARTED_AT = Date.now();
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

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, "utf8"));
  } catch {
    return { sessions: {} };
  }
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
  for (const s of Object.values(readState().sessions || {})) {
    const active = lastActive(s);
    if (now - active > STALE_MS) continue; // closed without a SessionEnd event
    // An interrupted turn never fires Stop, so a quiet "thinking"/"working" session is really idle.
    const status = (s.status === "thinking" || s.status === "working") && now - active > STUCK_MS ? "idle" : s.status;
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
    lastSent = "";
    return true;
  } catch (e) {
    log("connect failed: " + e.message);
    rpc = null;
    return false;
  }
}

async function tick() {
  const cur = currentSession();
  if (cur.session) idleSince = Date.now();
  else if (Date.now() - idleSince > EXIT_AFTER_IDLE_MS) return shutdown("no active sessions");
  if (AFK_MS > 0) {
    const lastPrompt = Math.max(readState().lastPrompt || 0, STARTED_AT);
    if (Date.now() - lastPrompt > AFK_MS) return shutdown(`AFK: no prompt for ${Math.round(AFK_MS / 60000)} min`);
  }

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
  log("exiting: " + reason);
  try {
    if (rpc) rpc.setActivity(null);
  } catch {}
  setTimeout(() => {
    try {
      if (fs.readFileSync(PIDFILE, "utf8").trim() === String(process.pid)) fs.unlinkSync(PIDFILE);
    } catch {}
    process.exit(0);
  }, 300);
}

module.exports = { buildActivity }; // for testing

if (require.main === module) {
  if (!config.clientId || !/^\d{15,22}$/.test(String(config.clientId))) {
    log("no valid clientId in config.json; exiting");
    process.exit(1);
  }
  fs.writeFileSync(PIDFILE, String(process.pid));
  log("daemon started, pid " + process.pid);
  fs.watchFile(STATE, { interval: 1000 }, () => tick());
  setInterval(tick, IDLE_ROTATE_MS / 4); // idle rotation, Discord restarts, stale sessions
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  tick();
}
