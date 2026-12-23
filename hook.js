// Claude Code hook: records what the session is doing, and starts the presence daemon if needed.
// Wired to SessionStart, UserPromptSubmit, PreToolUse, Notification, Stop and SessionEnd
// in ~/.claude/settings.json. Must stay fast and must never fail the Claude Code action,
// so every error is swallowed.
"use strict";
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { runningPid } = require("./pidfile");

const DIR = __dirname;
const SESSIONS = path.join(DIR, "sessions"); // one file per session, so parallel hooks can't overwrite each other

// Windows briefly locks a file while another process reads or replaces it.
function retry(fn) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (i >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function readJSON(file, fallback) {
  try {
    return JSON.parse(retry(() => fs.readFileSync(file, "utf8")));
  } catch {
    return fallback;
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
  const id = String(input.session_id || "default").replace(/[^\w-]/g, "_");
  const file = path.join(SESSIONS, id + ".json");
  const now = Date.now();
  const s = readJSON(file, { start: now });
  s.project = path.basename(input.cwd || process.cwd());
  if (input.transcript_path) s.transcript = input.transcript_path;
  s.updated = now;

  if (event === "SessionEnd") {
    retry(() => fs.rmSync(file, { force: true }));
  } else {
    if (event === "SessionStart") {
      s.status = "idle";
      s.background = false;
    } else if (event === "UserPromptSubmit") {
      s.status = "thinking";
      s.lastPrompt = now; // the daemon turns off after afkMinutes without one
      s.tool = s.file = null;
      s.background = false;
    } else if (event === "PreToolUse") {
      s.status = "working";
      s.tool = toolLabel(input.tool_name);
      const ti = input.tool_input || {};
      const f = ti.file_path || ti.notebook_path || ti.path;
      s.file = typeof f === "string" ? f : null;
    } else if (event === "Notification") {
      const permission = /permission/i.test(input.message || "");
      // The "waiting for your input" reminder also fires while background work is still running.
      if (permission || !s.background) {
        s.status = "notification";
        s.note = permission ? "permission needed" : "needs your input";
      }
    } else if (event === "Stop") {
      // The turn is over, but commands or agents it left in the background may still be working.
      s.background = Array.isArray(input.background_tasks) && input.background_tasks.length > 0;
      s.status = s.background ? "working" : "idle";
      s.tool = s.background ? "Background work" : null;
      s.file = null;
    }
    fs.mkdirSync(SESSIONS, { recursive: true });
    const tmp = `${file}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(s));
    try {
      retry(() => fs.renameSync(tmp, file));
    } catch {
      fs.rmSync(tmp, { force: true });
    }
  }

  const config = readJSON(path.join(DIR, "config.json"), {});
  // Start only when you are present, so Claude working on alone after an AFK shutdown doesn't relaunch it.
  const present = event === "SessionStart" || event === "UserPromptSubmit";
  if (present && /^\d{15,22}$/.test(String(config.clientId)) && !runningPid()) startDaemon();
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
