// Tracks the running daemon in daemon.pid. The daemon refreshes the file's modified time as a heartbeat,
// so a leftover file whose PID now belongs to another program is not mistaken for the daemon.
"use strict";
const fs = require("fs");
const path = require("path");

const PIDFILE = path.join(__dirname, "daemon.pid");
const FRESH_MS = 30 * 1000; // the daemon beats every 5 s

function readPid() {
  try {
    return parseInt(fs.readFileSync(PIDFILE, "utf8"), 10) || 0;
  } catch {
    return 0;
  }
}

/** PID of the running daemon, or 0. */
function runningPid() {
  const pid = readPid();
  if (!pid) return 0;
  try {
    if (Date.now() - fs.statSync(PIDFILE).mtimeMs > FRESH_MS) return 0;
    process.kill(pid, 0);
    return pid;
  } catch {
    return 0;
  }
}

/** Become the one daemon. Returns false if another is already running. */
function claim() {
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(PIDFILE, String(process.pid), { flag: "wx" });
      return true;
    } catch (e) {
      if (e.code !== "EEXIST" || runningPid()) return false;
      release(readPid()); // left over from a crash or reboot
    }
  }
  return false;
}

/** Refresh the heartbeat. Returns false if another daemon has taken over. */
function beat() {
  if (readPid() !== process.pid) return false;
  try {
    fs.utimesSync(PIDFILE, new Date(), new Date());
  } catch {}
  return true;
}

/** Remove the file if it still belongs to this PID. */
function release(pid = process.pid) {
  try {
    if (readPid() === pid) fs.unlinkSync(PIDFILE);
  } catch {}
}

module.exports = { runningPid, claim, beat, release };
