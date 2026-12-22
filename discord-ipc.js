// Minimal Discord Rich Presence client over Discord's local IPC pipe. No dependencies.
// Frame format: int32 LE opcode, int32 LE payload length, JSON payload.
"use strict";
const net = require("net");

const READY_TIMEOUT_MS = 10000;
const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };

function pipePath(i) {
  if (process.platform === "win32") return `\\\\?\\pipe\\discord-ipc-${i}`;
  const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || "/tmp";
  return `${dir.replace(/\/$/, "")}/discord-ipc-${i}`;
}

function encode(op, data) {
  const json = Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(8);
  header.writeInt32LE(op, 0);
  header.writeInt32LE(json.length, 4);
  return Buffer.concat([header, json]);
}

function tryConnect(i) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePath(i));
    sock.once("connect", () => resolve(sock));
    sock.once("error", reject);
  });
}

class DiscordIPC {
  constructor(clientId) {
    this.clientId = clientId;
    this.sock = null;
    this.ready = false;
    this.buf = Buffer.alloc(0);
    this.onClose = () => {};
    this.onError = () => {};
    this.onAck = () => {};
  }

  async connect() {
    let lastErr;
    for (let i = 0; i < 10; i++) {
      try {
        this.sock = await tryConnect(i);
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!this.sock) throw new Error("Discord is not running (no IPC pipe): " + (lastErr && lastErr.code));

    return new Promise((resolve, reject) => {
      let opened = false;
      const fail = (err) => {
        clearTimeout(timer);
        this.ready = false;
        this.sock.destroy();
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error("Discord did not answer")), READY_TIMEOUT_MS);
      this.sock.on("data", (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        while (this.buf.length >= 8) {
          const op = this.buf.readInt32LE(0);
          const len = this.buf.readInt32LE(4);
          if (this.buf.length < 8 + len) break;
          const payload = JSON.parse(this.buf.subarray(8, 8 + len).toString() || "{}");
          this.buf = this.buf.subarray(8 + len);
          if (op === OP.PING) this.sock.write(encode(OP.PONG, payload));
          else if (op === OP.CLOSE) fail(new Error("Discord closed the connection: " + JSON.stringify(payload)));
          else if (payload.evt === "READY") {
            clearTimeout(timer);
            this.ready = opened = true;
            resolve(payload.data && payload.data.user);
          } else if (payload.evt === "ERROR") {
            if (this.ready) this.onError(payload.data);
            else fail(new Error("Discord error: " + JSON.stringify(payload.data)));
          } else if (payload.cmd === "SET_ACTIVITY") {
            this.onAck(payload.data);
          }
        }
      });
      this.sock.on("close", () => {
        fail(new Error("Discord closed the connection before it was ready")); // no effect once ready
        if (opened) this.onClose();
      });
      this.sock.on("error", fail);
      this.sock.write(encode(OP.HANDSHAKE, { v: 1, client_id: this.clientId }));
    });
  }

  setActivity(activity) {
    if (!this.ready) return;
    this.sock.write(
      encode(OP.FRAME, {
        cmd: "SET_ACTIVITY",
        args: { pid: process.pid, activity: activity || null },
        nonce: `${Date.now()}-${Math.random()}`,
      })
    );
  }

  close() {
    if (this.sock) this.sock.destroy();
    this.ready = false;
  }
}

module.exports = { DiscordIPC };
