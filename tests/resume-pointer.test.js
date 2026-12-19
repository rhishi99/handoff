const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HOOK = path.join(__dirname, "..", "hooks", "resume-pointer.js");

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("HANDOFF_") || k.startsWith("CLAUDE_")) {
      delete env[k];
    }
  }
  return { ...env, ...extra };
}

function runHook(cwd, { event = "SessionStart", source, env = {} } = {}) {
  const payload = { cwd, hook_event_name: event };
  if (source !== undefined) payload.source = source;
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    env: cleanEnv(env),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test("silent when no handoff file exists or file is whitespace", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-res-"));
  try {
    assert.equal(runHook(dir, { event: "SessionStart" }), null);
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "CURRENT.md"), "   \n");
    assert.equal(runHook(dir, { event: "SessionStart", source: "compact" }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("emits 1-line pointer for .handoff/CURRENT.md on SessionStart sources without body contents", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-res-"));
  try {
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "CURRENT.md"), "SECRET_BODY_LINE");
    for (const source of ["startup", "resume", "clear", "compact"]) {
      const out = runHook(dir, { event: "SessionStart", source });
      assert.match(out.systemMessage, /\.handoff\/CURRENT\.md/);
      assert.doesNotMatch(out.systemMessage, /SECRET_BODY_LINE/);
      assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
      assert.doesNotMatch(out.hookSpecificOutput.additionalContext, /SECRET_BODY_LINE/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("selects newest obsidian handoff note and includes head -25 hint", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-res-"));
  try {
    const logs = path.join(dir, "obsidian-memory", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, "handoff-2026-12-01.md"), "older");
    fs.writeFileSync(path.join(logs, "handoff-2026-12-19.md"), "LATEST_SECRET");
    const out = runHook(dir, { event: "SessionStart" });
    assert.match(out.systemMessage, /handoff-2026-12-19\.md/);
    assert.match(out.systemMessage, /head -25/);
    assert.doesNotMatch(out.systemMessage, /LATEST_SECRET/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
