"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const AGENT_HOOK = path.join(ROOT, "hooks", "agent-hook.js");
const INSTALL = path.join(ROOT, "scripts", "install.js");
const DOCTOR = path.join(ROOT, "scripts", "doctor.js");
const CLI = path.join(ROOT, "scripts", "cli.js");
const STATE_DIR = path.join(os.tmpdir(), "claude-handoff-state");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-antigravity-test-"));
const tmpConfigDir = path.join(tmpRoot, "cfg");
fs.mkdirSync(tmpConfigDir, { recursive: true });
const createdSids = [];
let seq = 0;

function newSid(label) {
  const sid = `${label}-${process.pid}-${Date.now()}-${++seq}`;
  createdSids.push(sid);
  return sid;
}

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  for (const sid of createdSids) {
    for (const ext of [".txt", ".override", ".json"]) {
      try { fs.unlinkSync(path.join(STATE_DIR, `antigravity-${sid}${ext}`)); } catch {}
    }
  }
});

function makeEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("HANDOFF_") && !k.startsWith("CLAUDE_")) {
      env[k] = v;
    }
  }
  return {
    ...env,
    CLAUDE_CONFIG_DIR: tmpConfigDir,
    ...extra,
  };
}

function makeProject() {
  const dir = path.join(tmpRoot, `proj-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function autoNotePathFor(configDir, projectRoot) {
  const hash = crypto.createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);
  return path.join(configDir, "handoff", "auto", `${hash}.md`);
}

function runAgentHook(payload, envExtra = {}) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [AGENT_HOOK, "antigravity"], {
    input,
    encoding: "utf8",
    env: makeEnv(envExtra),
  });
}

function runScript(script, args, opts = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    ...opts,
  });
}

function runInstalledCommand(command, payload, env) {
  return spawnSync(command, {
    shell: true,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
}

function parseJsonStdout(res) {
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}, stderr=${res.stderr}`);
  assert.equal(res.stderr, "");
  assert.ok(res.stdout.trim().length > 0, "expected JSON stdout");
  return JSON.parse(res.stdout);
}

test("antigravity readTokens always returns null and never estimates from transcript", () => {
  const ag = require("../hooks/agents/antigravity");
  const bigTranscript = path.join(tmpRoot, `big-${++seq}.jsonl`);
  fs.writeFileSync(bigTranscript, JSON.stringify({ input_tokens: 999999, usage: { total_tokens: 999999 } }) + "\n".repeat(5000));

  assert.equal(ag.readTokens(bigTranscript), null);
  assert.equal(ag.readTokens(path.join(tmpRoot, "missing.jsonl")), null);
  assert.equal(ag.readTokens(null), null);
  assert.equal(ag.readTokens(""), null);
});

test("antigravity fails open silently on bad JSON and unknown events", () => {
  const badCases = [
    "{not json",
    "null",
    "[]",
    "",
    { hookEventName: "UnknownEvent", conversationId: "c1" },
    { hookEventName: "PreInvocation", conversationId: "c1" },
  ];
  for (const payload of badCases) {
    const res = runAgentHook(payload);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "");
    assert.equal(res.stderr, "");
  }
});

