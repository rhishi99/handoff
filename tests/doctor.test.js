"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { CONFIG_KEYS } = require("../skills/handoff/scripts/handoff-config");

const REPO_ROOT = path.resolve(__dirname, "..");
const DOCTOR_SCRIPT = path.join(REPO_ROOT, "scripts", "doctor.js");
const INSTALL_SCRIPT = path.join(REPO_ROOT, "scripts", "install.js");

function makeTmp(prefix = "handoff-doc-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function makeEnv(claudeDir, extra = {}) {
  const env = { ...process.env };
  for (const def of CONFIG_KEYS) {
    delete env[def.env];
    delete env[def.pluginOption];
  }
  delete env.CLAUDE_PROJECT_DIR;
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  env.CLAUDE_CONFIG_DIR = claudeDir;
  return { ...env, ...extra };
}

function runCli(args, { cwd, env }) {
  return spawnSync(process.execPath, [DOCTOR_SCRIPT, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
}

function runInstall(claudeDir, projectDir) {
  const env = makeEnv(claudeDir, {
    HOME: projectDir,
    USERPROFILE: projectDir,
  });
  return spawnSync(process.execPath, [INSTALL_SCRIPT, "--target", claudeDir], {
    cwd: projectDir,
    env,
    encoding: "utf8",
  });
}

function snapshotTree(rootDir) {
  const entries = [];
  function walk(dir) {
    const names = fs.readdirSync(dir).sort();
    for (const name of names) {
      const full = path.join(dir, name);
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) {
        entries.push({ rel, type: "dir" });
        walk(full);
      } else {
        entries.push({
          rel,
          type: "file",
          content: fs.readFileSync(full, "utf8"),
        });
      }
    }
  }
  if (fs.existsSync(rootDir)) walk(rootDir);
  return entries;
}

test("healthy default setup exits 0, prints every config key/source, and --json matches", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    const env = makeEnv(claudeDir);
    const textRes = runCli([], { cwd: projectDir, env });
    assert.equal(textRes.status, 0, textRes.stderr || textRes.stdout);
    for (const def of CONFIG_KEYS) {
      assert.ok(
        textRes.stdout.includes(def.key),
        `text output should include config key ${def.key}`
      );
      assert.ok(
        textRes.stdout.includes("default"),
        `text output should include source for ${def.key}`
      );
    }

    const jsonRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(jsonRes.status, 0, jsonRes.stderr || jsonRes.stdout);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.problems, []);
    for (const def of CONFIG_KEYS) {
      assert.ok(parsed.config[def.key], `JSON config should include ${def.key}`);
      assert.equal(parsed.config[def.key].source, "default");
    }
    assert.equal(parsed.config.enabled.value, true);
    assert.equal(parsed.config.mode.value, "block");
    assert.equal(parsed.config.learnings.value, false);
    assert.equal(parsed.config.learningsEveryDays.value, 7);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("reports disallowed project keys and out-of-range learningsEveryDays", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    writeJson(path.join(projectDir, ".handoff", "config.json"), {
      learnings: true,
      learningsEveryDays: 14,
    });
    const projRes = runCli(["--json"], { cwd: projectDir, env: makeEnv(claudeDir) });
    assert.equal(projRes.status, 1);
    const projParsed = JSON.parse(projRes.stdout);
    const disallowed = projParsed.problems.filter((p) => p.code === "disallowed-project-key");
    assert.ok(disallowed.some((p) => p.message.includes("learnings")));
    assert.ok(disallowed.some((p) => p.message.includes("learningsEveryDays")));
    assert.equal(projParsed.config.learnings.value, false);
    assert.equal(projParsed.config.learningsEveryDays.value, 7);

    fs.rmSync(path.join(projectDir, ".handoff", "config.json"), { force: true });
    writeJson(path.join(claudeDir, "handoff", "config.json"), {
      learningsEveryDays: 91,
    });
    const badUserRes = runCli(["--json"], {
      cwd: projectDir,
      env: makeEnv(claudeDir, { HANDOFF_LEARNINGS_EVERY_DAYS: "0" }),
    });
    assert.equal(badUserRes.status, 1);
    const badUserParsed = JSON.parse(badUserRes.stdout);
    assert.ok(
      badUserParsed.problems.some(
        (p) => p.code === "wrong-type-key" && p.message.includes("learningsEveryDays") && p.message.includes("1 to 90")
      )
    );
    assert.ok(
      badUserParsed.problems.some(
        (p) => p.code === "wrong-type-env" && p.message.includes("HANDOFF_LEARNINGS_EVERY_DAYS") && p.message.includes("1 to 90")
      )
    );
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("reports effective config values and exact source across all 5 tiers", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    writeJson(path.join(claudeDir, "handoff", "config.json"), {
      mode: "warn",
      warnTokens: 80000,
      gate: { allowTools: ["Read"] },
    });
    writeJson(path.join(projectDir, ".handoff", "config.json"), {
      warnTokens: 90000,
      layout: "default",
    });
    const env = makeEnv(claudeDir, {
      HANDOFF_ENABLED: "false",
      CLAUDE_PLUGIN_OPTION_STEP_TOKENS: "15000",
    });

    const jsonRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(jsonRes.status, 0, jsonRes.stderr || jsonRes.stdout);
    const parsed = JSON.parse(jsonRes.stdout);

    assert.deepEqual(parsed.config.enabled, { value: false, source: "env" });
    assert.deepEqual(parsed.config.stepTokens, { value: 15000, source: "plugin" });
    assert.deepEqual(parsed.config.warnTokens, { value: 90000, source: "project" });
    assert.deepEqual(parsed.config.layout, { value: "default", source: "project" });
    assert.deepEqual(parsed.config.mode, { value: "warn", source: "user" });
    assert.deepEqual(parsed.config["gate.allowTools"], { value: ["Read"], source: "user" });
    assert.deepEqual(parsed.config.resume, { value: true, source: "default" });

    const textRes = runCli([], { cwd: projectDir, env });
    assert.equal(textRes.status, 0);
    assert.match(textRes.stdout, /enabled.*false.*env/);
    assert.match(textRes.stdout, /stepTokens.*15000.*plugin/);
    assert.match(textRes.stdout, /warnTokens.*90000.*project/);
    assert.match(textRes.stdout, /mode.*"warn".*user/);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("reports Node below 18 with fix instruction", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    const { runDoctor } = require("../scripts/doctor");
    const result = runDoctor({
      cwd: projectDir,
      env: makeEnv(claudeDir),
      nodeVersion: "16.20.2",
    });
    assert.equal(result.ok, false);
    const problem = result.problems.find((p) => /node/i.test(p.message) && /18/.test(p.message));
    assert.ok(problem, "should report Node < 18");
    assert.ok(problem.fix && problem.fix.length > 5, "problem should include fix instruction");
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("reports invalid config JSON and non-object config root", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    fs.mkdirSync(path.join(projectDir, ".handoff"), { recursive: true });
    fs.writeFileSync(path.join(projectDir, ".handoff", "config.json"), "{ invalid json");
    writeJson(path.join(claudeDir, "handoff", "config.json"), ["not", "an", "object"]);

    const env = makeEnv(claudeDir);
    const textRes = runCli([], { cwd: projectDir, env });
    assert.equal(textRes.status, 1);
    const problemLines = textRes.stdout
      .split(/\r?\n/)
      .filter((line) => /^\s*-\s+/.test(line));
    assert.ok(problemLines.length >= 2);
    for (const line of problemLines) {
      assert.match(line, /fix:/i, `each problem line must say how to fix it: ${line}`);
    }

    const jsonRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(jsonRes.status, 1);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.problems.some((p) => /invalid json/i.test(p.message)));
    assert.ok(parsed.problems.some((p) => /object/i.test(p.message)));
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("reports unknown keys, wrong-type keys, and invalid env values", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    writeJson(path.join(projectDir, ".handoff", "config.json"), {
      unknownFlag: true,
      warnTokens: "fast",
      gate: { nope: 1, exemptSubagents: "yes" },
    });
    const env = makeEnv(claudeDir, {
      HANDOFF_BLOCK_TOKENS: "not-a-number",
    });

    const jsonRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(jsonRes.status, 1);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.problems.some((p) => p.message.includes("unknownFlag")));
    assert.ok(parsed.problems.some((p) => p.message.includes("warnTokens")));
    assert.ok(parsed.problems.some((p) => p.message.includes("gate.nope")));
    assert.ok(parsed.problems.some((p) => p.message.includes("gate.exemptSubagents")));
    assert.ok(parsed.problems.some((p) => p.message.includes("HANDOFF_BLOCK_TOKENS")));
    for (const p of parsed.problems) {
      assert.ok(p.fix && p.fix.length > 5);
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("reports missing hook script and stays healthy after valid install", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    const installRes = runInstall(claudeDir, projectDir);
    assert.equal(installRes.status, 0, installRes.stderr);
    assert.ok(installRes.stdout.includes(claudeDir), "install should target temporary claudeDir");
    assert.ok(fs.existsSync(path.join(claudeDir, "settings.json")));

    // Add a similarly named foreign script that does not exist; should be ignored
    const settingsPath = path.join(claudeDir, "settings.json");
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    settings.hooks.PreToolUse.push({
      hooks: [{ type: "command", command: "node \"/nonexistent/my-session-length-guard.js\"" }],
    });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

    const env = makeEnv(claudeDir);
    const healthyRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(healthyRes.status, 0, healthyRes.stdout);

    // Now delete the installed session-length-guard.js
    fs.unlinkSync(path.join(claudeDir, "hooks", "session-length-guard.js"));
    const brokenRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(brokenRes.status, 1);
    const parsed = JSON.parse(brokenRes.stdout);
    assert.ok(
      parsed.problems.some((p) => /missing hook script/i.test(p.message) && /session-length-guard\.js/.test(p.message))
    );

    // Also delete auto-save.js and verify doctor reports it
    fs.unlinkSync(path.join(claudeDir, "hooks", "auto-save.js"));
    const brokenAutoRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(brokenAutoRes.status, 1);
    const parsedAuto = JSON.parse(brokenAutoRes.stdout);
    assert.ok(
      parsedAuto.problems.some((p) => /missing hook script/i.test(p.message) && /auto-save\.js/.test(p.message))
    );
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("doctor reports missing check-note.js for copied guard hook and does not flag plugin installs", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    // 1. Copied install with guard hook present but missing skills/handoff/scripts/check-note.js
    const installRes = runInstall(claudeDir, projectDir);
    assert.equal(installRes.status, 0, installRes.stderr);
    fs.unlinkSync(path.join(claudeDir, "skills", "handoff", "scripts", "check-note.js"));

    const copiedRes = runCli(["--json"], { cwd: projectDir, env: makeEnv(claudeDir) });
    assert.equal(copiedRes.status, 1);
    const copiedParsed = JSON.parse(copiedRes.stdout);
    assert.ok(
      copiedParsed.problems.some((p) => p.code === "missing-skill-script" && /check-note\.js/.test(p.message)),
      "doctor must report missing skills/handoff/scripts/check-note.js for copied install"
    );

    // 2. Plugin install without copied skills/handoff/scripts/check-note.js in claudeDir is not flagged
    const pluginClaudeDir = makeTmp("handoff-doc-plugin-cfg-");
    try {
      writeJson(path.join(pluginClaudeDir, "settings.json"), {
        enabledPlugins: { "handoff@handoff-marketplace": true },
      });
      const pluginRes = runCli(["--json"], {
        cwd: projectDir,
        env: makeEnv(pluginClaudeDir, { CLAUDE_PLUGIN_ROOT: REPO_ROOT }),
      });
      assert.equal(pluginRes.status, 0, pluginRes.stdout);
      const pluginParsed = JSON.parse(pluginRes.stdout);
      assert.equal(pluginParsed.problems.length, 0);
    } finally {
      fs.rmSync(pluginClaudeDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("doctor reports missing learnings skill files for copied and plugin installs", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  const fakePluginDir = makeTmp("handoff-doc-plug-");
  try {
    const installRes = runInstall(claudeDir, projectDir);
    assert.equal(installRes.status, 0, installRes.stderr);

    // 1. Healthy copied install has both learnings SKILL.md and scripts/learnings.js
    const healthyRes = runCli(["--json"], { cwd: projectDir, env: makeEnv(claudeDir) });
    assert.equal(healthyRes.status, 0, healthyRes.stdout);

    // 2. Delete scripts/learnings.js -> doctor reports missing-skill-script
    const learningsScript = path.join(claudeDir, "skills", "handoff-learnings", "scripts", "learnings.js");
    fs.unlinkSync(learningsScript);
    const missingScriptRes = runCli(["--json"], { cwd: projectDir, env: makeEnv(claudeDir) });
    assert.equal(missingScriptRes.status, 1);
    const missingScriptParsed = JSON.parse(missingScriptRes.stdout);
    assert.ok(
      missingScriptParsed.problems.some(
        (p) => p.code === "missing-skill-script" && /learnings\.js/.test(p.message)
      ),
      "doctor must report missing handoff-learnings/scripts/learnings.js"
    );

    // 3. Delete entire handoff-learnings dir with learnings: true -> doctor reports missing-skill-script
    fs.rmSync(path.join(claudeDir, "skills", "handoff-learnings"), { recursive: true, force: true });
    writeJson(path.join(claudeDir, "handoff", "config.json"), { learnings: true });
    const missingDirRes = runCli(["--json"], { cwd: projectDir, env: makeEnv(claudeDir) });
    assert.equal(missingDirRes.status, 1);
    const missingDirParsed = JSON.parse(missingDirRes.stdout);
    assert.ok(
      missingDirParsed.problems.some(
        (p) => p.code === "missing-skill-script" && /handoff-learnings/.test(p.message)
      ),
      "doctor must report missing handoff-learnings when learnings reminder is enabled"
    );

    // 4. Plugin install missing skills/learnings/SKILL.md or scripts/learnings.js
    const pluginClaudeDir = makeTmp("handoff-doc-plugin-cfg-");
    try {
      for (const hookName of ["session-length-guard.js", "resume-pointer.js", "auto-save.js"]) {
        const p = path.join(fakePluginDir, "hooks", hookName);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, "");
      }
      writeJson(path.join(pluginClaudeDir, "settings.json"), {
        enabledPlugins: { "handoff@handoff-marketplace": true },
      });
      const pluginRes = runCli(["--json"], {
        cwd: projectDir,
        env: makeEnv(pluginClaudeDir, { CLAUDE_PLUGIN_ROOT: fakePluginDir }),
      });
      assert.equal(pluginRes.status, 1);
      const pluginParsed = JSON.parse(pluginRes.stdout);
      assert.ok(
        pluginParsed.problems.some(
          (p) => p.code === "missing-skill-script" && /skills[\\/]learnings[\\/]SKILL\.md/.test(p.message)
        ),
        "doctor must report missing plugin skills/learnings/SKILL.md"
      );
      assert.ok(
        pluginParsed.problems.some(
          (p) => p.code === "missing-skill-script" && /skills[\\/]learnings[\\/]scripts[\\/]learnings\.js/.test(p.message)
        ),
        "doctor must report missing plugin skills/learnings/scripts/learnings.js"
      );
    } finally {
      fs.rmSync(pluginClaudeDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
    fs.rmSync(fakePluginDir, { recursive: true, force: true });
  }
});

test("reports when both plugin and copied install are active", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    const installRes = runInstall(claudeDir, projectDir);
    assert.equal(installRes.status, 0, installRes.stderr);
    assert.ok(installRes.stdout.includes(claudeDir), "install should target temporary claudeDir");

    // Case 1: enabledPlugins in settings.json
    const settingsPath = path.join(claudeDir, "settings.json");
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    settings.enabledPlugins = { "handoff@handoff-marketplace": true };
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

    const env = makeEnv(claudeDir);
    const res1 = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(res1.status, 1);
    const parsed1 = JSON.parse(res1.stdout);
    assert.ok(parsed1.problems.some((p) => /both.*plugin.*copied/i.test(p.message)));

    // Case 2: CLAUDE_PLUGIN_ROOT active without enabledPlugins
    delete settings.enabledPlugins;
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
    const res2 = runCli(["--json"], {
      cwd: projectDir,
      env: makeEnv(claudeDir, { CLAUDE_PLUGIN_ROOT: REPO_ROOT }),
    });
    assert.equal(res2.status, 1);
    const parsed2 = JSON.parse(res2.stdout);
    assert.ok(parsed2.problems.some((p) => /both.*plugin.*copied/i.test(p.message)));
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("reports handoff dir not writable", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    // Cross-platform: handoffDir points to an existing regular file
    fs.writeFileSync(path.join(projectDir, ".handoff"), "not a directory");
    const env = makeEnv(claudeDir);
    const res = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(res.status, 1);
    const parsed = JSON.parse(res.stdout);
    assert.ok(parsed.problems.some((p) => /handoff/i.test(p.message) && /not a directory|not writable/i.test(p.message)));
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

if (process.platform !== "win32") {
  test("reports read-only handoff directory on POSIX", () => {
    const projectDir = makeTmp("handoff-doc-proj-");
    const claudeDir = makeTmp("handoff-doc-cfg-");
    const handoffDir = path.join(projectDir, ".handoff");
    try {
      fs.mkdirSync(handoffDir, { recursive: true });
      fs.chmodSync(handoffDir, 0o555);
      const res = runCli(["--json"], { cwd: projectDir, env: makeEnv(claudeDir) });
      assert.equal(res.status, 1);
      const parsed = JSON.parse(res.stdout);
      assert.ok(parsed.problems.some((p) => /not writable/i.test(p.message)));
    } finally {
      try {
        fs.chmodSync(handoffDir, 0o755);
      } catch {}
      fs.rmSync(projectDir, { recursive: true, force: true });
      fs.rmSync(claudeDir, { recursive: true, force: true });
    }
  });
}

test("writes nothing to project or claude temp trees", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    writeJson(path.join(projectDir, ".handoff", "config.json"), { mode: "warn" });
    writeJson(path.join(claudeDir, "handoff", "config.json"), { stepTokens: 20000 });

    const beforeProj = snapshotTree(projectDir);
    const beforeClaude = snapshotTree(claudeDir);

    const env = makeEnv(claudeDir);
    const res1 = runCli([], { cwd: projectDir, env });
    assert.equal(res1.status, 0);
    const res2 = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(res2.status, 0);

    assert.deepEqual(snapshotTree(projectDir), beforeProj);
    assert.deepEqual(snapshotTree(claudeDir), beforeClaude);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("resolves CLAUDE_CONFIG_DIR when set and falls back to ~/.claude when unset", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  const homeDir = makeTmp("handoff-doc-home-");
  try {
    const customRes = runCli(["--json"], {
      cwd: projectDir,
      env: makeEnv(`  ${claudeDir}  `),
    });
    assert.equal(customRes.status, 0, customRes.stderr || customRes.stdout);
    const customParsed = JSON.parse(customRes.stdout);
    assert.equal(customParsed.claudeDir, path.resolve(claudeDir));

    const unsetEnv = makeEnv(claudeDir, { HOME: homeDir, USERPROFILE: homeDir });
    delete unsetEnv.CLAUDE_CONFIG_DIR;
    const defaultRes = runCli(["--json"], {
      cwd: projectDir,
      env: unsetEnv,
    });
    assert.equal(defaultRes.status, 0, defaultRes.stderr || defaultRes.stdout);
    const defaultParsed = JSON.parse(defaultRes.stdout);
    assert.equal(defaultParsed.claudeDir, path.join(homeDir, ".claude"));
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("accepts bare, unquoted, and quoted absolute node paths with existing script", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const baseDir = makeTmp("handoff-doc-node-");
  const claudeDir = path.join(baseDir, "claude config");
  const scriptPath = path.join(claudeDir, "hooks", "session-length-guard.js");
  const checkNotePath = path.join(claudeDir, "skills", "handoff", "scripts", "check-note.js");
  const projectHookPath = path.join(projectDir, ".claude", "hooks", "session-length-guard.js");
  const projectCheckNotePath = path.join(projectDir, ".claude", "skills", "handoff", "scripts", "check-note.js");
  const noSpaceScript = path.join(baseDir, "hooks", "session-length-guard.js");
  const noSpaceCheckNote = path.join(baseDir, "skills", "handoff", "scripts", "check-note.js");
  try {
    for (const file of [scriptPath, checkNotePath, projectHookPath, projectCheckNotePath, noSpaceScript, noSpaceCheckNote]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "");
    }

    const cases = [
      { label: "bare node", command: `node "${scriptPath}"` },
      { label: "bare node.exe", command: `node.exe "${scriptPath}"` },
      { label: "unquoted POSIX node", command: `/usr/bin/node "${scriptPath}"` },
      { label: "unquoted POSIX node.exe", command: `/usr/local/bin/node.exe '${scriptPath}'` },
      { label: "unquoted Windows backslash node.exe", command: `C:\\nodejs\\node.exe "${scriptPath}"` },
      { label: "unquoted Windows slash node", command: `C:/nodejs/node "${scriptPath}"` },
      { label: "unquoted node and unquoted script", command: `/usr/bin/node ${noSpaceScript}` },
      { label: "double-quoted Windows node.exe with spaces", command: `"C:\\Program Files\\nodejs\\node.exe" "${scriptPath}"` },
      { label: "single-quoted Windows node.exe with spaces", command: `'C:\\Program Files\\nodejs\\node.exe' '${scriptPath}'` },
      { label: "double-quoted slash node with spaces", command: `"/opt/node js/bin/node" "${scriptPath}"` },
      { label: "single-quoted slash node with spaces", command: `'/opt/node js/bin/node' '${scriptPath}'` },
      { label: "quoted node with CLAUDE_PROJECT_DIR expansion", command: `"C:\\Program Files\\nodejs\\node.exe" "$CLAUDE_PROJECT_DIR/.claude/hooks/session-length-guard.js"` },
      { label: "single-quoted node with braced CLAUDE_PROJECT_DIR", command: `'/opt/node js/bin/node.exe' '\${CLAUDE_PROJECT_DIR}/.claude/hooks/session-length-guard.js'` },
    ];

    const settingsPath = path.join(claudeDir, "settings.json");
    const env = makeEnv(claudeDir);
    for (const { label, command } of cases) {
      writeJson(settingsPath, {
        hooks: {
          PreToolUse: [{ hooks: [{ type: "command", command }] }],
        },
      });
      const res = runCli(["--json"], { cwd: projectDir, env });
      assert.equal(res.status, 0, `${label}: ${res.stderr || res.stdout}`);
      const parsed = JSON.parse(res.stdout);
      assert.deepEqual(parsed.problems, [], `${label} should report no problems`);
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test("reports missing hook script with script path when node is a quoted path", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    const missingPath = path.join(claudeDir, "hooks", "session-length-guard.js");
    writeJson(path.join(claudeDir, "settings.json"), {
      hooks: {
        PreToolUse: [
          {
            hooks: [
              {
                type: "command",
                command: `"C:\\Program Files\\nodejs\\node.exe" "${missingPath}"`,
              },
            ],
          },
        ],
      },
    });

    const res = runCli(["--json"], { cwd: projectDir, env: makeEnv(claudeDir) });
    assert.equal(res.status, 1);
    const parsed = JSON.parse(res.stdout);
    const missing = parsed.problems.filter((p) => p.code === "missing-hook-script");
    assert.equal(missing.length, 1);
    assert.ok(missing[0].message.endsWith(`: ${missingPath}.`), `message should name ${missingPath}: ${missing[0].message}`);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});

test("groups identical missing hook script problems across multiple events", () => {
  const projectDir = makeTmp("handoff-doc-proj-");
  const claudeDir = makeTmp("handoff-doc-cfg-");
  try {
    const missingPath = path.join(claudeDir, "hooks", "session-length-guard.js");
    const cmd = `"C:\\Program Files\\nodejs\\node.exe" "${missingPath}"`;
    writeJson(path.join(claudeDir, "settings.json"), {
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: "command", command: cmd }] }],
        PostToolUse: [{ hooks: [{ type: "command", command: cmd }] }],
        PreToolUse: [
          { hooks: [{ type: "command", command: cmd }] },
          { hooks: [{ type: "command", command: cmd }] },
        ],
      },
    });

    const env = makeEnv(claudeDir);
    const jsonRes = runCli(["--json"], { cwd: projectDir, env });
    assert.equal(jsonRes.status, 1);
    const parsed = JSON.parse(jsonRes.stdout);
    const missing = parsed.problems.filter((p) => p.code === "missing-hook-script");
    assert.equal(missing.length, 1, `expected one grouped problem, got: ${JSON.stringify(missing)}`);
    assert.ok(missing[0].message.includes("UserPromptSubmit"));
    assert.ok(missing[0].message.includes("PostToolUse"));
    assert.ok(missing[0].message.includes("PreToolUse"));
    assert.equal((missing[0].message.match(/PreToolUse/g) || []).length, 1);
    assert.ok(missing[0].message.includes(missingPath));

    const textRes = runCli([], { cwd: projectDir, env });
    assert.equal(textRes.status, 1);
    assert.match(textRes.stdout, /Problems found \(1\):/);
    assert.ok(textRes.stdout.includes("UserPromptSubmit"));
    assert.ok(textRes.stdout.includes("PostToolUse"));
    assert.ok(textRes.stdout.includes("PreToolUse"));
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});
