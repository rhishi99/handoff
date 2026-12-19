const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig, resolveCurrentPointer, isAllowedHandoffPath } = require("../hooks/handoff-config");

function makeTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-cfg-"));
}

test("defaults when no config file or obsidian-memory exists", () => {
  const dir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: {} });
    assert.equal(cfg.layout, "default");
    assert.equal(cfg.handoffDir, ".handoff");
    assert.equal(cfg.handoffAbsDir, path.resolve(dir, ".handoff"));
    assert.equal(cfg.mode, "block");
    assert.equal(cfg.warnTokens, 100000);
    assert.equal(cfg.wrapTokens, 130000);
    assert.equal(cfg.blockTokens, 150000);
    assert.equal(cfg.stepTokens, 30000);
    assert.deepEqual(cfg.extraShell, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("headless entrypoint defaults blockTokens to 200000", () => {
  const dir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } });
    assert.equal(cfg.blockTokens, 200000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("auto-detects obsidian-memory directory", () => {
  const dir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, "obsidian-memory"), { recursive: true });
    const cfg = loadConfig({ cwd: dir, env: {} });
    assert.equal(cfg.layout, "obsidian");
    assert.equal(cfg.handoffDir, "obsidian-memory");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("precedence: env > .handoff/config.json > auto-detect", () => {
  const dir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, "obsidian-memory"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".handoff", "config.json"),
      JSON.stringify({
        handoffDir: "custom-handoffs",
        layout: "default",
        mode: "warn",
        warnTokens: 80000,
        wrapTokens: 90000,
        blockTokens: 120000,
        stepTokens: 20000,
        extraShell: ["customcmd"],
      })
    );
    const cfg = loadConfig({
      cwd: dir,
      env: {
        HANDOFF_MODE: "block",
        HANDOFF_BLOCK_TOKENS: "140000",
        HANDOFF_EXTRA_SHELL: "alpha, beta ",
      },
    });
    assert.equal(cfg.handoffDir, "custom-handoffs");
    assert.equal(cfg.layout, "default");
    assert.equal(cfg.mode, "block");
    assert.equal(cfg.warnTokens, 80000);
    assert.equal(cfg.wrapTokens, 90000);
    assert.equal(cfg.blockTokens, 140000);
    assert.equal(cfg.stepTokens, 20000);
    assert.deepEqual(cfg.extraShell, ["alpha", "beta"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed config.json and invalid numeric/enum values fall back cleanly", () => {
  const dir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "config.json"), "{broken json");
    const cfg = loadConfig({
      cwd: dir,
      env: {
        HANDOFF_MODE: "explode",
        HANDOFF_LAYOUT: "unknown",
        HANDOFF_WARN_TOKENS: "-5",
        HANDOFF_BLOCK_TOKENS: "abc",
      },
    });
    assert.equal(cfg.mode, "block");
    assert.equal(cfg.layout, "default");
    assert.equal(cfg.warnTokens, 100000);
    assert.equal(cfg.blockTokens, 150000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("keeps warn <= wrap <= block when blockTokens is lowered below defaults", () => {
  const dir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: { HANDOFF_BLOCK_TOKENS: "90000" } });
    assert.equal(cfg.blockTokens, 90000);
    assert.ok(cfg.wrapTokens <= cfg.blockTokens);
    assert.ok(cfg.warnTokens <= cfg.wrapTokens);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("isAllowedHandoffPath anchors to handoffAbsDir and Claude project memory", () => {
  const dir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: {} });
    assert.equal(isAllowedHandoffPath(path.join(dir, ".handoff", "CURRENT.md"), cfg), true);
    assert.equal(isAllowedHandoffPath(".handoff/logs/2026-12-19.md", cfg), true);
    assert.equal(isAllowedHandoffPath(".handoff-evil/CURRENT.md", cfg), false);
    assert.equal(isAllowedHandoffPath(".handoff/../src/app.js", cfg), false);
    assert.equal(isAllowedHandoffPath(path.join(dir, "src", "memory", "allocator.c"), cfg), false);
    assert.equal(isAllowedHandoffPath(path.join(dir, "app", "handoff", "service.ts"), cfg), false);
    const claudeMem = path.join(os.homedir(), ".claude", "projects", "my-proj", "memory", "MEMORY.md");
    assert.equal(isAllowedHandoffPath(claudeMem, cfg), true);
    const claudeNonMem = path.join(os.homedir(), ".claude", "projects", "my-proj", "other.txt");
    assert.equal(isAllowedHandoffPath(claudeNonMem, cfg), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveCurrentPointer handles default and obsidian layouts", () => {
  const dir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: {} });
    assert.equal(resolveCurrentPointer(cfg).exists, false);

    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "CURRENT.md"), "   \n");
    assert.equal(resolveCurrentPointer(cfg).exists, false);

    fs.writeFileSync(path.join(dir, ".handoff", "CURRENT.md"), "# Current\nNext: ship it\n");
    const ptr = resolveCurrentPointer(cfg);
    assert.equal(ptr.exists, true);
    assert.equal(ptr.displayPath, ".handoff/CURRENT.md");
    assert.equal(ptr.readHint, null);

    const obsDir = makeTmp();
    try {
      const logs = path.join(obsDir, "obsidian-memory", "logs");
      fs.mkdirSync(logs, { recursive: true });
      fs.writeFileSync(path.join(logs, "handoff-2026-12-01.md"), "old");
      fs.writeFileSync(path.join(logs, "handoff-2026-12-19.md"), "## Current\nnext");
      fs.writeFileSync(path.join(logs, "sprint-notes.md"), "ignore");
      const obsCfg = loadConfig({ cwd: obsDir, env: {} });
      const obsPtr = resolveCurrentPointer(obsCfg);
      assert.equal(obsPtr.exists, true);
      assert.equal(obsPtr.displayPath, "obsidian-memory/logs/handoff-2026-12-19.md");
      assert.equal(obsPtr.readHint, "head -25");
    } finally {
      fs.rmSync(obsDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig resolves projectRoot from CLAUDE_PROJECT_DIR, then cwd, then process.cwd()", () => {
  const root = makeTmp();
  const sub = path.join(root, "packages", "sub");
  fs.mkdirSync(sub, { recursive: true });
  try {
    const fromEnv = loadConfig({ cwd: sub, env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(fromEnv.projectRoot, path.resolve(root));
    assert.equal(isAllowedHandoffPath(path.join(root, ".handoff", "CURRENT.md"), fromEnv), true);

    const blankEnv = loadConfig({ cwd: sub, env: { CLAUDE_PROJECT_DIR: "   " } });
    assert.equal(blankEnv.projectRoot, path.resolve(sub));

    const fallback = loadConfig({ env: {} });
    assert.equal(fallback.projectRoot, path.resolve(process.cwd()));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("layout=default resolves handoffDir to .handoff even when obsidian-memory exists", () => {
  const dir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, "obsidian-memory"), { recursive: true });
    const fromEnv = loadConfig({ cwd: dir, env: { HANDOFF_LAYOUT: "default" } });
    assert.equal(fromEnv.layout, "default");
    assert.equal(fromEnv.handoffDir, ".handoff");
    assert.equal(fromEnv.handoffAbsDir, path.resolve(dir, ".handoff"));

    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "config.json"), JSON.stringify({ layout: "default" }));
    const fromFile = loadConfig({ cwd: dir, env: {} });
    assert.equal(fromFile.layout, "default");
    assert.equal(fromFile.handoffDir, ".handoff");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("layout=obsidian resolves handoffDir to obsidian-memory even when it does not exist", () => {
  const dir = makeTmp();
  try {
    const fromEnv = loadConfig({ cwd: dir, env: { HANDOFF_LAYOUT: "obsidian" } });
    assert.equal(fromEnv.layout, "obsidian");
    assert.equal(fromEnv.handoffDir, "obsidian-memory");
    assert.equal(fromEnv.handoffAbsDir, path.resolve(dir, "obsidian-memory"));

    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "config.json"), JSON.stringify({ layout: "obsidian" }));
    const fromFile = loadConfig({ cwd: dir, env: {} });
    assert.equal(fromFile.layout, "obsidian");
    assert.equal(fromFile.handoffDir, "obsidian-memory");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
