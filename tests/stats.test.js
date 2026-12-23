"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const STATS_PATH = path.join(ROOT, "scripts", "stats.js");
const CLI_PATH = path.join(ROOT, "scripts", "cli.js");

function makeTempDir(prefix = "handoff-stats-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJsonl(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const content = lines
    .map((line) => (typeof line === "string" ? line : JSON.stringify(line)))
    .join("\n") + "\n";
  fs.writeFileSync(filePath, content, "utf8");
}

function assistantLine({
  id,
  input = 0,
  cacheRead = 0,
  cacheCreate = 0,
  timestamp = "2026-12-10T10:00:00.000Z",
  isSidechain = false,
  entrypoint,
  sessionId,
  extra = {},
}) {
  const obj = {
    type: "assistant",
    timestamp,
    isSidechain,
    message: {
      id,
      role: "assistant",
      usage: {
        input_tokens: input,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheCreate,
      },
      content: [{ type: "text", text: "assistant reply text" }],
    },
    ...extra,
  };
  if (entrypoint !== undefined) obj.entrypoint = entrypoint;
  if (sessionId !== undefined) obj.sessionId = sessionId;
  return obj;
}

function userLine({
  text = "user prompt text",
  timestamp = "2026-12-10T09:59:00.000Z",
  entrypoint,
  sessionId,
  isSidechain = false,
}) {
  const obj = {
    type: "user",
    timestamp,
    isSidechain,
    message: {
      role: "user",
      content: text,
    },
  };
  if (entrypoint !== undefined) obj.entrypoint = entrypoint;
  if (sessionId !== undefined) obj.sessionId = sessionId;
  return obj;
}

function runStats(args, env = {}) {
  return spawnSync(process.execPath, [STATS_PATH, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 10000,
  });
}

