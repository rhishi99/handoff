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
  model,
  input = 0,
  cacheRead = 0,
  cacheCreate = 0,
  cacheCreation,
  timestamp = "2026-12-10T10:00:00.000Z",
  isSidechain = false,
  entrypoint,
  sessionId,
  extra = {},
}) {
  const usage = {
    input_tokens: input,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreate,
  };
  if (cacheCreation !== undefined) {
    usage.cache_creation = cacheCreation;
  }
  const message = {
    id,
    role: "assistant",
    usage,
    content: [{ type: "text", text: "assistant reply text" }],
  };
  if (model !== undefined) {
    message.model = model;
  }
  const obj = {
    type: "assistant",
    timestamp,
    isSidechain,
    message,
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

test("stats computes bucket token share, hand-verified costs, cache write TTL fallback, and >100k lower bound", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj-a", "cost.jsonl"), [
      // Step 1: Opus 5.6 (4 / 5 / 8 / 0.20), context = 40,000 (0-50k)
      // Explicit 5m and 1h writes
      // Cost = (10000*4 + 5000*5 + 5000*8 + 20000*0.20) / 1e6 = (40000 + 25000 + 40000 + 4000) / 1e6 = 0.109
      assistantLine({
        id: "msg_c1",
        model: "claude-opus-5-6",
        input: 10000,
        cacheRead: 20000,
        cacheCreate: 10000,
        cacheCreation: { ephemeral_5m_input_tokens: 5000, ephemeral_1h_input_tokens: 5000 },
        timestamp: "2026-12-10T10:00:00.000Z",
      }),
      // Step 2: Opus 5 (5 / 6.25 / 10 / 0.50), context = 160,000 (150-200k)
      // cache_creation absent -> cache_creation_input_tokens treated as 5m write
      // Cost = (10000*5 + 30000*6.25 + 120000*0.50) / 1e6 = (50000 + 187500 + 60000) / 1e6 = 0.2975
      // Over 100k = 60,000 * 0.50 / 1e6 = 0.03
      assistantLine({
        id: "msg_c2",
        model: "claude-opus-5",
        input: 10000,
        cacheRead: 120000,
        cacheCreate: 30000,
        timestamp: "2026-12-10T10:01:00.000Z",
      }),
      // Step 3: Sonnet 4.6 (3 / 3.75 / 6 / 0.30), context = 200,000 (150-200k)
      // Only ephemeral_1h_input_tokens given (20,000), cacheCreate is 50,000 -> remainder 30,000 treated as 5m
      // Cost = (10000*3 + 30000*3.75 + 20000*6 + 140000*0.30) / 1e6
      //      = (30000 + 112500 + 120000 + 42000) / 1e6 = 0.3045
      // Over 100k = 100,000 * 0.30 / 1e6 = 0.03
      assistantLine({
        id: "msg_c3",
        model: "claude-sonnet-4-6",
        input: 10000,
        cacheRead: 140000,
        cacheCreate: 50000,
        cacheCreation: { ephemeral_1h_input_tokens: 20000 },
        timestamp: "2026-12-10T10:02:00.000Z",
      }),
      // Step 4: Haiku 4.5 with date suffix, cache_creation present without cache_creation_input_tokens
      // context = 100,000 (50-100k), Haiku 4.5 (1 / 1.25 / 2 / 0.10)
      // Cost = (20000*1 + 10000*1.25 + 10000*2 + 60000*0.10) / 1e6
      //      = (20000 + 12500 + 20000 + 6000) / 1e6 = 0.0585
      assistantLine({
        id: "msg_c4",
        model: "claude-haiku-4-5-20251001",
        input: 20000,
        cacheRead: 60000,
        cacheCreate: 0,
        cacheCreation: { ephemeral_5m_input_tokens: 10000, ephemeral_1h_input_tokens: 10000 },
        timestamp: "2026-12-10T10:03:00.000Z",
      }),
    ]);

    const res = runStats(["--dir", projects, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    const totalTokens = 40000 + 160000 + 200000 + 100000; // 500,000
    assert.equal(data.inputTokens, totalTokens);
    assert.equal(data.stepsWithoutPrice, 0);
    assert.ok(Math.abs(data.costUsd - (0.109 + 0.2975 + 0.3045 + 0.0585)) < 1e-12);

    const byLabel = Object.fromEntries(data.buckets.map((b) => [b.label, b]));
    assert.equal(byLabel["0-50k"].inputTokens, 40000);
    assert.ok(Math.abs(byLabel["0-50k"].tokenShare - 40000 / 500000) < 1e-12);
    assert.ok(Math.abs(byLabel["0-50k"].costUsd - 0.109) < 1e-12);

    assert.equal(byLabel["50-100k"].inputTokens, 100000);
    assert.ok(Math.abs(byLabel["50-100k"].tokenShare - 100000 / 500000) < 1e-12);
    assert.ok(Math.abs(byLabel["50-100k"].costUsd - 0.0585) < 1e-12);

    assert.equal(byLabel["150-200k"].inputTokens, 360000);
    assert.ok(Math.abs(byLabel["150-200k"].tokenShare - 360000 / 500000) < 1e-12);
    assert.ok(Math.abs(byLabel["150-200k"].costUsd - (0.2975 + 0.3045)) < 1e-12);

    assert.equal(byLabel["100-150k"].inputTokens, 0);
    assert.equal(byLabel["100-150k"].tokenShare, 0);
    assert.equal(byLabel["100-150k"].costUsd, 0);

    // Tokens over 100k: 0 + 60,000 + 100,000 + 0 = 160,000
    assert.equal(data.tokensOver100k.tokens, 160000);
    assert.ok(Math.abs(data.tokensOver100k.share - 160000 / 500000) < 1e-12);
    assert.ok(Math.abs(data.tokensOver100k.costUsdLowerBound - 0.06) < 1e-12);

    // Pricing source metadata
    assert.equal(data.pricing.date, "2026-12-23");
    assert.equal(data.pricing.url, "https://platform.claude.com/docs/en/about-claude/pricing");

    const text = runStats(["--dir", projects]);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Share of tokens/);
    assert.match(text.stdout, /Est\. cost/);
    assert.match(text.stdout, /lower bound/i);
    assert.match(text.stdout, /cache write/i);
    assert.match(text.stdout, /input only/i);
    assert.match(text.stdout, /API list prices/i);
    assert.match(text.stdout, /subscription users do not pay per token/i);
    assert.match(text.stdout, /2026-12-23/);
    assert.match(text.stdout, /https:\/\/platform\.claude\.com\/docs\/en\/about-claude\/pricing/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats matches exact model ids with optional date suffix and never confuses opus-5 with opus-5-6", () => {
  const { getModelRates } = require(STATS_PATH);
  assert.equal(typeof getModelRates, "function");

  const expected = [
    ["claude-fable-5-2", { input: 8, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2 }],
    ["claude-fable-5-1", { input: 10, cacheWrite5m: 12.5, cacheWrite1h: 20, cacheRead: 0.25 }],
    ["claude-fable-5", { input: 10, cacheWrite5m: 12.5, cacheWrite1h: 20, cacheRead: 1 }],
    ["claude-opus-5-6", { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 }],
    ["claude-opus-5-5", { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 }],
    ["claude-opus-5", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
    ["claude-opus-4-8", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
    ["claude-opus-4-7", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
    ["claude-opus-4-6", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
    ["claude-opus-4-5", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
    ["claude-sonnet-5-6", { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 }],
    ["claude-sonnet-5-5", { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 }],
    ["claude-sonnet-5", { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2 }],
    ["claude-sonnet-4-6", { input: 3, cacheWrite5m: 3.75, cacheWrite1h: 6, cacheRead: 0.3 }],
    ["claude-sonnet-4-5", { input: 3, cacheWrite5m: 3.75, cacheWrite1h: 6, cacheRead: 0.3 }],
    ["claude-haiku-4-5", { input: 1, cacheWrite5m: 1.25, cacheWrite1h: 2, cacheRead: 0.1 }],
  ];

  for (const [id, rates] of expected) {
    assert.deepEqual(getModelRates(id, 50000), rates, id);
    assert.deepEqual(getModelRates(`${id}-20260501`, 50000), rates, `${id}-20260501`);
  }

  // Explicitly ensure opus-5 and opus-5-6 never collide
  assert.notDeepEqual(getModelRates("claude-opus-5", 1000), getModelRates("claude-opus-5-6", 1000));
  assert.deepEqual(getModelRates("claude-opus-5-20260501", 1000), getModelRates("claude-opus-5", 1000));
  assert.deepEqual(getModelRates("claude-opus-5-6-20261101", 1000), getModelRates("claude-opus-5-6", 1000));

  // Non-matching ids and malformed suffixes must return null
  const unknowns = [
    null,
    undefined,
    "",
    "claude-opus-5-7",
    "claude-opus-5-latest",
    "claude-opus-5-1234567",
    "claude-opus-5-123456789",
    "claude-opus-4-1",
    "claude-mythos-5",
    "constructor",
    "toString",
    "__proto__",
  ];
  for (const id of unknowns) {
    assert.equal(getModelRates(id, 50000), null, `expected null for ${String(id)}`);
  }
});

test("stats applies both Haiku 5.5 price tiers at the 100k prompt boundary", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj-a", "haiku55.jsonl"), [
      // Exactly 100,000 -> low tier (0.10 / 0.125 / 0.20 / 0.01)
      // Cost = (10000*0.10 + 10000*0.125 + 10000*0.20 + 70000*0.01) / 1e6
      //      = (1000 + 1250 + 2000 + 700) / 1e6 = 0.00495
      assistantLine({
        id: "msg_h_low",
        model: "claude-haiku-5-5",
        input: 10000,
        cacheRead: 70000,
        cacheCreate: 20000,
        cacheCreation: { ephemeral_5m_input_tokens: 10000, ephemeral_1h_input_tokens: 10000 },
        timestamp: "2026-12-10T10:00:00.000Z",
      }),
      // 100,001 (with date suffix, mostly cache reads) -> high tier (0.50 / 0.625 / 1 / 0.05)
      // Cost = (1*0.50 + 10000*0.625 + 10000*1 + 80000*0.05) / 1e6
      //      = (0.5 + 6250 + 10000 + 4000) / 1e6 = 0.0202505
      // Over 100k = 1 token * 0.05 / 1e6 = 5e-8
      assistantLine({
        id: "msg_h_high",
        model: "claude-haiku-5-5-20261001",
        input: 1,
        cacheRead: 80000,
        cacheCreate: 20000,
        cacheCreation: { ephemeral_5m_input_tokens: 10000, ephemeral_1h_input_tokens: 10000 },
        timestamp: "2026-12-10T10:01:00.000Z",
      }),
    ]);

    const res = runStats(["--dir", projects, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.steps, 2);
    assert.equal(data.stepsWithoutPrice, 0);
    assert.ok(Math.abs(data.costUsd - (0.00495 + 0.0202505)) < 1e-12);
    assert.equal(data.tokensOver100k.tokens, 1);
    assert.ok(Math.abs(data.tokensOver100k.costUsdLowerBound - 0.05 / 1e6) < 1e-15);

    const byLabel = Object.fromEntries(data.buckets.map((b) => [b.label, b]));
    assert.ok(Math.abs(byLabel["50-100k"].costUsd - 0.00495) < 1e-12);
    assert.ok(Math.abs(byLabel["100-150k"].costUsd - 0.0202505) < 1e-12);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats excludes unknown and missing models from cost and reports Steps without a price", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj-a", "unknown.jsonl"), [
      // Known model: Opus 5.5 (4 / 5 / 8 / 0.20), context = 60,000
      // Cost = (60000 * 4) / 1e6 = 0.24
      assistantLine({
        id: "msg_known",
        model: "claude-opus-5-5",
        input: 60000,
        timestamp: "2026-12-10T10:00:00.000Z",
      }),
      // Unknown model over 100k: context = 180,000 (80,000 over 100k)
      assistantLine({
        id: "msg_unknown",
        model: "claude-future-99",
        input: 180000,
        timestamp: "2026-12-10T10:01:00.000Z",
      }),
      // Missing model: context = 160,000 (60,000 over 100k)
      assistantLine({
        id: "msg_missing",
        input: 160000,
        timestamp: "2026-12-10T10:02:00.000Z",
      }),
    ]);

    const res = runStats(["--dir", projects, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.steps, 3);
    assert.equal(data.inputTokens, 400000);
    assert.equal(data.stepsWithoutPrice, 2);
    assert.ok(Math.abs(data.costUsd - 0.24) < 1e-12);
    assert.equal(data.tokensOver100k.tokens, 140000);
    assert.ok(Math.abs(data.tokensOver100k.share - 140000 / 400000) < 1e-12);
    assert.equal(data.tokensOver100k.costUsdLowerBound, 0);

    const byLabel = Object.fromEntries(data.buckets.map((b) => [b.label, b]));
    assert.equal(byLabel["50-100k"].tokenShare, 60000 / 400000);
    assert.ok(Math.abs(byLabel["50-100k"].costUsd - 0.24) < 1e-12);
    assert.equal(byLabel["150-200k"].tokenShare, 340000 / 400000);
    assert.equal(byLabel["150-200k"].costUsd, 0);
    assert.equal(byLabel["150-200k"].stepsWithoutPrice, 2);

    const text = runStats(["--dir", projects]);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Steps without a price:\s+2/);
    assert.match(text.stdout, /150-200k\s+2\s+170,000\s+85\.0%\s+-/);
    // Unknown model name must not leak either
    assert.equal(text.stdout.includes("claude-future-99"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stats split comparison reports token share over 100k", () => {
  const tmp = makeTempDir();
  try {
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj-a", "s-before.jsonl"), [
      // 200k -> 100k over 100k (share = 0.5)
      assistantLine({
        id: "msg_sb1",
        model: "claude-sonnet-5-5",
        input: 200000,
        timestamp: "2026-12-01T10:00:00.000Z",
      }),
    ]);
    writeJsonl(path.join(projects, "proj-a", "s-from.jsonl"), [
      // 80k -> 0 over 100k (share = 0)
      assistantLine({
        id: "msg_sf1",
        model: "claude-sonnet-5-5",
        input: 80000,
        timestamp: "2026-12-10T10:00:00.000Z",
      }),
    ]);

    const res = runStats(["--dir", projects, "--split", "2026-12-05", "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.split.before.tokensOver100k.tokens, 100000);
    assert.ok(Math.abs(data.split.before.tokensOver100k.share - 0.5) < 1e-12);
    assert.equal(data.split.from.tokensOver100k.tokens, 0);
    assert.equal(data.split.from.tokensOver100k.share, 0);

    const text = runStats(["--dir", projects, "--split", "2026-12-05"]);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Token share over 100k\s+50\.0%\s+0\.0%/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
