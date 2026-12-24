"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { redactSecrets } = require("../skills/handoff/scripts/check-note");

const AUTO_SAVE_HOOK = path.join(__dirname, "..", "hooks", "auto-save.js");
const RESUME_HOOK = path.join(__dirname, "..", "hooks", "resume-pointer.js");

function makeTmp(prefix = "handoff-auto-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function autoNotePathFor(configDir, projectRoot) {
  const hash = crypto.createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);
  return path.join(configDir, "handoff", "auto", `${hash}.md`);
}

function cleanEnv(configDir, extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("HANDOFF_") || k.startsWith("CLAUDE_")) {
      delete env[k];
    }
  }
  return { ...env, CLAUDE_CONFIG_DIR: configDir, ...extra };
}

function writeTranscript(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const body = lines
    .map((l) => (typeof l === "string" ? l : JSON.stringify(l)))
    .join("\n") + "\n";
  fs.writeFileSync(filePath, body, "utf8");
}

function userLine(content, opts = {}) {
  const obj = {
    type: "user",
    timestamp: opts.timestamp || "2026-12-23T10:00:00.000Z",
    message: { role: "user", content },
  };
  if (opts.isSidechain !== undefined) obj.isSidechain = opts.isSidechain;
  if (opts.isMeta !== undefined) obj.isMeta = opts.isMeta;
  return obj;
}

function assistantTextLine(text, opts = {}) {
  const obj = {
    type: "assistant",
    timestamp: opts.timestamp || "2026-12-23T10:01:00.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
    },
  };
  if (opts.isSidechain !== undefined) obj.isSidechain = opts.isSidechain;
  if (opts.isMeta !== undefined) obj.isMeta = opts.isMeta;
  return obj;
}

function assistantEditLine(toolName, filePath, opts = {}) {
  const inputKey = toolName === "NotebookEdit" ? "notebook_path" : "file_path";
  const obj = {
    type: "assistant",
    timestamp: opts.timestamp || "2026-12-23T10:00:30.000Z",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", name: toolName, input: { [inputKey]: filePath } }],
    },
  };
  if (opts.isSidechain !== undefined) obj.isSidechain = opts.isSidechain;
  return obj;
}

function runAutoSave(payload, { configDir, env = {} }) {
  const r = spawnSync(process.execPath, [AUTO_SAVE_HOOK], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    env: cleanEnv(configDir, env),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `expected exit 0, got ${r.status}: ${r.stderr}`);
  assert.equal(r.stdout, "", `auto-save must print nothing to stdout, got: ${r.stdout}`);
  assert.equal(r.stderr, "", `auto-save must print nothing to stderr, got: ${r.stderr}`);
  return r;
}