test("antigravity toEvent maps verified fields, tool names, and subagent detection", () => {
  const ag = require("../hooks/agents/antigravity");
  const sid = "conv-123";

  const start = ag.toEvent({
    hookEventName: "SessionStart",
    conversationId: sid,
    rootConversationId: sid,
    cwd: "/work/repo",
    transcriptPath: "/logs/transcript.jsonl",
  });
  assert.equal(start.kind, "session-start");
  assert.equal(start.sessionId, sid);
  assert.equal(start.transcript, "/logs/transcript.jsonl");
  assert.equal(start.cwd, "/work/repo");
  assert.equal(start.isSubagent, false);

  const sub = ag.toEvent({
    hookEventName: "PreToolUse",
    conversationId: "child-1",
    rootConversationId: sid,
    cwd: "/work/repo",
    toolCall: { id: "t1", name: "run_command", args: { CommandLine: "npm test" } },
  });
  assert.equal(sub.kind, "before-tool");
  assert.equal(sub.tool, "Bash");
  assert.deepEqual(sub.input, { command: "npm test" });
  assert.equal(sub.isSubagent, true);

  const read = ag.toEvent({
    hookEventName: "PreToolUse",
    conversationId: sid,
    rootConversationId: sid,
    toolCall: { id: "t2", name: "read_file", args: { Path: "/work/repo/a.js" } },
  });
  assert.equal(read.tool, "Read");
  assert.deepEqual(read.input, { file_path: "/work/repo/a.js" });

  const write = ag.toEvent({
    hookEventName: "PostToolUse",
    conversationId: sid,
    rootConversationId: sid,
    toolCall: { id: "t3", name: "write_file", args: { Path: "/work/repo/b.js" } },
    error: "",
  });
  assert.equal(write.kind, "after-tool");
  assert.equal(write.tool, "Write");
  assert.deepEqual(write.input, { file_path: "/work/repo/b.js" });
  assert.equal(write.reason, "");

  const editErr = ag.toEvent({
    hookEventName: "PostToolUse",
    conversationId: sid,
    rootConversationId: sid,
    toolCall: { id: "t4", name: "edit_file", args: { Path: "/work/repo/c.js" } },
    error: "Target not found",
  });
  assert.equal(editErr.kind, "after-tool");
  assert.equal(editErr.tool, "Edit");
  assert.deepEqual(editErr.input, { file_path: "/work/repo/c.js" });
  assert.equal(editErr.reason, "Target not found");

  const stop = ag.toEvent({
    hookEventName: "Stop",
    conversationId: sid,
    rootConversationId: sid,
    cwd: "/work/repo",
    lastUserInput: "wrap up",
    terminationReason: "NO_TOOL_CALL",
  });
  assert.equal(stop.kind, "save");
  assert.equal(stop.prompt, "wrap up");
  assert.equal(stop.reason, "Stop: NO_TOOL_CALL");
  assert.equal(stop.isSubagent, false);

  // Subagent Stop and PostToolUse are skipped so they never overwrite parent auto-save.
  assert.equal(
    ag.toEvent({
      hookEventName: "Stop",
      conversationId: "child-1",
      rootConversationId: sid,
      lastUserInput: "subtask",
      terminationReason: "NO_TOOL_CALL",
    }),
    null
  );
  assert.equal(
    ag.toEvent({
      hookEventName: "PostToolUse",
      conversationId: "child-1",
      rootConversationId: sid,
      toolCall: { id: "t5", name: "write_file", args: { Path: "/work/repo/sub.js" } },
    }),
    null
  );
});

test("antigravity toReply emits verified shapes and never emits warnings or Stop continue", () => {
  const ag = require("../hooks/agents/antigravity");

  const startReply = JSON.parse(ag.toReply("session-start", {
    systemMessage: "sys",
    context: "Handoff found: .handoff/CURRENT.md",
    deny: null,
  }));
  assert.deepEqual(startReply, {
    injectSteps: [{ systemMessage: { systemMessage: "Handoff found: .handoff/CURRENT.md" } }],
  });

  const denyReply = JSON.parse(ag.toReply("before-tool", {
    systemMessage: null,
    context: null,
    deny: "Session paused",
  }));
  assert.deepEqual(denyReply, {
    decision: "deny",
    reason: "Session paused",
  });

  // No non-error warning field is documented for prompt / after-tool; Stop must never block stopping.
  assert.equal(ag.toReply("after-tool", { systemMessage: "warn", context: "ctx", deny: null }), "");
  assert.equal(ag.toReply("prompt", { systemMessage: "warn", context: "ctx", deny: null }), "");
  assert.equal(ag.toReply("save", { systemMessage: "warn", context: "ctx", deny: "stop" }), "");
});

