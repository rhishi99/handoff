"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const guard = require("../hooks/session-length-guard");
const resume = require("../hooks/resume-pointer");
const autoSave = require("../hooks/auto-save");
const { redactSecrets } = require("../skills/handoff/scripts/check-note");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-decisions-"));
const tmpConfigDir = path.join(tmpRoot, "cfg");
fs.mkdirSync(tmpConfigDir, { recursive: true });
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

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
  const proj = path.join(tmpRoot, `proj-${++seq}`);
  fs.mkdirSync(proj, { recursive: true });
  return proj;
}

function autoNotePathFor(configDir, projectRoot) {
  const hash = crypto.createHash("sha256").update(path.resolve(projectRoot)).digest("hex").slice(0, 16);
  return path.join(configDir, "handoff", "auto", `${hash}.md`);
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

test("guard decide: returns { systemMessage, context, deny } or null without Claude Code payload", () => {
  const proj = makeProject();
  const sid = `dec-${process.pid}-${++seq}`;
  const env = makeEnv();

  // Unknown token count (null) -> no warning and no block
  assert.equal(
    guard.decide(
      { kind: "after-tool", sessionId: sid, transcript: null, cwd: proj },
      { env, readTokens: () => null, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );
  assert.equal(
    guard.decide(
      { kind: "before-tool", sessionId: sid, transcript: null, cwd: proj, tool: "Bash", input: { command: "npm test" } },
      { env, readTokens: () => null, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );

  // readTokens throws -> fail open (null)
  assert.equal(
    guard.decide(
      { kind: "before-tool", sessionId: sid, transcript: null, cwd: proj, tool: "Bash", input: { command: "npm test" } },
      { env, readTokens: () => { throw new Error("boom"); }, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );

  // Warn uses custom skillCommand
  const warn = guard.decide(
    { kind: "after-tool", sessionId: sid, transcript: null, cwd: proj },
    { env, readTokens: () => 101000, skillCommand: "$handoff", statePrefix: "agent-a" }
  );
  assert.equal(warn.deny, null);
  assert.equal(
    warn.systemMessage,
    "SESSION LENGTH: context is ~101k tokens. Finish the current step, then $handoff. Work blocks at 150k."
  );
  assert.match(warn.context, /run the \$handoff skill/);

  // Same bucket in same statePrefix is silent
  assert.equal(
    guard.decide(
      { kind: "after-tool", sessionId: sid, transcript: null, cwd: proj },
      { env, readTokens: () => 101000, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );

  // Different statePrefix keeps its own warning state
  const otherAgentWarn = guard.decide(
    { kind: "after-tool", sessionId: sid, transcript: null, cwd: proj },
    { env, readTokens: () => 101000, skillCommand: "/handoff", statePrefix: "agent-b" }
  );
  assert.ok(otherAgentWarn);
  assert.match(otherAgentWarn.systemMessage, /\/handoff/);

  // Compaction (0) resets bucket only for that statePrefix
  assert.equal(
    guard.decide(
      { kind: "after-tool", sessionId: sid, transcript: null, cwd: proj },
      { env, readTokens: () => 0, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );
  assert.ok(
    guard.decide(
      { kind: "after-tool", sessionId: sid, transcript: null, cwd: proj },
      { env, readTokens: () => 101000, skillCommand: "$handoff", statePrefix: "agent-a" }
    )
  );
  assert.equal(
    guard.decide(
      { kind: "after-tool", sessionId: sid, transcript: null, cwd: proj },
      { env, readTokens: () => 101000, skillCommand: "/handoff", statePrefix: "agent-b" }
    ),
    null
  );

  // Deny uses custom skillCommand; allow returns null
  const denied = guard.decide(
    { kind: "before-tool", sessionId: sid, transcript: null, cwd: proj, tool: "Bash", input: { command: "npm test" } },
    { env, readTokens: () => 160000, skillCommand: "$handoff", statePrefix: "agent-a" }
  );
  assert.equal(denied.systemMessage, null);
  assert.equal(denied.context, null);
  assert.match(denied.deny, /\$handoff/);

  assert.equal(
    guard.decide(
      {
        kind: "before-tool",
        sessionId: sid,
        transcript: null,
        cwd: proj,
        tool: "Write",
        input: { file_path: path.join(proj, ".handoff", "CURRENT.md") },
      },
      { env, readTokens: () => 160000, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );

  // Subagent exemption works via isSubagent
  assert.equal(
    guard.decide(
      {
        kind: "before-tool",
        sessionId: sid,
        transcript: null,
        cwd: proj,
        tool: "Bash",
        input: { command: "npm test" },
        isSubagent: true,
      },
      { env, readTokens: () => 160000, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );

  // Override is scoped by statePrefix
  const ov = guard.decide(
    { kind: "prompt", sessionId: sid, transcript: null, cwd: proj, prompt: "override length" },
    { env, readTokens: () => 160000, skillCommand: "$handoff", statePrefix: "agent-a" }
  );
  assert.equal(ov.deny, null);
  assert.equal(ov.systemMessage, "Session length limit extended to 190k tokens for this session.");
  assert.equal(ov.context, "User extended the session length block limit to 190k tokens.");

  assert.equal(
    guard.decide(
      { kind: "before-tool", sessionId: sid, transcript: null, cwd: proj, tool: "Bash", input: { command: "npm test" } },
      { env, readTokens: () => 160000, skillCommand: "$handoff", statePrefix: "agent-a" }
    ),
    null
  );
  assert.ok(
    guard.decide(
      { kind: "before-tool", sessionId: sid, transcript: null, cwd: proj, tool: "Bash", input: { command: "npm test" } },
      { env, readTokens: () => 160000, skillCommand: "/handoff", statePrefix: "agent-b" }
    )?.deny
  );
});

test("guard decide: skill script check uses passed env rather than global process.env", () => {
  const proj = makeProject();
  const pluginDir = path.join(tmpRoot, `custom-plugin-${++seq}`);
  const checker = path.join(pluginDir, "skills", "handoff", "scripts", "check-note.js");
  fs.mkdirSync(path.dirname(checker), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, "..", "skills", "handoff", "scripts", "check-note.js"), checker);

  const env = makeEnv({ CLAUDE_PLUGIN_ROOT: pluginDir });
  const res = guard.decide(
    {
      kind: "before-tool",
      sessionId: `env-root-${seq}`,
      transcript: null,
      cwd: proj,
      tool: "Bash",
      input: { command: `node "${checker}" ".handoff/CURRENT.md"` },
    },
    { env, readTokens: () => 160000, skillCommand: "/handoff", statePrefix: "agent-env" }
  );
  assert.equal(res, null);
});

test("resume decide: returns { systemMessage, context, deny } or null and respects skillCommand and reason", () => {
  const proj = makeProject();
  const cfgDir = path.join(tmpRoot, `res-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const env = makeEnv({ CLAUDE_CONFIG_DIR: cfgDir });

  // No handoff note -> null
  assert.equal(
    resume.decide({ kind: "session-start", cwd: proj, reason: "startup" }, { env }),
    null
  );

  // Handoff note with custom resume message and custom skillCommand
  fs.mkdirSync(path.join(proj, ".handoff"), { recursive: true });
  fs.writeFileSync(path.join(proj, ".handoff", "CURRENT.md"), "# Current\n", "utf8");
  const custom = resume.decide(
    { kind: "session-start", cwd: proj, reason: "startup" },
    {
      env: { ...env, HANDOFF_MESSAGES_RESUME: "Read {dir} with {command}", HANDOFF_LEARNINGS: "true" },
      skillCommand: "$handoff",
      learningsCommand: "$handoff-learnings",
    }
  );
  assert.equal(custom.deny, null);
  assert.equal(custom.systemMessage, "Read .handoff with $handoff\nCommand review is due. Run $handoff-learnings.");
  assert.equal(custom.context, "Read .handoff with $handoff");

  // reason "resume" suppresses extras (reminder)
  const resumed = resume.decide(
    { kind: "session-start", cwd: proj, reason: "resume" },
    {
      env: { ...env, HANDOFF_MESSAGES_RESUME: "Read {dir} with {command}", HANDOFF_LEARNINGS: "true" },
      skillCommand: "$handoff",
    }
  );
  assert.equal(resumed.systemMessage, "Read .handoff with $handoff");
  assert.equal(resumed.context, "Read .handoff with $handoff");
});

test("auto-save decide and buildNote accept parsed requests, editedFiles and lastReply", () => {
  const proj = makeProject();
  const cfgDir = path.join(tmpRoot, `as-cfg-${++seq}`);
  fs.mkdirSync(cfgDir, { recursive: true });
  const env = makeEnv({ CLAUDE_CONFIG_DIR: cfgDir });
  const sha = initGitRepo(proj, "main");

  const secret = ["ghp", "_", "ABCDEFGHIJKLMNOPQRSTUVWXYZ123456"].join("");
  const summary = {
    requests: ["req one", `req two ${secret}`],
    editedFiles: ["src/a.js"],
    lastReply: "finished step",
    lastEditOutsideTs: Date.now(),
    lastRequestTs: Date.now(),
  };

  // Direct buildNote check
  const noteText = autoSave.buildNote({
    reason: "other-agent: exit",
    gitPos: { branch: "main", sha: sha.slice(0, 7) },
    summary,
    redactSecrets,
  });
  assert.match(noteText, /\(other-agent: exit\)/);
  assert.match(noteText, /Files edited:\n- src\/a\.js\n/);
  assert.match(noteText, /Last requests:\n- req one\n- req two \[REDACTED\]\n/);
  assert.match(noteText, /Last reply:\nfinished step\n/);
  assert.equal(noteText.includes(secret), false);

  // decide() using readSummary with no transcript file
  const result = autoSave.decide(
    { kind: "save", cwd: proj, transcript: null, reason: "other-agent: compact" },
    { env, readSummary: () => summary }
  );
  assert.equal(result, null);

  const saved = fs.readFileSync(autoNotePathFor(cfgDir, proj), "utf8");
  assert.match(saved, /\(other-agent: compact\)/);
  assert.match(saved, /branch `main`/);
  assert.match(saved, /- src\/a\.js/);
  assert.match(saved, /\[REDACTED\]/);
  assert.equal(saved.includes(secret), false);

  // Disabled via passed env writes nothing new
  const proj2 = makeProject();
  autoSave.decide(
    { kind: "save", cwd: proj2, transcript: null, reason: "other-agent: exit" },
    { env: { ...env, HANDOFF_AUTO_SAVE: "false" }, readSummary: () => summary }
  );
  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, proj2)), false);

  // Skip rule: no edits and fewer than 3 requests
  const proj3 = makeProject();
  autoSave.decide(
    { kind: "save", cwd: proj3, transcript: null, reason: "other-agent: exit" },
    {
      env,
      readSummary: () => ({
        requests: ["one", "two"],
        editedFiles: [],
        lastReply: "short",
        lastEditOutsideTs: null,
        lastRequestTs: null,
      }),
    }
  );
  assert.equal(fs.existsSync(autoNotePathFor(cfgDir, proj3)), false);
});
