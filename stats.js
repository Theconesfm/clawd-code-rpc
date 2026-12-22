// Reads Claude Code transcripts (~/.claude/projects/**/*.jsonl) for presence details.
// Everything stays local; nothing here touches the network.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const PROJECTS = path.join(os.homedir(), ".claude", "projects");

function isRealPrompt(e) {
  if (e.type !== "user" || e.isMeta || e.isCompactSummary || !e.message || e.message.role !== "user") return false;
  const c = e.message.content;
  if (typeof c === "string") return !c.startsWith("<"); // skip command/system wrappers
  return Array.isArray(c) && c.some((p) => p.type === "text") && !c.some((p) => p.type === "tool_result");
}

function prettyModel(id) {
  const m = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id || "");
  if (!m) return null;
  const name = m[1][0].toUpperCase() + m[1].slice(1);
  return m[3] ? `${name} ${m[2]}.${m[3]}` : `${name} ${m[2]}`;
}

function formatTokens(n) {
  if (!n) return null;
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}

// Per-session live numbers, read incrementally from the transcript file.
const live = new Map(); // path -> { offset, rest, prompts, model, tokens }
function sessionStats(file) {
  if (!file) return {};
  let st = live.get(file);
  if (!st) live.set(file, (st = { offset: 0, rest: "", prompts: 0, model: null, tokens: 0 }));
  try {
    const size = fs.statSync(file).size;
    if (size < st.offset) Object.assign(st, { offset: 0, rest: "", prompts: 0 }); // rewritten
    if (size > st.offset) {
      const fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(size - st.offset);
      fs.readSync(fd, buf, 0, buf.length, st.offset);
      fs.closeSync(fd);
      st.offset = size;
      const lines = (st.rest + buf.toString("utf8")).split("\n");
      st.rest = lines.pop();
      for (const line of lines) {
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        if (isRealPrompt(e)) st.prompts++;
        const msg = e.message;
        if (e.type === "assistant" && msg && msg.usage) {
          if (msg.model && !msg.model.startsWith("<")) st.model = msg.model;
          const u = msg.usage;
          st.tokens =
            (u.input_tokens || 0) +
            (u.cache_creation_input_tokens || 0) +
            (u.cache_read_input_tokens || 0) +
            (u.output_tokens || 0);
        }
      }
    }
  } catch {}
  return { prompts: st.prompts, model: prettyModel(st.model), tokens: formatTokens(st.tokens) };
}

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Lifetime numbers for the idle frames. Full scan, so call it rarely.
function lifetimeStats() {
  const days = new Set();
  let sessions = 0;
  let prompts = 0;
  let first = Infinity;
  let walk = [];
  try {
    walk = fs.readdirSync(PROJECTS).map((d) => path.join(PROJECTS, d));
  } catch {
    return null;
  }
  for (const dir of walk) {
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const f of files) {
      let had = false;
      let text = "";
      try {
        text = fs.readFileSync(path.join(dir, f), "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!line) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isRealPrompt(e)) continue;
        had = true;
        prompts++;
        const t = Date.parse(e.timestamp);
        if (t) {
          days.add(dayKey(t));
          first = Math.min(first, t);
        }
      }
      if (had) sessions++;
    }
  }
  // streak: consecutive days with activity, ending today (or yesterday)
  let streak = 0;
  const d = new Date();
  if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);
  while (days.has(dayKey(d))) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  const dayN = isFinite(first) ? Math.floor((Date.now() - first) / 86400000) + 1 : 1;
  return { streak, sessions, prompts, activeDays: days.size, dayN };
}

module.exports = { sessionStats, lifetimeStats };