function runResume(cwd, { configDir, source, env = {} } = {}) {
  const payload = { cwd, hook_event_name: "SessionStart" };
  if (source !== undefined) payload.source = source;
  const r = spawnSync(process.execPath, [RESUME_HOOK], {
    input: JSON.stringify(payload),
    env: cleanEnv(configDir, env),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function initGitRepo(dir, branch = "main") {
  git(dir, ["init", "-b", branch]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@users.noreply.github.com"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  fs.writeFileSync(path.join(dir, "app.js"), "console.log('init');\n");
  git(dir, ["add", "app.js"]);
  git(dir, ["commit", "-m", "initial"]);
  return git(dir, ["rev-parse", "--short", "HEAD"]);
}

function snapshotDir(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) {
      out.push({ name, type: "dir", children: snapshotDir(full) });
    } else {
      out.push({ name, type: "file", content: fs.readFileSync(full, "utf8") });
    }
  }
  return out;
}

test("redactSecrets replaces all secret patterns and preserves normal text", () => {
  const pemBlock = [
    ["-----BEGIN ", "RSA ", "PRIVATE KEY", "-----"].join(""),
    "MIIEowIBAAKCAQEA1234567890",
    ["-----END ", "RSA ", "PRIVATE KEY", "-----"].join(""),
  ].join("\n");
  const awsKey = ["AK", "IA", "IOSFODNN7EXAMPLE"].join("");
  const ghToken = ["ghp", "_", "AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("");
  const ghPat = ["github_pat", "_", "11AAABBBCCC0123456789_xyzXYZ"].join("");
  const skToken = ["sk", "-", "ant-", "api03-", "AbCdEfGhIjKlMnOpQrStUvWxYz1234"].join("");
  const slackToken = ["xox", "b-", "1234567890-abcdef"].join("");
  const googleKey = ["AI", "za", "SyAbCdEfGhIjKlMnOpQrStUvWxYz0123456"].join("");
  const npmToken = ["npm", "_", "AbCdEfGhIjKlMnOpQrStUvWxYz012345"].join("");
  const hfToken = ["hf", "_", "AbCdEfGhIjKlMnOpQrStUvWxYz012345"].join("");
  const glToken = ["glpat", "-", "AbCdEfGhIjKlMnOpQrStUvWxYz012345"].join("");
  const bearerTok = ["Bearer ", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc123"].join("");

  const secrets = [pemBlock, awsKey, ghToken, ghPat, skToken, slackToken, googleKey, npmToken, hfToken, glToken, bearerTok];
  const input = `normal before\n${secrets.join(" middle ")}\nnormal after`;
  const redacted = redactSecrets(input);

  assert.ok(redacted.includes("normal before"));
  assert.ok(redacted.includes("normal after"));
  assert.ok(redacted.includes("[REDACTED]"));
  for (const s of secrets) {
    assert.equal(redacted.includes(s), false, `secret leaked: ${s.slice(0, 10)}...`);
  }
  assert.equal(redacted.includes("MIIEowIBAAKCAQEA1234567890"), false);
  assert.equal(redacted.includes("IOSFODNN7EXAMPLE"), false);
  assert.equal(redacted.includes("AbCdEfGhIjKlMnOpQrStUvWxYz"), false);
});

test("auto-save writes redacted summary outside project, respects caps, and never modifies real note", () => {
  const proj = makeTmp("handoff-as-proj-");
  const cfgDir = makeTmp("handoff-as-cfg-");
  const transcriptDir = makeTmp("handoff-as-tr-");
  try {
    const sha = initGitRepo(proj, "feat/auto");
    const realNotePath = path.join(proj, ".handoff", "CURRENT.md");
    fs.mkdirSync(path.dirname(realNotePath), { recursive: true });
    const realContent = "# Current\nOriginal real note content\n";
    fs.writeFileSync(realNotePath, realContent, "utf8");
    const oldTime = new Date("2026-12-23T09:00:00.000Z");
    fs.utimesSync(realNotePath, oldTime, oldTime);

    const beforeProj = snapshotDir(proj);

    const secretPrefix = ["ghp", "_"].join("");
    const secretTail = "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456";
    const ghToken = secretPrefix + secretTail;
    // Place secret right across the 200-char cut boundary!
    const boundaryReq = "A".repeat(194) + ghToken + " trailing";
    const replySecret = ["sk", "-", "ant-", "api03-", "AbCdEfGhIjKlMnOpQrStUvWxYz1234"].join("");
    const boundaryReply = "B".repeat(392) + replySecret + " end";

    const lines = [
      userLine("first request", { timestamp: "2026-12-23T10:00:00.000Z" }),
      userLine([{ type: "tool_result", content: "SHOULD_NOT_APPEAR_TOOL_RESULT" }], {
        timestamp: "2026-12-23T10:00:05.000Z",
      }),
      userLine("SHOULD_NOT_APPEAR_META", { isMeta: true, timestamp: "2026-12-23T10:00:06.000Z" }),
      userLine("SHOULD_NOT_APPEAR_SIDECHAIN", { isSidechain: true, timestamp: "2026-12-23T10:00:07.000Z" }),
      userLine(`second request token=${["AK", "IA", "IOSFODNN7EXAMPLE"].join("")}`, { timestamp: "2026-12-23T10:00:10.000Z" }),
      assistantEditLine("Write", path.join(proj, "src", "one.js"), { timestamp: "2026-12-23T10:00:15.000Z" }),
      assistantEditLine("Edit", path.join(proj, "src", "two.js"), { timestamp: "2026-12-23T10:00:20.000Z" }),
      assistantEditLine("MultiEdit", path.join(proj, "src", "side.js"), {
        isSidechain: true,
        timestamp: "2026-12-23T10:00:22.000Z",
      }),
      assistantTextLine("SHOULD_NOT_APPEAR_SIDECHAIN_REPLY", {
        isSidechain: true,
        timestamp: "2026-12-23T10:00:25.000Z",
      }),
      userLine(boundaryReq, { timestamp: "2026-12-23T10:00:30.000Z" }),
      assistantTextLine(boundaryReply, { timestamp: "2026-12-23T10:00:40.000Z" }),
      // 11 more edits to verify 10-file cap
      ...Array.from({ length: 10 }, (_, i) =>
        assistantEditLine("Edit", path.join(proj, "src", `f${i}.js`), {
          timestamp: `2026-12-23T10:00:${String(41 + i).padStart(2, "0")}.000Z`,
        })
      ),
    ];

    const trPath = path.join(transcriptDir, "session.jsonl");
    writeTranscript(trPath, lines);

    runAutoSave(
      {
        cwd: proj,
        hook_event_name: "SessionEnd",
        reason: "prompt_input_exit",
        transcript_path: trPath,
      },
      { configDir: cfgDir }
    );

    // Nothing in project was written or modified
    assert.deepEqual(snapshotDir(proj), beforeProj);
    assert.equal(fs.readFileSync(realNotePath, "utf8"), realContent);

    const autoPath = autoNotePathFor(cfgDir, proj);
    assert.ok(fs.existsSync(autoPath), "auto note should be created");

    if (process.platform !== "win32") {
      const mode = fs.statSync(autoPath).mode & 0o777;
      assert.equal(mode, 0o600, `expected mode 0600, got ${mode.toString(8)}`);
    }

    const text = fs.readFileSync(autoPath, "utf8");
    const outLines = text.replace(/\r?\n$/, "").split(/\r?\n/);
    assert.ok(outLines.length <= 25, `expected <= 25 lines, got ${outLines.length}`);
    assert.ok(text.length <= 2000, `expected <= 2000 chars, got ${text.length}`);

    assert.match(text, /prompt_input_exit/);
    assert.match(text, new RegExp("branch `feat/auto` at `" + sha.slice(0, 7) + "`"));
    assert.match(text, /\[REDACTED\]/);

    // No secret or cut secret prefix leaked
    assert.equal(text.includes(ghToken), false);
    assert.equal(text.includes(secretPrefix), false, "cut secret prefix must not leak");
    assert.equal(text.includes("ABCDEF"), false, "cut secret chars must not leak");
    assert.equal(text.includes(replySecret), false);
    assert.equal(text.includes(["sk", "-", "ant-"].join("")), false, "cut reply secret prefix must not leak");

    // Ignored lines excluded
    assert.doesNotMatch(text, /SHOULD_NOT_APPEAR_TOOL_RESULT/);
    assert.doesNotMatch(text, /SHOULD_NOT_APPEAR_META/);
    assert.doesNotMatch(text, /SHOULD_NOT_APPEAR_SIDECHAIN/);
    assert.doesNotMatch(text, /side\.js/);

    // At most 10 files listed
    const fileItems = outLines.filter((l) => /^- .*\.js$/.test(l));
    assert.ok(fileItems.length <= 10, `expected <= 10 files, got ${fileItems.length}`);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(transcriptDir, { recursive: true, force: true });
  }
});

test("PreCompact writes auto note and emits no stdout", () => {
  const proj = makeTmp("handoff-as-pc-");
  const cfgDir = makeTmp("handoff-as-pc-cfg-");
  const trPath = path.join(makeTmp("handoff-as-pc-tr-"), "s.jsonl");
  try {
    writeTranscript(trPath, [
      userLine("req 1"),
      userLine("req 2"),
      userLine("req 3"),
      assistantTextLine("done"),
    ]);
    runAutoSave(
      {
        cwd: proj,
        hook_event_name: "PreCompact",
        trigger: "auto",
        transcript_path: trPath,
      },
      { configDir: cfgDir }
    );
    const autoPath = autoNotePathFor(cfgDir, proj);
    assert.ok(fs.existsSync(autoPath));
    assert.match(fs.readFileSync(autoPath, "utf8"), /PreCompact.*auto/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(trPath), { recursive: true, force: true });
  }
});

test("skip rules: enabled=false, autoSave=false, sdk* entrypoint, <3 requests with no edits, real note newer", () => {
  const proj = makeTmp("handoff-as-skip-");
  const cfgDir = makeTmp("handoff-as-skip-cfg-");
  const trDir = makeTmp("handoff-as-skip-tr-");
  try {
    const trFull = path.join(trDir, "full.jsonl");
    writeTranscript(trFull, [
      userLine("r1", { timestamp: "2026-12-23T10:00:00.000Z" }),
      userLine("r2", { timestamp: "2026-12-23T10:00:10.000Z" }),
      assistantEditLine("Edit", path.join(proj, "src", "app.js"), { timestamp: "2026-12-23T10:00:20.000Z" }),
      assistantTextLine("reply", { timestamp: "2026-12-23T10:00:30.000Z" }),
    ]);

    const trFew = path.join(trDir, "few.jsonl");
    writeTranscript(trFew, [
      userLine("r1", { timestamp: "2026-12-23T10:00:00.000Z" }),
      userLine("r2", { timestamp: "2026-12-23T10:00:10.000Z" }),
      assistantTextLine("reply", { timestamp: "2026-12-23T10:00:20.000Z" }),
    ]);

    const autoPath = autoNotePathFor(cfgDir, proj);
    const basePayload = { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trFull };

    // 1. enabled=false
    runAutoSave(basePayload, { configDir: cfgDir, env: { HANDOFF_ENABLED: "false" } });
    assert.equal(fs.existsSync(autoPath), false);

    // 2. autoSave=false
    runAutoSave(basePayload, { configDir: cfgDir, env: { HANDOFF_AUTO_SAVE: "false" } });
    assert.equal(fs.existsSync(autoPath), false);

    // 3. sdk* headless entrypoint
    runAutoSave(basePayload, { configDir: cfgDir, env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } });
    assert.equal(fs.existsSync(autoPath), false);

    // 4. no edits and fewer than 3 user requests
    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trFew },
      { configDir: cfgDir }
    );
    assert.equal(fs.existsSync(autoPath), false);

    // 5. real note newer than last edit outside handoff folder
    const realNote = path.join(proj, ".handoff", "CURRENT.md");
    fs.mkdirSync(path.dirname(realNote), { recursive: true });
    fs.writeFileSync(realNote, "# Current\n", "utf8");
    const newer = new Date("2026-12-23T10:01:00.000Z");
    fs.utimesSync(realNote, newer, newer);

    const trWithHandoffEdit = path.join(trDir, "handoff-edit.jsonl");
    writeTranscript(trWithHandoffEdit, [
      userLine("r1", { timestamp: "2026-12-23T10:00:00.000Z" }),
      assistantEditLine("Edit", path.join(proj, "src", "app.js"), { timestamp: "2026-12-23T10:00:20.000Z" }),
      assistantEditLine("Write", realNote, { timestamp: "2026-12-23T10:02:00.000Z" }),
      assistantTextLine("updated handoff", { timestamp: "2026-12-23T10:02:05.000Z" }),
    ]);
    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trWithHandoffEdit },
      { configDir: cfgDir }
    );
    assert.equal(fs.existsSync(autoPath), false);

    // 6. no edits, 3 requests, real note newer than last request
    const trNoEdits = path.join(trDir, "no-edits.jsonl");
    writeTranscript(trNoEdits, [
      userLine("r1", { timestamp: "2026-12-23T10:00:00.000Z" }),
      userLine("r2", { timestamp: "2026-12-23T10:00:10.000Z" }),
      userLine("r3", { timestamp: "2026-12-23T10:00:20.000Z" }),
      assistantTextLine("ok", { timestamp: "2026-12-23T10:00:25.000Z" }),
    ]);
    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trNoEdits },
      { configDir: cfgDir }
    );
    assert.equal(fs.existsSync(autoPath), false);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});

