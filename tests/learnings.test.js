"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const LEARNINGS_PATH = path.join(ROOT, "skills", "learnings", "scripts", "learnings.js");
const CLI_PATH = path.join(ROOT, "scripts", "cli.js");

function makeTempDir(prefix = "handoff-learnings-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEnv(claudeDir, fakeHome) {
  return {
    HOME: fakeHome || claudeDir,
    USERPROFILE: fakeHome || claudeDir,
    CLAUDE_CONFIG_DIR: claudeDir,
  };
}

function writeJsonl(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const content =
    lines
      .map((line) => (typeof line === "string" ? line : JSON.stringify(line)))
      .join("\n") + "\n";
  fs.writeFileSync(filePath, content, "utf8");
}

function shellCall({
  id,
  name = "Bash",
  command,
  sessionId,
  timestamp = "2026-12-20T10:00:00.000Z",
  isSidechain = false,
}) {
  return {
    type: "assistant",
    sessionId,
    timestamp,
    isSidechain,
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id,
          name,
          input: { command },
        },
      ],
    },
  };
}

function toolResult({
  toolUseId,
  content,
  isError = false,
  sessionId,
  timestamp = "2026-12-20T10:00:01.000Z",
  isSidechain = false,
}) {
  return {
    type: "user",
    sessionId,
    timestamp,
    isSidechain,
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: toolUseId,
          is_error: isError,
          content,
        },
      ],
    },
  };
}

function callPair({
  id,
  name = "Bash",
  command,
  output,
  isError = false,
  sessionId,
  timestamp = "2026-12-20T10:00:00.000Z",
  isSidechain = false,
}) {
  const resultTs = new Date(Date.parse(timestamp) + 1000).toISOString();
  return [
    shellCall({ id, name, command, sessionId, timestamp, isSidechain }),
    toolResult({
      toolUseId: id,
      content: output,
      isError,
      sessionId,
      timestamp: resultTs,
      isSidechain,
    }),
  ];
}

function runLearnings(args, env = {}, scriptPath = LEARNINGS_PATH) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 15000,
  });
}

function makeFakeGhToken() {
  return ["ghp", "_", "a1b2c3d4e5f6g7h8i9j0k1l2m3n4"].join("");
}

function makeFakeApiKey() {
  return ["sk", "-proj-", "AbCdEfGhIjKlMnOpQrStUvWxYz12"].join("");
}