test("antigravity SessionStart returns injectSteps pointer and never blocks PreToolUse", () => {
  const proj = makeProject();
  fs.mkdirSync(path.join(proj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".handoff", "CURRENT.md"), "# Current\n", "utf8");

  const sid = newSid("ag-start");
  const start = parseJsonStdout(runAgentHook({
    hookEventName: "SessionStart",
    conversationId: sid,
    rootConversationId: sid,
    cwd: proj,
    transcriptPath: path.join(tmpRoot, "missing.jsonl"),
  }, { HANDOFF_MESSAGES_RESUME: "Read {dir} with {command}" }));

  assert.deepEqual(start, {
    injectSteps: [{ systemMessage: { systemMessage: "Read .handoff with /handoff" } }],
  });

  // Even with a huge transcript and low block limit, PreToolUse never blocks because readTokens is null.
  const huge = path.join(tmpRoot, `huge-${++seq}.jsonl`);
  fs.writeFileSync(huge, "x".repeat(200000));
  const pre = runAgentHook({
    hookEventName: "PreToolUse",
    conversationId: sid,
    rootConversationId: sid,
    cwd: proj,
    transcriptPath: huge,
    toolCall: { id: "t1", name: "run_command", args: { CommandLine: "npm test" } },
  }, { HANDOFF_BLOCK_TOKENS: "100", HANDOFF_WARN_TOKENS: "50", HANDOFF_WRAP_TOKENS: "75" });
  assert.equal(pre.status, 0);
  assert.equal(pre.stdout, "");
  assert.equal(pre.stderr, "");
});

