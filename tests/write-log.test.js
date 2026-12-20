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
    assert.match(content, /### Decisions/);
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
