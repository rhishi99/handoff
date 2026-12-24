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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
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
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
