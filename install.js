// Installs (or with --uninstall removes) the Claude Code hooks for Clawd Code presence.
// Usage: node install.js [--uninstall]      (or run setup.js for the guided setup)
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "Notification", "Stop", "SessionEnd"];
const hookPath = path.join(__dirname, "hook.js").replace(/\\/g, "/");
const command = `node "${hookPath}"`;

function settingsPath() {
  return path.join(os.homedir(), ".claude", "settings.json");
}

// Ours = a `node ".../hook.js"` hook that is this install, another copy of it (folder has
// discord-ipc.js), or a dead hook whose file no longer exists (e.g. an old, deleted install).
function isOurs(h) {
  const m = typeof h.command === "string" && /^node\s+"([^"]*hook\.js)"$/.exec(h.command.trim());
  if (!m) return false;
  if (m[1] === hookPath) return true;
  if (fs.existsSync(path.join(path.dirname(m[1]), "discord-ipc.js"))) return true;
  return !fs.existsSync(m[1]);
}

/** Add (or remove) our hooks in ~/.claude/settings.json. Returns the backup path, if any. */
function installHooks({ uninstall = false, log = console.log } = {}) {
  const file = settingsPath();
  let settings = {};
  let backup = null;
  if (fs.existsSync(file)) {
    settings = JSON.parse(fs.readFileSync(file, "utf8"));
    backup = `${file}.bak-${Date.now()}`;
    fs.copyFileSync(file, backup);
    log(`Backed up ${file} to ${path.basename(backup)}`);
  }
  settings.hooks = settings.hooks || {};

  for (const ev of EVENTS) {
    const groups = (settings.hooks[ev] || [])
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length);
    if (!uninstall) {
      const group = { hooks: [{ type: "command", command, timeout: 5 }] };
      if (ev === "PreToolUse") group.matcher = "*";
      groups.push(group);
    }
    if (groups.length) settings.hooks[ev] = groups;
    else delete settings.hooks[ev];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
  log(uninstall ? "Hooks removed." : `Hooks installed for: ${EVENTS.join(", ")}`);
  return backup;
}

module.exports = { installHooks, settingsPath, EVENTS };

if (require.main === module) {
  const uninstall = process.argv.includes("--uninstall");
  installHooks({ uninstall });
  const cfg = path.join(__dirname, "config.json");
  if (!uninstall && !fs.existsSync(cfg)) {
    fs.copyFileSync(path.join(__dirname, "config.example.json"), cfg);
    console.log("Created config.json - put your Discord Application ID in it (or run: node setup.js).");
  }
}
