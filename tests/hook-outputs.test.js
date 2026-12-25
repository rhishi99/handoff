"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const GUARD_HOOK = path.join(__dirname, "..", "hooks", "session-length-guard.js");
const RESUME_HOOK = path.join(__dirname, "..", "hooks", "resume-pointer.js");
const AUTO_SAVE_HOOK = path.join(__dirname, "..", "hooks", "auto-save.js");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-golden-"));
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

function makeGuardSession(ctxTokens) {
  const proj = path.join(tmpRoot, `g-proj-${++seq}`);
  fs.mkdirSync(proj, { recursive: true });
  const sid = `golden-${process.pid}-${seq}`;
  const transcript = path.join(tmpRoot, `g-tr-${seq}.jsonl`);
  fs.writeFileSync(
    transcript,
    JSON.stringify({
      type: "assistant",
      message: {
        usage: {
          input_tokens: ctxTokens,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    }) + "\n",
    "utf8"
  );
  return {
    proj,
    sid,
    transcript,
    run(eventName, extra = {}, env = {}) {
      const r = spawnSync(process.execPath, [GUARD_HOOK], {
        input: JSON.stringify({
          transcript_path: transcript,
          session_id: sid,
          hook_event_name: eventName,
          cwd: proj,
          ...extra,
        }),
        env: cleanEnv(env),
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stderr, "");
      return r.stdout;
    },
  };
}

function runResume(cwd, { eventName = "SessionStart", source, env = {} } = {}) {
  const payload = { cwd, hook_event_name: eventName };
  if (source !== undefined) payload.source = source;
  const r = spawnSync(process.execPath, [RESUME_HOOK], {
    input: JSON.stringify(payload),
    env: cleanEnv(env),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return r.stdout;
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

function autoNotePathFor(configDir, projectRoot) {
  const hash = crypto.createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);
  return path.join(configDir, "handoff", "auto", `${hash}.md`);
}

test("exact stdout: warn (101k)", () => {
  const s = makeGuardSession(101000);
  const expected = JSON.stringify({
    systemMessage:
      "SESSION LENGTH: context is ~101k tokens. Finish the current step, then /handoff. Work blocks at 150k.",
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext:
        "SESSION LENGTH: context is ~101k tokens (past 100k). " +
        "Every turn re-reads all of it from cache, so each further call now costs ~101k input tokens. " +
        "Settle or record anything in flight, run the /handoff skill to save state to .handoff/, " +
        "and tell the user to start a fresh session. Do not silently keep going.",
    },
  }) + "\n";
  assert.equal(s.run("PostToolUse"), expected);
  assert.equal(s.run("PostToolUse"), "");
});

test("exact stdout: wrap (131k)", () => {
  const s = makeGuardSession(131000);
  const expected = JSON.stringify({
    systemMessage:
      "SESSION LENGTH: context is ~131k tokens. Start no new work. Type /handoff now; work blocks at 150k.",
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext:
        "SESSION LENGTH: context is ~131k tokens (past 130k). " +
        "Every turn re-reads all of it from cache, so each further call now costs ~131k input tokens. " +
        "Settle or record anything in flight, run the /handoff skill to save state to .handoff/, " +
        "and tell the user to start a fresh session. Do not silently keep going.",
    },
  }) + "\n";
  assert.equal(s.run("PostToolUse"), expected);
});

test("exact stdout: block notice (160k)", () => {
  const s = makeGuardSession(160000);
  const expected = JSON.stringify({
    systemMessage:
      'SESSION LENGTH: context is ~160k tokens. Work is blocked except the handoff. Type /handoff, or "override length" for 30k more.',
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext:
        "SESSION LENGTH: context is ~160k tokens (past 150k). " +
        "Every turn re-reads all of it from cache, so each further call now costs ~160k input tokens. " +
        "Settle or record anything in flight, run the /handoff skill to save state to .handoff/, " +
        "and tell the user to start a fresh session. Do not silently keep going.",
    },
  }) + "\n";
  assert.equal(s.run("PostToolUse"), expected);
});

test("exact stdout: denied tool and allowed tool (160k)", () => {
  const s = makeGuardSession(160000);
  const absHandoff = path.join(s.proj, ".handoff");
  const expectedDeny = JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        `SESSION LENGTH BLOCK: context is ~160k tokens (limit 150k). ` +
        `Only handoff work is allowed now: /handoff, files in ${absHandoff} or Claude project memory, safe git commands, and TaskStop. ` +
        `Use git commit -m with a plain string. ` +
        `Write the handoff, then tell the user to start a fresh session. Do not work around this block. ` +
        `Only the user can extend it by typing "override length" (+30k).`,
    },
  }) + "\n";
  assert.equal(
    s.run("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" } }),
    expectedDeny
  );
  assert.equal(
    s.run("PreToolUse", {
      tool_name: "Write",
      tool_input: { file_path: path.join(absHandoff, "CURRENT.md") },
    }),
    ""
  );
});

