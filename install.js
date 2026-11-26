// Installs (or with --uninstall removes) the Claude Code hooks for Clawd Code presence.
// Usage: node install.js [--uninstall]
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const SETTINGS = path.join(os.homedir(), ".claude", "settings.json");
const EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "Notification", "Stop", "SessionEnd"];
const hookPath = path.join(__dirname, "hook.js").replace(/\\/g, "/");
const command = `node "${hookPath}"`;
const uninstall = process.argv.includes("--uninstall");

let settings = {};
if (fs.existsSync(SETTINGS)) {
  settings = JSON.parse(fs.readFileSync(SETTINGS, "utf8"));
  const backup = `${SETTINGS}.bak-${Date.now()}`;
  fs.copyFileSync(SETTINGS, backup);
  console.log("Backed up settings to", backup);
}
settings.hooks = settings.hooks || {};

// Ours = a `node ".../hook.js"` hook whose folder also holds discord-ipc.js (any install location).
function isOurs(h) {
  const m = typeof h.command === "string" && /node\s+"([^"]*hook\.js)"/.exec(h.command);
  if (!m) return false;
  return m[1] === hookPath || fs.existsSync(path.join(path.dirname(m[1]), "discord-ipc.js"));
}

for (const ev of EVENTS) {
  // drop any previous copy of our hook (also handles a moved install folder)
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

fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2));

const cfg = path.join(__dirname, "config.json");
if (!uninstall && !fs.existsSync(cfg)) {
  fs.copyFileSync(path.join(__dirname, "config.example.json"), cfg);
  console.log("Created config.json - put your Discord Application ID in it.");
}
console.log(uninstall ? "Hooks removed." : `Hooks installed for: ${EVENTS.join(", ")}`);
