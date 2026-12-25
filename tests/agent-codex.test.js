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
const guard = require("../hooks/session-length-guard");
const autoSave = require("../hooks/auto-save");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-codex-test-"));
const tmpConfigDir = path.join(tmpRoot, "cfg");
fs.mkdirSync(tmpConfigDir, { recursive: true });
const STATE_DIR = path.join(os.tmpdir(), "claude-handoff-state");
const createdSids = [];

function newSid(label) {
  const sid = `${label}-${process.pid}-${Date.now()}-${++seq}`;
  createdSids.push(sid);
  return sid;
}

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  for (const sid of createdSids) {
    for (const ext of [".txt", ".override"]) {
      try { fs.unlinkSync(path.join(STATE_DIR, `codex-${sid}${ext}`)); } catch {}
    }
  }
});

let seq = 0;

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

function writeJsonl(name, lines) {
  const filePath = path.join(tmpRoot, `${name}-${++seq}.jsonl`);
  const content = lines
    .map((line) => (typeof line === "string" ? line : JSON.stringify(line)))
    .join("\n") + "\n";
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

function tokenLine(inputTokens, cachedTokens = 0, totalInputTokens = inputTokens * 10) {
  return {
    timestamp: "2026-12-25T10:00:00.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: {
          input_tokens: totalInputTokens,
          cached_input_tokens: cachedTokens * 10,
          output_tokens: 50000,
          total_tokens: totalInputTokens + 50000,
        },
        last_token_usage: {
          input_tokens: inputTokens,
          cached_input_tokens: cachedTokens,
          output_tokens: 760,
          total_tokens: inputTokens + 760,
        },
        model_context_window: 258400,
      },
    },
  };
}

function sessionMeta(cwd) {
  return {
    timestamp: "2026-12-25T09:59:00.000Z",
    type: "session_meta",
    payload: { id: "sess-meta-1", cwd, cli_version: "0.0.0" },
  };
}

function runAgentHook(args, payload, envExtra = {}) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  return spawnSync(process.execPath, [AGENT_HOOK, ...args], {
    input,
    encoding: "utf8",
    env: makeEnv(envExtra),
  });
}

function autoNotePathFor(configDir, projectRoot) {
  const hash = crypto.createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);
  return path.join(configDir, "handoff", "auto", `${hash}.md`);
}