test("exact stdout: override", () => {
  const s = makeGuardSession(160000);
  const expected = JSON.stringify({
    systemMessage: "Session length limit extended to 190k tokens for this session.",
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: "User extended the session length block limit to 190k tokens.",
    },
  }) + "\n";
  assert.equal(s.run("UserPromptSubmit", { prompt: "override length" }), expected);
});

test("exact stdout: warn-only mode", () => {
  const sWarn = makeGuardSession(101000);
  const expectedWarn = JSON.stringify({
    systemMessage: "SESSION LENGTH: context is ~101k tokens. Finish the current step, then /handoff.",
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext:
        "SESSION LENGTH: context is ~101k tokens (past 100k). " +
        "Every turn re-reads all of it from cache, so each further call now costs ~101k input tokens. " +
        "Settle or record anything in flight, run the /handoff skill to save state to .handoff/, " +
        "and tell the user to start a fresh session. Do not silently keep going.",
    },
  }) + "\n";
  assert.equal(sWarn.run("PostToolUse", {}, { HANDOFF_MODE: "warn" }), expectedWarn);

  const sWrap = makeGuardSession(180000);
  assert.equal(
    sWrap.run("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" } }, { HANDOFF_MODE: "warn" }),
    ""
  );
  const expectedWrap = JSON.stringify({
    systemMessage: "SESSION LENGTH: context is ~180k tokens. Start no new work; run /handoff.",
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext:
        "SESSION LENGTH: context is ~180k tokens (past 180k). " +
        "Every turn re-reads all of it from cache, so each further call now costs ~180k input tokens. " +
        "Settle or record anything in flight, run the /handoff skill to save state to .handoff/, " +
        "and tell the user to start a fresh session. Do not silently keep going.",
    },
  }) + "\n";
  assert.equal(sWrap.run("PostToolUse", {}, { HANDOFF_MODE: "warn" }), expectedWrap);
});

test("exact stdout: custom messages", () => {
  const sWarn = makeGuardSession(101000);
  assert.equal(
    sWarn.run("PostToolUse", {}, { HANDOFF_MESSAGES_WARN: "W {tokens}/{limit} {dir} {command}" }),
    JSON.stringify({
      systemMessage: "W 101k/100k .handoff /handoff",
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "W 101k/100k .handoff /handoff",
      },
    }) + "\n"
  );

  const sWrap = makeGuardSession(131000);
  assert.equal(
    sWrap.run("PostToolUse", {}, { HANDOFF_MESSAGES_WRAP: "R {tokens}/{limit} {dir} {command}" }),
    JSON.stringify({
      systemMessage: "R 131k/130k .handoff /handoff",
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "R 131k/130k .handoff /handoff",
      },
    }) + "\n"
  );

  const sBlock = makeGuardSession(160000);
  assert.equal(
    sBlock.run("PostToolUse", {}, { HANDOFF_MESSAGES_BLOCK: "B {tokens}/{limit} {dir} {command}" }),
    JSON.stringify({
      systemMessage: "B 160k/150k .handoff /handoff",
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "B 160k/150k .handoff /handoff",
      },
    }) + "\n"
  );
  assert.equal(
    sBlock.run(
      "PreToolUse",
      { tool_name: "Bash", tool_input: { command: "npm test" } },
      { HANDOFF_MESSAGES_BLOCK: "D {tokens}/{limit} {dir} {command}" }
    ),
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "D 160k/150k .handoff /handoff",
      },
    }) + "\n"
  );

  const rProj = path.join(tmpRoot, `r-custom-${++seq}`);
  fs.mkdirSync(path.join(rProj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(rProj, ".handoff", "CURRENT.md"), "# Current\n", "utf8");
  assert.equal(
    runResume(rProj, { env: { HANDOFF_MESSAGES_RESUME: "Go {dir} {command}" } }),
    JSON.stringify({
      systemMessage: "Go .handoff /handoff",
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: "Go .handoff /handoff",
      },
    }) + "\n"
  );
});