test("reports 3 failures in 2 sessions and omits 3 failures in 1 session", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    // Reported: 3 failures across 2 sessions (sess-a and sess-b), same shape
    writeJsonl(path.join(projects, "proj", "a.jsonl"), [
      ...callPair({
        id: "tu_1",
        command: "docker compose up",
        output: "Exit code 1\nunknown option: --bad",
        isError: true,
        sessionId: "sess-a",
        timestamp: "2026-12-20T10:00:00.000Z",
      }),
      ...callPair({
        id: "tu_2",
        command: "docker compose up",
        output: "Exit code 1\nunknown option: --bad",
        isError: true,
        sessionId: "sess-a",
        timestamp: "2026-12-20T10:01:00.000Z",
      }),
      // Candidate fix within next 3 shell commands (same program)
      ...callPair({
        id: "tu_fix",
        command: "docker compose up -d",
        output: "Started",
        isError: false,
        sessionId: "sess-a",
        timestamp: "2026-12-20T10:02:00.000Z",
      }),
      // Not reported: 3 failures all in 1 session
      ...callPair({
        id: "tu_single_1",
        command: "cargo build --bad",
        output: "unknown flag --bad",
        isError: true,
        sessionId: "sess-a",
        timestamp: "2026-12-20T10:03:00.000Z",
      }),
      ...callPair({
        id: "tu_single_2",
        command: "cargo build --bad",
        output: "unknown flag --bad",
        isError: true,
        sessionId: "sess-a",
        timestamp: "2026-12-20T10:04:00.000Z",
      }),
      ...callPair({
        id: "tu_single_3",
        command: "cargo build --bad",
        output: "unknown flag --bad",
        isError: true,
        sessionId: "sess-a",
        timestamp: "2026-12-20T10:05:00.000Z",
      }),
    ]);

    writeJsonl(path.join(projects, "proj", "b.jsonl"), [
      ...callPair({
        id: "tu_3",
        command: "docker compose up",
        output: "Exit code 1\nunknown option: --bad",
        isError: true,
        sessionId: "sess-b",
        timestamp: "2026-12-21T12:00:00.000Z",
      }),
    ]);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length, 1);
    const group = data.groups[0];
    assert.equal(group.program, "docker");
    assert.equal(group.kind, "usage");
    assert.equal(group.count, 3);
    assert.equal(group.sessions, 2);
    assert.equal(group.lastSeen, "2026-12-21");
    assert.equal(group.example, "docker compose up");
    assert.equal(group.candidateFix, "docker compose up -d");
    assert.match(group.id, /^[0-9a-f]{12}$/);

    // No session ids anywhere in JSON output
    assert.equal(res.stdout.includes("sess-a"), false);
    assert.equal(res.stdout.includes("sess-b"), false);

    // Group id is stable between scans
    const res2 = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res2.status, 0, res2.stderr);
    const data2 = JSON.parse(res2.stdout);
    assert.equal(data2.groups[0].id, group.id);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("counts the same tool call id in two files only once", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    // 2 distinct calls, where tu_dup appears in BOTH files (resumed session).
    // If deduplication failed, count would be 3 in 2 sessions and falsely reported.
    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      ...callPair({
        id: "tu_dup",
        command: "mytool --wat",
        output: "unknown option --wat",
        isError: true,
        sessionId: "sess-1",
      }),
      ...callPair({
        id: "tu_other",
        command: "mytool --wat",
        output: "unknown option --wat",
        isError: true,
        sessionId: "sess-1",
      }),
    ]);

    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...callPair({
        id: "tu_dup",
        command: "mytool --wat",
        output: "unknown option --wat",
        isError: true,
        sessionId: "sess-2",
      }),
    ]);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.groups.length, 0);

    // Also confirm when there really are 3 distinct calls across 2 sessions plus 1 duplicate, count is 3 not 4
    writeJsonl(path.join(projects, "proj", "s3.jsonl"), [
      ...callPair({
        id: "tu_third",
        command: "mytool --wat",
        output: "unknown option --wat",
        isError: true,
        sessionId: "sess-3",
      }),
      ...callPair({
        id: "tu_dup",
        command: "mytool --wat",
        output: "unknown option --wat",
        isError: true,
        sessionId: "sess-3",
      }),
    ]);

    const res2 = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res2.status, 0, res2.stderr);
    const data2 = JSON.parse(res2.stdout);
    assert.equal(data2.groups.length, 1);
    assert.equal(data2.groups[0].count, 3);
    assert.equal(data2.groups[0].sessions, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("excludes every expected-failure rule and still reports real errors", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    const lines1 = [
      // grep exit code 1, no error text -> excluded
      ...callPair({ id: "g1", command: "grep foo src/a.js", output: "Exit code 1", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "g2", command: "grep foo src/b.js", output: "Exit code 1", isError: true, sessionId: "s-1" }),
      // rg exit code 1, no error text -> excluded
      ...callPair({ id: "r1", command: "rg bar src/a.js", output: "Exit code 1\n", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "r2", command: "rg bar src/b.js", output: "Exit code 1", isError: true, sessionId: "s-1" }),
      // diff exit code 1, diff output and no error text -> excluded
      ...callPair({ id: "d1", command: "diff a.txt b.txt", output: "Exit code 1\n1c1\n< old\n---\n> new", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "d2", command: "diff c.txt d.txt", output: "Exit code 1\nFiles c.txt and d.txt differ", isError: true, sessionId: "s-1" }),
      // test exit code 1, no error text -> excluded
      ...callPair({ id: "t1", command: "test -f a.txt", output: "Exit code 1", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "t2", command: "[ -d missing ]", output: "Exit code 1", isError: true, sessionId: "s-1" }),
      // test runners reporting failing tests -> excluded
      ...callPair({
        id: "tr_node_1",
        command: "node --test tests/a.test.js",
        output: "Exit code 1\nℹ tests 4\nℹ pass 3\nℹ fail 1",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "tr_pytest_1",
        command: "pytest tests/a.py",
        output: "Exit code 1\n=== short test summary info ===\n1 failed, 2 passed in 0.4s",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "tr_npm_1",
        command: "npm test",
        output: "Exit code 1\nTests: 1 failed, 4 passed, 5 total",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "tr_go_1",
        command: "go test ./...",
        output: "Exit code 1\n--- FAIL: TestThing (0.01s)\nFAIL\texample.com/pkg\t0.02s",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "tr_cargo_1",
        command: "cargo test",
        output: "Exit code 101\ntest result: FAILED. 3 passed; 1 failed; 0 ignored",
        isError: true,
        sessionId: "s-1",
      }),
      // user declined -> excluded
      ...callPair({
        id: "u_dec_1",
        command: "rm -rf build/a",
        output: "The user doesn't want to proceed with this tool use.",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "u_dec_2",
        command: "rm -rf build/b",
        output: "The user doesn't want to proceed with this tool use.",
        isError: true,
        sessionId: "s-1",
      }),
      // user interrupted -> excluded
      ...callPair({
        id: "u_int_1",
        command: "sleep 30",
        output: "[Request interrupted by user for tool use]",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "u_int_2",
        command: "sleep 40",
        output: "[Request interrupted by user for tool use]",
        isError: true,
        sessionId: "s-1",
      }),
      // REAL error: grep with exit code 2 -> MUST be reported
      ...callPair({
        id: "g_real_1",
        command: "grep foo missing/a.txt",
        output: "Exit code 2\ngrep: missing/a.txt: No such file or directory",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "g_real_2",
        command: "grep foo missing/b.txt",
        output: "Exit code 2\ngrep: missing/b.txt: No such file or directory",
        isError: true,
        sessionId: "s-1",
      }),
      // REAL error: test runner with unknown option -> MUST be reported
      ...callPair({
        id: "pt_real_1",
        command: "pytest --nope",
        output: "Exit code 4\nERROR: usage: pytest [options]\nerror: unrecognized arguments: --nope",
        isError: true,
        sessionId: "s-1",
      }),
    ];

    const lines2 = [
      ...callPair({ id: "g3", command: "grep foo src/c.js", output: "Exit code 1", isError: true, sessionId: "s-2" }),
      ...callPair({ id: "r3", command: "rg bar src/c.js", output: "Exit code 1", isError: true, sessionId: "s-2" }),
      ...callPair({ id: "d3", command: "diff e.txt f.txt", output: "Exit code 1\n2d1\n< gone", isError: true, sessionId: "s-2" }),
      ...callPair({ id: "t3", command: "test -f c.txt", output: "Exit code 1", isError: true, sessionId: "s-2" }),
      ...callPair({
        id: "tr_node_2",
        command: "node --test tests/b.test.js",
        output: "Exit code 1\nℹ tests 2\nℹ pass 1\nℹ fail 1",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_node_3",
        command: "node --test tests/c.test.js",
        output: "Exit code 1\nℹ tests 2\nℹ pass 1\nℹ fail 1",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_pytest_2",
        command: "pytest tests/b.py",
        output: "Exit code 1\n2 failed in 0.2s",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_pytest_3",
        command: "pytest tests/c.py",
        output: "Exit code 1\n1 failed in 0.1s",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_npm_2",
        command: "npm test",
        output: "Exit code 1\nTests: 2 failed, 1 passed, 3 total",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_npm_3",
        command: "npm test",
        output: "Exit code 1\nTests: 1 failed, 2 passed, 3 total",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_go_2",
        command: "go test ./...",
        output: "Exit code 1\n--- FAIL: TestOther (0.01s)",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_go_3",
        command: "go test ./...",
        output: "Exit code 1\nFAIL\texample.com/pkg\t0.02s",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_cargo_2",
        command: "cargo test",
        output: "Exit code 101\ntest result: FAILED. 0 passed; 2 failed; 0 ignored",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "tr_cargo_3",
        command: "cargo test",
        output: "Exit code 101\ntest result: FAILED. 1 passed; 1 failed; 0 ignored",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "u_dec_3",
        command: "rm -rf build/c",
        output: "The user doesn't want to proceed with this tool use.",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "u_int_3",
        command: "sleep 50",
        output: "[Request interrupted by user for tool use]",
        isError: true,
        sessionId: "s-2",
      }),
      // REAL error: grep exit code 2 (3rd occurrence)
      ...callPair({
        id: "g_real_3",
        command: "grep foo missing/c.txt",
        output: "Exit code 2\ngrep: missing/c.txt: No such file or directory",
        isError: true,
        sessionId: "s-2",
      }),
      // REAL error: pytest usage errors (2nd & 3rd)
      ...callPair({
        id: "pt_real_2",
        command: "pytest --nope",
        output: "Exit code 4\nerror: unrecognized arguments: --nope",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "pt_real_3",
        command: "pytest --nope",
        output: "Exit code 4\nerror: unrecognized arguments: --nope",
        isError: true,
        sessionId: "s-2",
      }),
    ];

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), lines1);
    writeJsonl(path.join(projects, "proj", "s2.jsonl"), lines2);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length, 2, JSON.stringify(data.groups, null, 2));
    const keys = data.groups.map((g) => `${g.program}:${g.kind}`).sort();
    assert.deepEqual(keys, ["grep:path", "pytest:usage"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("reports a command blocked by a hook even for grep or test runners", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      ...callPair({
        id: "b1",
        command: "npm test",
        output: "PreToolUse:Bash hook error: blocked by handoff session length limit",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "b2",
        command: "npm test",
        output: "PreToolUse:Bash hook error: blocked by handoff session length limit",
        isError: true,
        sessionId: "s-1",
      }),
    ]);

    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...callPair({
        id: "b3",
        command: "npm test",
        output: "Permission to use Bash has been denied by hook",
        isError: true,
        sessionId: "s-2",
      }),
    ]);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length, 1);
    assert.equal(data.groups[0].program, "npm");
    assert.equal(data.groups[0].kind, "blocked");
    assert.equal(data.groups[0].count, 3);
    assert.equal(data.groups[0].sessions, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("redacts a secret that crosses the 200 character cut before truncating", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");
    const ghToken = makeFakeGhToken();
    const apiKey = makeFakeApiKey();
    const pad = "x".repeat(156);
    const badCmd = `curl -H "Authorization: token ${pad} ${ghToken}"`;
    const fixCmd = `curl -H "Authorization: token ${pad} ${apiKey}"`;

    // Verify both secrets actually cross the 200-character cut (197 chars + "...").
    const tokenStart = badCmd.indexOf(ghToken);
    assert.ok(tokenStart < 197 && tokenStart + ghToken.length > 200);
    const keyStart = fixCmd.indexOf(apiKey);
    assert.ok(keyStart < 197 && keyStart + apiKey.length > 200);

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      ...callPair({
        id: "sec1",
        command: badCmd,
        output: `Exit code 1\n${pad} ${ghToken} unauthorized`,
        isError: true,
        sessionId: "s-1",
        timestamp: "2026-12-20T10:00:00.000Z",
      }),
      ...callPair({
        id: "secfix",
        command: fixCmd,
        output: "ok",
        isError: false,
        sessionId: "s-1",
        timestamp: "2026-12-20T10:01:00.000Z",
      }),
      ...callPair({
        id: "sec2",
        command: badCmd,
        output: `Exit code 1\n${pad} ${ghToken} unauthorized`,
        isError: true,
        sessionId: "s-1",
        timestamp: "2026-12-20T10:02:00.000Z",
      }),
    ]);

    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...callPair({
        id: "sec3",
        command: badCmd,
        output: `Exit code 1\n${pad} ${ghToken} unauthorized`,
        isError: true,
        sessionId: "s-2",
        timestamp: "2026-12-20T11:00:00.000Z",
      }),
    ]);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length, 1);
    const g = data.groups[0];
    assert.ok(g.example.length <= 200);
    assert.ok(g.candidateFix.length <= 200);
    assert.ok(g.example.includes("[REDACTED]"));
    assert.ok(g.candidateFix.includes("[REDACTED]"));
    assert.equal(g.example.includes(ghToken.slice(0, 8)), false);
    assert.equal(g.candidateFix.includes(apiKey.slice(0, 8)), false);
    assert.equal(res.stdout.includes("ghp_"), false);
    assert.equal(res.stdout.includes("sk-proj-"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("finds repeated sequence of 3+ shapes in 3+ sessions, keeps longest, ignores trivial sequences", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    const markers = ["alpha", "beta", "gamma"];
    for (let i = 1; i <= 3; i++) {
      const sid = `sess-${i}`;
      writeJsonl(path.join(projects, "proj", `s${i}.jsonl`), [
        // Trivial sequence of 4 commands -> must be ignored
        ...callPair({ id: `triv-${i}-1`, command: "ls -la", output: "ok", sessionId: sid, timestamp: `2026-12-20T10:00:00.000Z` }),
        ...callPair({ id: `triv-${i}-2`, command: `cd /tmp/dir${i}`, output: "ok", sessionId: sid, timestamp: `2026-12-20T10:01:00.000Z` }),
        ...callPair({ id: `triv-${i}-3`, command: "echo hello", output: "ok", sessionId: sid, timestamp: `2026-12-20T10:02:00.000Z` }),
        ...callPair({ id: `triv-${i}-4`, command: "git status", output: "ok", sessionId: sid, timestamp: `2026-12-20T10:03:00.000Z` }),
        // Distinct per-session command separates the trivial block from the non-trivial workflow
        ...callPair({ id: `sep-${i}`, command: `marker-${markers[i - 1]}`, output: "ok", sessionId: sid, timestamp: `2026-12-20T10:03:30.000Z` }),
        // Non-trivial 4-step sequence with varying paths/numbers -> must report ONLY the 4-step sequence
        ...callPair({ id: `seq-${i}-1`, command: `node scripts/step1.js ${i}`, output: "ok", sessionId: sid, timestamp: `2026-12-20T10:04:00.000Z` }),
        ...callPair({ id: `seq-${i}-2`, command: `node scripts/step2.js ${i + 1}`, output: "ok", sessionId: sid, timestamp: `2026-12-20T10:05:00.000Z` }),
        ...callPair({ id: `seq-${i}-3`, command: `npm run build`, output: "ok", sessionId: sid, timestamp: `2026-12-20T10:06:00.000Z` }),
        ...callPair({ id: `seq-${i}-4`, command: `node --test`, output: "ok", sessionId: sid, timestamp: `2026-12-20T10:07:00.000Z` }),
      ]);
    }

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.sequences.length, 1, JSON.stringify(data.sequences, null, 2));
    const seq = data.sequences[0];
    assert.equal(seq.sessions, 3);
    assert.equal(seq.shapes.length, 4);
    assert.match(seq.id, /^[0-9a-f]{12}$/);
    assert.equal(res.stdout.includes("sess-1"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("skips bad lines and handles empty or missing directories", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const badDir = path.join(tmp, "bad");
    const emptyDir = path.join(tmp, "empty");
    const missingDir = path.join(tmp, "does-not-exist");
    fs.mkdirSync(emptyDir, { recursive: true });

    writeJsonl(path.join(badDir, "proj", "corrupt.jsonl"), [
      "{not valid json",
      "",
      "null",
      "42",
      '{"type":"assistant","truncated":',
      ...callPair({
        id: "ok_1",
        command: "foo --bad",
        output: "command not found: foo",
        isError: true,
        sessionId: "s-1",
      }),
    ]);

    const rBad = runLearnings(["scan", "--dir", badDir, "--json"], makeEnv(claudeDir));
    assert.equal(rBad.status, 0, rBad.stderr);
    assert.equal(JSON.parse(rBad.stdout).groups.length, 0);

    const rEmpty = runLearnings(["scan", "--dir", emptyDir, "--json"], makeEnv(claudeDir));
    assert.equal(rEmpty.status, 0, rEmpty.stderr);
    assert.deepEqual(JSON.parse(rEmpty.stdout).groups, []);
    assert.deepEqual(JSON.parse(rEmpty.stdout).sequences, []);

    const rMissing = runLearnings(["scan", "--dir", missingDir, "--json"], makeEnv(claudeDir));
    assert.equal(rMissing.status, 0, rMissing.stderr);
    assert.deepEqual(JSON.parse(rMissing.stdout).groups, []);

    // Text mode on empty dir succeeds
    const rText = runLearnings(["scan", "--dir", emptyDir], makeEnv(claudeDir));
    assert.equal(rText.status, 0, rText.stderr);
    assert.ok(rText.stdout.trim().length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("classifies error kinds, handles PowerShell, skips old files and caps at 20 groups", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    // Old file modified 45 days ago -> skipped with default --days 30
    const oldFile = path.join(projects, "proj", "old.jsonl");
    writeJsonl(oldFile, [
      ...callPair({
        id: "old1",
        command: "oldcmd",
        output: "command not found: oldcmd",
        isError: true,
        sessionId: "s-old-1",
      }),
      ...callPair({
        id: "old2",
        command: "oldcmd",
        output: "command not found: oldcmd",
        isError: true,
        sessionId: "s-old-1",
      }),
      ...callPair({
        id: "old3_a",
        command: "oldcmd",
        output: "command not found: oldcmd",
        isError: true,
        sessionId: "s-old-1",
      }),
      ...callPair({
        id: "old4_a",
        command: "oldcmd",
        output: "command not found: oldcmd",
        isError: true,
        sessionId: "s-old-1",
      }),
    ]);
    const oldTime = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, oldTime, oldTime);

    const s1 = [];
    const s2 = [];
    const kinds = [
      { cmd: "ghostcmd", out: "command not found: ghostcmd", expect: "not-found", tool: "PowerShell" },
      { cmd: "slowcmd", out: "Command timed out after 30s", expect: "timeout", tool: "Bash" },
      { cmd: "miscmd", out: "Something weird happened", expect: "other", tool: "Bash" },
    ];
    // Give each kind count 4 (3 in s1, 1 in s2) so they rank above tied count-3 cap groups.
    for (let k = 0; k < kinds.length; k++) {
      const item = kinds[k];
      s1.push(...callPair({ id: `k${k}_1`, name: item.tool, command: item.cmd, output: item.out, isError: true, sessionId: "s-1" }));
      s1.push(...callPair({ id: `k${k}_2`, name: item.tool, command: item.cmd, output: item.out, isError: true, sessionId: "s-1" }));
      s1.push(...callPair({ id: `k${k}_3`, name: item.tool, command: item.cmd, output: item.out, isError: true, sessionId: "s-1" }));
      s2.push(...callPair({ id: `k${k}_4`, name: item.tool, command: item.cmd, output: item.out, isError: true, sessionId: "s-2" }));
    }
    // Also add oldcmd once in s2 (so only if old file were read would it hit 5 across 2 sessions)
    s2.push(...callPair({ id: "old3", command: "oldcmd", output: "command not found: oldcmd", isError: true, sessionId: "s-2" }));

    // Add 22 more distinct failure groups to verify 20-group cap & frequency ordering
    for (let i = 0; i < 22; i++) {
      const repeats = i === 0 ? 5 : 2;
      for (let r = 0; r < repeats; r++) {
        s1.push(...callPair({ id: `cap_${i}_a_${r}`, command: `tool${i}`, output: "boom", isError: true, sessionId: "s-1" }));
      }
      s2.push(...callPair({ id: `cap_${i}_b`, command: `tool${i}`, output: "boom", isError: true, sessionId: "s-2" }));
    }

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), s1);
    writeJsonl(path.join(projects, "proj", "s2.jsonl"), s2);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length + data.sequences.length, 20);
    assert.equal(data.groups[0].program, "tool0");
    assert.equal(data.groups[0].count, 6);
    assert.equal(data.groups.some((g) => g.program === "oldcmd"), false);
    for (const item of kinds) {
      const g = data.groups.find((x) => x.program === item.cmd);
      assert.ok(g, `expected group for ${item.cmd}`);
      assert.equal(g.kind, item.expect);
    }

    // Confirm --days 60 picks up oldcmd (count 5 across 2 sessions, ranked #2 under the 20-group cap)
    const res60 = runLearnings(["scan", "--dir", projects, "--days", "60", "--json"], makeEnv(claudeDir));
    assert.equal(res60.status, 0, res60.stderr);
    const data60 = JSON.parse(res60.stdout);
    assert.equal(data60.groups.length + data60.sequences.length, 20);
    const oldGroup = data60.groups.find((g) => g.program === "oldcmd");
    assert.ok(oldGroup, "expected oldcmd to be included with --days 60");
    assert.equal(oldGroup.count, 5);
    assert.equal(oldGroup.sessions, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("writes state.json atomically in CLAUDE_CONFIG_DIR/handoff/lessons without examples and preserves fields", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      ...callPair({ id: "p1", command: "weirdcmd arg1", output: "boom", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "p2", command: "weirdcmd arg2", output: "boom", isError: true, sessionId: "s-1" }),
    ]);
    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...callPair({ id: "p3", command: "weirdcmd arg3", output: "boom", isError: true, sessionId: "s-2" }),
    ]);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);

    const lessonsDir = path.join(claudeDir, "handoff", "lessons");
    const statePath = path.join(lessonsDir, "state.json");
    assert.ok(fs.existsSync(statePath));
    assert.equal(fs.existsSync(path.join(projects, "handoff")), false);

    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    assert.ok(typeof state.lastScanAt === "string" && !Number.isNaN(Date.parse(state.lastScanAt)));
    assert.equal(JSON.stringify(state).includes("weirdcmd"), false);

    if (process.platform !== "win32") {
      assert.equal(fs.statSync(lessonsDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(statePath).mode & 0o777, 0o600);
    }

    // Preserve existing accepted/rejected fields
    state.accepted = [{ id: "abc123", kind: "rule", rule: "demo" }];
    state.rejected = ["def456"];
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

    const res2 = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res2.status, 0, res2.stderr);
    const state2 = JSON.parse(fs.readFileSync(statePath, "utf8"));
    assert.deepEqual(state2.accepted, state.accepted);
    assert.deepEqual(state2.rejected, state.rejected);

    // Unreadable/corrupt state.json is reported and never overwritten
    fs.writeFileSync(statePath, "{corrupt json", "utf8");
    const res3 = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(fs.readFileSync(statePath, "utf8"), "{corrupt json");
    assert.match(res3.stderr, /state\.json/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("works when copied to skills/handoff-learnings beside skills/handoff with no scripts dir", () => {
  const tmp = makeTempDir();
  try {
    const installRoot = path.join(tmp, "claude");
    const copiedLearnings = path.join(installRoot, "skills", "handoff-learnings");
    const copiedHandoff = path.join(installRoot, "skills", "handoff");
    fs.cpSync(path.join(ROOT, "skills", "learnings"), copiedLearnings, { recursive: true });
    fs.cpSync(path.join(ROOT, "skills", "handoff"), copiedHandoff, { recursive: true });

    const projects = path.join(tmp, "projects");
    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      ...callPair({ id: "c1", command: "badtool", output: "command not found: badtool", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "c2", command: "badtool", output: "command not found: badtool", isError: true, sessionId: "s-1" }),
    ]);
    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...callPair({ id: "c3", command: "badtool", output: "command not found: badtool", isError: true, sessionId: "s-2" }),
    ]);

    const scriptPath = path.join(copiedLearnings, "scripts", "learnings.js");
    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(installRoot), scriptPath);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.groups.length, 1);
    assert.equal(data.groups[0].kind, "not-found");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("cli.js forwards handoff learnings scan and --help lists learnings", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");
    fs.mkdirSync(projects, { recursive: true });

    const help = spawnSync(process.execPath, [CLI_PATH, "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /learnings/i);

    const res = spawnSync(
      process.execPath,
      [CLI_PATH, "learnings", "scan", "--dir", projects, "--json"],
      {
        cwd: ROOT,
        env: { ...process.env, ...makeEnv(claudeDir) },
        encoding: "utf8",
      }
    );
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.deepEqual(data.groups, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("reject hides failure groups and sequences from later scans, and remove restores them", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    const lines1 = [
      ...callPair({ id: "f1", command: "docker compose up --bad", output: "unknown option --bad", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "f2", command: "docker compose up --bad", output: "unknown option --bad", isError: true, sessionId: "s-1" }),
      ...callPair({ id: "q1a", command: "node a.js", output: "ok", sessionId: "s-1", timestamp: "2026-12-20T11:00:00.000Z" }),
      ...callPair({ id: "q1b", command: "node b.js", output: "ok", sessionId: "s-1", timestamp: "2026-12-20T11:01:00.000Z" }),
      ...callPair({ id: "q1c", command: "node c.js", output: "ok", sessionId: "s-1", timestamp: "2026-12-20T11:02:00.000Z" }),
    ];
    const lines2 = [
      ...callPair({ id: "f3", command: "docker compose up --bad", output: "unknown option --bad", isError: true, sessionId: "s-2" }),
      ...callPair({ id: "q2a", command: "node a.js", output: "ok", sessionId: "s-2", timestamp: "2026-12-20T11:00:00.000Z" }),
      ...callPair({ id: "q2b", command: "node b.js", output: "ok", sessionId: "s-2", timestamp: "2026-12-20T11:01:00.000Z" }),
      ...callPair({ id: "q2c", command: "node c.js", output: "ok", sessionId: "s-2", timestamp: "2026-12-20T11:02:00.000Z" }),
    ];
    const lines3 = [
      ...callPair({ id: "q3a", command: "node a.js", output: "ok", sessionId: "s-3", timestamp: "2026-12-20T11:00:00.000Z" }),
      ...callPair({ id: "q3b", command: "node b.js", output: "ok", sessionId: "s-3", timestamp: "2026-12-20T11:01:00.000Z" }),
      ...callPair({ id: "q3c", command: "node c.js", output: "ok", sessionId: "s-3", timestamp: "2026-12-20T11:02:00.000Z" }),
    ];
    writeJsonl(path.join(projects, "proj", "s1.jsonl"), lines1);
    writeJsonl(path.join(projects, "proj", "s2.jsonl"), lines2);
    writeJsonl(path.join(projects, "proj", "s3.jsonl"), lines3);

    const env = makeEnv(claudeDir);
    const initial = JSON.parse(runLearnings(["scan", "--dir", projects, "--json"], env).stdout);
    assert.equal(initial.groups.length, 1);
    assert.equal(initial.sequences.length, 1);
    const failId = initial.groups[0].id;
    const seqId = initial.sequences[0].id;

    // Reject both the failure group and the sequence
    const rej1 = runLearnings(["reject", failId], env);
    assert.equal(rej1.status, 0, rej1.stderr);
    const rej2 = runLearnings(["reject", seqId], env);
    assert.equal(rej2.status, 0, rej2.stderr);

    // Neither comes back on later scans
    const afterReject = JSON.parse(runLearnings(["scan", "--dir", projects, "--json"], env).stdout);
    assert.equal(afterReject.groups.length, 0);
    assert.equal(afterReject.sequences.length, 0);

    // list shows rejections
    const listed = JSON.parse(runLearnings(["list", "--json"], env).stdout);
    assert.deepEqual(listed.rejected.sort(), [failId, seqId].sort());

    // remove restores only the removed group
    const rem = runLearnings(["remove", failId], env);
    assert.equal(rem.status, 0, rem.stderr);
    const afterRemove = JSON.parse(runLearnings(["scan", "--dir", projects, "--json"], env).stdout);
    assert.equal(afterRemove.groups.length, 1);
    assert.equal(afterRemove.groups[0].id, failId);
    assert.equal(afterRemove.sequences.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("accept saves clean one-line rule, removes control chars, supports script/hook without running or creating, and list/remove manage state", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const env = makeEnv(claudeDir);

    // Trailing single newline is fine; embedded control chars are removed.
    const ruleFile = path.join(tmp, "rule.txt");
    fs.writeFileSync(ruleFile, "Use --dry-run\x00\x07 before\x1b applying.\n", "utf8");

    const accRule = runLearnings(
      ["accept", "rule001", "--kind", "rule", "--rule-file", ruleFile, "--program", "MyTool"],
      env
    );
    assert.equal(accRule.status, 0, accRule.stderr);

    // Accept script & hook pointing to non-existent files: must never create or execute them.
    const missingScript = path.join(tmp, "does-not-exist-script.sh");
    const missingHook = path.join(tmp, "does-not-exist-hook.js");
    const accScript = runLearnings(["accept", "scr001", "--kind", "script", "--path", missingScript], env);
    assert.equal(accScript.status, 0, accScript.stderr);
    const accHook = runLearnings(["accept", "hk001", "--kind", "hook", "--path", missingHook], env);
    assert.equal(accHook.status, 0, accHook.stderr);
    assert.equal(fs.existsSync(missingScript), false);
    assert.equal(fs.existsSync(missingHook), false);

    // list --json and text output
    const listRes = runLearnings(["list", "--json"], env);
    assert.equal(listRes.status, 0, listRes.stderr);
    const listed = JSON.parse(listRes.stdout);
    assert.equal(listed.accepted.length, 3);
    const ruleEntry = listed.accepted.find((e) => e.id === "rule001");
    assert.equal(ruleEntry.kind, "rule");
    assert.equal(ruleEntry.rule, "Use --dry-run before applying.");
    assert.equal(ruleEntry.program, "mytool");
    assert.ok(typeof ruleEntry.acceptedAt === "string" && !Number.isNaN(Date.parse(ruleEntry.acceptedAt)));
    assert.equal(listed.accepted.find((e) => e.id === "scr001").path, missingScript);
    assert.equal(listed.accepted.find((e) => e.id === "hk001").path, missingHook);

    const listText = runLearnings(["list"], env);
    assert.equal(listText.status, 0, listText.stderr);
    assert.match(listText.stdout, /rule001/);
    assert.match(listText.stdout, /scr001/);
    assert.match(listText.stdout, /hk001/);

    // File permissions on POSIX
    const lessonsDir = path.join(claudeDir, "handoff", "lessons");
    const statePath = path.join(lessonsDir, "state.json");
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(lessonsDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(statePath).mode & 0o777, 0o600);
    }

    // Rejecting a previously accepted lesson removes it from accepted
    const rejRule = runLearnings(["reject", "rule001"], env);
    assert.equal(rejRule.status, 0, rejRule.stderr);
    const afterRej = JSON.parse(runLearnings(["list", "--json"], env).stdout);
    assert.equal(afterRej.accepted.some((e) => e.id === "rule001"), false);
    assert.equal(afterRej.rejected.includes("rule001"), true);

    // remove drops accepted lesson
    const rem = runLearnings(["remove", "scr001"], env);
    assert.equal(rem.status, 0, rem.stderr);
    const afterRem = JSON.parse(runLearnings(["list", "--json"], env).stdout);
    assert.equal(afterRem.accepted.some((e) => e.id === "scr001"), false);
    assert.equal(afterRem.accepted.some((e) => e.id === "hk001"), true);

    // removing unknown id exits non-zero
    const remUnknown = runLearnings(["remove", "nope999"], env);
    assert.notEqual(remUnknown.status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("refuses rule with secret, second line, over 200 chars, empty, or total over 1500 chars", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const env = makeEnv(claudeDir);

    // Secret in rule (error must not leak the secret value)
    const secret = makeFakeGhToken();
    const secretFile = path.join(tmp, "secret.txt");
    fs.writeFileSync(secretFile, `Always pass token ${secret}\n`, "utf8");
    const rSecret = runLearnings(["accept", "sec1", "--kind", "rule", "--rule-file", secretFile], env);
    assert.notEqual(rSecret.status, 0);
    assert.match(rSecret.stderr, /secret|token/i);
    assert.equal(rSecret.stderr.includes(secret), false);

    // Secret revealed only after stripping control chars
    const splitSecret = secret.slice(0, 6) + "\x00" + secret.slice(6);
    const splitSecretFile = path.join(tmp, "split-secret.txt");
    fs.writeFileSync(splitSecretFile, `Always pass token ${splitSecret}`, "utf8");
    const rSplit = runLearnings(["accept", "sec2", "--kind", "rule", "--rule-file", splitSecretFile], env);
    assert.notEqual(rSplit.status, 0);
    assert.equal(rSplit.stderr.includes(secret), false);

    // Second line
    const multiFile = path.join(tmp, "multi.txt");
    fs.writeFileSync(multiFile, "First line\nSecond line\n", "utf8");
    const rMulti = runLearnings(["accept", "ml1", "--kind", "rule", "--rule-file", multiFile], env);
    assert.notEqual(rMulti.status, 0);
    assert.match(rMulti.stderr, /one line|single line/i);

    const crlfMultiFile = path.join(tmp, "crlf.txt");
    fs.writeFileSync(crlfMultiFile, "First line\r\nSecond line", "utf8");
    const rCrlf = runLearnings(["accept", "ml2", "--kind", "rule", "--rule-file", crlfMultiFile], env);
    assert.notEqual(rCrlf.status, 0);
    assert.match(rCrlf.stderr, /one line|single line/i);

    // Over 200 characters
    const longFile = path.join(tmp, "long.txt");
    fs.writeFileSync(longFile, "a".repeat(201), "utf8");
    const rLong = runLearnings(["accept", "ln1", "--kind", "rule", "--rule-file", longFile], env);
    assert.notEqual(rLong.status, 0);
    assert.match(rLong.stderr, /200/);

    // Empty after stripping control chars
    const emptyFile = path.join(tmp, "empty.txt");
    fs.writeFileSync(emptyFile, "\x00\x07   \n", "utf8");
    const rEmpty = runLearnings(["accept", "em1", "--kind", "rule", "--rule-file", emptyFile], env);
    assert.notEqual(rEmpty.status, 0);
    assert.match(rEmpty.stderr, /empty/i);

    // Invalid flag combinations
    assert.notEqual(runLearnings(["accept", "bad1", "--kind", "rule", "--path", "/tmp/x"], env).status, 0);
    assert.notEqual(runLearnings(["accept", "bad2", "--kind", "script", "--rule-file", longFile], env).status, 0);
    assert.notEqual(runLearnings(["accept", "bad3", "--kind", "magic", "--path", "/tmp/x"], env).status, 0);

    // Nothing invalid was written to state.json
    const statePath = path.join(claudeDir, "handoff", "lessons", "state.json");
    assert.equal(fs.existsSync(statePath), false);

    // Exactly 1500 chars across 8 rules (7 * 200 + 100) succeeds; 1501st char is refused.
    const rule200 = path.join(tmp, "r200.txt");
    fs.writeFileSync(rule200, "r".repeat(200), "utf8");
    for (let i = 1; i <= 7; i++) {
      const ok = runLearnings(["accept", `ok${i}`, "--kind", "rule", "--rule-file", rule200], env);
      assert.equal(ok.status, 0, ok.stderr);
    }
    const rule100 = path.join(tmp, "r100.txt");
    fs.writeFileSync(rule100, "x".repeat(100), "utf8");
    const ok8 = runLearnings(["accept", "ok8", "--kind", "rule", "--rule-file", rule100], env);
    assert.equal(ok8.status, 0, ok8.stderr);

    const rule101 = path.join(tmp, "r101.txt");
    fs.writeFileSync(rule101, "y".repeat(101), "utf8");
    const over = runLearnings(["accept", "ok9", "--kind", "rule", "--rule-file", rule101], env);
    assert.notEqual(over.status, 0);
    assert.match(over.stderr, /1,?500/);

    // Updating an existing rule id replaces it instead of double-counting.
    const replaceOk8 = runLearnings(["accept", "ok8", "--kind", "rule", "--rule-file", rule100], env);
    assert.equal(replaceOk8.status, 0, replaceOk8.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("broken state.json is reported and never overwritten by any command", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");
    fs.mkdirSync(projects, { recursive: true });
    const lessonsDir = path.join(claudeDir, "handoff", "lessons");
    const statePath = path.join(lessonsDir, "state.json");
    fs.mkdirSync(lessonsDir, { recursive: true });

    const ruleFile = path.join(tmp, "rule.txt");
    fs.writeFileSync(ruleFile, "Valid single line rule.", "utf8");

    const badContents = [
      "{not valid json",
      "[]",
      JSON.stringify({ version: 1, accepted: "nope", rejected: [] }),
      JSON.stringify({ version: 1, accepted: [], rejected: "nope" }),
    ];

    const env = makeEnv(claudeDir);
    for (const raw of badContents) {
      fs.writeFileSync(statePath, raw, "utf8");

      const rScan = runLearnings(["scan", "--dir", projects, "--json"], env);
      assert.match(rScan.stderr, /state\.json/i);
      assert.equal(fs.readFileSync(statePath, "utf8"), raw);

      const rList = runLearnings(["list", "--json"], env);
      assert.notEqual(rList.status, 0);
      assert.match(rList.stderr, /state\.json/i);
      assert.equal(fs.readFileSync(statePath, "utf8"), raw);

      const rAcc = runLearnings(["accept", "id1", "--kind", "rule", "--rule-file", ruleFile], env);
      assert.notEqual(rAcc.status, 0);
      assert.match(rAcc.stderr, /state\.json/i);
      assert.equal(fs.readFileSync(statePath, "utf8"), raw);

      const rRej = runLearnings(["reject", "id1"], env);
      assert.notEqual(rRej.status, 0);
      assert.match(rRej.stderr, /state\.json/i);
      assert.equal(fs.readFileSync(statePath, "utf8"), raw);

      const rRem = runLearnings(["remove", "id1"], env);
      assert.notEqual(rRem.status, 0);
      assert.match(rRem.stderr, /state\.json/i);
      assert.equal(fs.readFileSync(statePath, "utf8"), raw);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("scan shows before and after failure rates per 100 uses with fixed dates", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");
    const lessonsDir = path.join(claudeDir, "handoff", "lessons");
    const statePath = path.join(lessonsDir, "state.json");
    fs.mkdirSync(lessonsDir, { recursive: true });

    const beforeStart = Date.parse("2026-12-05T10:00:00.000Z");
    const acceptedAt = "2026-12-10T12:00:00.000Z";
    const afterStart = Date.parse("2026-12-11T10:00:00.000Z");

    const lines = [];
    let seq = 0;
    function addCalls(program, total, failures, startMs, sessionId) {
      for (let i = 0; i < total; i++) {
        seq += 1;
        const fail = i < failures;
        const ts = new Date(startMs + i * 60000).toISOString();
        lines.push(
          ...callPair({
            id: `c_${program}_${seq}`,
            command: `${program} run --arg`,
            output: fail ? "unknown option --arg" : "ok",
            isError: fail,
            sessionId,
            timestamp: ts,
          })
        );
      }
    }

    // 1. helprule: before 5/20 (25.0), after 2/25 (8.0) -> helping, no hook suggested
    //    Also leave program unset to verify scan infers it from the matching failure group id.
    addCalls("helprule", 20, 5, beforeStart, "s-1");
    addCalls("helprule", 25, 2, afterStart, "s-2");

    // 2. badrule: before 4/20 (20.0), after 5/20 (25.0) -> not helping, suggestHook = true
    addCalls("badrule", 20, 4, beforeStart, "s-1");
    addCalls("badrule", 20, 5, afterStart, "s-2");

    // 3. earlyrule: before 4/20 (20.0), after 1/19 (5.3, <20 uses) -> too early to tell
    addCalls("earlyrule", 20, 4, beforeStart, "s-1");
    addCalls("earlyrule", 19, 1, afterStart, "s-2");

    // 4. badscript: before 4/20 (20.0), after 4/20 (20.0) -> not helping, suggestHook = false (not a rule!)
    addCalls("badscript", 20, 4, beforeStart, "s-1");
    addCalls("badscript", 20, 4, afterStart, "s-2");

    writeJsonl(path.join(projects, "proj", "s.jsonl"), lines);

    const env = makeEnv(claudeDir);
    const initial = JSON.parse(runLearnings(["scan", "--dir", projects, "--json"], env).stdout);
    const helpGroup = initial.groups.find((g) => g.program === "helprule");
    assert.ok(helpGroup, "expected helprule failure group");

    fs.writeFileSync(
      statePath,
      JSON.stringify(
        {
          version: 1,
          lastScanAt: acceptedAt,
          accepted: [
            { id: helpGroup.id, kind: "rule", rule: "Use --ok with helprule.", acceptedAt },
            { id: "badrule00000", kind: "rule", rule: "Use --ok with badrule.", program: "badrule", acceptedAt },
            { id: "earlyrule000", kind: "rule", rule: "Use --ok with earlyrule.", program: "earlyrule", acceptedAt },
            { id: "badscript000", kind: "script", path: "/tmp/helper.sh", program: "badscript", acceptedAt },
          ],
          rejected: [],
        },
        null,
        2
      ),
      "utf8"
    );

    const res = runLearnings(["scan", "--dir", projects, "--json"], env);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.lessons.length, 4);
    const byId = new Map(data.lessons.map((l) => [l.id, l]));

    const lHelp = byId.get(helpGroup.id);
    assert.equal(lHelp.program, "helprule");
    assert.deepEqual(lHelp.before, { uses: 20, failures: 5, per100: 25 });
    assert.deepEqual(lHelp.after, { uses: 25, failures: 2, per100: 8 });
    assert.equal(lHelp.status, "helping");
    assert.equal(lHelp.suggestHook, false);

    const lBad = byId.get("badrule00000");
    assert.deepEqual(lBad.before, { uses: 20, failures: 4, per100: 20 });
    assert.deepEqual(lBad.after, { uses: 20, failures: 5, per100: 25 });
    assert.equal(lBad.status, "not helping");
    assert.equal(lBad.suggestHook, true);

    const lEarly = byId.get("earlyrule000");
    assert.deepEqual(lEarly.before, { uses: 20, failures: 4, per100: 20 });
    assert.deepEqual(lEarly.after, { uses: 19, failures: 1, per100: 5.3 });
    assert.equal(lEarly.status, "too early to tell");
    assert.equal(lEarly.suggestHook, false);

    const lScript = byId.get("badscript000");
    assert.deepEqual(lScript.before, { uses: 20, failures: 4, per100: 20 });
    assert.deepEqual(lScript.after, { uses: 20, failures: 4, per100: 20 });
    assert.equal(lScript.status, "not helping");
    assert.equal(lScript.suggestHook, false);

    // Check text report wording too
    const textRes = runLearnings(["scan", "--dir", projects], env);
    assert.equal(textRes.status, 0, textRes.stderr);
    assert.match(textRes.stdout, /too early to tell/);
    assert.match(textRes.stdout, /not helping/);
    assert.match(textRes.stdout, /suggest hook/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("cli.js forwards learnings accept, list, reject, and remove", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const env = { ...process.env, ...makeEnv(claudeDir) };
    const ruleFile = path.join(tmp, "rule.txt");
    fs.writeFileSync(ruleFile, "Pass --flag explicitly.\n", "utf8");

    const acc = spawnSync(
      process.execPath,
      [CLI_PATH, "learnings", "accept", "cli001", "--kind", "rule", "--rule-file", ruleFile],
      { cwd: ROOT, env, encoding: "utf8" }
    );
    assert.equal(acc.status, 0, acc.stderr);

    const list = spawnSync(process.execPath, [CLI_PATH, "learnings", "list", "--json"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.equal(list.status, 0, list.stderr);
    assert.equal(JSON.parse(list.stdout).accepted.length, 1);

    const rej = spawnSync(process.execPath, [CLI_PATH, "learnings", "reject", "cli002"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.equal(rej.status, 0, rej.stderr);

    const rem = spawnSync(process.execPath, [CLI_PATH, "learnings", "remove", "cli001"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    assert.equal(rem.status, 0, rem.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("skips leading cd, pushd, and Set-Location segments before classifying, shaping, and trivial checks", () => {
  const learnings = require(LEARNINGS_PATH);

  assert.equal(learnings.extractProgram("cd /x && grep -n foo a.js"), "grep");
  assert.equal(learnings.extractProgram('cd "/x/my dir" && grep -n foo a.js'), "grep");
  assert.equal(learnings.extractProgram("pushd '/x/a && b'; npm test"), "npm");
  assert.equal(learnings.extractProgram('Set-Location -Path "C:\\my repo"\npytest tests/a.py'), "pytest");
  assert.equal(learnings.extractProgram("cd /x && pushd /y; Set-Location z\ngrep foo bar"), "grep");
  assert.equal(learnings.extractProgram("cd;grep foo a.js"), "grep");
  assert.equal(learnings.extractProgram("cd /x"), "cd");
  assert.equal(learnings.extractProgram("cd /x;"), "cd");
  assert.equal(learnings.extractProgram("cd /x && cd /y"), "cd");

  assert.equal(learnings.normalizeCommandShape("cd /x && grep -n foo a.js"), "grep -n foo a.js");
  assert.equal(learnings.normalizeCommandShape("cd /x\nnpm test"), "npm test");
  assert.equal(learnings.isTrivialShape("cd /x && npm test"), false);
  assert.equal(learnings.isTrivialShape("cd /x && git status"), true);
  assert.equal(learnings.isTrivialShape(learnings.normalizeCommandShape("cd /x && cd /y")), true);

  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    const buildSession = (sid, idx) => [
      // cd + grep exit 1 and cd + npm test failing tests across 2 sessions -> expected failures, excluded
      ...(idx <= 2
        ? [
            ...callPair({
              id: `cg_${idx}_1`,
              command: `cd /repo/dir${idx} && grep -n foo a.js`,
              output: "Exit code 1",
              isError: true,
              sessionId: sid,
              timestamp: "2026-12-20T10:00:00.000Z",
            }),
            ...callPair({
              id: `cg_${idx}_2`,
              command: `cd "/repo/dir ${idx}" && grep -n foo a.js`,
              output: "Exit code 1",
              isError: true,
              sessionId: sid,
              timestamp: "2026-12-20T10:01:00.000Z",
            }),
            ...callPair({
              id: `ct_${idx}_1`,
              command: `cd /repo/dir${idx} && npm test`,
              output: "Exit code 1\nTests: 1 failed, 2 passed, 3 total",
              isError: true,
              sessionId: sid,
              timestamp: "2026-12-20T10:02:00.000Z",
            }),
            ...callPair({
              id: `ct_${idx}_2`,
              command: `pushd '/repo/dir ${idx}'; npm test`,
              output: "Exit code 1\nTests: 2 failed, 1 passed, 3 total",
              isError: true,
              sessionId: sid,
              timestamp: "2026-12-20T10:03:00.000Z",
            }),
            ...callPair({
              id: `sep_${idx}`,
              command: `marker-${["alpha", "beta", "gamma"][idx - 1]}`,
              output: "ok",
              sessionId: sid,
              timestamp: "2026-12-20T10:03:30.000Z",
            }),
          ]
        : []),
      // Repeated 3-step sequence wrapped in cd ... && -> must NOT be dropped as trivial
      ...callPair({
        id: `cs_${idx}_1`,
        command: `cd /repo/dir${idx} && node step1.js`,
        output: "ok",
        sessionId: sid,
        timestamp: "2026-12-20T10:04:00.000Z",
      }),
      ...callPair({
        id: `cs_${idx}_2`,
        command: `Set-Location "C:\\repo ${idx}"; node step2.js`,
        output: "ok",
        sessionId: sid,
        timestamp: "2026-12-20T10:05:00.000Z",
      }),
      ...callPair({
        id: `cs_${idx}_3`,
        command: `cd /repo/dir${idx}\nnode step3.js`,
        output: "ok",
        sessionId: sid,
        timestamp: "2026-12-20T10:06:00.000Z",
      }),
    ];

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), buildSession("s-1", 1));
    writeJsonl(path.join(projects, "proj", "s2.jsonl"), buildSession("s-2", 2));
    writeJsonl(path.join(projects, "proj", "s3.jsonl"), buildSession("s-3", 3));

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length, 0, JSON.stringify(data.groups, null, 2));
    assert.equal(data.sequences.length, 1, JSON.stringify(data.sequences, null, 2));
    assert.deepEqual(data.sequences[0].shapes, ["node step1.js", "node step2.js", "node step3.js"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("excludes test runner failing output even when it contains 'blocked by', while keeping real hook blocks", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      // Test run with failing tests whose text happens to mention "blocked by" -> excluded
      ...callPair({
        id: "tb_1",
        command: "node --test tests/guard.test.js",
        output: "Exit code 1\n✖ blocked by guard\nℹ tests 3\nℹ pass 2\nℹ fail 1",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "tb_2",
        command: "node --test tests/guard.test.js",
        output: "Exit code 1\n✖ request blocked by policy\nℹ tests 3\nℹ pass 2\nℹ fail 1",
        isError: true,
        sessionId: "s-1",
      }),
      // Real hook block with no test runner output and no plain exit code 1 -> still reported
      ...callPair({
        id: "hb_1",
        command: "npm test",
        output: "PreToolUse:Bash hook error: blocked by handoff session length limit",
        isError: true,
        sessionId: "s-1",
      }),
      ...callPair({
        id: "hb_2",
        command: "npm test",
        output: "PreToolUse:Bash hook error: blocked by handoff session length limit",
        isError: true,
        sessionId: "s-1",
      }),
    ]);

    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...callPair({
        id: "tb_3",
        command: "node --test tests/guard.test.js",
        output: "Exit code 1\n✖ blocked by guard\nℹ tests 3\nℹ pass 2\nℹ fail 1",
        isError: true,
        sessionId: "s-2",
      }),
      ...callPair({
        id: "hb_3",
        command: "npm test",
        output: "Permission to use Bash has been denied by hook",
        isError: true,
        sessionId: "s-2",
      }),
    ]);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length, 1, JSON.stringify(data.groups, null, 2));
    assert.equal(data.groups[0].program, "npm");
    assert.equal(data.groups[0].kind, "blocked");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("leaves out tool calls whose own timestamp is older than --days even in a recently modified file", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");
    const oldTs = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
    const recentTs = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      ...callPair({
        id: "old_1",
        command: "stalecli --bad",
        output: "unknown option --bad",
        isError: true,
        sessionId: "s-1",
        timestamp: oldTs,
      }),
      ...callPair({
        id: "old_2",
        command: "stalecli --bad",
        output: "unknown option --bad",
        isError: true,
        sessionId: "s-1",
        timestamp: oldTs,
      }),
      ...callPair({
        id: "new_1",
        command: "freshcli --bad",
        output: "unknown option --bad",
        isError: true,
        sessionId: "s-1",
        timestamp: recentTs,
      }),
      ...callPair({
        id: "new_2",
        command: "freshcli --bad",
        output: "unknown option --bad",
        isError: true,
        sessionId: "s-1",
        timestamp: recentTs,
      }),
    ]);

    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...callPair({
        id: "old_3",
        command: "stalecli --bad",
        output: "unknown option --bad",
        isError: true,
        sessionId: "s-2",
        timestamp: oldTs,
      }),
      ...callPair({
        id: "new_3",
        command: "freshcli --bad",
        output: "unknown option --bad",
        isError: true,
        sessionId: "s-2",
        timestamp: recentTs,
      }),
    ]);

    const res30 = runLearnings(["scan", "--dir", projects, "--days", "30", "--json"], makeEnv(claudeDir));
    assert.equal(res30.status, 0, res30.stderr);
    const data30 = JSON.parse(res30.stdout);

    assert.equal(data30.scannedCalls, 3);
    assert.deepEqual(
      data30.groups.map((g) => g.program),
      ["freshcli"]
    );

    const res60 = runLearnings(["scan", "--dir", projects, "--days", "60", "--json"], makeEnv(claudeDir));
    assert.equal(res60.status, 0, res60.stderr);
    const data60 = JSON.parse(res60.stdout);

    assert.equal(data60.scannedCalls, 6);
    assert.deepEqual(
      data60.groups.map((g) => g.program).sort(),
      ["freshcli", "stalecli"]
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("keeps tool result text in memory only when is_error is true", async () => {
  const learnings = require(LEARNINGS_PATH);
  assert.equal(typeof learnings.streamTranscriptFile, "function");

  const tmp = makeTempDir();
  try {
    const filePath = path.join(tmp, "proj", "s1.jsonl");
    const bigFileRead = "file content line\n".repeat(500);
    writeJsonl(filePath, [
      toolResult({
        toolUseId: "tu_read_ok",
        content: bigFileRead,
        isError: false,
        sessionId: "s-1",
      }),
      toolResult({
        toolUseId: "tu_bash_err",
        content: "Exit code 1\nunknown option --bad",
        isError: true,
        sessionId: "s-1",
      }),
    ]);

    const stat = fs.statSync(filePath);
    const sessionsMap = new Map();
    await learnings.streamTranscriptFile(
      { path: filePath, mtimeMs: stat.mtimeMs },
      0,
      sessionsMap,
      { value: 0 }
    );

    const session = sessionsMap.get("s:s-1");
    assert.ok(session);
    assert.equal(session.resultsById.get("tu_read_ok").output, "");
    assert.equal(session.resultsById.get("tu_read_ok").isError, false);
    assert.equal(session.resultsById.get("tu_bash_err").isError, true);
    assert.match(session.resultsById.get("tu_bash_err").output, /unknown option --bad/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("treats Claude Code empty-output and cwd-reset marker lines as no output", () => {
  const learnings = require(LEARNINGS_PATH);

  // Exact marker lines after Exit code 1 mean no output for grep, rg, and test
  assert.equal(
    learnings.isExpectedFailure(
      "grep",
      "grep foo src/a.js",
      "Exit code 1\n\n\n(Bash returned no output)"
    ),
    true
  );
  assert.equal(
    learnings.isExpectedFailure(
      "rg",
      "rg bar src/a.js",
      "Exit code 1\n(Bash completed with no output)"
    ),
    true
  );
  assert.equal(
    learnings.isExpectedFailure(
      "test",
      "test -f a.txt",
      "Exit code 1\n(Bash returned no output)\nShell cwd was reset to /tmp/repo"
    ),
    true
  );
  assert.equal(
    learnings.isExpectedFailure(
      "test",
      "[ -d missing ]",
      "Exit code 1\nShell cwd was reset to /tmp/repo"
    ),
    true
  );
  assert.equal(
    learnings.isExpectedFailure(
      "grep",
      "grep foo src/a.js",
      "Exit code 1\r\n  (Bash returned no output)  \r\n  Shell cwd was reset to C:\\repo"
    ),
    true
  );

  // Lines that only contain a marker phrase inside other output must stay
  assert.equal(
    learnings.isExpectedFailure(
      "grep",
      "grep foo src/a.js",
      "Exit code 1\nsrc/a.js:1: // (Bash returned no output)"
    ),
    false
  );
  assert.equal(
    learnings.isExpectedFailure(
      "rg",
      "rg bar src/a.js",
      "Exit code 1\n(Bash completed with no output) trailing"
    ),
    false
  );
  assert.equal(
    learnings.isExpectedFailure(
      "test",
      "test -f a.txt",
      "Exit code 1\nnote: Shell cwd was reset to /tmp/repo"
    ),
    false
  );

  // Real error text next to a marker is still counted
  assert.equal(
    learnings.isExpectedFailure(
      "grep",
      "grep foo missing.txt",
      "Exit code 1\n(Bash returned no output)\ngrep: missing.txt: No such file or directory"
    ),
    false
  );
  assert.equal(
    learnings.isExpectedFailure(
      "grep",
      "grep foo src/a.js",
      "Exit code 2\n(Bash returned no output)"
    ),
    false
  );

  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projects = path.join(tmp, "projects");

    const mk = (id, command, output, sessionId) =>
      callPair({ id, command, output, isError: true, sessionId });

    writeJsonl(path.join(projects, "proj", "s1.jsonl"), [
      ...mk("m1", "grep nope app.js", "Exit code 1\n\n\n(Bash returned no output)", "s-1"),
      ...mk("m2", "grep nope app.js", "Exit code 1\n\n\n(Bash returned no output)", "s-1"),
      ...mk("c1", "rg nope app.js", "Exit code 1\n(Bash completed with no output)\nShell cwd was reset to /repo", "s-1"),
      ...mk("c2", "rg nope app.js", "Exit code 1\n(Bash completed with no output)\nShell cwd was reset to /repo", "s-1"),
      ...mk("t1", "test -f target.txt", "Exit code 1\nShell cwd was reset to /repo", "s-1"),
      ...mk("t2", "test -f target.txt", "Exit code 1\nShell cwd was reset to /repo", "s-1"),
      // Real error next to marker -> reported
      ...mk("e1", "grep foo missing.txt", "Exit code 1\n(Bash returned no output)\ngrep: missing.txt: No such file or directory", "s-1"),
      ...mk("e2", "grep foo missing.txt", "Exit code 1\n(Bash returned no output)\ngrep: missing.txt: No such file or directory", "s-1"),
      // Marker phrase inside other output -> reported
      ...mk("p1", "grep marker notes.txt", "Exit code 1\nline: (Bash returned no output)", "s-1"),
      ...mk("p2", "grep marker notes.txt", "Exit code 1\nline: (Bash returned no output)", "s-1"),
    ]);

    writeJsonl(path.join(projects, "proj", "s2.jsonl"), [
      ...mk("m3", "grep nope app.js", "Exit code 1\n\n\n(Bash returned no output)", "s-2"),
      ...mk("c3", "rg nope app.js", "Exit code 1\n(Bash completed with no output)\nShell cwd was reset to /repo", "s-2"),
      ...mk("t3", "test -f target.txt", "Exit code 1\nShell cwd was reset to /repo", "s-2"),
      ...mk("e3", "grep foo missing.txt", "Exit code 1\n(Bash returned no output)\ngrep: missing.txt: No such file or directory", "s-2"),
      ...mk("p3", "grep marker notes.txt", "Exit code 1\nline: (Bash returned no output)", "s-2"),
    ]);

    const res = runLearnings(["scan", "--dir", projects, "--json"], makeEnv(claudeDir));
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);

    assert.equal(data.groups.length, 2, JSON.stringify(data.groups, null, 2));
    assert.deepEqual(
      data.groups.map((g) => `${g.program}:${g.kind}`).sort(),
      ["grep:other", "grep:path"]
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("scan --project reads only that project's transcripts", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const projectDir = path.join(tmp, "my_app.one");
    const encoded = path.resolve(projectDir).replace(/[^A-Za-z0-9]/g, "-");
    const fail = (id, command, sessionId) =>
      callPair({ id, command, output: "boom", isError: true, sessionId, timestamp: new Date().toISOString() });
    for (const [folder, cmd] of [[encoded, "minecmd"], [`${encoded}-other`, "othercmd"]]) {
      writeJsonl(path.join(claudeDir, "projects", folder, "s1.jsonl"), [
        ...fail(`${cmd}1`, cmd, `${cmd}-a`),
        ...fail(`${cmd}2`, cmd, `${cmd}-a`),
      ]);
      writeJsonl(path.join(claudeDir, "projects", folder, "s2.jsonl"), fail(`${cmd}3`, cmd, `${cmd}-b`));
    }

    const all = runLearnings(["scan", "--json"], makeEnv(claudeDir));
    assert.deepEqual(JSON.parse(all.stdout).groups.map((g) => g.program).sort(), ["minecmd", "othercmd"]);

    const one = runLearnings(["scan", "--project", projectDir, "--json"], makeEnv(claudeDir));
    assert.equal(one.status, 0, one.stderr);
    assert.deepEqual(JSON.parse(one.stdout).groups.map((g) => g.program), ["minecmd"]);

    const both = runLearnings(["scan", "--project", projectDir, "--dir", tmp], makeEnv(claudeDir));
    assert.equal(both.status, 1);
    assert.match(both.stderr, /--project.*--dir/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("report saves a dated file, never overwrites one, and refuses secrets, empty or oversized text", () => {
  const tmp = makeTempDir();
  try {
    const claudeDir = path.join(tmp, "claude");
    const lessonsDir = path.join(claudeDir, "handoff", "lessons");
    const draft = path.join(tmp, "draft.md");
    const save = (text) => {
      fs.writeFileSync(draft, text, "utf8");
      return runLearnings(["report", "--file", draft], makeEnv(claudeDir));
    };
    const reports = () =>
      fs.existsSync(lessonsDir) ? fs.readdirSync(lessonsDir).filter((n) => n.startsWith("report-")) : [];

    for (const bad of ["  \n", `| 1 | ${makeFakeGhToken()} |`, "x".repeat(20001)]) {
      const res = save(bad);
      assert.equal(res.status, 1);
      assert.ok(res.stderr.trim().length > 0);
      assert.deepEqual(reports(), []);
    }

    const first = save("| 1 | first |");
    assert.equal(first.status, 0, first.stderr);
    const second = save("| 1 | second |");
    assert.equal(second.status, 0, second.stderr);

    const names = reports();
    assert.equal(names.length, 2);
    for (const name of names) {
      assert.match(name, /^report-\d{4}-\d{2}-\d{2}(-\d+)?\.md$/);
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(path.join(lessonsDir, name)).mode & 0o777, 0o600);
      }
    }
    const firstPath = first.stdout.trim().replace(/^Saved /, "");
    assert.equal(fs.readFileSync(firstPath, "utf8"), "| 1 | first |\n");
    assert.equal(fs.existsSync(path.join(lessonsDir, "state.json")), false);
    assert.equal(runLearnings(["report"], makeEnv(claudeDir)).status, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
