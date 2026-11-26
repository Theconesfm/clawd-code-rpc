// Guided setup for Clawd Code: asks only for what it needs, then installs everything.
// Usage: node setup.js        (Windows: double-click setup.cmd, macOS/Linux: ./setup.sh)
"use strict";
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn } = require("child_process");
const { DiscordIPC } = require("./discord-ipc");
const { installHooks } = require("./install");

const DIR = __dirname;
const CONFIG = path.join(DIR, "config.json");
const ASSETS = path.join(DIR, "assets");
const NO_OPEN = !!process.env.CLAWD_SETUP_NO_OPEN; // for automated tests
const PREVIEW_SECONDS = Number(process.env.CLAWD_SETUP_PREVIEW_SECONDS || 12);

const c = process.stdout.isTTY
  ? { b: (s) => `\x1b[1m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, ok: (s) => `\x1b[32m${s}\x1b[0m`, warn: (s) => `\x1b[33m${s}\x1b[0m`, bad: (s) => `\x1b[31m${s}\x1b[0m`, acc: (s) => `\x1b[36m${s}\x1b[0m` }
  : { b: (s) => s, dim: (s) => s, ok: (s) => s, warn: (s) => s, bad: (s) => s, acc: (s) => s };

// ---- input that works for both a person typing and piped answers ----
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const queue = [];
let waiting = null;
let closed = false;
rl.on("line", (l) => (waiting ? (waiting(l), (waiting = null)) : queue.push(l)));
rl.on("close", () => {
  closed = true;
  if (waiting) waiting(null);
});
function ask(question, fallback = "") {
  process.stdout.write(question + (fallback ? c.dim(` [${fallback}]`) : "") + " ");
  return new Promise((resolve) => {
    const done = (l) => {
      if (l === null) {
        console.log();
        console.log(c.bad("\nSetup cancelled (no more input)."));
        process.exit(1);
      }
      if (!process.stdin.isTTY) console.log(l);
      resolve(l.trim() || fallback);
    };
    if (queue.length) done(queue.shift());
    else if (closed) done(null);
    else waiting = done;
  });
}
async function yesNo(question, def = true) {
  for (;;) {
    const a = (await ask(`${question} ${c.dim(def ? "(Y/n)" : "(y/N)")}`)).toLowerCase();
    if (!a) return def;
    if (["y", "yes"].includes(a)) return true;
    if (["n", "no"].includes(a)) return false;
  }
}

function open(target) {
  if (NO_OPEN) return;
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", target]]
    : process.platform === "darwin" ? ["open", [target]]
    : ["xdg-open", [target]];
  try {
    spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {}
}

const step = (n, total, title) => console.log(`\n${c.acc(`[${n}/${total}]`)} ${c.b(title)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Connect to Discord with this ID. Returns "ok", "bad-id" or "no-discord".
async function checkId(id) {
  const rpc = new DiscordIPC(id);
  try {
    await rpc.connect();
    return { result: "ok", rpc };
  } catch (e) {
    rpc.close();
    if (/Invalid Client ID|4000/.test(e.message)) return { result: "bad-id" };
    return { result: "no-discord", error: e.message };
  }
}

function stopRunningDaemon() {
  try {
    const pid = parseInt(fs.readFileSync(path.join(DIR, "daemon.pid"), "utf8"), 10);
    if (pid) process.kill(pid);
  } catch {}
  try {
    fs.unlinkSync(path.join(DIR, "daemon.pid"));
  } catch {}
}

async function main() {
  const TOTAL = 5;
  console.log(c.b("\n  Clawd Code - Discord status for Claude Code"));
  console.log(c.dim("  This sets everything up. It only asks for what it needs.\n"));

  const major = parseInt(process.versions.node, 10);
  if (major < 18) {
    console.log(c.bad(`Node ${process.versions.node} is too old. Install Node 18 or newer from https://nodejs.org and run this again.`));
    process.exit(1);
  }
  const existing = fs.existsSync(CONFIG) ? JSON.parse(fs.readFileSync(CONFIG, "utf8")) : {};
  const config = { ...JSON.parse(fs.readFileSync(path.join(DIR, "config.example.json"), "utf8")), ...existing };
  if (!/^\d{15,22}$/.test(String(config.clientId))) config.clientId = "";

  // 1. Discord app
  step(1, TOTAL, "Your Discord app");
  console.log(`Discord shows your status through an app you own. It's free and takes a minute.
  1. On the page that opens, click ${c.b("New Application")}.
  2. Name it what you want the status title to be (Discord blocks "Claude", so try ${c.b("Clawd Code")}).
  3. On ${c.b("General Information")}, copy the ${c.b("Application ID")}.`);
  if (!config.clientId) open("https://discord.com/developers/applications");
  let rpc = null;
  for (;;) {
    const id = (await ask(`\nPaste your Application ID:`, config.clientId)).replace(/\s/g, "");
    if (!/^\d{15,22}$/.test(id)) {
      console.log(c.warn("That doesn't look like an Application ID. It's a long number, e.g. 1234567890123456789."));
      continue;
    }
    process.stdout.write(c.dim("Checking it with Discord... "));
    const check = await checkId(id);
    if (check.result === "ok") {
      console.log(c.ok("works."));
      config.clientId = id;
      rpc = check.rpc;
      break;
    }
    if (check.result === "bad-id") {
      console.log(c.bad("Discord says that ID is invalid. Copy it again from General Information."));
      continue;
    }
    console.log(c.warn("couldn't reach Discord."));
    console.log("Make sure the Discord desktop app is open and you're logged in.");
    if (!(await yesNo("Try again?", true))) {
      config.clientId = id;
      console.log(c.dim("Saving it unchecked. The status will connect once Discord is open."));
      break;
    }
  }

  // 2. badges
  step(2, TOTAL, "Status badges (the small coloured dot)");
  console.log(`In your app, open ${c.b("Rich Presence → Art Assets")}, click ${c.b("Add Image(s)")}, and upload the 4 images
from the folder that opens. Keep each file name (without .png) as its key:
  ${c.dim("status_working  status_thinking  status_waiting  status_idle")}
Click ${c.b("Apply")} without zooming, then ${c.b("Save Changes")}. You can skip this and do it later.`);
  if (await yesNo("Open the folder and the Art Assets page now?", true)) {
    open(ASSETS);
    open(`https://discord.com/developers/applications/${config.clientId}/rich-presence/assets`);
    await ask("Press Enter when you've uploaded them (or to skip)...");
  }

  // 3. privacy
  step(3, TOTAL, "What your status shows");
  config.showFiles = await yesNo("Show file names while Claude edits (e.g. \"Edit · server.lua\")?", config.showFiles !== false);
  const hideAll = await yesNo("Hide all project folder names (show \"a private project\")?", config.defaultProjectVisibility === "hide");
  config.defaultProjectVisibility = hideAll ? "hide" : "show";

  // 4. install
  step(4, TOTAL, "Installing");
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
  console.log(c.ok("Saved config.json"));
  installHooks({ log: (m) => console.log(c.ok(m)) });
  stopRunningDaemon(); // the next Claude Code event starts it with the new settings

  // 5. preview
  step(5, TOTAL, "Preview");
  if (rpc && rpc.ready) {
    rpc.setActivity({
      details: "Clawd Code is set up!",
      state: "Start a Claude Code session",
      timestamps: { start: Date.now() },
      assets: {
        large_image: "https://cdn.qualit.ly/clawd-working-building.gif",
        large_text: "Clawd Code",
        small_image: "status_working",
        small_text: "Working",
      },
    });
    console.log(`Check your Discord profile: it should say ${c.b("\"Clawd Code is set up!\"")} for ${PREVIEW_SECONDS} seconds.`);
    await sleep(PREVIEW_SECONDS * 1000);
    rpc.setActivity(null);
    await sleep(300);
    rpc.close();
  } else {
    console.log(c.dim("Skipped: Discord wasn't reachable. Your status will show once Discord is open."));
  }

  console.log(`\n${c.ok("Done!")} Start (or restart) Claude Code and your status appears automatically.
${c.dim("Change options any time in config.json, run this setup again, or uninstall with: node install.js --uninstall")}\n`);
  rl.close();
  process.exit(0);
}

main().catch((e) => {
  console.error(c.bad("\nSetup failed: " + e.message));
  process.exit(1);
});
