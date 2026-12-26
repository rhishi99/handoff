const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HOOK = path.join(__dirname, "..", "hooks", "session-length-guard.js");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-guard-test-"));
const tmpConfigDir = path.join(tmpRoot, "claude-config");
fs.mkdirSync(tmpConfigDir, { recursive: true });
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

let seq = 0;

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("HANDOFF_") || k.startsWith("CLAUDE_")) {
      delete env[k];
    }
  }
  return {
    ...env,
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CONFIG_DIR: tmpConfigDir,
    TMP: tmpRoot,
    TEMP: tmpRoot,
    TMPDIR: tmpRoot,
    ...extra,
  };
}

function makeSession(ctxTokens, { trailingBytes = 0, sessionId } = {}) {
  const proj = path.join(tmpRoot, `proj-${++seq}`);
  fs.mkdirSync(proj, { recursive: true });
  const sid = sessionId || `s${process.pid}-${seq}`;
  const transcript = path.join(tmpRoot, `tr-${seq}.jsonl`);
  let content = JSON.stringify({
    type: "assistant",
    message: {
      usage: {
        input_tokens: ctxTokens,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  }) + "\n";
  if (trailingBytes > 0) {
    // Huge user tool result appended after the last assistant turn
    const big = "é".repeat(Math.ceil(trailingBytes / 2));
    content += JSON.stringify({ type: "user", message: { content: big } }) + "\n";
  }
  fs.writeFileSync(transcript, content);

  return {
    proj,
    transcript,
    sid,
    run(event, extra = {}, env = {}) {
      const r = spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({
          transcript_path: transcript,
          session_id: sid,
          hook_event_name: event,
          cwd: proj,
          ...extra,
        }),
        env: cleanEnv(env),
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim() ? JSON.parse(r.stdout) : null;
    },
  };
}

const denied = (o) => o?.hookSpecificOutput?.permissionDecision === "deny";
const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

test("silent below 100k", () => {
  assert.equal(makeSession(99000).run("PostToolUse"), null);
});

test("100k warns once with systemMessage and additionalContext", () => {
  const s = makeSession(101000);
  const out = s.run("PostToolUse");
  assert.match(out.systemMessage, /101k/);
  assert.match(out.hookSpecificOutput.additionalContext, /101k/);
  assert.equal(s.run("PostToolUse"), null);
});

test("130k warning says no new work", () => {
  const out = makeSession(131000).run("PostToolUse");
  assert.match(out.systemMessage, /no new work/i);
});

test("no block at 149k, blocks normal work at 150k", () => {
  assert.equal(makeSession(149000).run("PreToolUse", bash("npm test")), null);
  const s = makeSession(150000);
  for (const t of [
    bash("npm test"),
    bash("git status && npm test"),
    bash("git status\nnpm test"),
    { tool_name: "Read", tool_input: { file_path: path.join(s.proj, "src", "a.js") } },
    { tool_name: "Read", tool_input: { file_path: path.join(s.proj, "src", "memory", "a.js") } },
    { tool_name: "Write", tool_input: { file_path: path.join(s.proj, "app", "handoff", "x.js") } },
    { tool_name: "Agent", tool_input: {} },
    { tool_name: "Skill", tool_input: { skill: "other" } },
  ]) {
    assert.ok(denied(s.run("PreToolUse", t)), `expected deny for ${JSON.stringify(t)}`);
  }
});

test("HANDOFF_MODE=warn never denies PreToolUse", () => {
  const s = makeSession(180000);
  assert.equal(s.run("PreToolUse", bash("npm test"), { HANDOFF_MODE: "warn" }), null);
  const warn = s.run("PostToolUse", {}, { HANDOFF_MODE: "warn" });
  assert.match(warn.systemMessage, /180k/);
  assert.doesNotMatch(warn.systemMessage, /blocked/i);
});

test("150k allows handoff skill, plugin skill, files, and cleanup tools", () => {
  const s = makeSession(160000);
  const claudeMem = path.join(os.homedir(), ".claude", "projects", "p", "memory", "MEMORY.md");
  for (const t of [
    { tool_name: "Skill", tool_input: { skill: "handoff" } },
    { tool_name: "Skill", tool_input: { skill: "handoff:handoff" } },
    { tool_name: "TaskStop", tool_input: {} },
    { tool_name: "ToolSearch", tool_input: {} },
    { tool_name: "AskUserQuestion", tool_input: {} },
    { tool_name: "SendUserFile", tool_input: {} },
    { tool_name: "Write", tool_input: { file_path: path.join(s.proj, ".handoff", "CURRENT.md") } },
    { tool_name: "Edit", tool_input: { file_path: claudeMem } },
  ]) {
    assert.equal(s.run("PreToolUse", t), null, `expected allow for ${JSON.stringify(t)}`);
  }
});

test("hardened shell allowlist permits safe commands and blocks dangerous ones", () => {
  const s = makeSession(160000);
  const allowed = [
    "git status",
    "git add .handoff/CURRENT.md && git commit -m 'handoff: 2026-12-19'",
    'git add .handoff/CURRENT.md && git commit -m "handoff"',
    'git commit -m "a > b"',
    "git log -n 5 --oneline",
    "git worktree list",
    "git stash list",
    "git branch",
    "git branch -a",
    "git branch -r",
    "git branch -v",
    "git branch -vv",
    "git branch --show-current",
    "git branch --list",
    "git status 2>&1 | head -5",
    "head -25 .handoff/CURRENT.md | cut -c1-80",
    "echo ok > .handoff/CURRENT.md",
    "echo ok 2>&1",
    "mkdir -p .handoff/logs",
    "tasklist",
  ];
  for (const cmd of allowed) {
    assert.equal(s.run("PreToolUse", bash(cmd)), null, `expected allow: ${cmd}`);
  }

  const blocked = [
    "git reset --hard",
    "git push",
    "git push --force",
    "git clean -fd",
    "git -c core.pager=sh log",
    "git -c a=b log",
    "git diff --output=src/a",
    "git log --output src/a",
    "git diff --ext-diff",
    "git show --textconv",
    "git commit --amend -m x",
    "git commit --amen -m x",
    "git commit --am -m x",
    "git branch -D main",
    "git branch -f main HEAD~1",
    "git branch -a -f main HEAD~1",
    "git branch -a -r",
    "git branch -a --show-current",
    "git branch --list -v",
    "git branch --show-current --list",
    "git branch -a -a",
    "git branch newname",
    "echo evil > src/app.js",
    "echo hi>src/app.js",
    "echo hi >src/app.js",
    "echo hi 2>src/x",
    "echo hi>.handoff/a>src/b",
    "echo hi > .handoff/a && npm test",
    "echo hi > .handoff/a&&npm test",
    "echo hi > .handoff/a;npm test",
    "echo hi > .handoff/a|npm test",
    "echo hi > .handoff/a&npm test",
    "echo hi > .handoff/a<src/x",
    "echo hi > .handoff/a(x)",
    "echo hi > .handoff/a)x",
    "echo hi >>&1",
    "echo $(whoami)",
    "echo $(id)",
    "echo `id`",
    "echo '\\''$(id)'\\''",
    "echo \\'$(id)\\'",
    'echo \\" && id " x',
    "echo hi > .handoff/$X",
    "echo hi > .handoff/%X%",
    "echo hi\rnpm test",
    "cat <(ls)",
    "customcli git status",
    'git commit -m "unterminated',
    "mkdir src/evil",
    "& script.ps1",
  ];
  for (const cmd of blocked) {
    assert.ok(denied(s.run("PreToolUse", bash(cmd))), `expected deny: ${cmd}`);
  }

  // HANDOFF_EXTRA_SHELL unlocks configured prefix
  assert.equal(
    s.run("PreToolUse", bash("customcli git status"), { HANDOFF_EXTRA_SHELL: "customcli" }),
    null
  );
});

test("backward chunked reader finds usage behind >500KB trailing tool output", () => {
  const s = makeSession(165000, { trailingBytes: 600000 });
  assert.ok(denied(s.run("PreToolUse", bash("npm test"))));
});

test("running subagents are never blocked", () => {
  const s = makeSession(160000);
  assert.equal(s.run("PreToolUse", { ...bash("npm test"), agent_id: "sub-1" }), null);
});

test("override length extends limit by 30k and confirms visibly", () => {
  const s = makeSession(160000);
  const reply = s.run("UserPromptSubmit", { prompt: "override length" });
  assert.match(reply.systemMessage, /190k/);
  assert.equal(s.run("PreToolUse", bash("npm test")), null);
});

test("headless sdk entrypoint blocks at 200k", () => {
  const env = { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" };
  assert.equal(makeSession(190000).run("PreToolUse", bash("npm test"), env), null);
  assert.ok(denied(makeSession(200000).run("PreToolUse", bash("npm test"), env)));
});

test("fails open on malformed stdin and sanitizes session_id", () => {
  const r = spawnSync(process.execPath, [HOOK], { input: "{bad", env: cleanEnv(), encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "");

  const s = makeSession(160000, { sessionId: "../../escape/id" });
  assert.ok(denied(s.run("PreToolUse", bash("npm test"))));
});

test("CLAUDE_PROJECT_DIR keeps root handoff write allowed when cwd is a subfolder", () => {
  const s = makeSession(160000);
  const sub = path.join(s.proj, "packages", "sub");
  fs.mkdirSync(sub, { recursive: true });
  const target = path.join(s.proj, ".handoff", "CURRENT.md");
  const out = s.run(
    "PreToolUse",
    { cwd: sub, tool_name: "Write", tool_input: { file_path: target } },
    { CLAUDE_PROJECT_DIR: s.proj }
  );
  assert.equal(out, null);
});

test(
  "win32 double-quoted absolute handoff redirect preserves backslashes",
  { skip: process.platform !== "win32" },
  () => {
    const s = makeSession(160000);
    const notePath = path.join(s.proj, ".handoff", "note.md");
    assert.ok(notePath.includes("\\"), `expected backslash path: ${notePath}`);
    assert.equal(s.run("PreToolUse", bash(`echo ok > "${notePath}"`)), null);
    assert.equal(
      s.run("PreToolUse", bash(`echo ok > "${path.join(s.proj, "src", "note.md")}"`))?.hookSpecificOutput?.permissionDecision,
      "deny"
    );

    // Direct checks for double-quote backslash edge cases in Windows redirect targets
    const { isSafeShellCommand } = require(HOOK);
    const { loadConfig } = require(path.join(__dirname, "..", "skills", "handoff", "scripts", "handoff-config.js"));
    const cfg = loadConfig({ cwd: s.proj, env: cleanEnv() });
    const doubled = notePath.replace(/\\/g, "\\\\");
    assert.equal(isSafeShellCommand(`echo ok > "${doubled}"`, cfg), true);
    assert.equal(isSafeShellCommand(`echo ok > "${path.join(s.proj, ".handoff", "a")}\\" ; npm test ; echo x"`, cfg), false);
    assert.equal(isSafeShellCommand(`echo ok > "${path.join(s.proj, ".handoff", "a")}\\\`bar.md"`, cfg), false);
    assert.equal(isSafeShellCommand(`echo ok > "${path.join(s.proj, ".handoff", "a")}\\$bar.md"`, cfg), false);
  }
);

test("PreToolUse deny message names absolute handoff dir and git commit -m hint", () => {
  const s = makeSession(160000);
  const out = s.run("PreToolUse", bash("npm test"));
  assert.ok(denied(out));
  const reason = out.hookSpecificOutput.permissionDecisionReason;
  assert.ok(reason.includes(path.join(s.proj, ".handoff")), `expected abs handoff dir in: ${reason}`);
  assert.match(reason, /git commit -m.*plain string/i);
});

test("allows mkdir -p .handoff/logs and blocks redirects adjacent to fd duplication", () => {
  const s = makeSession(160000);
  assert.equal(s.run("PreToolUse", bash("mkdir -p .handoff/logs")), null);
  for (const cmd of [
    "echo hi 2>&1>src/x",
    "echo hi 2>&1>>src/x",
    "echo hi >&1>src/x",
    "echo hi 2>&1>.handoff/a>src/x",
  ]) {
    assert.ok(denied(s.run("PreToolUse", bash(cmd))), `expected deny: ${cmd}`);
  }
});

test("compact_boundary resets lastContextTokens to 0 and avoids PreToolUse block", () => {
  const { lastContextTokens } = require(HOOK);
  const s = makeSession(160000);
  assert.equal(lastContextTokens(s.transcript), 160000);

  fs.appendFileSync(
    s.transcript,
    JSON.stringify({ type: "system", subtype: "compact_boundary" }) + "\n"
  );
  assert.equal(lastContextTokens(s.transcript), 0);
  assert.equal(s.run("PreToolUse", bash("npm test")), null);

  fs.appendFileSync(
    s.transcript,
    JSON.stringify({
      type: "assistant",
      message: {
        usage: {
          input_tokens: 12000,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    }) + "\n"
  );
  assert.equal(lastContextTokens(s.transcript), 12000);
});

test("compaction lowers stored warning bucket so warnings fire again", () => {
  const s = makeSession(101000);
  const first = s.run("PostToolUse");
  assert.match(first.systemMessage, /101k/);

  fs.appendFileSync(
    s.transcript,
    JSON.stringify({ type: "system", subtype: "compact_boundary" }) + "\n"
  );
  assert.equal(s.run("PostToolUse"), null);
  const stateFile = path.join(tmpRoot, "claude-handoff-state", `${s.sid}.txt`);
  assert.equal(fs.readFileSync(stateFile, "utf8"), "0");

  fs.appendFileSync(
    s.transcript,
    JSON.stringify({
      type: "assistant",
      message: {
        usage: {
          input_tokens: 101000,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    }) + "\n"
  );
  const second = s.run("PostToolUse");
  assert.match(second.systemMessage, /101k/);
});

test("messages use /handoff:handoff when CLAUDE_PLUGIN_ROOT is set, otherwise /handoff", () => {
  const s1 = makeSession(160000);
  const postUnset = s1.run("PostToolUse");
  const preUnset = s1.run("PreToolUse", bash("npm test"));
  assert.match(postUnset.systemMessage, /\/handoff/);
  assert.doesNotMatch(postUnset.systemMessage, /\/handoff:handoff/);
  assert.match(postUnset.hookSpecificOutput.additionalContext, /\/handoff/);
  assert.doesNotMatch(postUnset.hookSpecificOutput.additionalContext, /\/handoff:handoff/);
  assert.match(preUnset.hookSpecificOutput.permissionDecisionReason, /\/handoff/);
  assert.doesNotMatch(preUnset.hookSpecificOutput.permissionDecisionReason, /\/handoff:handoff/);

  const s2 = makeSession(160000);
  const pluginEnv = { CLAUDE_PLUGIN_ROOT: "/tmp/plugin" };
  const postSet = s2.run("PostToolUse", {}, pluginEnv);
  const preSet = s2.run("PreToolUse", bash("npm test"), pluginEnv);
  assert.match(postSet.systemMessage, /\/handoff:handoff/);
  assert.match(postSet.hookSpecificOutput.additionalContext, /\/handoff:handoff/);
  assert.match(preSet.hookSpecificOutput.permissionDecisionReason, /\/handoff:handoff/);
});

test("fails open with exit 0 and empty stdout on unexpected error such as non-string cwd", () => {
  const s = makeSession(160000);
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      transcript_path: s.transcript,
      session_id: s.sid,
      hook_event_name: "PreToolUse",
      cwd: 123,
      ...bash("npm test"),
    }),
    env: cleanEnv(),
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "");
});

test("enabled=false disables PostToolUse, UserPromptSubmit, and PreToolUse", () => {
  const s = makeSession(160000);
  const env = { HANDOFF_ENABLED: "false" };
  assert.equal(s.run("PostToolUse", {}, env), null);
  assert.equal(s.run("UserPromptSubmit", { prompt: "override length" }, env), null);
  assert.equal(s.run("PreToolUse", bash("npm test"), env), null);
});

test("gate.allowTools permits configured tool names from env/user but not project", () => {
  const s = makeSession(160000);
  const userCfgDir = path.join(tmpRoot, `user-allow-${seq}`);
  try {
    assert.ok(denied(s.run("PreToolUse", { tool_name: "CustomTool", tool_input: {} })));
    assert.equal(
      s.run(
        "PreToolUse",
        { tool_name: "CustomTool", tool_input: {} },
        { HANDOFF_GATE_ALLOW_TOOLS: "CustomTool" }
      ),
      null
    );

    // User config IS allowed to permit CustomTool
    fs.mkdirSync(path.join(userCfgDir, "handoff"), { recursive: true });
    fs.writeFileSync(
      path.join(userCfgDir, "handoff", "config.json"),
      JSON.stringify({ gate: { allowTools: ["CustomTool"] } })
    );
    assert.equal(
      s.run(
        "PreToolUse",
        { tool_name: "CustomTool", tool_input: {} },
        { CLAUDE_CONFIG_DIR: userCfgDir }
      ),
      null
    );

    // Project config must NOT be able to allow CustomTool
    fs.mkdirSync(path.join(s.proj, ".handoff"), { recursive: true });
    fs.writeFileSync(
      path.join(s.proj, ".handoff", "config.json"),
      JSON.stringify({ gate: { allowTools: ["CustomTool"] } })
    );
    assert.ok(denied(s.run("PreToolUse", { tool_name: "CustomTool", tool_input: {} })));
  } finally {
    fs.rmSync(userCfgDir, { recursive: true, force: true });
  }
});

test("gate.exemptSubagents=false blocks subagents above limit", () => {
  const s = makeSession(160000);
  assert.equal(s.run("PreToolUse", { ...bash("npm test"), agent_id: "sub-1" }), null);
  assert.ok(
    denied(
      s.run(
        "PreToolUse",
        { ...bash("npm test"), agent_id: "sub-1" },
        { HANDOFF_GATE_EXEMPT_SUBAGENTS: "false" }
      )
    )
  );
});

test("messages.warn/wrap/block substitute {tokens}, {limit}, {dir}, and {command}", () => {
  const warnSession = makeSession(101000);
  const warnOut = warnSession.run("PostToolUse", {}, {
    HANDOFF_MESSAGES_WARN: "WARN {tokens}/{limit} {dir} {command}",
  });
  assert.equal(warnOut.systemMessage, "WARN 101k/100k .handoff /handoff");
  assert.equal(warnOut.hookSpecificOutput.additionalContext, "WARN 101k/100k .handoff /handoff");

  const wrapSession = makeSession(131000);
  const wrapOut = wrapSession.run("PostToolUse", {}, {
    HANDOFF_MESSAGES_WRAP: "WRAP {tokens}/{limit} {dir} {command}",
  });
  assert.equal(wrapOut.systemMessage, "WRAP 131k/130k .handoff /handoff");
  assert.equal(wrapOut.hookSpecificOutput.additionalContext, "WRAP 131k/130k .handoff /handoff");

  const blockSession = makeSession(160000);
  const blockPost = blockSession.run("PostToolUse", {}, {
    HANDOFF_MESSAGES_BLOCK: "BLOCK {tokens}/{limit} {dir} {command}",
  });
  assert.equal(blockPost.systemMessage, "BLOCK 160k/150k .handoff /handoff");
  assert.equal(blockPost.hookSpecificOutput.additionalContext, "BLOCK 160k/150k .handoff /handoff");

  const blockPre = blockSession.run("PreToolUse", bash("npm test"), {
    HANDOFF_MESSAGES_BLOCK: "DENY {tokens}/{limit} {dir} {command}",
  });
  assert.equal(blockPre.hookSpecificOutput.permissionDecisionReason, "DENY 160k/150k .handoff /handoff");
});

test("invalid config values never crash session-length-guard", () => {
  const s = makeSession(160000);
  const out = s.run("PreToolUse", bash("npm test"), {
    HANDOFF_ENABLED: "not-bool",
    HANDOFF_MODE: "invalid",
    HANDOFF_BLOCK_TOKENS: "abc",
    HANDOFF_GATE_EXEMPT_SUBAGENTS: "maybe",
  });
  assert.ok(denied(out));
});

test("block gate allows running exact check-note.js on handoff files and denies other node scripts or extra operators", () => {
  const s = makeSession(160000);
  const repoChecker = path.resolve(__dirname, "..", "skills", "handoff", "scripts", "check-note.js");

  // Allowed invocations (repo checker path when running repo hook)
  assert.equal(
    s.run("PreToolUse", bash(`node "${repoChecker}" ".handoff/CURRENT.md"`)),
    null
  );
  assert.equal(
    s.run(
      "PreToolUse",
      bash(`node "${repoChecker}" ".handoff/CURRENT.md" ".handoff/logs/2026-12-19.md"`)
    ),
    null
  );

  // Denied: project-root checker path, other node scripts, flags, non-handoff targets, and extra shell operators
  const deniedCommands = [
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md",
    `node "${path.join(s.proj, "skills", "handoff", "scripts", "check-note.js")}" "${path.join(s.proj, ".handoff", "CURRENT.md")}"`,
    "node other.js .handoff/CURRENT.md",
    "node scripts/hygiene.js",
    "node skills/handoff/scripts/write-log.js",
    "node skills/handoff/scripts/other.js .handoff/CURRENT.md",
    `node "${path.join(s.proj, "tmp", "check-note.js")}" .handoff/CURRENT.md`,
    'node -e "console.log(1)"',
    "node --experimental-loader=./x.js skills/handoff/scripts/check-note.js .handoff/CURRENT.md",
    "node skills/handoff/scripts/check-note.js src/app.js",
    "node skills/handoff/scripts/check-note.js",
    "node skills/handoff/scripts/check-note.js --help",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md; ls",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md;",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md && echo ok",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md || true",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md | head",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md > .handoff/out.txt",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md &",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md $(id)",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md `id`",
    "node skills/handoff/scripts/check-note.js .handoff/CURRENT.md\nls",
  ];
  for (const cmd of deniedCommands) {
    assert.ok(denied(s.run("PreToolUse", bash(cmd))), `expected deny for: ${cmd}`);
  }
});

test("block gate allows Read on configured existing templatePath but denies Write/Edit and escaping project templatePath", () => {
  const s = makeSession(160000);
  const outsideDir = path.join(tmpRoot, `tpl-outside-${seq}`);
  fs.mkdirSync(outsideDir, { recursive: true });
  const projTpl = path.join(s.proj, "templates", "log.md");
  fs.mkdirSync(path.dirname(projTpl), { recursive: true });
  fs.writeFileSync(projTpl, "## <HH:MM>\n\n### Custom\n", "utf8");
  const outsideTpl = path.join(outsideDir, "user-log.md");
  fs.writeFileSync(outsideTpl, "## <HH:MM>\n\n### User Custom\n", "utf8");

  // Project-configured template inside projectRoot: Read allowed, Write/Edit denied
  fs.mkdirSync(path.join(s.proj, ".handoff"), { recursive: true });
  fs.writeFileSync(
    path.join(s.proj, ".handoff", "config.json"),
    JSON.stringify({ templatePath: "templates/log.md" }),
    "utf8"
  );
  assert.equal(s.run("PreToolUse", { tool_name: "Read", tool_input: { file_path: projTpl } }), null);
  assert.equal(
    s.run("PreToolUse", { tool_name: "Read", tool_input: { file_path: "templates/log.md" } }),
    null
  );
  assert.ok(denied(s.run("PreToolUse", { tool_name: "Write", tool_input: { file_path: projTpl } })));
  assert.ok(denied(s.run("PreToolUse", { tool_name: "Edit", tool_input: { file_path: projTpl } })));

  // Project config pointing outside projectRoot stays denied for Read
  fs.writeFileSync(
    path.join(s.proj, ".handoff", "config.json"),
    JSON.stringify({ templatePath: outsideTpl }),
    "utf8"
  );
  assert.ok(denied(s.run("PreToolUse", { tool_name: "Read", tool_input: { file_path: outsideTpl } })));

  // User/env templatePath outside projectRoot allows Read only, not Write
  assert.equal(
    s.run(
      "PreToolUse",
      { tool_name: "Read", tool_input: { file_path: outsideTpl } },
      { HANDOFF_TEMPLATE_PATH: outsideTpl }
    ),
    null
  );
  assert.ok(
    denied(
      s.run(
        "PreToolUse",
        { tool_name: "Write", tool_input: { file_path: outsideTpl } },
        { HANDOFF_TEMPLATE_PATH: outsideTpl }
      )
    )
  );
});

test("block gate allows check-note.js with substituted absolute path for plugin and copied installs, including spaces", () => {
  const s = makeSession(160000);
  const pluginDir = path.join(tmpRoot, `plugin dir with spaces ${seq}`);
  const copiedTarget = path.join(tmpRoot, `copied target with spaces ${seq}`);
  const installScript = path.resolve(__dirname, "..", "scripts", "install.js");

  // 1. Plugin install in a path with spaces
  const pluginChecker = path.join(pluginDir, "skills", "handoff", "scripts", "check-note.js");
  fs.mkdirSync(path.dirname(pluginChecker), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, "..", "skills", "handoff", "scripts", "check-note.js"), pluginChecker);
  assert.equal(
    s.run(
      "PreToolUse",
      bash(`node "${pluginChecker}" ".handoff/CURRENT.md"`),
      { CLAUDE_PLUGIN_ROOT: pluginDir }
    ),
    null
  );

  // 2. Copied install in a path with spaces, running the installed hook
  const inst = spawnSync(process.execPath, [installScript, "--target", copiedTarget], { encoding: "utf8" });
  assert.equal(inst.status, 0, inst.stderr);
  const copiedHook = path.join(copiedTarget, "hooks", "session-length-guard.js");
  const copiedChecker = path.join(copiedTarget, "skills", "handoff", "scripts", "check-note.js");
  assert.ok(fs.existsSync(copiedChecker), "copied install must include check-note.js");

  const payload = JSON.stringify({
    session_id: "copied-spaces",
    transcript_path: s.transcript,
    cwd: s.proj,
    hook_event_name: "PreToolUse",
    ...bash(`node "${copiedChecker}" ".handoff/CURRENT.md"`),
  });
  const res = spawnSync(process.execPath, [copiedHook], {
    input: payload,
    encoding: "utf8",
    cwd: s.proj,
    env: { ...process.env, CLAUDE_CONFIG_DIR: copiedTarget, CLAUDE_PROJECT_DIR: s.proj },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "");

  // 2b. Copied install hook past block limit must print deny (not fail open silently)
  const blockPayload = JSON.stringify({
    session_id: "copied-deny-check",
    transcript_path: s.transcript,
    cwd: s.proj,
    hook_event_name: "PreToolUse",
    tool_name: "Edit",
    tool_input: { file_path: path.join(s.proj, "src", "app.js") },
  });
  const blockRes = spawnSync(process.execPath, [copiedHook], {
    input: blockPayload,
    encoding: "utf8",
    cwd: s.proj,
    env: { ...process.env, CLAUDE_CONFIG_DIR: copiedTarget, CLAUDE_PROJECT_DIR: s.proj },
  });
  assert.equal(blockRes.status, 0, blockRes.stderr);
  assert.ok(denied(JSON.parse(blockRes.stdout)), "copied install hook past block limit must print deny");

  // 2c. --project install allows <proj>/.claude/skills/handoff/scripts/check-note.js
  const projInstall = spawnSync(process.execPath, [installScript, "--project"], {
    encoding: "utf8",
    cwd: s.proj,
  });
  assert.equal(projInstall.status, 0, projInstall.stderr);
  const projHook = path.join(s.proj, ".claude", "hooks", "session-length-guard.js");
  const projChecker = path.join(s.proj, ".claude", "skills", "handoff", "scripts", "check-note.js");
  const projRes = spawnSync(process.execPath, [projHook], {
    input: JSON.stringify({
      session_id: "project-install-checker",
      transcript_path: s.transcript,
      cwd: s.proj,
      hook_event_name: "PreToolUse",
      ...bash(`node "${projChecker}" ".handoff/CURRENT.md"`),
    }),
    encoding: "utf8",
    cwd: s.proj,
    env: { ...process.env, CLAUDE_CONFIG_DIR: copiedTarget, CLAUDE_PROJECT_DIR: s.proj },
  });
  assert.equal(projRes.status, 0, projRes.stderr);
  assert.equal(projRes.stdout, "");

  // 3. Unrelated check-note.js in a path with spaces is still denied
  const rogueChecker = path.join(tmpRoot, `rogue dir ${seq}`, "check-note.js");
  fs.mkdirSync(path.dirname(rogueChecker), { recursive: true });
  fs.writeFileSync(rogueChecker, "process.exit(0);\n", "utf8");
  assert.ok(
    denied(
      s.run(
        "PreToolUse",
        bash(`node "${rogueChecker}" ".handoff/CURRENT.md"`),
        { CLAUDE_PLUGIN_ROOT: pluginDir }
      )
    )
  );
});

test("block gate allows check-note.js via symlinked --project install path", () => {
  const s = makeSession(160000);
  const installScript = path.resolve(__dirname, "..", "scripts", "install.js");
  const projInstall = spawnSync(process.execPath, [installScript, "--project"], {
    encoding: "utf8",
    cwd: s.proj,
  });
  assert.equal(projInstall.status, 0, projInstall.stderr);

  const projLink = path.join(tmpRoot, `proj-link-${seq}`);
  fs.symlinkSync(s.proj, projLink, "junction");

  const projHook = path.join(s.proj, ".claude", "hooks", "session-length-guard.js");
  const symlinkChecker = path.join(projLink, ".claude", "skills", "handoff", "scripts", "check-note.js");
  assert.ok(fs.existsSync(symlinkChecker), "symlinked checker must exist");

  const res = spawnSync(process.execPath, [projHook], {
    input: JSON.stringify({
      session_id: "symlink-project-install",
      transcript_path: s.transcript,
      cwd: s.proj,
      hook_event_name: "PreToolUse",
      ...bash(`node "${symlinkChecker}" ".handoff/CURRENT.md"`),
    }),
    encoding: "utf8",
    cwd: s.proj,
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: path.join(tmpRoot, `nonexistent-cfg-${seq}`),
      CLAUDE_PROJECT_DIR: s.proj,
    },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "", "block mode must allow check-note.js reached via directory symlink");
});

test("block gate denies symlinked outside check-note.js, symlinked scripts dir escaping root, and <projectRoot>/skills/handoff/scripts/check-note.js", () => {
  const s = makeSession(160000);
  const installScript = path.resolve(__dirname, "..", "scripts", "install.js");
  const projInstall = spawnSync(process.execPath, [installScript, "--project"], {
    encoding: "utf8",
    cwd: s.proj,
  });
  assert.equal(projInstall.status, 0, projInstall.stderr);

  const projHook = path.join(s.proj, ".claude", "hooks", "session-length-guard.js");
  const runProjHook = (command) => {
    const res = spawnSync(process.execPath, [projHook], {
      input: JSON.stringify({
        session_id: "symlink-deny-cases",
        transcript_path: s.transcript,
        cwd: s.proj,
        hook_event_name: "PreToolUse",
        ...bash(command),
      }),
      encoding: "utf8",
      cwd: s.proj,
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: path.join(tmpRoot, `nonexistent-cfg-deny-${seq}`),
        CLAUDE_PROJECT_DIR: s.proj,
      },
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  // 1. check-note.js outside every allowed root reached through a symlink
  const outsideDir = path.join(tmpRoot, `outside-dir-${seq}`);
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "check-note.js"), "process.exit(0);\n", "utf8");
  const outsideLink = path.join(tmpRoot, `outside-link-${seq}`);
  fs.symlinkSync(outsideDir, outsideLink, "junction");
  assert.ok(
    denied(runProjHook(`node "${path.join(outsideLink, "check-note.js")}" ".handoff/CURRENT.md"`)),
    "must deny check-note.js outside allowed roots reached via symlink"
  );

  // 2. allowed-root check-note.js path whose scripts directory is a link to a folder outside that root
  const escapeRoot = path.join(tmpRoot, `escape-root-${seq}`);
  fs.mkdirSync(path.join(escapeRoot, "skills", "handoff"), { recursive: true });
  fs.symlinkSync(outsideDir, path.join(escapeRoot, "skills", "handoff", "scripts"), "junction");
  assert.ok(
    denied(
      s.run(
        "PreToolUse",
        bash(`node "${path.join(escapeRoot, "skills", "handoff", "scripts", "check-note.js")}" ".handoff/CURRENT.md"`),
        { CLAUDE_PLUGIN_ROOT: escapeRoot }
      )
    ),
    "must deny allowed-root check-note.js when scripts dir symlinks outside that root"
  );

  // 3. <projectRoot>/skills/handoff/scripts/check-note.js
  const projRootChecker = path.join(s.proj, "skills", "handoff", "scripts", "check-note.js");
  fs.mkdirSync(path.dirname(projRootChecker), { recursive: true });
  fs.writeFileSync(projRootChecker, "process.exit(0);\n", "utf8");
  assert.ok(
    denied(runProjHook(`node "${projRootChecker}" ".handoff/CURRENT.md"`)),
    "must deny <projectRoot>/skills/handoff/scripts/check-note.js"
  );
});

test("block gate allows installed loose-ends.js with no arguments and denies args, operators, and project copies", () => {
  const s = makeSession(160000);
  const installScript = path.resolve(__dirname, "..", "scripts", "install.js");
  const repoScript = path.resolve(__dirname, "..", "skills", "handoff", "scripts", "loose-ends.js");
  const pluginDir = path.join(tmpRoot, `plugin loose spaces ${seq}`);
  const copiedTarget = path.join(tmpRoot, `copied loose spaces ${seq}`);

  // 1. Repo script allowed with no args when running repo hook
  assert.equal(s.run("PreToolUse", bash(`node "${repoScript}"`)), null);

  // 2. Plugin install path with spaces
  const pluginScript = path.join(pluginDir, "skills", "handoff", "scripts", "loose-ends.js");
  fs.mkdirSync(path.dirname(pluginScript), { recursive: true });
  fs.copyFileSync(repoScript, pluginScript);
  assert.equal(
    s.run("PreToolUse", bash(`node "${pluginScript}"`), { CLAUDE_PLUGIN_ROOT: pluginDir }),
    null
  );

  // 3. Copied install path with spaces + symlinked path
  const inst = spawnSync(process.execPath, [installScript, "--target", copiedTarget], { encoding: "utf8" });
  assert.equal(inst.status, 0, inst.stderr);
  const copiedHook = path.join(copiedTarget, "hooks", "session-length-guard.js");
  const copiedScript = path.join(copiedTarget, "skills", "handoff", "scripts", "loose-ends.js");
  assert.ok(fs.existsSync(copiedScript), "copied install must include loose-ends.js");

  const runCopiedHook = (command) => {
    const res = spawnSync(process.execPath, [copiedHook], {
      input: JSON.stringify({
        session_id: "copied-loose-ends",
        transcript_path: s.transcript,
        cwd: s.proj,
        hook_event_name: "PreToolUse",
        ...bash(command),
      }),
      encoding: "utf8",
      cwd: s.proj,
      env: { ...process.env, CLAUDE_CONFIG_DIR: copiedTarget, CLAUDE_PROJECT_DIR: s.proj },
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim() ? JSON.parse(res.stdout) : null;
  };
  assert.equal(runCopiedHook(`node "${copiedScript}"`), null);

  const linkRoot = path.join(tmpRoot, `loose-link-${seq}`);
  fs.symlinkSync(copiedTarget, linkRoot, "junction");
  assert.equal(
    runCopiedHook(`node "${path.join(linkRoot, "skills", "handoff", "scripts", "loose-ends.js")}"`),
    null
  );

  // 4. Denied: arguments, flags, shell operators, project copy, symlink escaping root
  const projScript = path.join(s.proj, "skills", "handoff", "scripts", "loose-ends.js");
  fs.mkdirSync(path.dirname(projScript), { recursive: true });
  fs.writeFileSync(projScript, "process.exit(0);\n", "utf8");

  const outsideDir = path.join(tmpRoot, `loose-outside-${seq}`);
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "loose-ends.js"), "process.exit(0);\n", "utf8");
  const outsideLink = path.join(tmpRoot, `loose-outside-link-${seq}`);
  fs.symlinkSync(outsideDir, outsideLink, "junction");

  const escapeRoot = path.join(tmpRoot, `loose-escape-${seq}`);
  fs.mkdirSync(path.join(escapeRoot, "skills", "handoff"), { recursive: true });
  fs.symlinkSync(outsideDir, path.join(escapeRoot, "skills", "handoff", "scripts"), "junction");

  const deniedCommands = [
    `node "${copiedScript}" extra`,
    `node "${copiedScript}" --help`,
    `node "${copiedScript}" ""`,
    `node "${copiedScript}"; ls`,
    `node "${copiedScript}" && echo ok`,
    `node "${copiedScript}" | head`,
    `node "${copiedScript}" > .handoff/out.txt`,
    `node "${projScript}"`,
    `node skills/handoff/scripts/loose-ends.js`,
    `node "${path.join(outsideLink, "loose-ends.js")}"`,
  ];
  for (const cmd of deniedCommands) {
    assert.ok(denied(runCopiedHook(cmd)), `expected deny for: ${cmd}`);
  }
  assert.ok(
    denied(
      s.run(
        "PreToolUse",
        bash(`node "${path.join(escapeRoot, "skills", "handoff", "scripts", "loose-ends.js")}"`),
        { CLAUDE_PLUGIN_ROOT: escapeRoot }
      )
    ),
    "must deny allowed-root loose-ends.js when scripts dir symlinks outside that root"
  );
});
