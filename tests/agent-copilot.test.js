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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-copilot-test-"));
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
      try { fs.unlinkSync(path.join(STATE_DIR, `copilot-${sid}${ext}`)); } catch {}
    }
  }
});

function makeEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("HANDOFF_") && !k.startsWith("CLAUDE_") && k !== "COPILOT_HOME") {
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
  return spawnSync(process.execPath, [AGENT_HOOK, "copilot"], {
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

test("copilot readTokens always returns null and never estimates from transcript", () => {
  const copilot = require("../hooks/agents/copilot");
  const bigTranscript = path.join(tmpRoot, `big-${++seq}.jsonl`);
  fs.writeFileSync(
    bigTranscript,
    JSON.stringify({ input_tokens: 999999, usage: { total_tokens: 999999 } }) + "\n".repeat(5000)
  );

  assert.equal(copilot.readTokens(bigTranscript), null);
  assert.equal(copilot.readTokens(path.join(tmpRoot, "missing.jsonl")), null);
  assert.equal(copilot.readTokens(null), null);
  assert.equal(copilot.readTokens(""), null);
});

test("copilot fails open silently on bad JSON and unknown events", () => {
  const badCases = [
    "{not json",
    "null",
    "[]",
    "",
    { hook_event_name: "UnknownEvent", session_id: "s1" },
    { hook_event_name: "ErrorOccurred", session_id: "s1" },
  ];
  for (const payload of badCases) {
    const res = runAgentHook(payload);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "");
    assert.equal(res.stderr, "");
  }
});

test("copilot toEvent maps verified PascalCase fields, Bash input, and subagent detection", () => {
  const copilot = require("../hooks/agents/copilot");
  const sid = "sess-123";

  const start = copilot.toEvent({
    hook_event_name: "SessionStart",
    session_id: sid,
    timestamp: "2026-12-25T10:00:00.000Z",
    cwd: "/work/repo",
    source: "startup",
  });
  assert.equal(start.kind, "session-start");
  assert.equal(start.sessionId, sid);
  assert.equal(start.transcript, null);
  assert.equal(start.cwd, "/work/repo");
  assert.equal(start.reason, "startup");
  assert.equal(start.isSubagent, false);

  const promptEv = copilot.toEvent({
    hook_event_name: "UserPromptSubmit",
    session_id: sid,
    timestamp: "2026-12-25T10:00:01.000Z",
    cwd: "/work/repo",
    prompt: "fix the bug",
  });
  assert.equal(promptEv.kind, "prompt");
  assert.equal(promptEv.prompt, "fix the bug");
  assert.equal(promptEv.transcript, null);
  assert.equal(promptEv.isSubagent, false);

  const bash = copilot.toEvent({
    hook_event_name: "PreToolUse",
    session_id: sid,
    cwd: "/work/repo",
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  });
  assert.equal(bash.kind, "before-tool");
  assert.equal(bash.tool, "Bash");
  assert.deepEqual(bash.input, { command: "npm test" });
  assert.equal(bash.isSubagent, false);

  const subTool = copilot.toEvent({
    hook_event_name: "PostToolUse",
    session_id: sid,
    agent_id: "sub-1",
    agent_type: "research",
    parent_agent_id: "root-1",
    cwd: "/work/repo",
    tool_name: "Edit",
    tool_input: { custom_field: "untouched" },
  });
  assert.equal(subTool.kind, "after-tool");
  assert.equal(subTool.tool, "Edit");
  assert.deepEqual(subTool.input, { custom_field: "untouched" });
  assert.equal(subTool.isSubagent, true);

  const preCompact = copilot.toEvent({
    hook_event_name: "PreCompact",
    session_id: sid,
    cwd: "/work/repo",
    transcript_path: "/logs/events.jsonl",
    trigger: "auto",
  });
  assert.equal(preCompact.kind, "save");
  assert.equal(preCompact.transcript, "/logs/events.jsonl");
  assert.equal(preCompact.reason, "PreCompact: auto");
  assert.equal(preCompact.isSubagent, false);

  const end = copilot.toEvent({
    hook_event_name: "SessionEnd",
    session_id: sid,
    cwd: "/work/repo",
    reason: "user_exit",
  });
  assert.equal(end.kind, "save");
  assert.equal(end.transcript, null);
  assert.equal(end.reason, "SessionEnd: user_exit");
  assert.equal(end.isSubagent, false);

  // Subagent save events are skipped so they never overwrite parent auto-save.
  assert.equal(
    copilot.toEvent({
      hook_event_name: "PreCompact",
      session_id: sid,
      agent_id: "sub-1",
      trigger: "auto",
    }),
    null
  );
  assert.equal(
    copilot.toEvent({
      hook_event_name: "SessionEnd",
      session_id: sid,
      parent_agent_id: "root-1",
      reason: "complete",
    }),
    null
  );
});

test("copilot toReply emits verified reply shape for each event", () => {
  const copilot = require("../hooks/agents/copilot");

  // SessionStart only consumes additionalContext.
  assert.deepEqual(
    JSON.parse(copilot.toReply("session-start", {
      systemMessage: "sys",
      context: "Handoff found: .handoff/CURRENT.md",
      deny: null,
    })),
    { additionalContext: "Handoff found: .handoff/CURRENT.md" }
  );
  assert.deepEqual(
    JSON.parse(copilot.toReply("session-start", {
      systemMessage: "Fallback pointer",
      context: null,
      deny: null,
    })),
    { additionalContext: "Fallback pointer" }
  );

  // PreToolUse deny uses flat permissionDecision / permissionDecisionReason.
  assert.deepEqual(
    JSON.parse(copilot.toReply("before-tool", {
      systemMessage: null,
      context: null,
      deny: "Session paused",
    })),
    {
      permissionDecision: "deny",
      permissionDecisionReason: "Session paused",
    }
  );
  assert.equal(
    copilot.toReply("before-tool", { systemMessage: "warn", context: "ctx", deny: null }),
    ""
  );

  // PostToolUse is where additionalContext warnings can be shown after a tool call.
  assert.deepEqual(
    JSON.parse(copilot.toReply("after-tool", {
      systemMessage: "warn msg",
      context: "detailed warning context",
      deny: null,
    })),
    { additionalContext: "detailed warning context" }
  );
  assert.deepEqual(
    JSON.parse(copilot.toReply("after-tool", {
      systemMessage: "warn only",
      context: null,
      deny: null,
    })),
    { additionalContext: "warn only" }
  );

  // UserPromptSubmit output is dropped for command hooks; save output is ignored.
  assert.equal(copilot.toReply("prompt", { systemMessage: "warn", context: "ctx", deny: null }), "");
  assert.equal(copilot.toReply("save", { systemMessage: "warn", context: "ctx", deny: "stop" }), "");
});

test("copilot SessionStart returns additionalContext pointer without transcript_path and PreToolUse never blocks", () => {
  const proj = makeProject();
  fs.mkdirSync(path.join(proj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".handoff", "CURRENT.md"), "# Current\n", "utf8");

  const sid = newSid("cp-start");
  const start = parseJsonStdout(runAgentHook({
    hook_event_name: "SessionStart",
    session_id: sid,
    timestamp: "2026-12-25T10:00:00.000Z",
    cwd: proj,
    source: "startup",
  }, { HANDOFF_MESSAGES_RESUME: "Read {dir} with {command}" }));

  assert.deepEqual(start, {
    additionalContext: "Read .handoff with /handoff",
  });

  // Even with low block limits and a huge file, PreToolUse never blocks because readTokens is null.
  const huge = path.join(tmpRoot, `huge-${++seq}.jsonl`);
  fs.writeFileSync(huge, "x".repeat(200000));
  const pre = runAgentHook({
    hook_event_name: "PreToolUse",
    session_id: sid,
    cwd: proj,
    transcript_path: huge,
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  }, { HANDOFF_BLOCK_TOKENS: "100", HANDOFF_WARN_TOKENS: "50", HANDOFF_WRAP_TOKENS: "75" });
  assert.equal(pre.status, 0);
  assert.equal(pre.stdout, "");
  assert.equal(pre.stderr, "");
});

test("copilot records redacted prompts from UserPromptSubmit and auto-saves on PreCompact and SessionEnd", () => {
  const proj = makeProject();
  const cfgDir = path.join(tmpRoot, `cp-as-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const sid = newSid("cp-save");
  const secret = ["sk", "-", "abcdefghijklmnopqrstuvwxyz1234567890"].join("");

  // Fewer than 3 prompts does not auto-save.
  for (const text of ["first task", `second task ${secret}`]) {
    const res = runAgentHook({
      hook_event_name: "UserPromptSubmit",
      session_id: sid,
      cwd: proj,
      prompt: text,
    }, { CLAUDE_CONFIG_DIR: cfgDir });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "");
  }
  // Subagent prompt is ignored.
  assert.equal(runAgentHook({
    hook_event_name: "UserPromptSubmit",
    session_id: sid,
    agent_id: "sub-1",
    cwd: proj,
    prompt: "subagent internal prompt",
  }, { CLAUDE_CONFIG_DIR: cfgDir }).status, 0);

  const notePath = autoNotePathFor(cfgDir, proj);
  const earlySave = runAgentHook({
    hook_event_name: "PreCompact",
    session_id: sid,
    cwd: proj,
    transcript_path: path.join(tmpRoot, "missing-events.jsonl"),
    trigger: "auto",
  }, { CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(earlySave.status, 0);
  assert.equal(earlySave.stdout, "");
  assert.equal(fs.existsSync(notePath), false);

  // Third user prompt enables auto-save on PreCompact and SessionEnd (even without transcript_path).
  assert.equal(runAgentHook({
    hook_event_name: "UserPromptSubmit",
    session_id: sid,
    cwd: proj,
    prompt: "third task finalize",
  }, { CLAUDE_CONFIG_DIR: cfgDir }).status, 0);

  const compactRes = runAgentHook({
    hook_event_name: "PreCompact",
    session_id: sid,
    cwd: proj,
    transcript_path: path.join(tmpRoot, "missing-events.jsonl"),
    trigger: "manual",
  }, { CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(compactRes.status, 0);
  assert.equal(compactRes.stdout, "");
  assert.equal(compactRes.stderr, "");

  assert.equal(fs.existsSync(notePath), true);
  const saved1 = fs.readFileSync(notePath, "utf8");
  assert.match(saved1, /\(PreCompact: manual\)/);
  assert.match(saved1, /first task/);
  assert.match(saved1, /second task \[REDACTED\]/);
  assert.equal(saved1.includes(secret), false);
  assert.equal(saved1.includes("subagent internal prompt"), false);
  assert.match(saved1, /third task finalize/);

  // SessionEnd (which has no transcript_path in Copilot) overwrites the same note.
  const endRes = runAgentHook({
    hook_event_name: "SessionEnd",
    session_id: sid,
    cwd: proj,
    reason: "user_exit",
  }, { CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(endRes.status, 0);
  assert.equal(endRes.stdout, "");
  assert.equal(endRes.stderr, "");

  const autoDir = path.join(cfgDir, "handoff", "auto");
  assert.deepEqual(fs.readdirSync(autoDir), [path.basename(notePath)]);
  const saved2 = fs.readFileSync(notePath, "utf8");
  assert.match(saved2, /\(SessionEnd: user_exit\)/);
  assert.match(saved2, /third task finalize/);

  // Next SessionStart surfaces the auto-saved note.
  const next = parseJsonStdout(runAgentHook({
    hook_event_name: "SessionStart",
    session_id: newSid("cp-next"),
    cwd: proj,
    source: "startup",
  }, { CLAUDE_CONFIG_DIR: cfgDir }));
  assert.match(next.additionalContext, /Auto-saved from the previous session/i);
  assert.match(next.additionalContext, /third task finalize/);
});

test("copilot ignores inherited CLAUDE_PROJECT_DIR, CLAUDE_PLUGIN_ROOT, and CLAUDE_CODE_ENTRYPOINT", () => {
  const wrongProj = makeProject();
  fs.mkdirSync(path.join(wrongProj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(wrongProj, ".handoff", "CURRENT.md"), "# Wrong\n", "utf8");
  fs.writeFileSync(path.join(wrongProj, ".handoff", "config.json"), JSON.stringify({ enabled: false }), "utf8");

  const realProj = makeProject();
  const cfgDir = path.join(tmpRoot, `cp-env-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const sid = newSid("cp-env");
  const inherited = {
    CLAUDE_CONFIG_DIR: cfgDir,
    CLAUDE_PROJECT_DIR: wrongProj,
    CLAUDE_PLUGIN_ROOT: wrongProj,
    CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
  };

  for (let i = 1; i <= 3; i++) {
    assert.equal(runAgentHook({
      hook_event_name: "UserPromptSubmit",
      session_id: sid,
      cwd: realProj,
      prompt: `request number ${i}`,
    }, inherited).status, 0);
  }
  assert.equal(runAgentHook({
    hook_event_name: "SessionEnd",
    session_id: sid,
    cwd: realProj,
    reason: "complete",
  }, inherited).status, 0);

  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, realProj)), true);
  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, wrongProj)), false);
});