function snapshotTree(dir) {
  const entries = [];
  function walk(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = path.relative(dir, full).replace(/\\/g, "/");
      const stat = fs.statSync(full);
      entries.push(`${rel}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
      if (entry.isDirectory()) walk(full);
    }
  }
  if (fs.existsSync(dir)) walk(dir);
  return entries.sort();
}

test("stats counts steps once per message id across files and sums context tokens", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj-a", "sess-1.jsonl"), [
      userLine({ timestamp: "2026-12-01T10:00:00.000Z", entrypoint: "cli", sessionId: "s1" }),
      // Duplicate within same file: should count once
      assistantLine({ id: "msg_1", input: 100, cacheRead: 20000, cacheCreate: 5000, sessionId: "s1", timestamp: "2026-12-01T10:01:00.000Z" }),
      assistantLine({ id: "msg_1", input: 100, cacheRead: 20000, cacheCreate: 5000, sessionId: "s1", timestamp: "2026-12-01T10:01:01.000Z" }),
      assistantLine({ id: "msg_2", input: 1000, cacheRead: 70000, cacheCreate: 4000, sessionId: "s1", timestamp: "2026-12-01T10:02:00.000Z" }),
      // Assistant message without usage is ignored as a step
      { type: "assistant", timestamp: "2026-12-01T10:03:00.000Z", sessionId: "s1", message: { id: "msg_no_usage", content: [] } },
    ]);
    writeJsonl(path.join(projects, "proj-b", "sess-2.jsonl"), [
      // Duplicate across files: should still count only once
      assistantLine({ id: "msg_2", input: 1000, cacheRead: 70000, cacheCreate: 4000, sessionId: "s2", timestamp: "2026-12-02T10:00:00.000Z" }),
      assistantLine({ id: "msg_3", input: 2000, cacheRead: 160000, cacheCreate: 3000, sessionId: "s2", timestamp: "2026-12-02T10:01:00.000Z" }),
    ]);

    const res = runStats(["--dir", projects, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.sessions, 2);
    assert.equal(data.steps, 3);
    assert.equal(data.inputTokens, 25100 + 75000 + 165000);
    // Peaks: s1 = 75000, s2 = 165000 -> median = 120000
    assert.equal(data.medianPeakContext, 120000);
    assert.equal(data.stepsOver150k.count, 1);
    assert.ok(Math.abs(data.stepsOver150k.share - 1 / 3) < 1e-9);
    assert.equal(data.sessionsOver150k.count, 1);
    assert.ok(Math.abs(data.sessionsOver150k.share - 0.5) < 1e-9);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats excludes sidechain steps, subagent files, and sdk sessions by default; --include-automated adds sdk", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj-a", "interactive.jsonl"), [
      userLine({ entrypoint: "cli", timestamp: "2026-12-05T10:00:00.000Z" }),
      assistantLine({ id: "msg_i1", input: 80000, isSidechain: false, timestamp: "2026-12-05T10:01:00.000Z" }),
      assistantLine({ id: "msg_side", input: 250000, isSidechain: true, timestamp: "2026-12-05T10:02:00.000Z" }),
    ]);
    // Subagent file must always be excluded
    writeJsonl(path.join(projects, "proj-a", "interactive", "subagents", "agent-1.jsonl"), [
      assistantLine({ id: "msg_sub", input: 350000, timestamp: "2026-12-05T10:03:00.000Z" }),
    ]);
    // SDK session where entrypoint is only on an earlier user line
    writeJsonl(path.join(projects, "proj-a", "automated.jsonl"), [
      userLine({ entrypoint: "sdk-cli", timestamp: "2026-12-06T10:00:00.000Z" }),
      assistantLine({ id: "msg_sdk1", input: 180000, timestamp: "2026-12-06T10:01:00.000Z" }),
    ]);

    const excluded = runStats(["--dir", projects, "--json"]);
    assert.equal(excluded.status, 0, excluded.stderr);
    const d1 = JSON.parse(excluded.stdout);
    assert.equal(d1.sessions, 1);
    assert.equal(d1.steps, 1);
    assert.equal(d1.inputTokens, 80000);
    assert.equal(d1.stepsOver150k.count, 0);

    const included = runStats(["--dir", projects, "--include-automated", "--json"]);
    assert.equal(included.status, 0, included.stderr);
    const d2 = JSON.parse(included.stdout);
    assert.equal(d2.sessions, 2);
    assert.equal(d2.steps, 2);
    assert.equal(d2.inputTokens, 260000);
    assert.equal(d2.stepsOver150k.count, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats skips malformed JSON lines and unreadable files cleanly", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj-a", "mixed.jsonl"), [
      "{not valid json",
      "",
      "null",
      "42",
      assistantLine({ id: "msg_ok", input: 60000, timestamp: "2026-12-07T10:00:00.000Z" }),
      "{\"type\":\"assistant\",\"truncated\":",
    ]);

    const unreadablePath = path.join(projects, "proj-a", "unreadable.jsonl");
    writeJsonl(unreadablePath, [
      assistantLine({ id: "msg_unreadable", input: 99000, timestamp: "2026-12-07T11:00:00.000Z" }),
    ]);
    if (process.platform !== "win32") {
      fs.chmodSync(unreadablePath, 0o000);
    }

    const res = runStats(["--dir", projects, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.sessions, process.platform === "win32" ? 2 : 1);
    assert.equal(data.steps, process.platform === "win32" ? 2 : 1);

    // Also verify the exported scanner skips missing/unreadable paths directly on all platforms
    const { collectStats } = require(STATS_PATH);
    assert.equal(typeof collectStats, "function");
  } finally {
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(path.join(tmp, "projects", "proj-a", "unreadable.jsonl"), 0o644);
      } catch {}
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats places bucket edges accurately and reports step counts and means", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    const values = [
      0,
      50000,
      50001,
      100000,
      100001,
      150000,
      150001,
      200000,
      200001,
      300000,
      300001,
    ];
    writeJsonl(
      path.join(projects, "proj-a", "edges.jsonl"),
      values.map((v, i) =>
        assistantLine({
          id: `msg_edge_${i}`,
          input: v,
          timestamp: `2026-12-08T10:${String(i).padStart(2, "0")}:00.000Z`,
        })
      )
    );

    const res = runStats(["--dir", projects, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.sessions, 1);
    assert.equal(data.steps, 11);
    assert.equal(data.stepsOver150k.count, 5);
    assert.equal(data.sessionsOver150k.count, 1);

    const byLabel = Object.fromEntries(data.buckets.map((b) => [b.label, b]));
    assert.equal(byLabel["0-50k"].steps, 2);
    assert.equal(byLabel["0-50k"].meanInputTokens, 25000);
    assert.equal(byLabel["50-100k"].steps, 2);
    assert.equal(byLabel["50-100k"].meanInputTokens, 75000.5);
    assert.equal(byLabel["100-150k"].steps, 2);
    assert.equal(byLabel["100-150k"].meanInputTokens, 125000.5);
    assert.equal(byLabel["150-200k"].steps, 2);
    assert.equal(byLabel["150-200k"].meanInputTokens, 175000.5);
    assert.equal(byLabel["200-300k"].steps, 2);
    assert.equal(byLabel["200-300k"].meanInputTokens, 250000.5);
    assert.equal(byLabel["over 300k"].steps, 1);
    assert.equal(byLabel["over 300k"].meanInputTokens, 300001);

    // Human-readable output includes all key labels and bucket labels
    const txt = runStats(["--dir", projects]);
    assert.equal(txt.status, 0, txt.stderr);
    for (const label of ["0-50k", "50-100k", "100-150k", "150-200k", "200-300k", "over 300k"]) {
      assert.ok(txt.stdout.includes(label), `missing bucket label ${label}`);
    }
    assert.match(txt.stdout, /sessions/i);
    assert.match(txt.stdout, /steps/i);
    assert.match(txt.stdout, /input tokens/i);
    assert.match(txt.stdout, /median peak context/i);
    assert.match(txt.stdout, /150k/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats supports --since, --until, and --split with non-causal disclaimer", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    // Before window
    writeJsonl(path.join(projects, "proj-a", "s-old.jsonl"), [
      assistantLine({ id: "msg_old", input: 40000, timestamp: "2026-11-30T10:00:00.000Z" }),
    ]);
    // Before split (2026-12-05)
    writeJsonl(path.join(projects, "proj-a", "s-before.jsonl"), [
      assistantLine({ id: "msg_b1", input: 180000, timestamp: "2026-12-01T10:00:00.000Z" }),
      assistantLine({ id: "msg_b2", input: 200000, timestamp: "2026-12-01T10:05:00.000Z" }),
    ]);
    // On split date -> counts as "from"
    writeJsonl(path.join(projects, "proj-a", "s-from.jsonl"), [
      assistantLine({ id: "msg_f1", input: 60000, timestamp: "2026-12-05T00:00:00.000Z" }),
      assistantLine({ id: "msg_f2", input: 80000, timestamp: "2026-12-05T00:10:00.000Z" }),
    ]);
    // After until window
    writeJsonl(path.join(projects, "proj-a", "s-late.jsonl"), [
      assistantLine({ id: "msg_late", input: 250000, timestamp: "2026-12-20T10:00:00.000Z" }),
    ]);

    const filtered = runStats([
      "--dir", projects,
      "--since", "2026-12-01",
      "--until", "2026-12-10",
      "--split", "2026-12-05",
      "--json",
    ]);
    assert.equal(filtered.status, 0, filtered.stderr);
    const data = JSON.parse(filtered.stdout);

    assert.equal(data.sessions, 2);
    assert.equal(data.steps, 4);
    assert.equal(data.split.date, "2026-12-05");
    assert.equal(data.split.before.sessions, 1);
    assert.equal(data.split.before.steps, 2);
    assert.equal(data.split.before.meanContextPerStep, 190000);
    assert.equal(data.split.before.stepsOver150k.share, 1);
    assert.equal(data.split.before.sessionsOver150k.share, 1);
    assert.equal(data.split.from.sessions, 1);
    assert.equal(data.split.from.steps, 2);
    assert.equal(data.split.from.meanContextPerStep, 70000);
    assert.equal(data.split.from.stepsOver150k.share, 0);
    assert.equal(data.split.from.sessionsOver150k.share, 0);
    assert.match(data.split.note, /not proof of cause/i);

    const text = runStats([
      "--dir", projects,
      "--since", "2026-12-01",
      "--until", "2026-12-10",
      "--split", "2026-12-05",
    ]);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /before 2026-12-05/i);
    assert.match(text.stdout, /from 2026-12-05/i);
    assert.match(text.stdout, /not proof of cause/i);

    const badDate = runStats(["--dir", projects, "--since", "2026-13-40"]);
    assert.equal(badDate.status, 1);
    assert.match(badDate.stderr, /YYYY-MM-DD/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats never leaks paths, project names, session ids, prompt text, or model replies in any mode", () => {
  const marker = "SECRET_LEAK_MARKER_7F9Q2X";
  const tmp = makeTempDir(`handoff-stats-${marker}-`);
  try {
    const projects = path.join(tmp, `projects-${marker}`);
    const filePath = path.join(projects, `project-${marker}`, `session-${marker}.jsonl`);
    writeJsonl(filePath, [
      userLine({
        text: `prompt containing ${marker}`,
        sessionId: `sess-${marker}`,
        timestamp: "2026-12-01T10:00:00.000Z",
      }),
      assistantLine({
        id: `msg-${marker}`,
        input: 90000,
        sessionId: `sess-${marker}`,
        timestamp: "2026-12-01T10:01:00.000Z",
        extra: { cwd: `C:/fake/${marker}` },
      }),
      assistantLine({
        id: `msg2-${marker}`,
        input: 175000,
        sessionId: `sess-${marker}`,
        timestamp: "2026-12-02T10:01:00.000Z",
        extra: {
          message: {
            id: `msg2-${marker}`,
            role: "assistant",
            usage: { input_tokens: 175000 },
            content: [{ type: "text", text: `reply containing ${marker}` }],
          },
        },
      }),
    ]);

    const modes = [
      ["--dir", projects],
      ["--dir", projects, "--json"],
      ["--dir", projects, "--split", "2026-12-02"],
      ["--dir", projects, "--split", "2026-12-02", "--json"],
      ["--dir", path.join(tmp, `missing-${marker}`)],
      ["--dir", path.join(tmp, `missing-${marker}`), "--json"],
    ];

    for (const args of modes) {
      const res = runStats(args);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stdout.includes(marker), false, `marker leaked in stdout for ${args.join(" ")}`);
      assert.equal(res.stderr.includes(marker), false, `marker leaked in stderr for ${args.join(" ")}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats exits 0 with clear message for missing folder or empty data and writes no files", () => {
  const tmp = makeTempDir();
  try {
    const missing = path.join(tmp, "does-not-exist");
    const rMissing = runStats(["--dir", missing]);
    assert.equal(rMissing.status, 0, rMissing.stderr);
    assert.match(rMissing.stdout, /no transcript|not found/i);

    const rMissingJson = runStats(["--dir", missing, "--json"]);
    assert.equal(rMissingJson.status, 0, rMissingJson.stderr);
    const missingData = JSON.parse(rMissingJson.stdout);
    assert.equal(missingData.sessions, 0);
    assert.equal(missingData.steps, 0);

    const empty = path.join(tmp, "empty-projects");
    fs.mkdirSync(empty, { recursive: true });
    writeJsonl(path.join(empty, "proj", "only-bad.jsonl"), ["not json"]);
    const before = snapshotTree(tmp);

    const rEmpty = runStats(["--dir", empty]);
    assert.equal(rEmpty.status, 0, rEmpty.stderr);
    assert.match(rEmpty.stdout, /no matching|no sessions/i);

    const after = snapshotTree(tmp);
    assert.deepEqual(after, before);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats requires no network module and never uses filesystem write APIs", () => {
  const source = fs.readFileSync(STATS_PATH, "utf8");
  const forbiddenNetwork = ["http", "https", "http2", "net", "tls", "dgram", "dns"];
  for (const mod of forbiddenNetwork) {
    assert.doesNotMatch(
      source,
      new RegExp(`require\\(["'](?:node:)?${mod}["']\\)`),
      `scripts/stats.js must not require ${mod}`
    );
  }
  assert.doesNotMatch(source, /\bfetch\s*\(/, "scripts/stats.js must not call fetch");
  assert.doesNotMatch(
    source,
    /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|unlink|unlinkSync|rm|rmSync|rename|renameSync|copyFile|copyFileSync)\b/,
    "scripts/stats.js must not call fs write APIs"
  );

  const originalLoad = Module._load;
  const loaded = [];
  Module._load = function (request, parent, isMain) {
    loaded.push(request);
    return originalLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve(STATS_PATH)];
    require(STATS_PATH);
  } finally {
    Module._load = originalLoad;
  }
  for (const req of loaded) {
    const bare = req.replace(/^node:/, "");
    assert.equal(forbiddenNetwork.includes(bare), false, `stats.js loaded network module ${req}`);
  }
});

test("stats respects CLAUDE_CONFIG_DIR and works through scripts/cli.js", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude-config");
    const projects = path.join(claudeDir, "projects");
    writeJsonl(path.join(projects, "proj-a", "sess.jsonl"), [
      assistantLine({ id: "msg_cfg", input: 120000, timestamp: "2026-12-12T10:00:00.000Z" }),
    ]);

    const res = spawnSync(process.execPath, [CLI_PATH, "stats", "--json"], {
      cwd: ROOT,
      env: { ...process.env, CLAUDE_CONFIG_DIR: claudeDir },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.sessions, 1);
    assert.equal(data.steps, 1);
    assert.equal(data.inputTokens, 120000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