function parseJsonStdout(res) {
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}, stderr=${res.stderr}`);
  assert.equal(res.stderr, "");
  assert.ok(res.stdout.trim().length > 0, "expected JSON stdout");
  return JSON.parse(res.stdout);
}

test("agent-hook fails open silently on unknown agents, traversal names, missing arg, and bad JSON", () => {
  const badCases = [
    [[], { hook_event_name: "PostToolUse" }],
    [["unknown-agent"], { hook_event_name: "PostToolUse" }],
    [["../codex"], { hook_event_name: "PostToolUse" }],
    [["__proto__"], { hook_event_name: "PostToolUse" }],
    [["constructor"], { hook_event_name: "PostToolUse" }],
    [["toString"], { hook_event_name: "PostToolUse" }],
    [["codex"], "{not json"],
    [["codex"], "null"],
    [["codex"], "[]"],
    [["codex"], ""],
    [["codex"], { hook_event_name: "UnknownEvent", session_id: "s1" }],
    [["codex"], { hook_event_name: "PostToolUse", session_id: "s1", transcript_path: path.join(tmpRoot, "missing.jsonl") }],
  ];

  for (const [args, payload] of badCases) {
    const res = runAgentHook(args, payload);
    assert.equal(res.status, 0, `args=${JSON.stringify(args)}`);
    assert.equal(res.stdout, "", `expected empty stdout for args=${JSON.stringify(args)}`);
    assert.equal(res.stderr, "", `expected empty stderr for args=${JSON.stringify(args)}`);
  }
});

test("codex readTokens handles real shape, cached tokens, total_token_usage, compaction, and surprises", () => {
  const codex = require("../hooks/agents/codex");
  const proj = makeProject();

  // Cached tokens are inside input_tokens; huge total_token_usage is ignored.
  const normal = writeJsonl("codex-normal", [
    sessionMeta(proj),
    tokenLine(111655, 109459, 999999999),
  ]);
  assert.equal(codex.readTokens(normal), 111655);

  // Null info line after a valid line is skipped.
  const withNullInfo = writeJsonl("codex-null-info", [
    sessionMeta(proj),
    tokenLine(102000, 90000),
    { timestamp: "2026-12-25T10:01:00.000Z", type: "event_msg", payload: { type: "token_count", info: null } },
  ]);
  assert.equal(codex.readTokens(withNullInfo), 102000);

  // Compaction using "type":"compacted" returns 0.
  const compacted = writeJsonl("codex-compacted", [
    sessionMeta(proj),
    tokenLine(160000, 140000),
    { timestamp: "2026-12-25T10:02:00.000Z", type: "compacted", payload: { message: "compacted" } },
  ]);
  assert.equal(codex.readTokens(compacted), 0);

  // Compaction using payload.type "context_compacted" returns 0.
  const ctxCompacted = writeJsonl("codex-ctx-compacted", [
    sessionMeta(proj),
    tokenLine(160000, 140000),
    { timestamp: "2026-12-25T10:02:00.000Z", type: "event_msg", payload: { type: "context_compacted" } },
  ]);
  assert.equal(codex.readTokens(ctxCompacted), 0);

  // Empty, broken, meta-only, and missing transcripts return null.
  const empty = path.join(tmpRoot, `empty-${++seq}.jsonl`);
  fs.writeFileSync(empty, "", "utf8");
  assert.equal(codex.readTokens(empty), null);

  const broken = writeJsonl("codex-broken", ["{broken", "not json at all"]);
  assert.equal(codex.readTokens(broken), null);

  const metaOnly = writeJsonl("codex-meta-only", [sessionMeta(proj)]);
  assert.equal(codex.readTokens(metaOnly), null);

  assert.equal(codex.readTokens(path.join(tmpRoot, "does-not-exist.jsonl")), null);
  assert.equal(codex.readTokens(null), null);

  // Surprise shape on latest non-null token_count returns null (never falls back to stale count).
  const surpriseShape = writeJsonl("codex-surprise", [
    sessionMeta(proj),
    tokenLine(120000, 50000),
    {
      timestamp: "2026-12-25T10:03:00.000Z",
      type: "event_msg",
      payload: { type: "token_count", info: { last_token_usage: { prompt_tokens: 180000 } } },
    },
  ]);
  assert.equal(codex.readTokens(surpriseShape), null);
});

test("codex warns once per threshold, re-arms after compaction, and supports override length", () => {
  const proj = makeProject();
  const sid = newSid("codex-thresh");
  const t = writeJsonl("codex-thresh", [sessionMeta(proj), tokenLine(50000, 40000)]);

  // Below threshold -> silent
  const below = runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj });
  assert.equal(below.status, 0);
  assert.equal(below.stdout, "");

  // 100k threshold fires once
  fs.appendFileSync(t, JSON.stringify(tokenLine(105000, 100000)) + "\n");
  const warn1 = parseJsonStdout(runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj }));
  assert.match(warn1.systemMessage, /105k/);
  assert.match(warn1.systemMessage, /\$handoff/);
  assert.equal(warn1.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(warn1.hookSpecificOutput.additionalContext, /\$handoff/);

  // Same bucket -> silent
  const warn1Repeat = runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj });
  assert.equal(warn1Repeat.stdout, "");

  // 130k threshold fires once
  fs.appendFileSync(t, JSON.stringify(tokenLine(132000, 120000)) + "\n");
  const wrap1 = parseJsonStdout(runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj }));
  assert.match(wrap1.systemMessage, /132k/);
  assert.match(wrap1.systemMessage, /Start no new work/);

  // 150k threshold fires once
  fs.appendFileSync(t, JSON.stringify(tokenLine(152000, 140000)) + "\n");
  const block1 = parseJsonStdout(runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj }));
  assert.match(block1.systemMessage, /152k/);
  assert.match(block1.systemMessage, /override length/);

  // Same bucket -> silent
  const block1Repeat = runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj });
  assert.equal(block1Repeat.stdout, "");

  // Compaction resets bucket so 100k fires again
  fs.appendFileSync(t, JSON.stringify({ type: "compacted", payload: {} }) + "\n");
  const afterCompact = runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj });
  assert.equal(afterCompact.stdout, "");

  fs.appendFileSync(t, JSON.stringify(tokenLine(104000, 90000)) + "\n");
  const rearmed = parseJsonStdout(runAgentHook(["codex"], { hook_event_name: "PostToolUse", session_id: sid, transcript_path: t, cwd: proj }));
  assert.match(rearmed.systemMessage, /104k/);

  // At 155k, Bash non-handoff is denied; override length extends to 185k and allows it
  fs.appendFileSync(t, JSON.stringify(tokenLine(155000, 140000)) + "\n");
  const denied = parseJsonStdout(runAgentHook(["codex"], {
    hook_event_name: "PreToolUse",
    session_id: sid,
    transcript_path: t,
    cwd: proj,
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  }));
  assert.equal(denied.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(denied.continue, undefined);
  assert.equal(denied.stopReason, undefined);
  assert.equal(denied.suppressOutput, undefined);
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /\$handoff/);
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /cat/);
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /type/);
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /Get-Content/);
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /override length/);

  const ov = parseJsonStdout(runAgentHook(["codex"], {
    hook_event_name: "UserPromptSubmit",
    session_id: sid,
    transcript_path: t,
    cwd: proj,
    prompt: "override length",
  }));
  assert.match(ov.systemMessage, /185k/);
  assert.equal(ov.hookSpecificOutput.hookEventName, "UserPromptSubmit");

  const allowedAfterOv = runAgentHook(["codex"], {
    hook_event_name: "PreToolUse",
    session_id: sid,
    transcript_path: t,
    cwd: proj,
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  });
  assert.equal(allowedAfterOv.status, 0);
  assert.equal(allowedAfterOv.stdout, "");
});

test("codex ignores inherited CLAUDE_PROJECT_DIR, CLAUDE_PLUGIN_ROOT, and CLAUDE_CODE_ENTRYPOINT", () => {
  const wrongProj = makeProject();
  fs.mkdirSync(path.join(wrongProj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(wrongProj, ".handoff", "config.json"), JSON.stringify({ enabled: false }), "utf8");

  const realProj = makeProject();
  fs.mkdirSync(path.join(realProj, ".handoff"), { recursive: true });
  const sid = newSid("codex-env");
  const t = writeJsonl("codex-env", [sessionMeta(realProj), tokenLine(160000, 140000)]);

  const inherited = {
    CLAUDE_PROJECT_DIR: wrongProj,
    CLAUDE_PLUGIN_ROOT: wrongProj,
    CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
  };

  // Must still block at 150k (not disabled by wrongProj, not raised to 200k by sdk-ts).
  const denied = parseJsonStdout(runAgentHook(["codex"], {
    hook_event_name: "PreToolUse",
    session_id: sid,
    transcript_path: t,
    cwd: realProj,
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  }, inherited));
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /limit 150k/);

  // Auto-save must still write for realProj (not skipped by inherited sdk-ts).
  const cfgDir = path.join(tmpRoot, `env-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const saveTranscript = writeJsonl("codex-env-save", [
    sessionMeta(realProj),
    { type: "event_msg", payload: { type: "user_message", message: "one" } },
    { type: "event_msg", payload: { type: "user_message", message: "two" } },
    { type: "event_msg", payload: { type: "user_message", message: "three" } },
  ]);
  const saveRes = runAgentHook(["codex"], {
    hook_event_name: "SessionEnd",
    session_id: sid,
    transcript_path: saveTranscript,
    cwd: realProj,
    reason: "other",
  }, { ...inherited, CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(saveRes.status, 0);
  assert.equal(saveRes.stdout, "");
  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, realProj)), true);
  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, wrongProj)), false);
});

