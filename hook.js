// Claude Code hook: records what the session is doing, and starts the presence daemon if needed.
// Wired to SessionStart, UserPromptSubmit, PreToolUse, Notification, Stop and SessionEnd
// in ~/.claude/settings.json. Must stay fast and must never fail the Claude Code action,
// so every error is swallowed.
"use strict";
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const DIR = __dirname;
const STATE = path.join(DIR, "state.json");
const PIDFILE = path.join(DIR, "daemon.pid");

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function daemonRunning() {
  const pid = parseInt(readJSON(PIDFILE, null), 10);
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startDaemon() {
  spawn(process.execPath, [path.join(DIR, "daemon.js")], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
}

function toolLabel(name) {
  if (!name) return "Working";
  const m = /^mcp__.+?__(.+)$/.exec(name); // mcp__server__tool -> tool
  return m ? m[1] : name;
}

function main(input) {
  const event = input.hook_event_name;
  const id = input.session_id || "default";
  const state = readJSON(STATE, { sessions: {} });
  const now = Date.now();
  const s = state.sessions[id] || { start: now };
  s.project = path.basename(input.cwd || process.cwd());
  if (input.transcript_path) s.transcript = input.transcript_path;
  s.updated = now;

  if (event === "SessionEnd") {
    delete state.sessions[id];
  } else {
    if (event === "SessionStart") {
      s.status = "idle";
    } else if (event === "UserPromptSubmit") {
      s.status = "thinking";
      state.lastPrompt = now; // the daemon turns off after afkMinutes without one
      s.tool = s.file = null;
    } else if (event === "PreToolUse") {
      s.status = "working";
      s.tool = toolLabel(input.tool_name);
      const ti = input.tool_input || {};
      const f = ti.file_path || ti.notebook_path || ti.path;
      s.file = typeof f === "string" ? f : null;
    } else if (event === "Notification") {
      s.status = "notification";
      s.note = /permission/i.test(input.message || "") ? "permission needed" : "needs your input";
    } else if (event === "Stop") {
      s.status = "idle";
      s.tool = s.file = null;
    }
    state.sessions[id] = s;
  }

  const tmp = STATE + "." + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE);

  const config = readJSON(path.join(DIR, "config.json"), {});
  // Start only when you are present, so Claude working on alone after an AFK shutdown doesn't relaunch it.
  const present = event === "SessionStart" || event === "UserPromptSubmit";
  if (present && /^\d{15,22}$/.test(String(config.clientId)) && !daemonRunning()) startDaemon();
}

let raw = "";
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  try {
    main(JSON.parse(raw || "{}"));
  } catch {
    /* never block Claude Code */
  }
  process.exit(0);
});