test("antigravity Stop auto-saves from verified PostToolUse edits and lastUserInput, overwrites per project, redacts secrets, and never keeps agent from stopping", () => {
  const proj = makeProject();
  const cfgDir = path.join(tmpRoot, `ag-as-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const sid = newSid("ag-stop");
  const secret = ["sk", "-", "abcdefghijklmnopqrstuvwxyz1234567890"].join("");

  // 1. Edit outside handoff dir is recorded; failed edit and handoff-dir edit are ignored.
  for (const ev of [
    {
      hookEventName: "PostToolUse",
      conversationId: sid,
      rootConversationId: sid,
      cwd: proj,
      toolCall: { id: "1", name: "write_file", args: { Path: path.join(proj, "src", "app.js") } },
      error: "",
    },
    {
      hookEventName: "PostToolUse",
      conversationId: sid,
      rootConversationId: sid,
      cwd: proj,
      toolCall: { id: "2", name: "edit_file", args: { Path: path.join(proj, "src", "fail.js") } },
      error: "edit failed",
    },
    {
      hookEventName: "PostToolUse",
      conversationId: sid,
      rootConversationId: sid,
      cwd: proj,
      toolCall: { id: "3", name: "write_file", args: { Path: path.join(proj, ".handoff", "CURRENT.md") } },
      error: "",
    },
  ]) {
    const res = runAgentHook(ev, { CLAUDE_CONFIG_DIR: cfgDir });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "");
    assert.equal(res.stderr, "");
  }

  // 2. First Stop writes auto-note and outputs nothing (allows stopping).
  const stop1 = runAgentHook({
    hookEventName: "Stop",
    conversationId: sid,
    rootConversationId: sid,
    cwd: proj,
    lastUserInput: `fix bug with key ${secret}`,
    terminationReason: "NO_TOOL_CALL",
  }, { CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(stop1.status, 0);
  assert.equal(stop1.stdout, "");
  assert.equal(stop1.stderr, "");

  const autoDir = path.join(cfgDir, "handoff", "auto");
  const notePath = autoNotePathFor(cfgDir, proj);
  assert.deepEqual(fs.readdirSync(autoDir), [path.basename(notePath)]);
  const saved1 = fs.readFileSync(notePath, "utf8");
  assert.match(saved1, /\(Stop: NO_TOOL_CALL\)/);
  assert.match(saved1, /Files edited:\n- src\/app\.js\n/);
  assert.equal(saved1.includes("src/fail.js"), false);
  assert.equal(saved1.includes(".handoff/CURRENT.md"), false);
  assert.match(saved1, /fix bug with key \[REDACTED\]/);
  assert.equal(saved1.includes(secret), false);

  // 3. Second Stop after another edit overwrites the same note instead of adding a new file.
  runAgentHook({
    hookEventName: "PostToolUse",
    conversationId: sid,
    rootConversationId: sid,
    cwd: proj,
    toolCall: { id: "4", name: "edit_file", args: { Path: path.join(proj, "src", "util.js") } },
    error: "",
  }, { CLAUDE_CONFIG_DIR: cfgDir });
  const stop2 = runAgentHook({
    hookEventName: "Stop",
    conversationId: sid,
    rootConversationId: sid,
    cwd: proj,
    lastUserInput: "clean up util",
    terminationReason: "USER_CANCELED",
  }, { CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(stop2.status, 0);
  assert.equal(stop2.stdout, "");

  assert.deepEqual(fs.readdirSync(autoDir), [path.basename(notePath)]);
  const saved2 = fs.readFileSync(notePath, "utf8");
  assert.match(saved2, /\(Stop: USER_CANCELED\)/);
  assert.match(saved2, /- src\/app\.js\n- src\/util\.js\n/);
  assert.match(saved2, /clean up util/);

  // 4. Next SessionStart surfaces the auto-saved note.
  const next = parseJsonStdout(runAgentHook({
    hookEventName: "SessionStart",
    conversationId: newSid("ag-next"),
    rootConversationId: "next-root",
    cwd: proj,
  }, { CLAUDE_CONFIG_DIR: cfgDir }));
  assert.match(next.injectSteps[0].systemMessage.systemMessage, /Auto-saved from the previous session/i);
  assert.match(next.injectSteps[0].systemMessage.systemMessage, /src\/util\.js/);
});

test("antigravity ignores inherited CLAUDE_PROJECT_DIR, CLAUDE_PLUGIN_ROOT, and CLAUDE_CODE_ENTRYPOINT", () => {
  const wrongProj = makeProject();
  fs.mkdirSync(path.join(wrongProj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(wrongProj, ".handoff", "CURRENT.md"), "# Wrong\n", "utf8");
  fs.writeFileSync(path.join(wrongProj, ".handoff", "config.json"), JSON.stringify({ enabled: false }), "utf8");

  const realProj = makeProject();
  const cfgDir = path.join(tmpRoot, `ag-env-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const sid = newSid("ag-env");
  const inherited = {
    CLAUDE_CONFIG_DIR: cfgDir,
    CLAUDE_PROJECT_DIR: wrongProj,
    CLAUDE_PLUGIN_ROOT: wrongProj,
    CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
  };

  for (let i = 1; i <= 3; i++) {
    const res = runAgentHook({
      hookEventName: "Stop",
      conversationId: sid,
      rootConversationId: sid,
      cwd: realProj,
      lastUserInput: `request number ${i}`,
      terminationReason: "NO_TOOL_CALL",
    }, inherited);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "");
  }

  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, realProj)), true);
  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, wrongProj)), false);
});

