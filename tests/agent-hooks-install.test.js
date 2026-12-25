"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO_ROOT = path.resolve(__dirname, "..");
const INSTALL = path.join(REPO_ROOT, "scripts", "install.js");
const DOCTOR = path.join(REPO_ROOT, "scripts", "doctor.js");
const CLI = path.join(REPO_ROOT, "scripts", "cli.js");
const STATE_DIR = path.join(os.tmpdir(), "claude-handoff-state");

const CODEX_EVENTS = [
  "UserPromptSubmit",
  "PostToolUse",
  "PreToolUse",
  "SessionStart",
  "PreCompact",
  "SessionEnd",
];

let seq = 0;
const createdSids = [];

function newSid(label) {
  const sid = `${label}-${process.pid}-${Date.now()}-${++seq}`;
  createdSids.push(sid);
  return sid;
}

test.after(() => {
  for (const sid of createdSids) {
    for (const ext of [".txt", ".override"]) {
      try { fs.unlinkSync(path.join(STATE_DIR, `codex-${sid}${ext}`)); } catch {}
    }
  }
});

function makeTempDir(prefix = "handoff-agent-hooks-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEnv(base = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("HANDOFF_") && !k.startsWith("CLAUDE_") && k !== "CODEX_HOME") {
      env[k] = v;
    }
  }
  return { ...env, ...base };
}

function runScript(script, args, opts = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    ...opts,
  });
}

function tokenLine(inputTokens) {
  return {
    timestamp: "2026-12-25T10:00:00.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        last_token_usage: {
          input_tokens: inputTokens,
          cached_input_tokens: 0,
          output_tokens: 500,
          total_tokens: inputTokens + 500,
        },
      },
    },
  };
}

function writeCodexTranscript(filePath, lines) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
    "utf8"
  );
}

function autoNotePathFor(claudeConfigDir, projectRoot) {
  const hash = crypto.createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);
  return path.join(claudeConfigDir, "handoff", "auto", `${hash}.md`);
}

