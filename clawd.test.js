// Run: node --test. Works in a temporary copy with a fake Discord, so your live status is untouched.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

function copy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawd-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  for (const f of ["hook.js", "daemon.js", "stats.js", "discord-ipc.js", "pidfile.js"]) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, "config.json"), '{"clientId":"123456789012345678"}');
  // Fake Discord: logs each connection and sent frame, answers the handshake unless FAKE=silent.
  fs.writeFileSync(
    path.join(dir, "fake.js"),
    `const { EventEmitter } = require("events"), fs = require("fs");
    const note = (s) => fs.appendFileSync(${JSON.stringify(path.join(dir, "sent.log"))}, s + "\\n");
    // Fake process list: claude.txt says whether Claude is open; without it the check fails.
    require("child_process").execFile = (cmd, args, opts, done) => setImmediate(() => {
      let s;
      try { s = fs.readFileSync(${JSON.stringify(path.join(dir, "claude.txt"))}, "utf8"); } catch { return done({ code: "ENOENT" }, ""); }
      const open = s === "open";
      done(process.platform === "win32" || open ? null : { code: 1 }, open ? '"claude.exe","1"' : "INFO: none");
    });
    require("net").createConnection = () => {
      const s = new EventEmitter();
      note("CONNECT");
      s.destroy = () => { if (!s.gone) setImmediate(() => s.emit("close")); s.gone = true; };
      s.write = (b) => {
        note(b.subarray(8).toString());
        if (b.readInt32LE(0) !== 0 || process.env.FAKE === "silent") return;
        const j = Buffer.from('{"evt":"READY","data":{"user":{"username":"x"}}}'), h = Buffer.alloc(8);
        h.writeInt32LE(1, 0); h.writeInt32LE(j.length, 4);
        setImmediate(() => s.emit("data", Buffer.concat([h, j])));
      };
      setImmediate(() => s.emit("connect"));
      return s;
    };`
  );
  return dir;
}
const env = (dir, extra) => ({ ...process.env, HOME: dir, USERPROFILE: dir, NODE_OPTIONS: "", ...extra });
const hook = (dir, input) =>
  new Promise((done) => {
    const p = spawn(process.execPath, [path.join(dir, "hook.js")], { env: env(dir) });
    p.on("exit", done);
    p.stdin.end(JSON.stringify({ cwd: "/x/proj", ...input }));
  });