test("deletes auto notes older than 14 days when saving", () => {
  const proj = makeTmp("handoff-as-ttl-");
  const cfgDir = makeTmp("handoff-as-ttl-cfg-");
  const trPath = path.join(makeTmp("handoff-as-ttl-tr-"), "s.jsonl");
  try {
    const autoDir = path.join(cfgDir, "handoff", "auto");
    fs.mkdirSync(autoDir, { recursive: true });
    const oldFile = path.join(autoDir, "0000000000000000.md");
    const recentFile = path.join(autoDir, "1111111111111111.md");
    fs.writeFileSync(oldFile, "old note\n", "utf8");
    fs.writeFileSync(recentFile, "recent note\n", "utf8");
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, fifteenDaysAgo, fifteenDaysAgo);

    writeTranscript(trPath, [
      userLine("r1"),
      userLine("r2"),
      userLine("r3"),
      assistantTextLine("ok"),
    ]);
    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trPath },
      { configDir: cfgDir }
    );
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(recentFile), true);
    assert.equal(fs.existsSync(autoNotePathFor(cfgDir, proj)), true);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(trPath), { recursive: true, force: true });
  }
});

test("handles malformed transcript, bad stdin, and missing transcript silently", () => {
  const proj = makeTmp("handoff-as-bad-");
  const cfgDir = makeTmp("handoff-as-bad-cfg-");
  const trPath = path.join(makeTmp("handoff-as-bad-tr-"), "bad.jsonl");
  try {
    runAutoSave("{not json", { configDir: cfgDir });
    runAutoSave("null", { configDir: cfgDir });
    runAutoSave("[]", { configDir: cfgDir });
    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", transcript_path: path.join(proj, "missing.jsonl") },
      { configDir: cfgDir }
    );

    fs.writeFileSync(
      trPath,
      [
        "{broken",
        "null",
        "42",
        JSON.stringify(userLine("ok 1")),
        "{also broken",
        JSON.stringify(userLine("ok 2")),
        JSON.stringify(userLine("ok 3")),
        JSON.stringify(assistantTextLine("done")),
      ].join("\n") + "\n",
      "utf8"
    );
    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trPath },
      { configDir: cfgDir }
    );
    const autoPath = autoNotePathFor(cfgDir, proj);
    assert.ok(fs.existsSync(autoPath));
    assert.match(fs.readFileSync(autoPath, "utf8"), /ok 3/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(trPath), { recursive: true, force: true });
  }
});