test("a run with no person present is never blocked", () => {
  const proj = makeProject();
  const env = makeEnv();

  const res = guard.decide(
    {
      kind: "before-tool",
      sessionId: newSid("headless"),
      transcript: null,
      cwd: proj,
      tool: "Bash",
      input: { command: "npm test" },
      isHeadless: true,
    },
    { env, readTokens: () => 500000, skillCommand: "$handoff", statePrefix: "codex", allowReadShell: true, allowPatch: true }
  );
  assert.equal(res, null);

  const cfgDir = path.join(tmpRoot, `headless-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  autoSave.decide(
    { kind: "save", cwd: proj, transcript: null, reason: "SessionEnd: other", isHeadless: true },
    {
      env: makeEnv({ CLAUDE_CONFIG_DIR: cfgDir }),
      readSummary: () => ({
        requests: ["one", "two", "three"],
        editedFiles: ["src/a.js"],
        lastReply: "done",
        lastEditOutsideTs: Date.now(),
        lastRequestTs: Date.now(),
      }),
    }
  );
  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, proj)), false);
});

test("codex exec is recognised from the session file and not blocked, an interactive run is", () => {
  const proj = makeProject();
  const run = (firstLine) => runAgentHook(["codex"], {
    hook_event_name: "PreToolUse",
    session_id: newSid("exec"),
    transcript_path: writeJsonl("exec", [firstLine, tokenLine(500000)]),
    cwd: proj,
    tool_name: "Bash",
    tool_input: { command: "npm test" },
  });
  const meta = (payload) => ({ type: "session_meta", payload: { ...payload, base_instructions: "x".repeat(20000) } });
  const isDenied = (res) => parseJsonStdout(res).hookSpecificOutput.permissionDecision === "deny";

  const exec = run(meta({ originator: "codex_exec", source: "exec" }));
  assert.equal(exec.status, 0);
  assert.equal(exec.stdout, "");
  assert.ok(isDenied(run(meta({ originator: "codex-tui", source: "cli" }))));
  assert.ok(isDenied(run("not json")));
  assert.ok(isDenied(run({ type: "event_msg", payload: { source: "exec" } })));
});

test("codex gate checks apply_patch rules (add, update, delete, move, mixed, .., malformed) and read-only shell", () => {
  const proj = makeProject();
  const sid = newSid("codex-gate");
  const t = writeJsonl("codex-gate", [sessionMeta(proj), tokenLine(160000, 140000)]);

  function checkTool(toolName, toolInput, envExtra = {}) {
    const res = runAgentHook(["codex"], {
      hook_event_name: "PreToolUse",
      session_id: sid,
      transcript_path: t,
      cwd: proj,
      tool_name: toolName,
      tool_input: toolInput,
    }, envExtra);
    assert.equal(res.status, 0);
    assert.equal(res.stderr, "");
    if (!res.stdout.trim()) return "allow";
    const parsed = JSON.parse(res.stdout);
    return parsed.hookSpecificOutput.permissionDecision;
  }

  // Allowed patches: add, update, POSIX and Windows relative paths, absolute inside handoff, literal +*** Delete File: text
  const addPosix = "*** Begin Patch\n*** Add File: .handoff/CURRENT.md\n+# Current\n+*** Delete File: fake\n*** End Patch";
  const addWin = "*** Begin Patch\n*** Add File: .handoff\\logs\\next.md\n+# Next\n*** End Patch";
  const updateAbs = `*** Begin Patch\n*** Update File: ${path.join(proj, ".handoff", "CURRENT.md")}\n@@\n-# Current\n+# Updated\n*** End Patch`;
  assert.equal(checkTool("apply_patch", { command: addPosix }), "allow");
  assert.equal(checkTool("apply_patch", { command: addWin }), "allow");
  assert.equal(checkTool("apply_patch", { command: updateAbs }), "allow");

  // Refused patches: delete, move, mixed allowed+refused, .., malformed, empty
  const delPatch = "*** Begin Patch\n*** Delete File: .handoff/CURRENT.md\n*** End Patch";
  const movePatch = "*** Begin Patch\n*** Update File: .handoff/CURRENT.md\n*** Move to: .handoff/OTHER.md\n@@\n-a\n+b\n*** End Patch";
  const mixedPatch = "*** Begin Patch\n*** Update File: .handoff/CURRENT.md\n@@\n-a\n+b\n*** Update File: src/app.js\n@@\n-x\n+y\n*** End Patch";
  const dotDotEscape = "*** Begin Patch\n*** Update File: .handoff/../src/app.js\n@@\n-x\n+y\n*** End Patch";
  const dotDotInside = "*** Begin Patch\n*** Update File: .handoff/sub/../CURRENT.md\n@@\n-x\n+y\n*** End Patch";
  const badPatch = "just some text";
  const emptyPatch = "*** Begin Patch\n*** End Patch";
  const unknownDirective = "*** Begin Patch\n*** Rename File: .handoff/a.md\n*** End Patch";

  assert.equal(checkTool("apply_patch", { command: delPatch }), "deny");
  assert.equal(checkTool("apply_patch", { command: movePatch }), "deny");
  assert.equal(checkTool("apply_patch", { command: mixedPatch }), "deny");
  assert.equal(checkTool("apply_patch", { command: dotDotEscape }), "deny");
  assert.equal(checkTool("apply_patch", { command: dotDotInside }), "deny");
  assert.equal(checkTool("apply_patch", { command: badPatch }), "deny");
  assert.equal(checkTool("apply_patch", { command: emptyPatch }), "deny");
  assert.equal(checkTool("apply_patch", { command: unknownDirective }), "deny");

  // Read-only shell commands for allowed handoff paths
  assert.equal(checkTool("Bash", { command: "cat .handoff/CURRENT.md" }), "allow");
  assert.equal(checkTool("Bash", { command: "cat -n .handoff/CURRENT.md" }), "allow");
  assert.equal(checkTool("Bash", { command: "type .handoff\\CURRENT.md" }), "allow");
  assert.equal(checkTool("Bash", { command: "Get-Content .handoff/CURRENT.md" }), "allow");
  assert.equal(checkTool("Bash", { command: "Get-Content -Raw -Path .handoff\\CURRENT.md" }), "allow");
  assert.equal(checkTool("Bash", { command: "cat .handoff/CURRENT.md && head -25 .handoff/CURRENT.md" }), "allow");

  // Chained or out-of-handoff read commands are refused
  assert.equal(checkTool("Bash", { command: "cat .handoff/CURRENT.md && npm test" }), "deny");
  assert.equal(checkTool("Bash", { command: "cat .handoff/CURRENT.md; node -e 1" }), "deny");
  assert.equal(checkTool("Bash", { command: "cat .handoff/CURRENT.md | grep foo" }), "deny");
  assert.equal(checkTool("Bash", { command: "cat src/app.js" }), "deny");
  assert.equal(checkTool("Bash", { command: "cat .handoff/CURRENT.md src/app.js" }), "deny");
  assert.equal(checkTool("Bash", { command: "cat .handoff/../src/app.js" }), "deny");
  // Wildcards, backslash escapes and PowerShell comma lists can reach files outside the handoff folder
  for (const command of [
    "cat .handoff/.*/app.js",
    "cat .handoff/.?/app.js",
    "cat .handoff/[.][.]/app.js",
    "cat .handoff/\\.\\./app.js",
    "cat .handoff/CURRENT.md,src/app.js",
    "Get-Content .handoff/CURRENT.md,src/app.js",
    "Get-Content -Path .handoff/CURRENT.md,src/app.js",
  ]) {
    assert.equal(checkTool("Bash", { command }), "deny", command);
  }
  assert.equal(checkTool("Bash", { command: "cat .handoff/CURRENT.md > src/out.txt" }), "deny");
  assert.equal(checkTool("Bash", { command: "Get-Content" }), "deny");

  // Unmapped tools are denied unless in gate.allowTools
  assert.equal(checkTool("update_plan", { plan: [] }), "deny");
  assert.equal(checkTool("update_plan", { plan: [] }, { HANDOFF_GATE_ALLOW_TOOLS: "update_plan" }), "allow");

  // Claude Code gate does NOT allow cat/type/Get-Content
  const config = { projectRoot: proj, handoffAbsDir: path.join(proj, ".handoff"), extraShell: [] };
  assert.equal(guard.isSafeShellCommand("cat .handoff/CURRENT.md", config, makeEnv()), false);
  assert.equal(guard.isSafeShellCommand("type .handoff\\CURRENT.md", config, makeEnv()), false);
  assert.equal(guard.isSafeShellCommand("Get-Content .handoff/CURRENT.md", config, makeEnv()), false);
});

test("codex auto-save extracts requests, edited files, last reply, ignores injected blocks, and redacts secrets", () => {
  const proj = makeProject();
  const cfgDir = path.join(tmpRoot, `codex-as-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const secret = ["sk", "-", "abcdefghijklmnopqrstuvwxyz1234567890"].join("");

  const patch = [
    "*** Begin Patch",
    "*** Update File: src/app.js",
    "@@",
    "-old",
    "+new",
    "*** Update File: .handoff/CURRENT.md",
    "@@",
    "-a",
    "+b",
    "*** End Patch",
  ].join("\n");

  const t = writeJsonl("codex-as", [
    sessionMeta(proj),
    {
      timestamp: "2026-12-25T10:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: "developer system prompt" }],
      },
    },
    {
      timestamp: "2026-12-25T10:00:02.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "<environment_context><cwd>/proj</cwd></environment_context>" },
          { type: "input_text", text: "# AGENTS.md instructions for /proj\n<INSTRUCTIONS>do stuff</INSTRUCTIONS>" },
          { type: "input_text", text: "<permissions instructions>allow</permissions instructions>" },
          { type: "input_text", text: `fix the bug with key ${secret}` },
        ],
      },
    },
    {
      timestamp: "2026-12-25T10:00:03.000Z",
      type: "event_msg",
      payload: { type: "user_message", message: `fix the bug with key ${secret}` },
    },
    {
      timestamp: "2026-12-25T10:00:04.000Z",
      type: "response_item",
      payload: { type: "custom_tool_call", name: "apply_patch", input: patch },
    },
    {
      timestamp: "2026-12-25T10:00:05.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Updated src/app.js and checked." }],
      },
    },
  ]);

  const res = runAgentHook(["codex"], {
    hook_event_name: "PreCompact",
    session_id: newSid("codex-as"),
    transcript_path: t,
    cwd: proj,
    trigger: "auto",
  }, { CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(res.status, 0);
  assert.equal(res.stdout, "");

  const saved = fs.readFileSync(autoNotePathFor(cfgDir, proj), "utf8");
  assert.match(saved, /\(PreCompact: auto\)/);
  assert.match(saved, /Files edited:\n- src\/app\.js\n/);
  assert.equal(saved.includes(".handoff/CURRENT.md"), false);
  assert.match(saved, /fix the bug with key \[REDACTED\]/);
  assert.equal(saved.includes(secret), false);
  assert.equal(saved.includes("environment_context"), false);
  assert.equal(saved.includes("AGENTS.md instructions"), false);
  assert.equal(saved.includes("permissions instructions"), false);
  assert.equal(saved.includes("developer system prompt"), false);
  // Deduplicated: appears once
  assert.equal((saved.match(/fix the bug with key/g) || []).length, 1);
  assert.match(saved, /Last reply:\nUpdated src\/app\.js and checked\./);
});

test("codex SessionStart returns pointer with additionalContext and respects source resume", () => {
  const proj = makeProject();
  fs.mkdirSync(path.join(proj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".handoff", "CURRENT.md"), "# Current\n", "utf8");

  const startSid = newSid("codex-start");
  const start = parseJsonStdout(runAgentHook(["codex"], {
    hook_event_name: "SessionStart",
    session_id: startSid,
    transcript_path: null,
    cwd: proj,
    source: "startup",
  }, { HANDOFF_MESSAGES_RESUME: "Read {dir} with {command}", HANDOFF_LEARNINGS: "true" }));

  assert.equal(start.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(start.hookSpecificOutput.additionalContext, "Read .handoff with $handoff");
  assert.match(start.systemMessage, /\$handoff-learnings/);

  const resumed = parseJsonStdout(runAgentHook(["codex"], {
    hook_event_name: "SessionStart",
    session_id: startSid,
    transcript_path: null,
    cwd: proj,
    source: "resume",
  }, { HANDOFF_MESSAGES_RESUME: "Read {dir} with {command}", HANDOFF_LEARNINGS: "true" }));
  assert.equal(resumed.systemMessage, "Read .handoff with $handoff");
});