test("exact stdout: plugin and copied command names", () => {
  const s = makeGuardSession(160000);
  const absHandoff = path.join(s.proj, ".handoff");
  const pluginEnv = { CLAUDE_PLUGIN_ROOT: path.join(tmpRoot, "plugin-root") };

  assert.equal(
    s.run("PostToolUse", {}, pluginEnv),
    JSON.stringify({
      systemMessage:
        'SESSION LENGTH: context is ~160k tokens. Work is blocked except the handoff. Type /handoff:handoff, or "override length" for 30k more.',
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext:
          "SESSION LENGTH: context is ~160k tokens (past 150k). " +
          "Every turn re-reads all of it from cache, so each further call now costs ~160k input tokens. " +
          "Settle or record anything in flight, run the /handoff:handoff skill to save state to .handoff/, " +
          "and tell the user to start a fresh session. Do not silently keep going.",
      },
    }) + "\n"
  );
  assert.equal(
    s.run("PreToolUse", { tool_name: "Bash", tool_input: { command: "npm test" } }, pluginEnv),
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          `SESSION LENGTH BLOCK: context is ~160k tokens (limit 150k). ` +
          `Only handoff work is allowed now: /handoff:handoff, files in ${absHandoff} or Claude project memory, safe git commands, and TaskStop. ` +
          `Use git commit -m with a plain string. ` +
          `Write the handoff, then tell the user to start a fresh session. Do not work around this block. ` +
          `Only the user can extend it by typing "override length" (+30k).`,
      },
    }) + "\n"
  );

  const rProj = path.join(tmpRoot, `r-cmd-${++seq}`);
  fs.mkdirSync(path.join(rProj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(rProj, ".handoff", "CURRENT.md"), "# Current\n", "utf8");
  assert.equal(
    runResume(rProj, {
      env: { ...pluginEnv, HANDOFF_MESSAGES_RESUME: "Go {dir} {command}", HANDOFF_LEARNINGS: "true" },
    }),
    JSON.stringify({
      systemMessage: "Go .handoff /handoff:handoff\nCommand review is due. Run /handoff:learnings.",
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: "Go .handoff /handoff:handoff",
      },
    }) + "\n"
  );
  assert.equal(
    runResume(rProj, {
      env: { HANDOFF_MESSAGES_RESUME: "Go {dir} {command}", HANDOFF_LEARNINGS: "true" },
    }),
    JSON.stringify({
      systemMessage: "Go .handoff /handoff\nCommand review is due. Run /handoff-learnings.",
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: "Go .handoff /handoff",
      },
    }) + "\n"
  );
});

test("exact stdout: resume pointer with and without a stale note", () => {
  const proj = path.join(tmpRoot, `r-stale-${++seq}`);
  fs.mkdirSync(proj, { recursive: true });
  const sha = initGitRepo(proj, "main");
  fs.mkdirSync(path.join(proj, ".handoff"), { recursive: true });
  fs.writeFileSync(
    path.join(proj, ".handoff", "CURRENT.md"),
    `# Current\n\n- **Live state:** branch \`main\` at \`${sha}\`, ok.\n`,
    "utf8"
  );

  const cleanMsg = "Handoff found: .handoff/CURRENT.md — read it to resume where the last session left off.";
  assert.equal(
    runResume(proj, { source: "startup" }),
    JSON.stringify({
      systemMessage: cleanMsg,
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: cleanMsg,
      },
    }) + "\n"
  );

  fs.writeFileSync(path.join(proj, "app.js"), "console.log('next');\n");
  git(proj, ["add", "app.js"]);
  git(proj, ["commit", "-m", "next"]);
  const staleMsg = `${cleanMsg} Stale: 1 commit since. Verify before relying on it.`;
  assert.equal(
    runResume(proj, { source: "startup" }),
    JSON.stringify({
      systemMessage: staleMsg,
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: staleMsg,
      },
    }) + "\n"
  );
});

test("exact stdout: auto-save", () => {
  const proj = path.join(tmpRoot, `as-proj-${++seq}`);
  const cfgDir = path.join(tmpRoot, `as-cfg-${seq}`);
  const trPath = path.join(tmpRoot, `as-tr-${seq}.jsonl`);
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  const sha = initGitRepo(proj, "feat/golden");

  fs.writeFileSync(
    trPath,
    [
      {
        type: "user",
        timestamp: "2026-12-25T10:00:00.000Z",
        message: { role: "user", content: "first prompt" },
      },
      {
        type: "assistant",
        timestamp: "2026-12-25T10:00:10.000Z",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Edit", input: { file_path: path.join(proj, "app.js") } }],
        },
      },
      {
        type: "assistant",
        timestamp: "2026-12-25T10:00:20.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "updated app" }],
        },
      },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n",
    "utf8"
  );

  const r = spawnSync(process.execPath, [AUTO_SAVE_HOOK], {
    input: JSON.stringify({
      cwd: proj,
      hook_event_name: "SessionEnd",
      reason: "prompt_input_exit",
      transcript_path: trPath,
    }),
    env: cleanEnv({ CLAUDE_CONFIG_DIR: cfgDir }),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");

  const lines = fs.readFileSync(autoNotePathFor(cfgDir, proj), "utf8").split("\n");
  assert.match(lines[0], /^Auto-saved: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \(SessionEnd: prompt_input_exit\)$/);
  assert.deepEqual(lines.slice(1), [
    `Position: branch \`feat/golden\` at \`${sha.slice(0, 7)}\``,
    "Files edited:",
    "- app.js",
    "Last requests:",
    "- first prompt",
    "Last reply:",
    "updated app",
    "",
  ]);
});
