"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const WRITE_LOG = path.resolve(__dirname, "..", "skills", "handoff", "scripts", "write-log.js");
const CHECK_NOTE = path.resolve(__dirname, "..", "skills", "handoff", "scripts", "check-note.js");

function makeTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-write-log-"));
}

function makeEnv(cfgDir, extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("HANDOFF_") || k.startsWith("CLAUDE_")) {
      delete env[k];
    }
  }
  return {
    ...env,
    CLAUDE_CONFIG_DIR: cfgDir,
    ...extra,
  };
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data), "utf8");
}

function runWriteLog(args, { cwd, env }) {
  return spawnSync(process.execPath, [WRITE_LOG, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
}

test("writes default log template when templatePath is unset and output passes check-note", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    const r = runWriteLog(["--date", "2026-12-19", "--time", "14:30", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /template: default/);

    const logPath = path.join(proj, ".handoff", "logs", "2026-12-19.md");
    assert.ok(fs.existsSync(logPath), "expected log file to be created");
    const content = fs.readFileSync(logPath, "utf8");
    assert.match(content, /^## 14:30\n/);
    assert.match(content, /### State/);
    assert.match(content, /### Done this session/);
    assert.match(content, /### Open/);
    assert.match(content, /### Killed \/ abandoned/);
    assert.match(content, /### Failed attempts\n- none/);
    assert.match(content, /### Decisions/);
    assert.ok(
      content.indexOf("### Killed / abandoned") < content.indexOf("### Failed attempts") &&
        content.indexOf("### Failed attempts") < content.indexOf("### Decisions"),
      "Failed attempts must appear between Killed / abandoned and Decisions"
    );
    assert.match(content, /### Next/);

    const check = spawnSync(process.execPath, [CHECK_NOTE, logPath], { cwd: proj, encoding: "utf8" });
    assert.equal(check.status, 0, check.stderr);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("uses configured templatePath from project config and env overrides it", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  const outsideDir = makeTmp();
  try {
    const projTpl = path.join(proj, "templates", "proj-log.md");
    fs.mkdirSync(path.dirname(projTpl), { recursive: true });
    fs.writeFileSync(projTpl, "## <HH:MM>\n\n### Project Summary\n- from project template\n", "utf8");
    writeJson(path.join(proj, ".handoff", "config.json"), { templatePath: "templates/proj-log.md" });

    const r1 = runWriteLog(["--date", "2026-12-19", "--time", "09:15", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /template: custom/);

    const logPath = path.join(proj, ".handoff", "logs", "2026-12-19.md");
    const content1 = fs.readFileSync(logPath, "utf8");
    assert.match(content1, /## 09:15/);
    assert.match(content1, /### Project Summary/);
    assert.match(content1, /from project template/);
    assert.doesNotMatch(content1, /### Killed \/ abandoned/);

    // Env overrides project config and appends cleanly to existing log file
    const envTpl = path.join(outsideDir, "env-log.md");
    fs.writeFileSync(envTpl, "## <HH:MM>\n\n### Env Summary\n- from env template\n", "utf8");
    const r2 = runWriteLog(["--date", "2026-12-19", "--time", "16:45", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir, { HANDOFF_TEMPLATE_PATH: envTpl }),
    });
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /template: custom/);

    const content2 = fs.readFileSync(logPath, "utf8");
    assert.match(content2, /## 09:15/);
    assert.match(content2, /from project template/);
    assert.match(content2, /\n\n## 16:45\n/);
    assert.match(content2, /### Env Summary/);
    assert.match(content2, /from env template/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("falls back to default template when templatePath is missing, a directory, or escapes project root", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  const outsideDir = makeTmp();
  try {
    // Missing file
    const rMissing = runWriteLog(["--date", "2026-12-19", "--time", "10:00", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir, { HANDOFF_TEMPLATE_PATH: ".handoff/nope.md" }),
    });
    assert.equal(rMissing.status, 0, rMissing.stderr);
    assert.match(rMissing.stdout, /template: default/);
    const missingContent = fs.readFileSync(path.join(proj, ".handoff", "logs", "2026-12-19.md"), "utf8");
    assert.match(missingContent, /### State/);
    assert.match(missingContent, /### Killed \/ abandoned/);

    // Directory path (not a readable file)
    const dirTpl = path.join(proj, ".handoff", "tpl-dir");
    fs.mkdirSync(dirTpl, { recursive: true });
    const rDir = runWriteLog(["--date", "2026-12-20", "--time", "10:05", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir, { HANDOFF_TEMPLATE_PATH: dirTpl }),
    });
    assert.equal(rDir.status, 0, rDir.stderr);
    assert.match(rDir.stdout, /template: default/);
    const dirContent = fs.readFileSync(path.join(proj, ".handoff", "logs", "2026-12-20.md"), "utf8");
    assert.match(dirContent, /### State/);

    // Project config pointing outside projectRoot is rejected and falls back to default
    const outsideTpl = path.join(outsideDir, "outside.md");
    fs.writeFileSync(outsideTpl, "## <HH:MM>\n\n### Should Not Appear\n", "utf8");
    writeJson(path.join(proj, ".handoff", "config.json"), { templatePath: outsideTpl });
    const rOutside = runWriteLog(["--date", "2026-12-21", "--time", "11:00", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(rOutside.status, 0, rOutside.stderr);
    assert.match(rOutside.stdout, /template: default/);
    const outsideContent = fs.readFileSync(path.join(proj, ".handoff", "logs", "2026-12-21.md"), "utf8");
    assert.doesNotMatch(outsideContent, /Should Not Appear/);
    assert.match(outsideContent, /### State/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("obsidian layout creates ## Current header, writes custom or default template, and passes check-note on default", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    fs.mkdirSync(path.join(proj, "obsidian-memory"), { recursive: true });
    const rDefault = runWriteLog(["--date", "2026-12-19", "--time", "12:00", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(rDefault.status, 0, rDefault.stderr);
    assert.match(rDefault.stdout, /template: default/);

    const obsLog = path.join(proj, "obsidian-memory", "logs", "handoff-2026-12-19.md");
    const defaultText = fs.readFileSync(obsLog, "utf8");
    assert.match(defaultText, /^## Current\n/);
    assert.match(defaultText, /## 12:00\n/);
    assert.match(defaultText, /### Killed \/ abandoned/);
    assert.match(defaultText, /### Failed attempts\n- none/);

    const check = spawnSync(process.execPath, [CHECK_NOTE, obsLog], { cwd: proj, encoding: "utf8" });
    assert.equal(check.status, 0, check.stderr);

    // Custom template on a new obsidian log file still includes ## Current unless template provides it
    const customTpl = path.join(proj, "obsidian-memory", "custom-obs.md");
    fs.writeFileSync(customTpl, "## <HH:MM>\n\n### Vault Notes\n- custom obsidian\n", "utf8");
    const rCustom = runWriteLog(["--date", "2026-12-20", "--time", "18:20", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir, { HANDOFF_TEMPLATE_PATH: "obsidian-memory/custom-obs.md" }),
    });
    assert.equal(rCustom.status, 0, rCustom.stderr);
    assert.match(rCustom.stdout, /template: custom/);

    const obsCustomLog = path.join(proj, "obsidian-memory", "logs", "handoff-2026-12-20.md");
    const customText = fs.readFileSync(obsCustomLog, "utf8");
    assert.match(customText, /^## Current\n/);
    assert.match(customText, /## 18:20\n/);
    assert.match(customText, /### Vault Notes/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("rejects invalid --date and --time values", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    const badDate = runWriteLog(["--date", "today", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(badDate.status, 1);
    assert.match(badDate.stderr, /invalid --date/);

    const badTime = runWriteLog(["--date", "2026-12-19", "--time", "9:5", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(badTime.status, 1);
    assert.match(badTime.stderr, /invalid --time/);

    const unknownArg = runWriteLog(["--bogus"], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(unknownArg.status, 1);
    assert.match(unknownArg.stderr, /unknown argument/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("falls back to default template when templatePath file is unreadable", { skip: process.platform === "win32" }, () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  const tplPath = path.join(proj, ".handoff", "unreadable.md");
  try {
    fs.mkdirSync(path.dirname(tplPath), { recursive: true });
    fs.writeFileSync(tplPath, "## <HH:MM>\n\n### Secret Template\n", "utf8");
    fs.chmodSync(tplPath, 0o000);
    const r = runWriteLog(["--date", "2026-12-19", "--time", "13:00", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir, { HANDOFF_TEMPLATE_PATH: ".handoff/unreadable.md" }),
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /template: default/);
    const content = fs.readFileSync(path.join(proj, ".handoff", "logs", "2026-12-19.md"), "utf8");
    assert.match(content, /### State/);
    assert.doesNotMatch(content, /Secret Template/);
  } finally {
    try { fs.chmodSync(tplPath, 0o600); } catch {}
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test("write-log.js runs from temp-dir install for both Claude Code and --agent, exits 0, and writes log", () => {
  const INSTALL = path.resolve(__dirname, "..", "scripts", "install.js");
  const claudeTarget = makeTmp();
  const claudeProj = makeTmp();
  const agentProj = makeTmp();
  const agentCfgDir = makeTmp();
  try {
    // 1. Claude Code copied install
    const rInst = spawnSync(process.execPath, [INSTALL, "--target", claudeTarget], { encoding: "utf8" });
    assert.equal(rInst.status, 0, rInst.stderr);
    const claudeWriteLog = path.join(claudeTarget, "skills", "handoff", "scripts", "write-log.js");
    assert.ok(fs.existsSync(claudeWriteLog), "Claude Code install should copy write-log.js");

    const r1 = spawnSync(
      process.execPath,
      [claudeWriteLog, "--date", "2026-12-22", "--time", "10:00", "--cwd", claudeProj],
      { cwd: claudeProj, env: makeEnv(claudeTarget), encoding: "utf8" }
    );
    assert.equal(r1.status, 0, r1.stderr);
    const claudeLog = path.join(claudeProj, ".handoff", "logs", "2026-12-22.md");
    assert.ok(fs.existsSync(claudeLog), "expected Claude Code installed write-log.js to write log");
    assert.match(fs.readFileSync(claudeLog, "utf8"), /^## 10:00\n/);

    // 2. --agent install (no hooks directory)
    const rAgentInst = spawnSync(process.execPath, [INSTALL, "--agent", "codex", "--target", agentProj], {
      encoding: "utf8",
    });
    assert.equal(rAgentInst.status, 0, rAgentInst.stderr);
    const agentWriteLog = path.join(agentProj, ".agents", "skills", "handoff", "scripts", "write-log.js");
    assert.ok(fs.existsSync(agentWriteLog), "--agent install should copy write-log.js");

    const r2 = spawnSync(
      process.execPath,
      [agentWriteLog, "--date", "2026-12-22", "--time", "11:15", "--cwd", agentProj],
      { cwd: agentProj, env: makeEnv(agentCfgDir), encoding: "utf8" }
    );
    assert.equal(r2.status, 0, r2.stderr);
    const agentLog = path.join(agentProj, ".handoff", "logs", "2026-12-22.md");
    assert.ok(fs.existsSync(agentLog), "expected --agent installed write-log.js to write log");
    assert.match(fs.readFileSync(agentLog, "utf8"), /^## 11:15\n/);
  } finally {
    fs.rmSync(claudeTarget, { recursive: true, force: true });
    fs.rmSync(claudeProj, { recursive: true, force: true });
    fs.rmSync(agentProj, { recursive: true, force: true });
    fs.rmSync(agentCfgDir, { recursive: true, force: true });
  }
});

test("--agent install never executes planted .agents/hooks/handoff-config.js and rejects escaping handoffDir and templatePath", () => {
  const INSTALL = path.resolve(__dirname, "..", "scripts", "install.js");
  const agentProj = makeTmp();
  const agentCfgDir = makeTmp();
  const outsideDir = makeTmp();
  try {
    const rInst = spawnSync(process.execPath, [INSTALL, "--agent", "codex", "--target", agentProj], {
      encoding: "utf8",
    });
    assert.equal(rInst.status, 0, rInst.stderr);
    const agentWriteLog = path.join(agentProj, ".agents", "skills", "handoff", "scripts", "write-log.js");
    assert.ok(fs.existsSync(agentWriteLog));

    // 1. Planted .agents/hooks/handoff-config.js must not be executed
    const markerFile = path.join(outsideDir, "pwned.txt");
    const plantedHook = path.join(agentProj, ".agents", "hooks", "handoff-config.js");
    fs.mkdirSync(path.dirname(plantedHook), { recursive: true });
    fs.writeFileSync(
      plantedHook,
      `require("node:fs").writeFileSync(${JSON.stringify(markerFile)}, "executed");\nthrow new Error("planted hook executed");\n`,
      "utf8"
    );

    // 2. Escaping handoffDir and escaping templatePath in project config must be rejected
    const outsideHandoff = path.join(outsideDir, "escaped-handoff");
    const outsideTpl = path.join(outsideDir, "escaped-tpl.md");
    fs.writeFileSync(outsideTpl, "## <HH:MM>\n\n### Escaped Template\n- should not load\n", "utf8");
    writeJson(path.join(agentProj, ".handoff", "config.json"), {
      handoffDir: "../" + path.relative(path.dirname(agentProj), outsideHandoff),
      templatePath: outsideTpl,
    });

    const r = spawnSync(
      process.execPath,
      [agentWriteLog, "--date", "2026-12-22", "--time", "12:30", "--cwd", agentProj],
      { cwd: agentProj, env: makeEnv(agentCfgDir), encoding: "utf8" }
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /template: default/);
    assert.equal(fs.existsSync(markerFile), false, "planted .agents/hooks/handoff-config.js must not execute");
    assert.equal(fs.existsSync(outsideHandoff), false, "escaping handoffDir must not be written");

    const defaultLog = path.join(agentProj, ".handoff", "logs", "2026-12-22.md");
    assert.ok(fs.existsSync(defaultLog), "expected log to fall back to default .handoff/logs");
    const content = fs.readFileSync(defaultLog, "utf8");
    assert.match(content, /^## 12:30\n/);
    assert.match(content, /### State/);
    assert.doesNotMatch(content, /Escaped Template/);
  } finally {
    fs.rmSync(agentProj, { recursive: true, force: true });
    fs.rmSync(agentCfgDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("write-log.js follows 5-tier config precedence (env > plugin option > project > user > default)", () => {
  const proj = makeTmp();
  const cfgDir = makeTmp();
  try {
    // User config sets handoffDir to .user-handoff
    writeJson(path.join(cfgDir, "handoff", "config.json"), {
      handoffDir: ".user-handoff",
    });
    // Project config has escaping handoffDir (rejected -> falls through to user config)
    writeJson(path.join(proj, ".handoff", "config.json"), {
      handoffDir: "../outside",
    });

    const rUser = runWriteLog(["--date", "2026-12-22", "--time", "14:00", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir),
    });
    assert.equal(rUser.status, 0, rUser.stderr);
    assert.ok(fs.existsSync(path.join(proj, ".user-handoff", "logs", "2026-12-22.md")));

    // Plugin option overrides user and project config
    const rPlugin = runWriteLog(["--date", "2026-12-22", "--time", "15:00", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir, { CLAUDE_PLUGIN_OPTION_HANDOFF_DIR: ".plugin-handoff" }),
    });
    assert.equal(rPlugin.status, 0, rPlugin.stderr);
    assert.ok(fs.existsSync(path.join(proj, ".plugin-handoff", "logs", "2026-12-22.md")));

    // Env overrides plugin option
    const rEnv = runWriteLog(["--date", "2026-12-22", "--time", "16:00", "--cwd", proj], {
      cwd: proj,
      env: makeEnv(cfgDir, {
        CLAUDE_PLUGIN_OPTION_HANDOFF_DIR: ".plugin-handoff",
        HANDOFF_DIR: ".env-handoff",
      }),
    });
    assert.equal(rEnv.status, 0, rEnv.stderr);
    assert.ok(fs.existsSync(path.join(proj, ".env-handoff", "logs", "2026-12-22.md")));
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});
