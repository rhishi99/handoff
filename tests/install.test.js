const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const INSTALL = path.join(__dirname, "..", "scripts", "install.js");

function makeTarget() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-inst-"));
}

function runInstall(args) {
  return spawnSync(process.execPath, [INSTALL, ...args], { encoding: "utf8" });
}

test("fresh install copies files and writes valid settings.json", () => {
  const target = makeTarget();
  try {
    const r = runInstall(["--target", target]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(target, "skills", "handoff", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(target, "hooks", "handoff-config.js")));
    assert.equal(fs.existsSync(path.join(target, "hooks", "lib", "config.js")), false);
    assert.ok(fs.existsSync(path.join(target, "hooks", "session-length-guard.js")));
    assert.ok(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")));
    const settings = JSON.parse(fs.readFileSync(path.join(target, "settings.json"), "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 1);
    assert.equal(settings.hooks.SessionStart.length, 1);
    assert.equal(settings.hooks.PostCompact, undefined);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("re-run is idempotent and backs up existing settings.json", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    fs.writeFileSync(sp, JSON.stringify({
      custom: true,
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "echo keep-me" }] }],
      },
    }, null, 2));

    assert.equal(runInstall(["--target", target]).status, 0);
    assert.equal(runInstall(["--target", target]).status, 0);

    const baks = fs.readdirSync(target).filter((f) => f.startsWith("settings.json.bak-"));
    assert.ok(baks.length >= 1);

    const settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.custom, true);
    assert.equal(settings.hooks.PreToolUse.length, 2); // keep-me + guard (not duplicated)
    assert.equal(settings.hooks.PostToolUse.length, 1);
    assert.equal(settings.hooks.SessionStart.length, 1);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--dry-run makes zero filesystem changes", () => {
  const target = makeTarget();
  try {
    const r = runInstall(["--target", target, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--no-resume omits resume-pointer hook", () => {
  const target = makeTarget();
  try {
    const r = runInstall(["--target", target, "--no-resume"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")), false);
    const settings = JSON.parse(fs.readFileSync(path.join(target, "settings.json"), "utf8"));
    assert.equal(settings.hooks.SessionStart, undefined);
    assert.equal(settings.hooks.PreToolUse.length, 1);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--uninstall removes only handoff files and hook entries", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    fs.writeFileSync(sp, JSON.stringify({
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "echo keep-me" }] }],
      },
    }, null, 2));

    assert.equal(runInstall(["--target", target]).status, 0);
    assert.equal(runInstall(["--target", target, "--uninstall"]).status, 0);

    assert.equal(fs.existsSync(path.join(target, "skills", "handoff")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "handoff-config.js")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "session-length-guard.js")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")), false);
    const settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 1);
    assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, "echo keep-me");
    assert.equal(settings.hooks.SessionStart, undefined);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("refuses to overwrite invalid settings.json", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    fs.writeFileSync(sp, "{invalid json");
    const r = runInstall(["--target", target]);
    assert.notEqual(r.status, 0);
    assert.equal(fs.readFileSync(sp, "utf8"), "{invalid json");
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});