function runInstalledCommand(command, payload, env) {
  return spawnSync(command, {
    shell: true,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
}

test("--hooks without --agent or with an agent lacking an adapter exits non-zero", () => {
  const tmp = makeTempDir();
  try {
    const noAgent = runScript(INSTALL, ["--hooks"], { cwd: tmp, env: makeEnv({ CLAUDE_CONFIG_DIR: tmp }) });
    assert.notEqual(noAgent.status, 0);
    assert.match(noAgent.stderr, /--agent/i);
    assert.match(noAgent.stderr, /codex/i);

    for (const agent of ["gemini", "cursor", "opencode"]) {
      const res = runScript(INSTALL, ["--agent", agent, "--hooks", "--target", tmp], {
        cwd: tmp,
        env: makeEnv({ CLAUDE_CONFIG_DIR: tmp }),
      });
      assert.notEqual(res.status, 0, `expected failure for ${agent}`);
      assert.match(res.stderr, /adapter|not available|not supported/i, `stderr for ${agent}: ${res.stderr}`);
      assert.match(res.stderr, /codex/i, `stderr for ${agent} should list codex: ${res.stderr}`);
    }
    assert.deepEqual(fs.readdirSync(tmp), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("--agent codex --hooks installs into spaced path, keeps requires working, and passes gate for installed skill scripts", () => {
  const tmp = makeTempDir();
  const projectDir = path.join(tmp, "my codex project");
  const claudeDir = path.join(tmp, "claude cfg");
  const homeDir = path.join(tmp, "fake home");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  const env = makeEnv({
    CLAUDE_CONFIG_DIR: claudeDir,
    HOME: homeDir,
    USERPROFILE: homeDir,
  });

  try {
    const inst = runScript(INSTALL, ["--agent", "codex", "--hooks", "--target", projectDir], {
      cwd: tmp,
      env,
    });
    assert.equal(inst.status, 0, inst.stderr);
    // Prints post-install steps from verified Codex docs
    assert.match(inst.stdout, /\/hooks/);
    assert.match(inst.stdout, /trust/i);
    assert.match(inst.stdout, /\$handoff/);
    assert.match(inst.stdout, /https:\/\/learn\.chatgpt\.com\/docs\/hooks/);

    const hooksFile = path.join(projectDir, ".codex", "hooks.json");
    const installedHook = path.join(projectDir, ".codex", "handoff", "hooks", "agent-hook.js");
    const skillDir = path.join(projectDir, ".agents", "skills", "handoff");
    assert.ok(fs.existsSync(hooksFile));
    assert.ok(fs.existsSync(installedHook));
    assert.ok(fs.existsSync(path.join(skillDir, "SKILL.md")));

    const hooksJson = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    for (const ev of CODEX_EVENTS) {
      assert.ok(Array.isArray(hooksJson.hooks[ev]), `missing event ${ev}`);
      assert.equal(hooksJson.hooks[ev].length, 1);
      const handler = hooksJson.hooks[ev][0].hooks[0];
      assert.equal(handler.type, "command");
      // Quoted absolute path for spaces + agent argument
      assert.ok(handler.command.includes(`"${installedHook.split(path.sep).join("/")}"`), handler.command);
      assert.match(handler.command, /" codex$/);
      if (ev === "SessionEnd") {
        assert.ok(handler.timeout <= 3 && handler.timeout >= 1, `SessionEnd timeout must be 1..3, got ${handler.timeout}`);
      }
    }

    const command = hooksJson.hooks.PreToolUse[0].hooks[0].command;
    const transcript = path.join(tmp, "rollout.jsonl");
    const sid = newSid("inst-proj");
    writeCodexTranscript(transcript, [
      { timestamp: "2026-12-25T09:59:00.000Z", type: "event_msg", payload: { type: "user_message", message: "first request" } },
      { timestamp: "2026-12-25T09:59:10.000Z", type: "event_msg", payload: { type: "user_message", message: "second request" } },
      { timestamp: "2026-12-25T09:59:20.000Z", type: "event_msg", payload: { type: "user_message", message: "third request" } },
      tokenLine(160000),
    ]);

    // 1. UserPromptSubmit warns via installed hook (verifies relative requires work)
    const warnRes = runInstalledCommand(command, {
      hook_event_name: "UserPromptSubmit",
      session_id: sid,
      transcript_path: transcript,
      cwd: projectDir,
      prompt: "keep going",
    }, env);
    assert.equal(warnRes.status, 0, warnRes.stderr);
    const warnJson = JSON.parse(warnRes.stdout);
    assert.match(warnJson.systemMessage, /160k/);

    // 2. Installed loose-ends.js helper script from .agents/skills/handoff/ passes the gate
    const looseEnds = path.join(skillDir, "scripts", "loose-ends.js");
    const allowLoose = runInstalledCommand(command, {
      hook_event_name: "PreToolUse",
      session_id: sid,
      transcript_path: transcript,
      cwd: projectDir,
      tool_name: "Bash",
      tool_input: { command: `node "${looseEnds}"` },
    }, env);
    assert.equal(allowLoose.status, 0, allowLoose.stderr);
    assert.equal(allowLoose.stdout.trim(), "", `expected loose-ends.js allowed, got: ${allowLoose.stdout}`);

    // 3. Installed check-note.js helper script from .agents/skills/handoff/ passes the gate
    const checkNote = path.join(skillDir, "scripts", "check-note.js");
    const allowCheck = runInstalledCommand(command, {
      hook_event_name: "PreToolUse",
      session_id: sid,
      transcript_path: transcript,
      cwd: projectDir,
      tool_name: "Bash",
      tool_input: { command: `node "${checkNote}" .handoff/CURRENT.md` },
    }, env);
    assert.equal(allowCheck.status, 0, allowCheck.stderr);
    assert.equal(allowCheck.stdout.trim(), "", `expected check-note.js allowed, got: ${allowCheck.stdout}`);

    // 4. write-log.js and foreign loose-ends.js and regular commands are blocked
    const writeLog = path.join(skillDir, "scripts", "write-log.js");
    const evilScript = path.join(projectDir, "other", "loose-ends.js");
    fs.mkdirSync(path.dirname(evilScript), { recursive: true });
    fs.writeFileSync(evilScript, "// fake\n");
    for (const blockedCmd of [`node "${writeLog}"`, `node "${evilScript}"`, "npm test"]) {
      const denyRes = runInstalledCommand(command, {
        hook_event_name: "PreToolUse",
        session_id: sid,
        transcript_path: transcript,
        cwd: projectDir,
        tool_name: "Bash",
        tool_input: { command: blockedCmd },
      }, env);
      assert.equal(denyRes.status, 0, denyRes.stderr);
      const denyJson = JSON.parse(denyRes.stdout);
      assert.equal(denyJson.hookSpecificOutput.permissionDecision, "deny", `expected deny for ${blockedCmd}`);
    }

    // 5. SessionEnd saves auto-note via installed hook (verifies auto-save + check-note require)
    const saveRes = runInstalledCommand(command, {
      hook_event_name: "SessionEnd",
      session_id: sid,
      transcript_path: transcript,
      cwd: projectDir,
      reason: "other",
    }, env);
    assert.equal(saveRes.status, 0, saveRes.stderr);
    const notePath = autoNotePathFor(claudeDir, projectDir);
    assert.ok(fs.existsSync(notePath), `expected auto-note at ${notePath}`);

    // 6. SessionStart emits pointer to saved auto-note via installed hook
    const startRes = runInstalledCommand(command, {
      hook_event_name: "SessionStart",
      session_id: newSid("inst-proj-next"),
      transcript_path: transcript,
      cwd: projectDir,
      source: "startup",
    }, env);
    assert.equal(startRes.status, 0, startRes.stderr);
    const startJson = JSON.parse(startRes.stdout);
    assert.match(startJson.hookSpecificOutput.additionalContext, /Auto-saved/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("global --agent codex --hooks uses CODEX_HOME and HOME/.agents and passes gate", () => {
  const tmp = makeTempDir();
  const codexHome = path.join(tmp, "codex home");
  const homeDir = path.join(tmp, "home dir");
  const claudeDir = path.join(tmp, "claude dir");
  const projectDir = path.join(tmp, "some project");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  const env = makeEnv({
    CODEX_HOME: codexHome,
    HOME: homeDir,
    USERPROFILE: homeDir,
    CLAUDE_CONFIG_DIR: claudeDir,
  });

  try {
    const inst = runScript(INSTALL, ["--agent", "codex", "--hooks"], { cwd: projectDir, env });
    assert.equal(inst.status, 0, inst.stderr);

    const hooksFile = path.join(codexHome, "hooks.json");
    const globalSkill = path.join(homeDir, ".agents", "skills", "handoff");
    assert.ok(fs.existsSync(hooksFile));
    assert.ok(fs.existsSync(path.join(globalSkill, "SKILL.md")));

    const hooksJson = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    const command = hooksJson.hooks.PreToolUse[0].hooks[0].command;

    const transcript = path.join(tmp, "global-rollout.jsonl");
    writeCodexTranscript(transcript, [tokenLine(160000)]);
    const sid = newSid("inst-global");

    const looseEnds = path.join(globalSkill, "scripts", "loose-ends.js");
    const allowRes = runInstalledCommand(command, {
      hook_event_name: "PreToolUse",
      session_id: sid,
      transcript_path: transcript,
      cwd: projectDir,
      tool_name: "Bash",
      tool_input: { command: `node "${looseEnds}"` },
    }, env);
    assert.equal(allowRes.status, 0, allowRes.stderr);
    assert.equal(allowRes.stdout.trim(), "");

    // Doctor without --project checks global install
    const doc = runScript(DOCTOR, ["--agent", "codex", "--json"], { cwd: projectDir, env });
    assert.equal(doc.status, 0, doc.stdout + doc.stderr);
    const report = JSON.parse(doc.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.scope, "global");
    assert.equal(report.skillPresent, true);
    assert.equal(report.scriptsPresent, true);
    assert.equal(report.hooksPresent, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("merge matches only our script path and agent, preserves shared-group handlers, and re-install changes nothing", () => {
  const tmp = makeTempDir();
  const projectDir = path.join(tmp, "proj");
  const claudeDir = path.join(tmp, "claude");
  const hooksFile = path.join(projectDir, ".codex", "hooks.json");
  fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const env = makeEnv({ CLAUDE_CONFIG_DIR: claudeDir });

  try {
    const ourScript = path.join(projectDir, ".codex", "handoff", "hooks", "agent-hook.js").split(path.sep).join("/");
    const initial = {
      description: "team hooks",
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              { type: "command", command: "echo foreign-bash" },
              { type: "command", command: `node "${ourScript}" codex`, timeout: 99 },
              { type: "command", command: 'node "/other/path/handoff/hooks/agent-hook.js" codex' },
              { type: "command", command: `node "${ourScript}" copilot` },
            ],
          },
        ],
      },
    };
    fs.writeFileSync(hooksFile, JSON.stringify(initial, null, 2) + "\n", "utf8");

    assert.equal(runScript(INSTALL, ["--agent", "codex", "--hooks", "--target", projectDir], { env }).status, 0);
    const afterFirst = fs.readFileSync(hooksFile, "utf8");
    const parsed = JSON.parse(afterFirst);
    assert.equal(parsed.description, "team hooks");
    assert.equal(parsed.hooks.PreToolUse.length, 1);
    assert.equal(parsed.hooks.PreToolUse[0].matcher, "Bash");
    assert.equal(parsed.hooks.PreToolUse[0].hooks.length, 4);
    assert.deepEqual(parsed.hooks.PreToolUse[0].hooks[0], { type: "command", command: "echo foreign-bash" });
    assert.equal(parsed.hooks.PreToolUse[0].hooks[1].timeout, 10);
    assert.deepEqual(parsed.hooks.PreToolUse[0].hooks[2], { type: "command", command: 'node "/other/path/handoff/hooks/agent-hook.js" codex' });
    assert.deepEqual(parsed.hooks.PreToolUse[0].hooks[3], { type: "command", command: `node "${ourScript}" copilot` });

    const baksAfterFirst = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("hooks.json.bak-"));
    assert.equal(baksAfterFirst.length, 1);

    // Second install changes nothing (byte-for-byte identical, no new backup)
    assert.equal(runScript(INSTALL, ["--agent", "codex", "--hooks", "--target", projectDir], { env }).status, 0);
    assert.equal(fs.readFileSync(hooksFile, "utf8"), afterFirst);
    const baksAfterSecond = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("hooks.json.bak-"));
    assert.equal(baksAfterSecond.length, 1);

    // Save an auto-note and lessons file + custom user file in .codex/handoff/
    const noteFile = autoNotePathFor(claudeDir, projectDir);
    const noteContent = "saved auto note bytes\r\n";
    fs.mkdirSync(path.dirname(noteFile), { recursive: true });
    fs.writeFileSync(noteFile, noteContent);
    const lessonsFile = path.join(claudeDir, "handoff", "lessons", "state.json");
    const lessonsContent = "{\"lastScanAt\":null,\"accepted\":[],\"rejected\":[]}";
    fs.mkdirSync(path.dirname(lessonsFile), { recursive: true });
    fs.writeFileSync(lessonsFile, lessonsContent);
    const userKeep = path.join(projectDir, ".codex", "handoff", "my-note.txt");
    fs.writeFileSync(userKeep, "keep me\n");

    // Uninstall removes only our handler & files
    assert.equal(runScript(INSTALL, ["--agent", "codex", "--hooks", "--uninstall", "--target", projectDir], { env }).status, 0);
    const afterUninstall = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    assert.equal(afterUninstall.description, "team hooks");
    assert.equal(afterUninstall.hooks.PreToolUse.length, 1);
    assert.equal(afterUninstall.hooks.PreToolUse[0].matcher, "Bash");
    assert.deepEqual(afterUninstall.hooks.PreToolUse[0].hooks, [
      { type: "command", command: "echo foreign-bash" },
      { type: "command", command: 'node "/other/path/handoff/hooks/agent-hook.js" codex' },
      { type: "command", command: `node "${ourScript}" copilot` },
    ]);
    assert.equal(afterUninstall.hooks.UserPromptSubmit, undefined);
    assert.equal(afterUninstall.hooks.PostToolUse, undefined);
    assert.equal(afterUninstall.hooks.SessionStart, undefined);
    assert.equal(afterUninstall.hooks.PreCompact, undefined);
    assert.equal(afterUninstall.hooks.SessionEnd, undefined);
    assert.equal(fs.existsSync(path.join(projectDir, ".codex", "handoff", "hooks")), false);
    assert.equal(fs.existsSync(path.join(projectDir, ".codex", "handoff", "skills")), false);
    assert.equal(fs.existsSync(path.join(projectDir, ".agents", "skills", "handoff")), false);
    assert.equal(fs.readFileSync(userKeep, "utf8"), "keep me\n");
    assert.deepEqual(fs.readFileSync(noteFile), Buffer.from(noteContent));
    assert.deepEqual(fs.readFileSync(lessonsFile), Buffer.from(lessonsContent));

    // Re-running uninstall on custom-formatted foreign hooks.json leaves it byte-for-byte identical
    const customRaw = "{\n   \"description\":  \"custom\",  \"hooks\": { \"PreToolUse\": [] }\n}\r\n";
    fs.writeFileSync(hooksFile, customRaw, "utf8");
    const baksBeforeNoop = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("hooks.json.bak-")).length;
    assert.equal(runScript(INSTALL, ["--agent", "codex", "--hooks", "--uninstall", "--target", projectDir], { env }).status, 0);
    assert.deepEqual(fs.readFileSync(hooksFile), Buffer.from(customRaw, "utf8"));
    const baksAfterNoop = fs.readdirSync(path.dirname(hooksFile)).filter((f) => f.startsWith("hooks.json.bak-")).length;
    assert.equal(baksAfterNoop, baksBeforeNoop);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("--dry-run writes nothing and invalid hooks.json is reported without modification", () => {
  const tmp = makeTempDir();
  const projectDir = path.join(tmp, "proj");
  const claudeDir = path.join(tmp, "claude");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const env = makeEnv({ CLAUDE_CONFIG_DIR: claudeDir });

  try {
    const dryInst = runScript(INSTALL, ["--agent", "codex", "--hooks", "--target", projectDir, "--dry-run"], { env });
    assert.equal(dryInst.status, 0, dryInst.stderr);
    assert.match(dryInst.stdout, /\[dry-run\]/);
    assert.deepEqual(fs.readdirSync(projectDir), []);

    assert.equal(runScript(INSTALL, ["--agent", "codex", "--hooks", "--target", projectDir], { env }).status, 0);
    const hooksFile = path.join(projectDir, ".codex", "hooks.json");
    const hooksBefore = fs.readFileSync(hooksFile);
    const dryUninst = runScript(INSTALL, ["--agent", "codex", "--hooks", "--uninstall", "--target", projectDir, "--dry-run"], { env });
    assert.equal(dryUninst.status, 0, dryUninst.stderr);
    assert.match(dryUninst.stdout, /\[dry-run\]/);
    assert.deepEqual(fs.readFileSync(hooksFile), hooksBefore);
    assert.ok(fs.existsSync(path.join(projectDir, ".codex", "handoff", "hooks", "agent-hook.js")));

    // Invalid JSON is refused and untouched
    const badRaw = "{ not valid json";
    fs.writeFileSync(hooksFile, badRaw, "utf8");
    const badInst = runScript(INSTALL, ["--agent", "codex", "--hooks", "--target", projectDir], { env });
    assert.notEqual(badInst.status, 0);
    assert.match(badInst.stderr, /invalid|json/i);
    assert.equal(fs.readFileSync(hooksFile, "utf8"), badRaw);

    const badUninst = runScript(INSTALL, ["--agent", "codex", "--hooks", "--uninstall", "--target", projectDir], { env });
    assert.notEqual(badUninst.status, 0);
    assert.equal(fs.readFileSync(hooksFile, "utf8"), badRaw);

    // Unreadable hooksFile (directory in place of file) is reported and untouched
    const dirProj = path.join(tmp, "dirproj");
    fs.mkdirSync(path.join(dirProj, ".codex", "hooks.json"), { recursive: true });
    const unreadable = runScript(INSTALL, ["--agent", "codex", "--hooks", "--target", dirProj], { env });
    assert.notEqual(unreadable.status, 0);
    assert.ok(fs.statSync(path.join(dirProj, ".codex", "hooks.json")).isDirectory());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("doctor --agent codex checks skill, scripts, hook entries, and target files via cli.js", () => {
  const tmp = makeTempDir();
  const projectDir = path.join(tmp, "proj");
  const claudeDir = path.join(tmp, "claude");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const env = makeEnv({ CLAUDE_CONFIG_DIR: claudeDir });

  try {
    // Missing install -> doctor fails
    const emptyDoc = runScript(CLI, ["doctor", "--agent", "codex", "--project", projectDir, "--json"], { env });
    assert.equal(emptyDoc.status, 1);
    const emptyReport = JSON.parse(emptyDoc.stdout);
    assert.equal(emptyReport.ok, false);
    assert.equal(emptyReport.skillPresent, false);
    assert.equal(emptyReport.scriptsPresent, false);
    assert.equal(emptyReport.hooksPresent, false);

    // Install via cli.js passes options through
    const inst = runScript(CLI, ["install", "--agent", "codex", "--hooks", "--target", projectDir], { env });
    assert.equal(inst.status, 0, inst.stderr);

    // Healthy doctor
    const okDoc = runScript(CLI, ["doctor", "--agent", "codex", "--project", projectDir, "--json"], { env });
    assert.equal(okDoc.status, 0, okDoc.stdout + okDoc.stderr);
    const okReport = JSON.parse(okDoc.stdout);
    assert.equal(okReport.ok, true);
    assert.equal(okReport.skillPresent, true);
    assert.equal(okReport.scriptsPresent, true);
    assert.equal(okReport.hooksPresent, true);
    assert.deepEqual(okReport.problems, []);

    const okText = runScript(CLI, ["doctor", "--agent", "codex", "--project", projectDir], { env });
    assert.equal(okText.status, 0, okText.stdout + okText.stderr);
    assert.match(okText.stdout, /Codex CLI/);
    assert.match(okText.stdout, /No problems found\./);

    // Missing hook entry
    const hooksFile = path.join(projectDir, ".codex", "hooks.json");
    const savedHooks = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    const withoutSessionEnd = structuredClone(savedHooks);
    delete withoutSessionEnd.hooks.SessionEnd;
    fs.writeFileSync(hooksFile, JSON.stringify(withoutSessionEnd, null, 2));
    const missingEv = runScript(DOCTOR, ["--agent", "codex", "--project", projectDir, "--json"], { env });
    assert.equal(missingEv.status, 1);
    const missingEvReport = JSON.parse(missingEv.stdout);
    assert.equal(missingEvReport.hooksPresent, false);
    assert.ok(missingEvReport.problems.some((p) => p.message.includes("SessionEnd")));

    // Hook entry points to nonexistent file
    fs.writeFileSync(hooksFile, JSON.stringify(savedHooks, null, 2));
    const hookScript = path.join(projectDir, ".codex", "handoff", "hooks", "agent-hook.js");
    const hookContent = fs.readFileSync(hookScript);
    fs.unlinkSync(hookScript);
    const missingScript = runScript(DOCTOR, ["--agent", "codex", "--project", projectDir, "--json"], { env });
    assert.equal(missingScript.status, 1);
    const missingScriptReport = JSON.parse(missingScript.stdout);
    assert.equal(missingScriptReport.scriptsPresent, false);
    assert.equal(missingScriptReport.events.PreToolUse.scriptExists, false);
    fs.writeFileSync(hookScript, hookContent);

    // Missing skill file
    const skillMd = path.join(projectDir, ".agents", "skills", "handoff", "SKILL.md");
    const skillMdContent = fs.readFileSync(skillMd);
    fs.unlinkSync(skillMd);
    const missingSkill = runScript(DOCTOR, ["--agent", "codex", "--project", projectDir, "--json"], { env });
    assert.equal(missingSkill.status, 1);
    assert.equal(JSON.parse(missingSkill.stdout).skillPresent, false);
    fs.writeFileSync(skillMd, skillMdContent);

    // Unsupported agent exits non-zero
    const unsupported = runScript(DOCTOR, ["--agent", "gemini", "--project", projectDir], { env });
    assert.notEqual(unsupported.status, 0);
    assert.match(unsupported.stderr, /codex/i);

    // Uninstall via cli.js passes options through
    const uninst = runScript(CLI, ["uninstall", "--agent", "codex", "--hooks", "--target", projectDir], { env });
    assert.equal(uninst.status, 0, uninst.stderr);
    assert.equal(fs.existsSync(path.join(projectDir, ".agents", "skills", "handoff")), false);
    assert.equal(fs.existsSync(hookScript), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a hook event or group with an unexpected shape is reported and left untouched", () => {
  const foreign = { type: "command", command: "other-tool" };
  const cases = [
    { agent: "codex", dir: ".codex", file: "hooks.json", data: { hooks: { PreToolUse: foreign } } },
    { agent: "copilot", dir: ".github/hooks", file: "handoff.json", data: { version: 1, hooks: { UserPromptSubmit: foreign } } },
    { agent: "antigravity", dir: ".agents", file: "hooks.json", data: { handoff: { Stop: foreign } } },
    { agent: "antigravity", dir: ".agents", file: "hooks.json", data: { handoff: [foreign] } },
  ];
  for (const { agent, dir, file, data } of cases) {
    const tmp = makeTempDir();
    try {
      const projectDir = path.join(tmp, "proj");
      const hooksFile = path.join(projectDir, dir, file);
      fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
      const raw = JSON.stringify(data);
      fs.writeFileSync(hooksFile, raw);
      const env = makeEnv({ CLAUDE_CONFIG_DIR: path.join(tmp, "claude") });
      for (const extra of [[], ["--uninstall"]]) {
        const res = runScript(INSTALL, ["--agent", agent, "--hooks", "--target", projectDir, ...extra], { env });
        assert.notEqual(res.status, 0, `${agent} ${extra}`);
        assert.match(res.stderr, /Refusing to modify/);
        assert.equal(fs.readFileSync(hooksFile, "utf8"), raw);
      }
      // Refused before anything else is written
      assert.deepEqual(fs.readdirSync(projectDir), [dir.split("/")[0]]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("doctor accepts hooks skipped by --no-resume or --no-auto-save and still reports lost ones", () => {
  for (const agent of ["codex", "copilot", "antigravity"]) {
    const tmp = makeTempDir();
    try {
      const projectDir = path.join(tmp, "my proj");
      fs.mkdirSync(projectDir, { recursive: true });
      const env = makeEnv({ CLAUDE_CONFIG_DIR: path.join(tmp, "claude") });
      const install = (...extra) => {
        const res = runScript(INSTALL, ["--agent", agent, "--hooks", "--target", projectDir, ...extra], { env });
        assert.equal(res.status, 0, res.stderr);
      };
      const doctor = () =>
        JSON.parse(runScript(DOCTOR, ["--agent", agent, "--project", projectDir, "--json"], { env }).stdout);

      for (const flags of [["--no-resume"], ["--no-auto-save"], ["--no-resume", "--no-auto-save"]]) {
        install(...flags);
        assert.deepEqual(doctor().problems, [], `${agent} ${flags}`);
      }

      // The suggested fix keeps the opt-outs and names the directory
      const report = doctor();
      fs.unlinkSync(report.hooksFile);
      const [problem] = doctor().problems;
      assert.equal(
        problem.fix,
        `Run "handoff install --agent ${agent} --hooks --target "${projectDir}" --no-resume --no-auto-save".`
      );

      // A plain re-install forgets the opt-outs, so a lost entry is reported again
      install();
      const full = doctor();
      assert.deepEqual(full.problems, [], agent);
      fs.unlinkSync(full.hooksFile);
      fs.writeFileSync(full.hooksFile, "{}");
      for (const ev of Object.keys(full.events)) {
        assert.ok(doctor().problems.some((p) => p.message.includes(`entry for ${ev} `)), `${agent} ${ev}`);
      }

      install("--no-resume", "--uninstall");
      assert.equal(fs.existsSync(full.installDir), false, `${agent} uninstall leaves nothing behind`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});
