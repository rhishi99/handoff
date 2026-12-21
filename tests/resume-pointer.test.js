const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const HOOK = path.join(__dirname, "..", "hooks", "resume-pointer.js");
const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-res-cfg-"));
test.after(() => fs.rmSync(tmpConfigDir, { recursive: true, force: true }));

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("HANDOFF_") || k.startsWith("CLAUDE_")) {
      delete env[k];
    }
  }
  return { ...env, CLAUDE_CONFIG_DIR: tmpConfigDir, ...extra };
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

test("enabled=false and resume=false silence resume-pointer", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-res-"));
  try {
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "CURRENT.md"), "some handoff");
    assert.equal(runHook(dir, { env: { HANDOFF_ENABLED: "false" } }), null);
    assert.equal(runHook(dir, { env: { HANDOFF_RESUME: "false" } }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("messages.resume supports placeholders", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-res-"));
  try {
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "CURRENT.md"), "some handoff");
    const out = runHook(dir, {
      env: {
        HANDOFF_MESSAGES_RESUME: "Resume from {dir} via {command} ({tokens}|{limit})",
      },
    });
    assert.equal(out.systemMessage, "Resume from .handoff via /handoff (|)");
    assert.equal(out.hookSpecificOutput.additionalContext, "Resume from .handoff via /handoff (|)");

    const pluginOut = runHook(dir, {
      env: {
        CLAUDE_PLUGIN_ROOT: "/tmp/plugin",
        HANDOFF_MESSAGES_RESUME: "Resume from {dir} via {command}",
      },
    });
    assert.equal(pluginOut.systemMessage, "Resume from .handoff via /handoff:handoff");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("invalid config values never crash resume-pointer and fall back to defaults", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-res-"));
  try {
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "CURRENT.md"), "some handoff");
    fs.writeFileSync(
      path.join(dir, ".handoff", "config.json"),
      JSON.stringify({ enabled: "nope", resume: 0, messages: { resume: 123 } })
    );
    const out = runHook(dir, {
      env: { HANDOFF_ENABLED: "maybe", HANDOFF_RESUME: "invalid" },
    });
    assert.match(out.systemMessage, /\.handoff\/CURRENT\.md/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("non-object stdin JSON (null, number, array) exits 0 with no output", () => {
  for (const input of ["null", "5", "true", '"x"', "[]"]) {
    const r = spawnSync(process.execPath, [HOOK], { input, env: cleanEnv(), encoding: "utf8" });
    assert.equal(r.status, 0, `input ${input}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "");
  }
});