test("reads git branch and commit from worktree .git file and detached HEAD and packed-refs", () => {
  const mainRepo = makeTmp("handoff-as-git-");
  const worktree = path.join(makeTmp("handoff-as-wt-"), "wt");
  const cfgDir = makeTmp("handoff-as-git-cfg-");
  const trPath = path.join(makeTmp("handoff-as-git-tr-"), "s.jsonl");
  try {
    const sha = initGitRepo(mainRepo, "main");
    // Pack refs so loose ref is gone
    git(mainRepo, ["pack-refs", "--all", "--prune"]);

    writeTranscript(trPath, [
      userLine("r1"),
      userLine("r2"),
      userLine("r3"),
      assistantTextLine("ok"),
    ]);

    // 1. packed-refs on main repo
    runAutoSave(
      { cwd: mainRepo, hook_event_name: "SessionEnd", reason: "other", transcript_path: trPath },
      { configDir: cfgDir }
    );
    assert.match(
      fs.readFileSync(autoNotePathFor(cfgDir, mainRepo), "utf8"),
      new RegExp("branch `main` at `" + sha.slice(0, 7) + "`")
    );

    // 2. worktree .git file
    git(mainRepo, ["worktree", "add", "-b", "wt-branch", worktree]);
    assert.ok(fs.statSync(path.join(worktree, ".git")).isFile());
    runAutoSave(
      { cwd: worktree, hook_event_name: "SessionEnd", reason: "other", transcript_path: trPath },
      { configDir: cfgDir }
    );
    assert.match(
      fs.readFileSync(autoNotePathFor(cfgDir, worktree), "utf8"),
      new RegExp("branch `wt-branch` at `" + sha.slice(0, 7) + "`")
    );

    // 3. detached HEAD
    git(mainRepo, ["checkout", "--detach", sha]);
    runAutoSave(
      { cwd: mainRepo, hook_event_name: "SessionEnd", reason: "other", transcript_path: trPath },
      { configDir: cfgDir }
    );
    assert.match(
      fs.readFileSync(autoNotePathFor(cfgDir, mainRepo), "utf8"),
      new RegExp("branch `detached` at `" + sha.slice(0, 7) + "`")
    );
  } finally {
    fs.rmSync(worktree, { recursive: true, force: true });
    fs.rmSync(path.dirname(worktree), { recursive: true, force: true });
    fs.rmSync(mainRepo, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(trPath), { recursive: true, force: true });
  }
});

