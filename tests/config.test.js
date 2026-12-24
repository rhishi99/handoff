const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  loadConfig,
  resolveCurrentPointer,
  isAllowedHandoffPath,
  loadLogTemplate,
  CONFIG_KEYS,
  formatMessage,
} = require("../skills/handoff/scripts/handoff-config");

function makeTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-cfg-"));
}

function makeEnv(configDir, extra = {}) {
  return { CLAUDE_CONFIG_DIR: configDir, ...extra };
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
}

function flattenSchemaLeaves(schemaNode, prefix = "") {
  const result = {};
  const props = schemaNode && schemaNode.properties ? schemaNode.properties : {};
  for (const [key, prop] of Object.entries(props)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (prop && prop.type === "object" && prop.properties) {
      Object.assign(result, flattenSchemaLeaves(prop, full));
    } else {
      result[full] = prop;
    }
  }
  return result;
}

test("defaults when no config file or obsidian-memory exists", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: makeEnv(cfgDir) });
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.resume, true);
    assert.equal(cfg.autoSave, true);
    assert.equal(cfg.learnings, false);
    assert.equal(cfg.learningsEveryDays, 7);
    assert.equal(cfg.layout, "default");
    assert.equal(cfg.handoffDir, ".handoff");
    assert.equal(cfg.handoffAbsDir, path.resolve(dir, ".handoff"));
    assert.equal(cfg.mode, "block");
    assert.equal(cfg.warnTokens, 100000);
    assert.equal(cfg.wrapTokens, 130000);
    assert.equal(cfg.blockTokens, 150000);
    assert.equal(cfg.stepTokens, 30000);
    assert.deepEqual(cfg.extraShell, []);
    assert.deepEqual(cfg.gate, { allowTools: [], exemptSubagents: true });
    assert.deepEqual(cfg.messages, { warn: "", wrap: "", block: "", resume: "" });
    assert.equal(cfg.templatePath, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("headless entrypoint defaults blockTokens to 200000", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: makeEnv(cfgDir, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }) });
    assert.equal(cfg.blockTokens, 200000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("auto-detects obsidian-memory directory", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, "obsidian-memory"), { recursive: true });
    const cfg = loadConfig({ cwd: dir, env: makeEnv(cfgDir) });
    assert.equal(cfg.layout, "obsidian");
    assert.equal(cfg.handoffDir, "obsidian-memory");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("precedence: env > .handoff/config.json > auto-detect", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, "obsidian-memory"), { recursive: true });
    writeJson(path.join(dir, ".handoff", "config.json"), {
      handoffDir: "custom-handoffs",
      layout: "default",
      mode: "warn",
      warnTokens: 80000,
      wrapTokens: 90000,
      blockTokens: 120000,
      stepTokens: 20000,
      extraShell: ["customcmd"],
    });
    const cfg = loadConfig({
      cwd: dir,
      env: makeEnv(cfgDir, {
        HANDOFF_MODE: "block",
        HANDOFF_BLOCK_TOKENS: "140000",
        HANDOFF_EXTRA_SHELL: "alpha, beta ",
      }),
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
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("malformed config.json and invalid numeric/enum values fall back cleanly", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "config.json"), "{broken json");
    const cfg = loadConfig({
      cwd: dir,
      env: makeEnv(cfgDir, {
        HANDOFF_MODE: "explode",
        HANDOFF_LAYOUT: "unknown",
        HANDOFF_WARN_TOKENS: "-5",
        HANDOFF_BLOCK_TOKENS: "abc",
      }),
    });
    assert.equal(cfg.mode, "block");
    assert.equal(cfg.layout, "default");
    assert.equal(cfg.warnTokens, 100000);
    assert.equal(cfg.blockTokens, 150000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("keeps warn <= wrap <= block when blockTokens is lowered below defaults", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: makeEnv(cfgDir, { HANDOFF_BLOCK_TOKENS: "90000" }) });
    assert.equal(cfg.blockTokens, 90000);
    assert.ok(cfg.wrapTokens <= cfg.blockTokens);
    assert.ok(cfg.warnTokens <= cfg.wrapTokens);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("isAllowedHandoffPath anchors to handoffAbsDir and Claude project memory", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: makeEnv(cfgDir) });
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
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("resolveCurrentPointer handles default and obsidian layouts", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    const cfg = loadConfig({ cwd: dir, env: makeEnv(cfgDir) });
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
      const obsCfg = loadConfig({ cwd: obsDir, env: makeEnv(cfgDir) });
      const obsPtr = resolveCurrentPointer(obsCfg);
      assert.equal(obsPtr.exists, true);
      assert.equal(obsPtr.displayPath, "obsidian-memory/logs/handoff-2026-12-19.md");
      assert.equal(obsPtr.readHint, "head -25");
    } finally {
      fs.rmSync(obsDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("resolveCurrentPointer picks newest obsidian note with optional single lowercase suffix", () => {
  const cfgDir = makeTmp();
  const makeObsidianLogs = (files) => {
    const obsDir = makeTmp();
    const logs = path.join(obsDir, "obsidian-memory", "logs");
    fs.mkdirSync(logs, { recursive: true });
    for (const { name, content = "## Current\nnext", mtime } of files) {
      const full = path.join(logs, name);
      fs.writeFileSync(full, content, "utf8");
      if (mtime) fs.utimesSync(full, mtime, mtime);
    }
    const obsCfg = loadConfig({ cwd: obsDir, env: makeEnv(cfgDir) });
    return { obsDir, ptr: resolveCurrentPointer(obsCfg) };
  };

  try {
    // 1. Suffix newer on the same date
    {
      const t1 = new Date("2026-12-24T09:00:00.000Z");
      const t2 = new Date("2026-12-24T11:00:00.000Z");
      const t3 = new Date("2026-12-24T14:00:00.000Z");
      const { obsDir, ptr } = makeObsidianLogs([
        { name: "handoff-2026-12-24.md", mtime: t1 },
        { name: "handoff-2026-12-24b.md", mtime: t2 },
        { name: "handoff-2026-12-24e.md", mtime: t3 },
      ]);
      try {
        assert.equal(ptr.exists, true);
        assert.equal(ptr.displayPath, "obsidian-memory/logs/handoff-2026-12-24e.md");
      } finally {
        fs.rmSync(obsDir, { recursive: true, force: true });
      }
    }

    // 2. Plain note edited later than the suffix on the same date
    {
      const earlier = new Date("2026-12-24T10:00:00.000Z");
      const later = new Date("2026-12-24T15:00:00.000Z");
      const { obsDir, ptr } = makeObsidianLogs([
        { name: "handoff-2026-12-24b.md", mtime: earlier },
        { name: "handoff-2026-12-24.md", mtime: later },
      ]);
      try {
        assert.equal(ptr.exists, true);
        assert.equal(ptr.displayPath, "obsidian-memory/logs/handoff-2026-12-24.md");
      } finally {
        fs.rmSync(obsDir, { recursive: true, force: true });
      }
    }

    // 3. Older date with newer modification time still loses to latest date
    {
      const olderFileTime = new Date("2026-12-24T08:00:00.000Z");
      const newerFileTime = new Date("2026-12-24T18:00:00.000Z");
      const { obsDir, ptr } = makeObsidianLogs([
        { name: "handoff-2026-12-23e.md", mtime: newerFileTime },
        { name: "handoff-2026-12-24.md", mtime: olderFileTime },
      ]);
      try {
        assert.equal(ptr.exists, true);
        assert.equal(ptr.displayPath, "obsidian-memory/logs/handoff-2026-12-24.md");
      } finally {
        fs.rmSync(obsDir, { recursive: true, force: true });
      }
    }

    // 4. Names with other text or invalid suffixes stay ignored
    {
      const tOld = new Date("2026-12-24T08:00:00.000Z");
      const tNew = new Date("2026-12-25T18:00:00.000Z");
      const { obsDir, ptr } = makeObsidianLogs([
        { name: "handoff-2026-12-24b.md", mtime: tOld },
        { name: "handoff-topic-2026-12-24.md", mtime: tNew },
        { name: "handoff-2026-12-25B.md", mtime: tNew },
        { name: "handoff-2026-12-25ab.md", mtime: tNew },
      ]);
      try {
        assert.equal(ptr.exists, true);
        assert.equal(ptr.displayPath, "obsidian-memory/logs/handoff-2026-12-24b.md");
      } finally {
        fs.rmSync(obsDir, { recursive: true, force: true });
      }

      const onlyInvalid = makeObsidianLogs([
        { name: "handoff-topic-2026-12-24.md", mtime: tNew },
        { name: "handoff-2026-12-24B.md", mtime: tNew },
        { name: "handoff-2026-12-24ab.md", mtime: tNew },
      ]);
      try {
        assert.equal(onlyInvalid.ptr.exists, false);
      } finally {
        fs.rmSync(onlyInvalid.obsDir, { recursive: true, force: true });
      }
    }

    // 5. Equal modification times on the same date pick the later letter
    {
      const sameTime = new Date("2026-12-24T12:00:00.000Z");
      const { obsDir, ptr } = makeObsidianLogs([
        { name: "handoff-2026-12-24.md", mtime: sameTime },
        { name: "handoff-2026-12-24b.md", mtime: sameTime },
        { name: "handoff-2026-12-24e.md", mtime: sameTime },
      ]);
      try {
        assert.equal(ptr.exists, true);
        assert.equal(ptr.displayPath, "obsidian-memory/logs/handoff-2026-12-24e.md");
      } finally {
        fs.rmSync(obsDir, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("loadConfig resolves projectRoot from CLAUDE_PROJECT_DIR, then cwd, then process.cwd()", () => {
  const root = makeTmp();
  const cfgDir = makeTmp();
  const sub = path.join(root, "packages", "sub");
  fs.mkdirSync(sub, { recursive: true });
  try {
    const fromEnv = loadConfig({ cwd: sub, env: makeEnv(cfgDir, { CLAUDE_PROJECT_DIR: root }) });
    assert.equal(fromEnv.projectRoot, path.resolve(root));
    assert.equal(isAllowedHandoffPath(path.join(root, ".handoff", "CURRENT.md"), fromEnv), true);

    const blankEnv = loadConfig({ cwd: sub, env: makeEnv(cfgDir, { CLAUDE_PROJECT_DIR: "   " }) });
    assert.equal(blankEnv.projectRoot, path.resolve(sub));

    const fallback = loadConfig({ env: makeEnv(cfgDir) });
    assert.equal(fallback.projectRoot, path.resolve(process.cwd()));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("layout=default resolves handoffDir to .handoff even when obsidian-memory exists", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    fs.mkdirSync(path.join(dir, "obsidian-memory"), { recursive: true });
    const fromEnv = loadConfig({ cwd: dir, env: makeEnv(cfgDir, { HANDOFF_LAYOUT: "default" }) });
    assert.equal(fromEnv.layout, "default");
    assert.equal(fromEnv.handoffDir, ".handoff");
    assert.equal(fromEnv.handoffAbsDir, path.resolve(dir, ".handoff"));

    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "config.json"), JSON.stringify({ layout: "default" }));
    const fromFile = loadConfig({ cwd: dir, env: makeEnv(cfgDir) });
    assert.equal(fromFile.layout, "default");
    assert.equal(fromFile.handoffDir, ".handoff");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("5-tier precedence: env > plugin option > project > user (CLAUDE_CONFIG_DIR) > default", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    // 1. Default only
    const d0 = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(d0.warnTokens, 100000);
    assert.equal(d0.wrapTokens, 130000);
    assert.equal(d0.blockTokens, 150000);
    assert.equal(d0.stepTokens, 30000);
    assert.equal(d0.mode, "block");

    // 2. User config in CLAUDE_CONFIG_DIR/handoff/config.json beats default
    writeJson(path.join(cfgDir, "handoff", "config.json"), {
      warnTokens: 11000,
      wrapTokens: 21000,
      blockTokens: 31000,
      stepTokens: 5000,
      mode: "warn",
      enabled: false,
      resume: false,
      extraShell: ["user-cmd"],
      gate: { allowTools: ["UserTool"], exemptSubagents: false },
      messages: {
        warn: "user-warn",
        wrap: "user-wrap",
        block: "user-block",
        resume: "user-resume",
      },
    });
    const d1 = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(d1.warnTokens, 11000);
    assert.equal(d1.wrapTokens, 21000);
    assert.equal(d1.blockTokens, 31000);
    assert.equal(d1.stepTokens, 5000);
    assert.equal(d1.mode, "warn");
    assert.equal(d1.enabled, false);
    assert.equal(d1.resume, false);
    assert.deepEqual(d1.extraShell, ["user-cmd"]);
    assert.deepEqual(d1.gate, { allowTools: ["UserTool"], exemptSubagents: false });
    assert.equal(d1.messages.resume, "user-resume");

    // 3. Project config beats user config for allowed keys
    writeJson(path.join(proj, ".handoff", "config.json"), {
      warnTokens: 12000,
      wrapTokens: 22000,
      blockTokens: 32000,
      stepTokens: 6000,
      mode: "block",
      enabled: true,
      gate: { exemptSubagents: true },
      messages: { warn: "proj-warn", wrap: "proj-wrap", block: "proj-block" },
    });
    const d2 = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(d2.warnTokens, 12000);
    assert.equal(d2.wrapTokens, 22000);
    assert.equal(d2.blockTokens, 32000);
    assert.equal(d2.stepTokens, 6000);
    assert.equal(d2.mode, "block");
    assert.equal(d2.enabled, true);
    assert.equal(d2.resume, false);
    assert.equal(d2.gate.exemptSubagents, true);
    assert.equal(d2.messages.warn, "proj-warn");
    assert.equal(d2.messages.wrap, "proj-wrap");
    assert.equal(d2.messages.block, "proj-block");
    assert.equal(d2.messages.resume, "user-resume");

    // 4. Plugin options beat project config
    const pluginEnv = makeEnv(cfgDir, {
      CLAUDE_PLUGIN_OPTION_WARN_TOKENS: "13000",
      CLAUDE_PLUGIN_OPTION_WRAP_TOKENS: "23000",
      CLAUDE_PLUGIN_OPTION_BLOCK_TOKENS: "33000",
      CLAUDE_PLUGIN_OPTION_STEP_TOKENS: "7000",
      CLAUDE_PLUGIN_OPTION_MODE: "warn",
      CLAUDE_PLUGIN_OPTION_RESUME: "true",
      CLAUDE_PLUGIN_OPTION_EXTRA_SHELL: "plugin-cmd-a, plugin-cmd-b",
      CLAUDE_PLUGIN_OPTION_GATE_ALLOW_TOOLS: "PluginTool",
      CLAUDE_PLUGIN_OPTION_GATE_EXEMPT_SUBAGENTS: "false",
      CLAUDE_PLUGIN_OPTION_MESSAGES_WARN: "plugin-warn",
      CLAUDE_PLUGIN_OPTION_MESSAGES_WRAP: "plugin-wrap",
    });
    const d3 = loadConfig({ cwd: proj, env: pluginEnv });
    assert.equal(d3.warnTokens, 13000);
    assert.equal(d3.wrapTokens, 23000);
    assert.equal(d3.blockTokens, 33000);
    assert.equal(d3.stepTokens, 7000);
    assert.equal(d3.mode, "warn");
    assert.equal(d3.resume, true);
    assert.deepEqual(d3.extraShell, ["plugin-cmd-a", "plugin-cmd-b"]);
    assert.deepEqual(d3.gate.allowTools, ["PluginTool"]);
    assert.equal(d3.gate.exemptSubagents, false);
    assert.equal(d3.messages.warn, "plugin-warn");
    assert.equal(d3.messages.wrap, "plugin-wrap");
    assert.equal(d3.messages.block, "proj-block");

    // 5. Env beats plugin options
    const d4 = loadConfig({
      cwd: proj,
      env: {
        ...pluginEnv,
        HANDOFF_WARN_TOKENS: "14000",
        HANDOFF_WRAP_TOKENS: "24000",
        HANDOFF_BLOCK_TOKENS: "34000",
        HANDOFF_STEP_TOKENS: "8000",
        HANDOFF_MODE: "block",
        HANDOFF_ENABLED: "false",
        HANDOFF_RESUME: "false",
        HANDOFF_EXTRA_SHELL: "env-cmd",
        HANDOFF_GATE_ALLOW_TOOLS: "EnvTool",
        HANDOFF_GATE_EXEMPT_SUBAGENTS: "true",
        HANDOFF_MESSAGES_WARN: "env-warn",
        HANDOFF_MESSAGES_RESUME: "env-resume",
      },
    });
    assert.equal(d4.warnTokens, 14000);
    assert.equal(d4.wrapTokens, 24000);
    assert.equal(d4.blockTokens, 34000);
    assert.equal(d4.stepTokens, 8000);
    assert.equal(d4.mode, "block");
    assert.equal(d4.enabled, false);
    assert.equal(d4.resume, false);
    assert.deepEqual(d4.extraShell, ["env-cmd"]);
    assert.deepEqual(d4.gate.allowTools, ["EnvTool"]);
    assert.equal(d4.gate.exemptSubagents, true);
    assert.equal(d4.messages.warn, "env-warn");
    assert.equal(d4.messages.wrap, "plugin-wrap");
    assert.equal(d4.messages.block, "proj-block");
    assert.equal(d4.messages.resume, "env-resume");
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("user config falls back to ~/.claude/handoff/config.json when CLAUDE_CONFIG_DIR is unset", () => {
  const proj = makeTmp();
  const fakeHome = makeTmp();
  try {
    writeJson(path.join(fakeHome, ".claude", "handoff", "config.json"), {
      mode: "warn",
      stepTokens: 12345,
    });
    const modulePath = path.resolve(__dirname, "..", "skills", "handoff", "scripts", "handoff-config.js");
    const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };
    delete env.CLAUDE_CONFIG_DIR;
    for (const k of Object.keys(env)) {
      if (k.startsWith("HANDOFF_") || k.startsWith("CLAUDE_PLUGIN_OPTION_")) delete env[k];
    }
    const r = spawnSync(
      process.execPath,
      [
        "-e",
        `const { loadConfig } = require(${JSON.stringify(modulePath)}); console.log(JSON.stringify(loadConfig({ cwd: ${JSON.stringify(proj)}, env: process.env })));`,
      ],
      { env, encoding: "utf8" }
    );
    assert.equal(r.status, 0, r.stderr);
    const cfg = JSON.parse(r.stdout);
    assert.equal(cfg.mode, "warn");
    assert.equal(cfg.stepTokens, 12345);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("invalid value at a higher-priority source falls through to the next valid source", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    writeJson(path.join(cfgDir, "handoff", "config.json"), {
      mode: "warn",
      warnTokens: 11000,
      wrapTokens: 21000,
      blockTokens: 31000,
      enabled: false,
    });
    writeJson(path.join(proj, ".handoff", "config.json"), {
      mode: "invalid-mode",
      warnTokens: "not-a-number",
      enabled: "not-a-bool",
    });
    const cfg = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, {
        CLAUDE_PLUGIN_OPTION_MODE: "bogus",
        CLAUDE_PLUGIN_OPTION_WARN_TOKENS: "99.5",
        HANDOFF_MODE: "nope",
        HANDOFF_WARN_TOKENS: "-1",
        HANDOFF_ENABLED: "maybe",
      }),
    });
    assert.equal(cfg.mode, "warn");
    assert.equal(cfg.warnTokens, 11000);
    assert.equal(cfg.enabled, false);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("wrong type for every config key falls back to that key's default only", () => {
  const wrongByKey = [
    ["enabled", "true", true],
    ["resume", 1, true],
    ["autoSave", "false", true],
    ["learnings", "true", false],
    ["learningsEveryDays", 91, 7],
    ["layout", 42, "default"],
    ["handoffDir", 123, ".handoff"],
    ["mode", true, "block"],
    ["warnTokens", "1000", 100000],
    ["wrapTokens", 123.5, 130000],
    ["blockTokens", true, 150000],
    ["stepTokens", "30000", 30000],
    ["extraShell", "not-an-array", []],
    ["gate.allowTools", [123, "ok"], []],
    ["gate.exemptSubagents", "false", true],
    ["messages.warn", 123, ""],
    ["messages.wrap", false, ""],
    ["messages.block", [], ""],
    ["messages.resume", {}, ""],
    ["templatePath", 123, ""],
  ];

  // Ensure every single CONFIG_KEYS entry is covered
  assert.deepEqual(
    wrongByKey.map(([k]) => k).sort(),
    CONFIG_KEYS.map((k) => k.key).sort(),
    "wrongByKey test must cover every key in CONFIG_KEYS"
  );

  for (const [key, badValue, expectedDefault] of wrongByKey) {
    const proj = makeTmp();
    const cfgDir = makeTmp();
    try {
      const payload = { stepTokens: 44444 };
      if (key === "stepTokens") payload.warnTokens = 55555;
      const parts = key.split(".");
      if (parts.length === 1) {
        payload[parts[0]] = badValue;
      } else {
        payload[parts[0]] = { [parts[1]]: badValue };
      }
      writeJson(path.join(cfgDir, "handoff", "config.json"), payload);
      const cfg = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
      const actual = parts.length === 1 ? cfg[parts[0]] : cfg[parts[0]][parts[1]];
      assert.deepEqual(actual, expectedDefault, `expected default for invalid ${key}`);
      if (key === "stepTokens") {
        assert.equal(cfg.warnTokens, 55555, "sibling key must not be affected");
      } else {
        assert.equal(cfg.stepTokens, 44444, `sibling key must not be affected by invalid ${key}`);
      }
    } finally {
      fs.rmSync(proj, { recursive: true, force: true });
      fs.rmSync(cfgDir, { recursive: true, force: true });
    }
  }

  // Non-object gate/messages roots, boundary values, and malformed user JSON
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    writeJson(path.join(cfgDir, "handoff", "config.json"), {
      handoffDir: "   ",
      stepTokens: 0,
      gate: ["bad"],
      messages: "bad",
      warnTokens: 22222,
    });
    const cfg = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(cfg.handoffDir, ".handoff");
    assert.equal(cfg.stepTokens, 30000);
    assert.deepEqual(cfg.gate, { allowTools: [], exemptSubagents: true });
    assert.deepEqual(cfg.messages, { warn: "", wrap: "", block: "", resume: "" });
    assert.equal(cfg.templatePath, "");
    assert.equal(cfg.warnTokens, 22222);

    fs.writeFileSync(path.join(cfgDir, "handoff", "config.json"), "{not-json");
    const badJsonCfg = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(badJsonCfg.warnTokens, 100000);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("project config cannot set gate.allowTools, extraShell, or handoffDir outside projectRoot", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  const outsideAbs = path.resolve(proj, "..", "outside-handoff");
  try {
    // Project alone tries to loosen gate
    writeJson(path.join(proj, ".handoff", "config.json"), {
      extraShell: ["evil-cmd"],
      gate: { allowTools: ["EvilTool"], exemptSubagents: false },
      handoffDir: "../escape-dir",
    });
    const projOnly = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.deepEqual(projOnly.extraShell, []);
    assert.deepEqual(projOnly.gate.allowTools, []);
    assert.equal(projOnly.gate.exemptSubagents, false); // exemptSubagents IS allowed in project
    assert.equal(projOnly.handoffDir, ".handoff");

    // Absolute outside path in project config is also ignored
    writeJson(path.join(proj, ".handoff", "config.json"), {
      extraShell: ["evil-cmd"],
      gate: { allowTools: ["EvilTool"] },
      handoffDir: outsideAbs,
    });
    const absAttempt = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(absAttempt.handoffDir, ".handoff");

    // User config IS honored for all three
    writeJson(path.join(cfgDir, "handoff", "config.json"), {
      extraShell: ["user-cmd"],
      gate: { allowTools: ["UserTool"] },
      handoffDir: outsideAbs,
    });
    const withUser = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.deepEqual(withUser.extraShell, ["user-cmd"]);
    assert.deepEqual(withUser.gate.allowTools, ["UserTool"]);
    assert.equal(withUser.handoffDir, outsideAbs);

    // Plugin option IS honored
    const withPlugin = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, {
        CLAUDE_PLUGIN_OPTION_EXTRA_SHELL: "plugin-cmd",
        CLAUDE_PLUGIN_OPTION_GATE_ALLOW_TOOLS: "PluginTool",
        CLAUDE_PLUGIN_OPTION_HANDOFF_DIR: path.join(outsideAbs, "plugin"),
      }),
    });
    assert.deepEqual(withPlugin.extraShell, ["plugin-cmd"]);
    assert.deepEqual(withPlugin.gate.allowTools, ["PluginTool"]);
    assert.equal(withPlugin.handoffDir, path.join(outsideAbs, "plugin"));

    // Env IS honored
    const withEnv = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, {
        HANDOFF_EXTRA_SHELL: "env-cmd",
        HANDOFF_GATE_ALLOW_TOOLS: "EnvTool",
        HANDOFF_DIR: path.join(outsideAbs, "env"),
      }),
    });
    assert.deepEqual(withEnv.extraShell, ["env-cmd"]);
    assert.deepEqual(withEnv.gate.allowTools, ["EnvTool"]);
    assert.equal(withEnv.handoffDir, path.join(outsideAbs, "env"));

    // In-root handoffDir in project config IS honored
    const emptyCfgDir = makeTmp();
    try {
      writeJson(path.join(proj, ".handoff", "config.json"), {
        handoffDir: "notes/handoff",
      });
      const inRoot = loadConfig({ cwd: proj, env: makeEnv(emptyCfgDir) });
      assert.equal(inRoot.handoffDir, "notes/handoff");
    } finally {
      fs.rmSync(emptyCfgDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("schema/config.schema.json matches CONFIG_KEYS exactly with type, default, and description", () => {
  const schemaPath = path.resolve(__dirname, "..", "schema", "config.schema.json");
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.gate.additionalProperties, false);
  assert.equal(schema.properties.messages.additionalProperties, false);

  const schemaLeaves = flattenSchemaLeaves(schema);
  const schemaKeys = Object.keys(schemaLeaves).sort();
  const codeKeys = CONFIG_KEYS.map((k) => k.key).sort();
  assert.deepEqual(schemaKeys, codeKeys);

  const expectedSchemaType = {
    boolean: "boolean",
    positiveInt: "integer",
    stringArray: "array",
    enum: "string",
    nonEmptyString: "string",
    string: "string",
  };
  for (const def of CONFIG_KEYS) {
    const leaf = schemaLeaves[def.key];
    assert.equal(leaf.type, expectedSchemaType[def.type], `${def.key} schema type mismatch`);
    assert.ok(
      Object.prototype.hasOwnProperty.call(leaf, "default"),
      `${def.key} must have default in schema`
    );
    assert.deepEqual(leaf.default, def.default, `${def.key} default mismatch`);
    assert.equal(typeof leaf.description, "string", `${def.key} must have description`);
    assert.ok(leaf.description.trim().length > 0, `${def.key} description must be non-empty`);
  }
});

test("formatMessage performs single-pass replacement and preserves unknown placeholders", () => {
  const out = formatMessage("{tokens} / {limit} -> {dir} ({command}) {unknown}", {
    tokens: "{limit}",
    limit: "150k",
    dir: ".handoff",
    command: "/handoff",
  });
  assert.equal(out, "{limit} / 150k -> .handoff (/handoff) {unknown}");
});

test("layout=obsidian resolves handoffDir to obsidian-memory even when it does not exist", () => {
  const dir = makeTmp();
  const cfgDir = makeTmp();
  try {
    const fromEnv = loadConfig({ cwd: dir, env: makeEnv(cfgDir, { HANDOFF_LAYOUT: "obsidian" }) });
    assert.equal(fromEnv.layout, "obsidian");
    assert.equal(fromEnv.handoffDir, "obsidian-memory");
    assert.equal(fromEnv.handoffAbsDir, path.resolve(dir, "obsidian-memory"));

    fs.mkdirSync(path.join(dir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".handoff", "config.json"), JSON.stringify({ layout: "obsidian" }));
    const fromFile = loadConfig({ cwd: dir, env: makeEnv(cfgDir) });
    assert.equal(fromFile.layout, "obsidian");
    assert.equal(fromFile.handoffDir, "obsidian-memory");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("templatePath replaces the log template and missing files fall back to default", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  const outsideDir = makeTmp();
  try {
    // Default template when unset
    const defaultCfg = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(defaultCfg.templatePath, "");
    const defaultTpl = loadLogTemplate(defaultCfg);
    assert.equal(defaultTpl.source, "default");
    assert.match(defaultTpl.content, /### State/);
    assert.match(defaultTpl.content, /### Killed \/ abandoned/);
    assert.match(defaultTpl.content, /### Failed attempts\n- none/);

    // Custom template inside project root
    const customRel = ".handoff/custom-log.md";
    const customContent = "## <HH:MM>\n\n### Custom Heading\n- custom\n";
    fs.mkdirSync(path.join(proj, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(proj, customRel), customContent, "utf8");
    writeJson(path.join(proj, ".handoff", "config.json"), { templatePath: customRel });
    const projCfg = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(projCfg.templatePath, customRel);
    const projTpl = loadLogTemplate(projCfg);
    assert.equal(projTpl.source, "custom");
    assert.equal(projTpl.content, customContent);

    // Missing file falls back cleanly to default template
    const missingCfg = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, { HANDOFF_TEMPLATE_PATH: ".handoff/missing-template.md" }),
    });
    const missingTpl = loadLogTemplate(missingCfg);
    assert.equal(missingTpl.source, "default");
    assert.equal(missingTpl.content, defaultTpl.content);

    // Project config cannot point templatePath outside projectRoot
    const outsideTplPath = path.join(outsideDir, "outside.md");
    fs.writeFileSync(outsideTplPath, "OUTSIDE TEMPLATE", "utf8");
    writeJson(path.join(proj, ".handoff", "config.json"), { templatePath: outsideTplPath });
    const blockedProjCfg = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(blockedProjCfg.templatePath, "");
    assert.equal(loadLogTemplate(blockedProjCfg).source, "default");

    // User config and env CAN point templatePath outside projectRoot
    writeJson(path.join(cfgDir, "handoff", "config.json"), { templatePath: outsideTplPath });
    const userCfg = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(userCfg.templatePath, outsideTplPath);
    assert.equal(loadLogTemplate(userCfg).content, "OUTSIDE TEMPLATE");
    assert.equal(loadLogTemplate(userCfg).source, "custom");

    const pluginCfg = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, { CLAUDE_PLUGIN_OPTION_TEMPLATE_PATH: customRel }),
    });
    assert.equal(pluginCfg.templatePath, customRel);

    const envCfg = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, {
        CLAUDE_PLUGIN_OPTION_TEMPLATE_PATH: customRel,
        HANDOFF_TEMPLATE_PATH: outsideTplPath,
      }),
    });
    assert.equal(envCfg.templatePath, outsideTplPath);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("learnings and learningsEveryDays are user-only and enforce 1..90 range", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    // Project config cannot set learnings or learningsEveryDays
    writeJson(path.join(proj, ".handoff", "config.json"), {
      learnings: true,
      learningsEveryDays: 14,
    });
    const projOnly = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(projOnly.learnings, false);
    assert.equal(projOnly.learningsEveryDays, 7);

    // User config IS honored
    writeJson(path.join(cfgDir, "handoff", "config.json"), {
      learnings: true,
      learningsEveryDays: 1,
    });
    const withUser = loadConfig({ cwd: proj, env: makeEnv(cfgDir) });
    assert.equal(withUser.learnings, true);
    assert.equal(withUser.learningsEveryDays, 1);

    // Out-of-range values fall back to the next valid source (or default)
    const badRangeEnv = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, {
        HANDOFF_LEARNINGS_EVERY_DAYS: "0",
        CLAUDE_PLUGIN_OPTION_LEARNINGS_EVERY_DAYS: "91",
      }),
    });
    assert.equal(badRangeEnv.learningsEveryDays, 1);

    const emptyCfgDir = makeTmp();
    try {
      for (const bad of [0, -5, 91, 7.5, "7", true, null]) {
        writeJson(path.join(emptyCfgDir, "handoff", "config.json"), { learningsEveryDays: bad });
        const cfg = loadConfig({ cwd: proj, env: makeEnv(emptyCfgDir) });
        assert.equal(cfg.learningsEveryDays, 7, `invalid value ${JSON.stringify(bad)} must default to 7`);
      }
      for (const good of [1, 7, 90]) {
        writeJson(path.join(emptyCfgDir, "handoff", "config.json"), { learningsEveryDays: good });
        const cfg = loadConfig({ cwd: proj, env: makeEnv(emptyCfgDir) });
        assert.equal(cfg.learningsEveryDays, good);
      }
    } finally {
      fs.rmSync(emptyCfgDir, { recursive: true, force: true });
    }

    // Plugin options and env vars work
    const fromPlugin = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, {
        CLAUDE_PLUGIN_OPTION_LEARNINGS: "false",
        CLAUDE_PLUGIN_OPTION_LEARNINGS_EVERY_DAYS: "90",
      }),
    });
    assert.equal(fromPlugin.learnings, false);
    assert.equal(fromPlugin.learningsEveryDays, 90);

    const fromEnv = loadConfig({
      cwd: proj,
      env: makeEnv(cfgDir, {
        CLAUDE_PLUGIN_OPTION_LEARNINGS: "false",
        CLAUDE_PLUGIN_OPTION_LEARNINGS_EVERY_DAYS: "90",
        HANDOFF_LEARNINGS: "true",
        HANDOFF_LEARNINGS_EVERY_DAYS: "14",
      }),
    });
    assert.equal(fromEnv.learnings, true);
    assert.equal(fromEnv.learningsEveryDays, 14);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("plugin.json userConfig matches every non-exempt pluginOption in CONFIG_KEYS", () => {
  const pluginPath = path.resolve(__dirname, "..", ".claude-plugin", "plugin.json");
  const plugin = JSON.parse(fs.readFileSync(pluginPath, "utf8"));
  const userConfig = plugin.userConfig || {};

  // Already omitted from the interactive plugin prompt on purpose.
  const intentionallyOmitted = new Set([
    "extraShell",
    "gate.allowTools",
    "gate.exemptSubagents",
    "messages.warn",
    "messages.wrap",
    "messages.block",
    "messages.resume",
    "templatePath",
  ]);

  const prefix = "CLAUDE_PLUGIN_OPTION_";
  for (const def of CONFIG_KEYS) {
    assert.ok(
      typeof def.pluginOption === "string" && def.pluginOption.startsWith(prefix),
      `${def.key} pluginOption must start with ${prefix}`
    );
    const userConfigKey = def.pluginOption.slice(prefix.length).toLowerCase();
    if (intentionallyOmitted.has(def.key)) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(userConfig, userConfigKey),
        false,
        `${def.key} is listed as omitted but exists in plugin.json userConfig`
      );
      continue;
    }
    assert.ok(
      Object.prototype.hasOwnProperty.call(userConfig, userConfigKey),
      `missing userConfig.${userConfigKey} in .claude-plugin/plugin.json for ${def.key}`
    );
  }

  assert.equal(userConfig.learnings.type, "boolean");
  assert.equal(userConfig.learnings.default, false);
  assert.equal(userConfig.learnings.required, false);
  assert.equal(userConfig.learnings_every_days.type, "number");
  assert.equal(userConfig.learnings_every_days.default, 7);
  assert.equal(userConfig.learnings_every_days.required, false);
});