function daemon(t, dir, extra) {
  const p = spawn(process.execPath, ["-r", path.join(dir, "fake.js"), path.join(dir, "daemon.js")], { env: env(dir, extra) });
  p.done = new Promise((r) => p.on("exit", r));
  t.after(() => (p.kill(), p.done));
  return p;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (dir, f) => fs.readFileSync(path.join(dir, f), "utf8");
async function until(fn) {
  for (let i = 0; i < 250; i++) {
    try {
      if (fn()) return;
    } catch {}
    await sleep(100);
  }
  assert.fail("timed out: " + fn);
}

test("parallel hooks lose nothing and leave no temp files", async (t) => {
  const dir = copy(t);
  const run = (n, id) => Promise.all([...Array(n)].map((_, i) => hook(dir, { hook_event_name: "PreToolUse", session_id: id(i), tool_name: "Edit" })));
  await run(20, (i) => "s" + i);
  await run(20, () => "same");
  const files = fs.readdirSync(path.join(dir, "sessions"));
  assert.equal(files.length, 21, files.join());
  for (const f of files) assert.equal(JSON.parse(read(dir, "sessions/" + f)).status, "working");
  await hook(dir, { hook_event_name: "SessionEnd", session_id: "same" });
  assert.ok(!fs.existsSync(path.join(dir, "sessions/same.json")));
  await hook(dir, { hook_event_name: "Stop", session_id: "../evil" });
  assert.ok(!fs.existsSync(path.join(dir, "evil.json")));
});

test("a turn that ends with background work still shows as working", async (t) => {
  const dir = copy(t);
  const after = async (input) => {
    await hook(dir, { session_id: "a", ...input });
    const { status, tool, note } = JSON.parse(read(dir, "sessions/a.json"));
    return [status, tool, note].filter(Boolean).join("|");
  };
  const reminder = { hook_event_name: "Notification", message: "Claude is waiting for your input" };
  const task = { id: "1", type: "shell", status: "running", description: "render" };
  assert.equal(await after({ hook_event_name: "Stop", background_tasks: [task] }), "working|Background work");
  assert.equal(await after(reminder), "working|Background work");
  assert.equal(await after({ hook_event_name: "Notification", message: "Claude needs your permission" }), "notification|Background work|permission needed");
  assert.equal(await after({ hook_event_name: "Stop", background_tasks: [] }), "idle|permission needed");
  assert.equal(await after(reminder), "notification|needs your input");
  assert.match(await after({ hook_event_name: "Stop" }), /^idle/);
});

test("a stale daemon.pid naming another live program does not count as running", (t) => {
  const dir = copy(t);
  const pid = require(path.join(dir, "pidfile.js"));
  const file = path.join(dir, "daemon.pid");
  fs.writeFileSync(file, String(process.ppid));
  assert.equal(pid.runningPid(), process.ppid);
  assert.equal(pid.claim(), false);
  fs.utimesSync(file, new Date(0), new Date(0));
  assert.equal(pid.runningPid(), 0);
  assert.equal(pid.claim(), true);
  assert.equal(pid.runningPid(), process.pid);
});

test("only one of several daemons stays, and it shows hook updates", async (t) => {
  const dir = copy(t);
  const all = [1, 2, 3, 4].map(() => daemon(t, dir));
  await until(() => all.filter((p) => p.exitCode === null).length === 1);
  await until(() => read(dir, "sent.log").includes("CONNECT"));
  await hook(dir, { hook_event_name: "UserPromptSubmit", session_id: "a" });
  await until(() => read(dir, "sent.log").includes("Thinking in proj"));
  assert.equal(read(dir, "sent.log").match(/CONNECT/g).length, 1);
  assert.equal(all.filter((p) => p.exitCode === null).length, 1);
  fs.writeFileSync(path.join(dir, "daemon.pid"), "1"); // another daemon took over
  await until(() => all.every((p) => p.exitCode !== null));
  assert.equal(read(dir, "daemon.pid"), "1");
});

test("stays on as idle after the session ends, and exits when Claude closes", async (t) => {
  const dir = copy(t);
  fs.writeFileSync(path.join(dir, "claude.txt"), "open");
  await hook(dir, { hook_event_name: "Stop", session_id: "a" });
  fs.rmSync(path.join(dir, "daemon.pid"), { force: true });
  const p = daemon(t, dir);
  await until(() => read(dir, "sent.log").includes("Idle in proj"));
  await hook(dir, { hook_event_name: "SessionEnd", session_id: "a" });
  await sleep(7000);
  assert.equal(p.exitCode, null);
  assert.ok(!read(dir, "sent.log").includes('"activity":null'));
  fs.writeFileSync(path.join(dir, "claude.txt"), "closed");
  await until(() => p.exitCode !== null);
  assert.match(read(dir, "daemon.log"), /Claude was closed/);
  assert.match(read(dir, "sent.log"), /"activity":null/);
});

test("afkMinutes waits until Claude stops working", async (t) => {
  const dir = copy(t);
  fs.writeFileSync(path.join(dir, "config.json"), '{"clientId":"123456789012345678","afkMinutes":0.02}');
  await hook(dir, { hook_event_name: "PreToolUse", session_id: "a", tool_name: "Bash" });
  const p = daemon(t, dir);
  await until(() => read(dir, "sent.log").includes("Working in proj"));
  await sleep(7000);
  assert.equal(p.exitCode, null);
  await hook(dir, { hook_event_name: "Stop", session_id: "a" });
  await until(() => p.exitCode !== null);
  assert.match(read(dir, "daemon.log"), /AFK/);
});

test("a silent Discord gets one connection at a time", async (t) => {
  const dir = copy(t);
  daemon(t, dir, { FAKE: "silent" });
  await until(() => read(dir, "sent.log").includes("CONNECT"));
  await sleep(8000);
  assert.equal(read(dir, "sent.log").match(/CONNECT/g).length, 1);
  await until(() => read(dir, "daemon.log").includes("did not answer"));
});

test("quiet sessions turn idle, old files go, compaction is not a prompt", (t) => {
  const dir = copy(t);
  const S = path.join(dir, "sessions");
  fs.mkdirSync(S);
  const tr = path.join(dir, "t.jsonl");
  const line = (o) => JSON.stringify({ type: "user", message: { role: "user", content: "hi" }, ...o }) + "\n";
  fs.writeFileSync(tr, line({}) + line({ isCompactSummary: true }));
  assert.equal(require(path.join(dir, "stats.js")).sessionStats(tr).prompts, 1);
  const { currentSession } = require(path.join(dir, "daemon.js"));
  const put = (min) => fs.writeFileSync(path.join(S, "a.json"), JSON.stringify({ status: "notification", updated: Date.now() - min * 60000 }));
  put(1);
  assert.equal(currentSession().session.status, "notification");
  put(6);
  assert.equal(currentSession().session.status, "idle");
  fs.utimesSync(path.join(S, "a.json"), new Date(0), new Date(0));
  assert.equal(currentSession().count, 0);
  assert.equal(fs.readdirSync(S).length, 0);
});