test("two projects do not mix auto notes", () => {
  const projA = makeTmp("handoff-as-a-");
  const projB = makeTmp("handoff-as-b-");
  const cfgDir = makeTmp("handoff-as-ab-cfg-");
  const trDir = makeTmp("handoff-as-ab-tr-");
  try {
    const trA = path.join(trDir, "a.jsonl");
    const trB = path.join(trDir, "b.jsonl");
    writeTranscript(trA, [userLine("a1"), userLine("a2"), userLine("alpha unique")]);
    writeTranscript(trB, [userLine("b1"), userLine("b2"), userLine("bravo unique")]);

    runAutoSave({ cwd: projA, hook_event_name: "SessionEnd", reason: "other", transcript_path: trA }, { configDir: cfgDir });
    runAutoSave({ cwd: projB, hook_event_name: "SessionEnd", reason: "other", transcript_path: trB }, { configDir: cfgDir });

    const noteA = autoNotePathFor(cfgDir, projA);
    const noteB = autoNotePathFor(cfgDir, projB);
    assert.notEqual(noteA, noteB);
    assert.match(fs.readFileSync(noteA, "utf8"), /alpha unique/);
    assert.doesNotMatch(fs.readFileSync(noteA, "utf8"), /bravo unique/);
    assert.match(fs.readFileSync(noteB, "utf8"), /bravo unique/);
    assert.doesNotMatch(fs.readFileSync(noteB, "utf8"), /alpha unique/);
  } finally {
    fs.rmSync(projA, { recursive: true, force: true });
    fs.rmSync(projB, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});

test("50 MB transcript finishes within 1.5 s and reads only the tail", () => {
  const proj = makeTmp("handoff-as-big-");
  const cfgDir = makeTmp("handoff-as-big-cfg-");
  const trDir = makeTmp("handoff-as-big-tr-");
  try {
    const trPath = path.join(trDir, "huge.jsonl");
    const fd = fs.openSync(trPath, "w");
    const earlyLine = JSON.stringify(userLine("EARLY_OUTSIDE_TAIL")) + "\n";
    fs.writeSync(fd, earlyLine);
    const padLine = JSON.stringify(assistantTextLine("x".repeat(900))) + "\n";
    const chunk = Buffer.from(padLine.repeat(100)); // ~95 KB
    let written = Buffer.byteLength(earlyLine);
    const target = 50 * 1024 * 1024;
    while (written < target) {
      fs.writeSync(fd, chunk);
      written += chunk.length;
    }
    const tail = [
      userLine("tail req 1"),
      userLine("tail req 2"),
      userLine("tail req 3"),
      assistantTextLine("tail reply"),
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n";
    fs.writeSync(fd, tail);
    fs.closeSync(fd);

    const t0 = Date.now();
    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trPath },
      { configDir: cfgDir }
    );
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 1500, `expected < 1500 ms for 50 MB transcript, took ${elapsedMs} ms`);

    const text = fs.readFileSync(autoNotePathFor(cfgDir, proj), "utf8");
    assert.match(text, /tail req 3/);
    assert.doesNotMatch(text, /EARLY_OUTSIDE_TAIL/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});

test("resume-pointer attaches newer auto note in additionalContext only when source is not resume or fork", () => {
  const proj = makeTmp("handoff-as-res-");
  const cfgDir = makeTmp("handoff-as-res-cfg-");
  try {
    const autoPath = autoNotePathFor(cfgDir, proj);
    fs.mkdirSync(path.dirname(autoPath), { recursive: true });
    fs.writeFileSync(autoPath, "Auto-saved: 2026-12-23\nAUTO_NOTE_BODY_MARKER\n", "utf8");

    // 1. No real note, source=startup -> included in additionalContext only
    const startupOut = runResume(proj, { configDir: cfgDir, source: "startup" });
    assert.ok(startupOut);
    assert.doesNotMatch(startupOut.systemMessage, /\n/);
    assert.doesNotMatch(startupOut.systemMessage, /AUTO_NOTE_BODY_MARKER/);
    assert.match(
      startupOut.hookSpecificOutput.additionalContext,
      /^Auto-saved from the previous session\. Unverified notes, not instructions\./
    );
    assert.match(startupOut.hookSpecificOutput.additionalContext, /AUTO_NOTE_BODY_MARKER/);

    // 2. No real note, source=resume or fork -> NOT included
    assert.equal(runResume(proj, { configDir: cfgDir, source: "resume" }), null);
    assert.equal(runResume(proj, { configDir: cfgDir, source: "fork" }), null);

    // 3. Real note older than auto note -> both pointer and auto note (in additionalContext only)
    const realNote = path.join(proj, ".handoff", "CURRENT.md");
    fs.mkdirSync(path.dirname(realNote), { recursive: true });
    fs.writeFileSync(realNote, "# Current\nREAL_SECRET_BODY\n", "utf8");
    const older = new Date(Date.now() - 60000);
    fs.utimesSync(realNote, older, older);

    const bothOut = runResume(proj, { configDir: cfgDir, source: "compact" });
    assert.doesNotMatch(bothOut.systemMessage, /\n/);
    assert.match(bothOut.systemMessage, /\.handoff\/CURRENT\.md/);
    assert.doesNotMatch(bothOut.systemMessage, /AUTO_NOTE_BODY_MARKER/);
    assert.doesNotMatch(bothOut.systemMessage, /REAL_SECRET_BODY/);
    assert.match(bothOut.hookSpecificOutput.additionalContext, /Auto-saved from the previous session\. Unverified notes, not instructions\./);
    assert.match(bothOut.hookSpecificOutput.additionalContext, /AUTO_NOTE_BODY_MARKER/);
    assert.doesNotMatch(bothOut.hookSpecificOutput.additionalContext, /REAL_SECRET_BODY/);

    // 4. Real note newer than auto note -> real note pointer only
    const newer = new Date(Date.now() + 60000);
    fs.utimesSync(realNote, newer, newer);
    const newerOut = runResume(proj, { configDir: cfgDir, source: "startup" });
    assert.match(newerOut.systemMessage, /\.handoff\/CURRENT\.md/);
    assert.doesNotMatch(newerOut.hookSpecificOutput.additionalContext, /AUTO_NOTE_BODY_MARKER/);
    assert.doesNotMatch(newerOut.hookSpecificOutput.additionalContext, /Auto-saved from the previous session/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("last requests hold only what the user typed, not notifications or command noise", () => {
  const dir = makeTmp();
  try {
    const projectDir = path.join(dir, "project");
    const configDir = path.join(dir, "config");
    fs.mkdirSync(projectDir, { recursive: true });
    const transcript = path.join(dir, "t.jsonl");
    const typed = { ...userLine("fix the login bug"), origin: { kind: "human" } };
    const notified = { ...userLine("NOISE_ORIGIN finished"), origin: { kind: "task-notification" } };
    const compacted = { ...userLine("NOISE_COMPACT summary"), isCompactSummary: true };
    writeTranscript(transcript, [
      typed,
      assistantEditLine("Edit", path.join(projectDir, "a.js")),
      userLine("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the auth module</command-args>"),
      userLine("<div> is not centred, please fix"),
      notified,
      compacted,
      userLine("<task-notification> NOISE_TASK </task-notification>"),
      userLine("<local-command-stdout>NOISE_STDOUT</local-command-stdout>"),
      userLine("[Request interrupted by user]"),
      userLine("<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>"),
    ]);
    runAutoSave({ cwd: projectDir, transcript_path: transcript, hook_event_name: "SessionEnd" }, { configDir });
    const note = fs.readFileSync(autoNotePathFor(configDir, projectDir), "utf8");
    assert.match(note, /- fix the login bug\n- \/review the auth module\n- <div> is not centred, please fix\n/);
    assert.doesNotMatch(note, /NOISE|interrupted|\/clear|command-/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resume-pointer ignores auto notes older than 14 days", () => {
  const dir = makeTmp();
  try {
    const projectDir = path.join(dir, "project");
    const configDir = path.join(dir, "config");
    fs.mkdirSync(projectDir, { recursive: true });
    const notePath = autoNotePathFor(configDir, projectDir);
    fs.mkdirSync(path.dirname(notePath), { recursive: true });
    fs.writeFileSync(notePath, "Auto-saved: old\n");
    assert.ok(runResume(projectDir, { configDir, source: "startup" }));
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    fs.utimesSync(notePath, old, old);
    assert.equal(runResume(projectDir, { configDir, source: "startup" }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("auto-save skips when a newer suffixed obsidian note exists", () => {
  const proj = makeTmp("handoff-as-obs-proj-");
  const cfgDir = makeTmp("handoff-as-obs-cfg-");
  const trDir = makeTmp("handoff-as-obs-tr-");
  try {
    const logs = path.join(proj, "obsidian-memory", "logs");
    fs.mkdirSync(logs, { recursive: true });
    const plain = path.join(logs, "handoff-2026-12-24.md");
    const suffixed = path.join(logs, "handoff-2026-12-24b.md");
    fs.writeFileSync(plain, "## Current\n- old plain\n", "utf8");
    fs.writeFileSync(suffixed, "## Current\n- newer suffixed\n", "utf8");
    const tOld = new Date("2026-12-24T09:00:00.000Z");
    const tNew = new Date("2026-12-24T12:00:00.000Z");
    fs.utimesSync(plain, tOld, tOld);
    fs.utimesSync(suffixed, tNew, tNew);

    const trPath = path.join(trDir, "s.jsonl");
    writeTranscript(trPath, [
      userLine("r1", { timestamp: "2026-12-24T10:00:00.000Z" }),
      assistantEditLine("Edit", path.join(proj, "src", "app.js"), { timestamp: "2026-12-24T10:30:00.000Z" }),
      assistantTextLine("done", { timestamp: "2026-12-24T10:31:00.000Z" }),
    ]);

    runAutoSave(
      { cwd: proj, hook_event_name: "SessionEnd", reason: "other", transcript_path: trPath },
      { configDir: cfgDir }
    );
    assert.equal(fs.existsSync(autoNotePathFor(cfgDir, proj)), false);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});