test("install, merge, uninstall, and doctor --agent antigravity work with Antigravity hooks.json format", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-ag-inst-"));
  const projectDir = path.join(tmp, "my ag project");
  const homeDir = path.join(tmp, "fake home");
  const claudeDir = path.join(tmp, "claude cfg");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const env = makeEnv({
    CLAUDE_CONFIG_DIR: claudeDir,
    HOME: homeDir,
    USERPROFILE: homeDir,
  });

  try {
    const hooksFile = path.join(projectDir, ".agents", "hooks.json");
    fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
    const foreign = {
      "my-linter-hook": {
        PostToolUse: [
          {
            matcher: "run_command",
            hooks: [{ type: "command", command: "echo foreign-lint", timeout: 10 }],
          },
        ],
      },
    };
    fs.writeFileSync(hooksFile, JSON.stringify(foreign, null, 2) + "\n", "utf8");

    const inst = runScript(CLI, ["install", "--agent", "antigravity", "--hooks", "--target", projectDir], { env });
    assert.equal(inst.status, 0, inst.stderr);
    assert.match(inst.stdout, /\/handoff/);
    assert.match(inst.stdout, /https:\/\/antigravity\.google\/docs\/hooks/);
    assert.match(inst.stdout, /not verified|not available/i);

    const installedHook = path.join(projectDir, ".agents", "handoff", "hooks", "agent-hook.js");
    assert.ok(fs.existsSync(installedHook));
    assert.ok(fs.existsSync(path.join(projectDir, ".agents", "skills", "handoff", "SKILL.md")));

    const afterFirst = fs.readFileSync(hooksFile, "utf8");
    const parsed = JSON.parse(afterFirst);
    assert.deepEqual(parsed["my-linter-hook"], foreign["my-linter-hook"]);
    assert.equal(parsed.hooks, undefined, "Antigravity hooks.json must not have a top-level hooks key");

    // Flat handler list for SessionStart and Stop; matcher group for PostToolUse.
    assert.equal(parsed.handoff.SessionStart.length, 1);
    assert.equal(parsed.handoff.SessionStart[0].type, "command");
    assert.equal(parsed.handoff.SessionStart[0].matcher, undefined);
    assert.match(parsed.handoff.SessionStart[0].command, /" antigravity$/);

    assert.equal(parsed.handoff.Stop.length, 1);
    assert.equal(parsed.handoff.Stop[0].type, "command");
    assert.equal(parsed.handoff.Stop[0].matcher, undefined);

    assert.equal(parsed.handoff.PostToolUse.length, 1);
    assert.equal(parsed.handoff.PostToolUse[0].matcher, "write_file|edit_file");
    assert.equal(parsed.handoff.PostToolUse[0].hooks.length, 1);
    assert.equal(parsed.handoff.PostToolUse[0].hooks[0].type, "command");

    // PreToolUse is not registered because token count is not verified.
    assert.equal(parsed.handoff.PreToolUse, undefined);

    // Re-install is byte-for-byte identical with no extra backup.
    const baksBefore = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("hooks.json.bak-")).length;
    assert.equal(runScript(INSTALL, ["--agent", "antigravity", "--hooks", "--target", projectDir], { env }).status, 0);
    assert.equal(fs.readFileSync(hooksFile, "utf8"), afterFirst);
    const baksAfter = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("hooks.json.bak-")).length;
    assert.equal(baksAfter, baksBefore);

    // Execute installed command against spaced path.
    const stopCmd = parsed.handoff.Stop[0].command;
    const postCmd = parsed.handoff.PostToolUse[0].hooks[0].command;
    const startCmd = parsed.handoff.SessionStart[0].command;
    const sid = newSid("ag-inst");

    assert.equal(runInstalledCommand(postCmd, {
      hookEventName: "PostToolUse",
      conversationId: sid,
      rootConversationId: sid,
      cwd: projectDir,
      toolCall: { id: "1", name: "write_file", args: { Path: path.join(projectDir, "src", "index.js") } },
    }, env).status, 0);

    const stopRes = runInstalledCommand(stopCmd, {
      hookEventName: "Stop",
      conversationId: sid,
      rootConversationId: sid,
      cwd: projectDir,
      lastUserInput: "build index",
      terminationReason: "NO_TOOL_CALL",
    }, env);
    assert.equal(stopRes.status, 0, stopRes.stderr);
    assert.equal(stopRes.stdout, "");

    const startRes = runInstalledCommand(startCmd, {
      hookEventName: "SessionStart",
      conversationId: newSid("ag-inst-next"),
      rootConversationId: "ag-inst-next-root",
      cwd: projectDir,
    }, env);
    assert.equal(startRes.status, 0, startRes.stderr);
    assert.match(JSON.parse(startRes.stdout).injectSteps[0].systemMessage.systemMessage, /src\/index\.js/);

    // Doctor reports healthy project install.
    const doc = runScript(DOCTOR, ["--agent", "antigravity", "--project", projectDir, "--json"], { env });
    assert.equal(doc.status, 0, doc.stdout + doc.stderr);
    const report = JSON.parse(doc.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.skillPresent, true);
    assert.equal(report.scriptsPresent, true);
    assert.equal(report.hooksPresent, true);
    assert.equal(report.events.SessionStart.present, true);
    assert.equal(report.events.PostToolUse.present, true);
    assert.equal(report.events.Stop.present, true);

    // Doctor notices disabled hook group.
    const disabled = structuredClone(parsed);
    disabled.handoff.enabled = false;
    fs.writeFileSync(hooksFile, JSON.stringify(disabled, null, 2) + "\n", "utf8");
    const disDoc = runScript(DOCTOR, ["--agent", "antigravity", "--project", projectDir, "--json"], { env });
    assert.equal(disDoc.status, 1);
    assert.equal(JSON.parse(disDoc.stdout).hooksPresent, false);
    fs.writeFileSync(hooksFile, afterFirst, "utf8");

    // Global install uses HOME/.gemini/config/hooks.json and HOME/.gemini/config/skills/handoff.
    const globalInst = runScript(INSTALL, ["--agent", "antigravity", "--hooks"], { cwd: projectDir, env });
    assert.equal(globalInst.status, 0, globalInst.stderr);
    assert.ok(fs.existsSync(path.join(homeDir, ".gemini", "config", "hooks.json")));
    assert.ok(fs.existsSync(path.join(homeDir, ".gemini", "config", "skills", "handoff", "SKILL.md")));
    const globalDoc = runScript(DOCTOR, ["--agent", "antigravity", "--json"], { cwd: projectDir, env });
    assert.equal(globalDoc.status, 0, globalDoc.stdout + globalDoc.stderr);
    assert.equal(JSON.parse(globalDoc.stdout).ok, true);

    // Uninstall removes only our entries and files, keeping foreign group intact.
    assert.equal(runScript(CLI, ["uninstall", "--agent", "antigravity", "--hooks", "--target", projectDir], { env }).status, 0);
    const afterUninst = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    assert.deepEqual(afterUninst, foreign);
    assert.equal(fs.existsSync(installedHook), false);
    assert.equal(fs.existsSync(path.join(projectDir, ".agents", "skills", "handoff")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("docs/AGENT-SUPPORT.md states Antigravity token count is not verified and only pointer and auto-save work", () => {
  const doc = fs.readFileSync(path.join(ROOT, "docs", "AGENT-SUPPORT.md"), "utf8");
  assert.match(doc, /Antigravity[\s\S]*not verified/i);
  assert.match(doc, /readTokens/i);
  assert.match(doc, /SessionStart/);
  assert.match(doc, /Stop/);
  assert.match(doc, /https:\/\/antigravity\.google\/docs\/hooks/);
});

test("antigravity removes its own expired temporary state files", () => {
  // Private temp folder: other test files prune every old file in the shared one.
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-prune-"));
  const modPath = require.resolve("../hooks/agents/antigravity");
  const cached = require.cache[modPath];
  const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
  let mod;
  try {
    for (const key of Object.keys(saved)) process.env[key] = tmpRoot;
    delete require.cache[modPath];
    mod = require(modPath);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (cached) require.cache[modPath] = cached;
    else delete require.cache[modPath];
  }
  const STATE_DIR = path.join(tmpRoot, "claude-handoff-state");
  const proj = makeProject();
  const env = makeEnv();
  const sid = newSid("prune");
  const name = `.antigravity-${sid}.json.tmp-1-2-ab`;
  const expired = path.join(STATE_DIR, name);
  const foreign = path.join(STATE_DIR, `.other-${sid}.json.tmp-1-2-ab`);
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  fs.mkdirSync(STATE_DIR, { recursive: true });
  for (const file of [expired, foreign]) {
    fs.writeFileSync(file, "{}");
    fs.utimesSync(file, old, old);
  }
  try {
    mod.readSummary(null, null, { sessionId: sid, prompt: "hi" });
    assert.equal(fs.existsSync(expired), false);
    assert.equal(fs.existsSync(foreign), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