test("install, merge, uninstall, and doctor --agent copilot work with Copilot hooks JSON format", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-cp-inst-"));
  const projectDir = path.join(tmp, "my copilot project");
  const homeDir = path.join(tmp, "fake home");
  const copilotHome = path.join(tmp, "custom copilot home");
  const claudeDir = path.join(tmp, "claude cfg");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(copilotHome, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const env = makeEnv({
    CLAUDE_CONFIG_DIR: claudeDir,
    HOME: homeDir,
    USERPROFILE: homeDir,
  });

  try {
    const hooksFile = path.join(projectDir, ".github", "hooks", "handoff.json");
    fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
    const foreign = {
      version: 1,
      hooks: {
        SessionStart: [
          { type: "command", command: "echo foreign-start", timeoutSec: 15 },
        ],
        PostToolUse: [
          { type: "command", command: "echo foreign-post", timeoutSec: 20 },
        ],
      },
    };
    fs.writeFileSync(hooksFile, JSON.stringify(foreign, null, 2) + "\n", "utf8");

    const inst = runScript(CLI, ["install", "--agent", "copilot", "--hooks", "--target", projectDir], { env });
    assert.equal(inst.status, 0, inst.stderr);
    assert.match(inst.stdout, /\/handoff/);
    assert.match(inst.stdout, /https:\/\/docs\.github\.com\/en\/copilot\/reference\/hooks-reference/);
    assert.match(inst.stdout, /not verified|not available/i);

    const installedHook = path.join(projectDir, ".github", "handoff", "hooks", "agent-hook.js");
    assert.ok(fs.existsSync(installedHook));
    assert.ok(fs.existsSync(path.join(projectDir, ".github", "skills", "handoff", "SKILL.md")));

    const afterFirst = fs.readFileSync(hooksFile, "utf8");
    const parsed = JSON.parse(afterFirst);
    assert.equal(parsed.version, 1);
    assert.deepEqual(parsed.hooks.PostToolUse, foreign.hooks.PostToolUse);
    assert.equal(parsed.hooks.SessionStart.length, 2);
    assert.deepEqual(parsed.hooks.SessionStart[0], foreign.hooks.SessionStart[0]);
    assert.equal(parsed.hooks.SessionStart[1].type, "command");
    assert.equal(typeof parsed.hooks.SessionStart[1].timeoutSec, "number");
    assert.equal(parsed.hooks.SessionStart[1].timeout, undefined);
    assert.match(parsed.hooks.SessionStart[1].command, /" copilot$/);

    // Flat handler arrays for UserPromptSubmit, PreCompact, SessionEnd.
    for (const ev of ["UserPromptSubmit", "PreCompact", "SessionEnd"]) {
      assert.equal(parsed.hooks[ev].length, 1, `expected 1 entry for ${ev}`);
      assert.equal(parsed.hooks[ev][0].type, "command");
      assert.equal(typeof parsed.hooks[ev][0].timeoutSec, "number");
      assert.match(parsed.hooks[ev][0].command, /" copilot$/);
    }
    // PreToolUse is not registered because token count is not verified.
    assert.equal(parsed.hooks.PreToolUse, undefined);

    // Re-install is byte-for-byte identical with no extra backup.
    const baksBefore = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("handoff.json.bak-")).length;
    assert.equal(runScript(INSTALL, ["--agent", "copilot", "--hooks", "--target", projectDir], { env }).status, 0);
    assert.equal(fs.readFileSync(hooksFile, "utf8"), afterFirst);
    const baksAfter = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("handoff.json.bak-")).length;
    assert.equal(baksAfter, baksBefore);

    // Execute installed command against spaced path.
    const promptCmd = parsed.hooks.UserPromptSubmit[0].command;
    const endCmd = parsed.hooks.SessionEnd[0].command;
    const startCmd = parsed.hooks.SessionStart[1].command;
    const sid = newSid("cp-inst");

    for (let i = 1; i <= 3; i++) {
      assert.equal(runInstalledCommand(promptCmd, {
        hook_event_name: "UserPromptSubmit",
        session_id: sid,
        cwd: projectDir,
        prompt: `step ${i} build index`,
      }, env).status, 0);
    }
    const endRes = runInstalledCommand(endCmd, {
      hook_event_name: "SessionEnd",
      session_id: sid,
      cwd: projectDir,
      reason: "user_exit",
    }, env);
    assert.equal(endRes.status, 0, endRes.stderr);
    assert.equal(endRes.stdout, "");

    const startRes = runInstalledCommand(startCmd, {
      hook_event_name: "SessionStart",
      session_id: newSid("cp-inst-next"),
      cwd: projectDir,
      source: "startup",
    }, env);
    assert.equal(startRes.status, 0, startRes.stderr);
    assert.match(JSON.parse(startRes.stdout).additionalContext, /step 3 build index/);

    // Doctor reports healthy project install.
    const doc = runScript(DOCTOR, ["--agent", "copilot", "--project", projectDir, "--json"], { env });
    assert.equal(doc.status, 0, doc.stdout + doc.stderr);
    const report = JSON.parse(doc.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.skillPresent, true);
    assert.equal(report.scriptsPresent, true);
    assert.equal(report.hooksPresent, true);
    assert.equal(report.events.SessionStart.present, true);
    assert.equal(report.events.UserPromptSubmit.present, true);
    assert.equal(report.events.PreCompact.present, true);
    assert.equal(report.events.SessionEnd.present, true);

    // Doctor notices disableAllHooks: true.
    const disabled = structuredClone(parsed);
    disabled.disableAllHooks = true;
    fs.writeFileSync(hooksFile, JSON.stringify(disabled, null, 2) + "\n", "utf8");
    const disDoc = runScript(DOCTOR, ["--agent", "copilot", "--project", projectDir, "--json"], { env });
    assert.equal(disDoc.status, 1);
    assert.equal(JSON.parse(disDoc.stdout).hooksPresent, false);
    fs.writeFileSync(hooksFile, afterFirst, "utf8");

    // Global install uses COPILOT_HOME/hooks/handoff.json when set, or HOME/.copilot/hooks/handoff.json by default.
    const customEnv = { ...env, COPILOT_HOME: copilotHome };
    assert.equal(runScript(INSTALL, ["--agent", "copilot", "--hooks"], { cwd: projectDir, env: customEnv }).status, 0);
    assert.ok(fs.existsSync(path.join(copilotHome, "hooks", "handoff.json")));
    assert.ok(fs.existsSync(path.join(homeDir, ".copilot", "skills", "handoff", "SKILL.md")));
    const customDoc = runScript(DOCTOR, ["--agent", "copilot", "--json"], { cwd: projectDir, env: customEnv });
    assert.equal(customDoc.status, 0, customDoc.stdout + customDoc.stderr);
    assert.equal(JSON.parse(customDoc.stdout).ok, true);

    assert.equal(runScript(INSTALL, ["--agent", "copilot", "--hooks"], { cwd: projectDir, env }).status, 0);
    assert.ok(fs.existsSync(path.join(homeDir, ".copilot", "hooks", "handoff.json")));
    const globalDoc = runScript(DOCTOR, ["--agent", "copilot", "--json"], { cwd: projectDir, env });
    assert.equal(globalDoc.status, 0, globalDoc.stdout + globalDoc.stderr);
    assert.equal(JSON.parse(globalDoc.stdout).ok, true);

    // --no-auto-save removes UserPromptSubmit, PreCompact, SessionEnd while keeping SessionStart.
    assert.equal(
      runScript(INSTALL, ["--agent", "copilot", "--hooks", "--no-auto-save", "--target", projectDir], { env }).status,
      0
    );
    const noAutoParsed = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    assert.equal(noAutoParsed.hooks.SessionStart.length, 2);
    assert.equal(noAutoParsed.hooks.UserPromptSubmit, undefined);
    assert.equal(noAutoParsed.hooks.PreCompact, undefined);
    assert.equal(noAutoParsed.hooks.SessionEnd, undefined);

    // Uninstall removes only our entries and files, keeping foreign hooks intact.
    assert.equal(runScript(CLI, ["uninstall", "--agent", "copilot", "--hooks", "--target", projectDir], { env }).status, 0);
    const afterUninst = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    assert.deepEqual(afterUninst, foreign);
    assert.equal(fs.existsSync(installedHook), false);
    assert.equal(fs.existsSync(path.join(projectDir, ".github", "skills", "handoff")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("docs/AGENT-SUPPORT.md states Copilot CLI token count is not verified and only pointer and auto-save work", () => {
  const doc = fs.readFileSync(path.join(ROOT, "docs", "AGENT-SUPPORT.md"), "utf8");
  assert.match(doc, /Copilot CLI[\s\S]*not verified/i);
  assert.match(doc, /readTokens/i);
  assert.match(doc, /SessionStart/);
  assert.match(doc, /PreCompact/);
  assert.match(doc, /SessionEnd/);
  assert.match(doc, /https:\/\/docs\.github\.com\/en\/copilot\/reference\/hooks-reference/);
});

test("copilot removes its own expired temporary state files", () => {
  // Private temp folder: other test files prune every old file in the shared one.
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-prune-"));
  const modPath = require.resolve("../hooks/agents/copilot");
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
  const name = `.copilot-${sid}.json.tmp-1-2-ab`;
  const expired = path.join(STATE_DIR, name);
  const foreign = path.join(STATE_DIR, `.other-${sid}.json.tmp-1-2-ab`);
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  fs.mkdirSync(STATE_DIR, { recursive: true });
  for (const file of [expired, foreign]) {
    fs.writeFileSync(file, "{}");
    fs.utimesSync(file, old, old);
  }
  try {
    mod.recordPrompt({ kind: "prompt", sessionId: sid, prompt: "hi", cwd: proj }, env);
    assert.equal(fs.existsSync(expired), false);
    assert.equal(fs.existsSync(foreign), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
