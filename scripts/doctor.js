#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { CONFIG_KEYS, loadConfig } = require("../skills/handoff/scripts/handoff-config");
const {
  GUARD_NAME,
  RESUME_NAME,
  AUTO_SAVE_NAME,
  AGENT_OPTIONS_NAME,
  AGENTS,
  VALID_AGENT_NAMES,
  HOOK_ADAPTERS,
  VALID_HOOK_AGENT_NAMES,
  handlerMatchesScript,
  resolveHomeDir,
  resolveAgentInstallPaths,
  getAgentHookScriptFiles,
  parseAgentHookCommand,
  takeCommandToken,
  isNodeExecutable,
} = require("./install");

const CONFIG_KEY_MAP = new Map(CONFIG_KEYS.map((def) => [def.key, def]));
const NESTED_GROUPS = new Set(["gate", "messages"]);

function parseAgentArg(raw) {
  if (!raw || raw.startsWith("--")) {
    console.error(`Missing value for --agent. Valid agents: ${VALID_AGENT_NAMES.join(", ")}`);
    process.exit(1);
  }
  const key = raw.toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(AGENTS, key)) {
    console.error(
      `Unknown agent: ${raw}. Agents with hook adapters: ${VALID_HOOK_AGENT_NAMES.join(", ")} (omit --agent for Claude Code)`
    );
    process.exit(1);
  }
  if (!Object.prototype.hasOwnProperty.call(HOOK_ADAPTERS, key)) {
    console.error(
      `doctor --agent is not available for ${AGENTS[key].label} (${key}): no hook adapter yet. Agents with hook adapters: ${VALID_HOOK_AGENT_NAMES.join(", ")}`
    );
    process.exit(1);
  }
  return key;
}

function parseArgs(argv) {
  const opts = { json: false, project: null, agent: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--project" && argv[i + 1]) {
      opts.project = path.resolve(argv[++i]);
    } else if (arg === "--agent") {
      opts.agent = parseAgentArg(argv[++i]);
    } else if (arg.startsWith("--agent=")) {
      opts.agent = parseAgentArg(arg.slice("--agent=".length));
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        `Usage: node scripts/doctor.js [--json] [--project <dir>] [--agent <name>]\nAgents with hook adapters: ${VALID_HOOK_AGENT_NAMES.join(", ")}`
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normCase(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function isInsideDir(candidateAbs, rootAbs) {
  const c = normCase(path.resolve(candidateAbs));
  const r = normCase(path.resolve(rootAbs));
  return c === r || c.startsWith(r + path.sep);
}

function resolveClaudeDir(env) {
  const cfgDir = typeof env.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR.trim() : "";
  return cfgDir ? path.resolve(cfgDir) : path.join(os.homedir(), ".claude");
}

function readJsonDiagnostic(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, valid: true, data: {} };
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return { exists: true, valid: false, error: "root value must be a JSON object", data: {} };
    }
    return { exists: true, valid: true, data: parsed };
  } catch (err) {
    return { exists: true, valid: false, error: err.message, data: {} };
  }
}

function isValidConfigValue(def, value, fromEnv) {
  switch (def.type) {
    case "boolean": {
      if (fromEnv) {
        if (typeof value !== "string") return false;
        const norm = value.trim().toLowerCase();
        return norm === "true" || norm === "false";
      }
      return typeof value === "boolean";
    }
    case "positiveInt": {
      const min = def.min !== undefined ? def.min : 1;
      const max = def.max !== undefined ? def.max : Infinity;
      if (fromEnv) {
        if (typeof value !== "string") return false;
        const trimmed = value.trim();
        if (!/^\d+$/.test(trimmed)) return false;
        const n = Number(trimmed);
        return Number.isSafeInteger(n) && n >= min && n <= max;
      }
      return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
    }
    case "enum":
      return typeof value === "string" && def.values.includes(value);
    case "nonEmptyString":
      return typeof value === "string" && value.trim().length > 0;
    case "string":
      return typeof value === "string";
    case "stringArray":
      if (fromEnv) return typeof value === "string";
      return Array.isArray(value) && value.every((item) => typeof item === "string");
    default:
      return false;
  }
}

function describeType(def) {
  switch (def.type) {
    case "boolean":
      return "a boolean (true or false)";
    case "positiveInt":
      if (def.min !== undefined && def.max !== undefined) {
        return `a whole number from ${def.min} to ${def.max}`;
      }
      return "a positive integer";
    case "enum":
      return `one of: ${def.values.join(", ")}`;
    case "nonEmptyString":
      return "a non-empty string";
    case "string":
      return "a string";
    case "stringArray":
      return "an array of strings";
    default:
      return def.type;
  }
}

function getNested(obj, keyPath) {
  if (!isPlainObject(obj)) return undefined;
  const parts = keyPath.split(".");
  let cur = obj;
  for (const part of parts) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, part)) {
      return undefined;
    }
    cur = cur[part];
  }
  return cur;
}

function getEffectiveValue(cfg, keyPath) {
  if (keyPath.startsWith("gate.")) return cfg.gate[keyPath.slice(5)];
  if (keyPath.startsWith("messages.")) return cfg.messages[keyPath.slice(9)];
  return cfg[keyPath];
}

function resolveKeySource(def, { env, projectCfg, userCfg, projectRoot }) {
  const candidates = [
    { name: "env", fromEnv: true, value: env[def.env] },
    { name: "plugin", fromEnv: true, value: env[def.pluginOption] },
    { name: "project", fromEnv: false, value: getNested(projectCfg, def.key) },
    { name: "user", fromEnv: false, value: getNested(userCfg, def.key) },
  ];

  for (const candidate of candidates) {
    if (candidate.value === undefined) continue;
    if (candidate.name === "project" && def.projectAllowed === false) continue;
    if (!isValidConfigValue(def, candidate.value, candidate.fromEnv)) continue;
    if (candidate.name === "project" && def.projectAllowed === "insideProject") {
      if (!isInsideDir(path.resolve(projectRoot, candidate.value.trim()), projectRoot)) {
        continue;
      }
    }
    return candidate.name;
  }
  return "default";
}

function validateConfigFile(diag, filePath, isProject, projectRoot, problems) {
  if (!diag.exists) return;
  if (!diag.valid) {
    problems.push({
      code: "invalid-config-json",
      message: `Invalid JSON in ${filePath}: ${diag.error}.`,
      fix: `Fix the JSON syntax in ${filePath} so it parses as a JSON object, or remove the file.`,
    });
    return;
  }

  for (const [key, val] of Object.entries(diag.data)) {
    if (NESTED_GROUPS.has(key)) {
      if (!isPlainObject(val)) {
        problems.push({
          code: "wrong-type-key",
          message: `Wrong type for "${key}" in ${filePath}: expected an object.`,
          fix: `Set "${key}" in ${filePath} to a JSON object or remove it.`,
        });
        continue;
      }
      for (const [subKey, subVal] of Object.entries(val)) {
        const fullKey = `${key}.${subKey}`;
        const def = CONFIG_KEY_MAP.get(fullKey);
        if (!def) {
          problems.push({
            code: "unknown-key",
            message: `Unknown config key "${fullKey}" in ${filePath}.`,
            fix: `Remove "${fullKey}" from ${filePath}; see docs/CONFIGURATION.md for valid keys.`,
          });
          continue;
        }
        checkLeafKey(def, subVal, filePath, isProject, projectRoot, problems);
      }
      continue;
    }

    const def = CONFIG_KEY_MAP.get(key);
    if (!def) {
      problems.push({
        code: "unknown-key",
        message: `Unknown config key "${key}" in ${filePath}.`,
        fix: `Remove "${key}" from ${filePath}; see docs/CONFIGURATION.md for valid keys.`,
      });
      continue;
    }
    checkLeafKey(def, val, filePath, isProject, projectRoot, problems);
  }
}

function checkLeafKey(def, value, filePath, isProject, projectRoot, problems) {
  if (!isValidConfigValue(def, value, false)) {
    problems.push({
      code: "wrong-type-key",
      message: `Wrong type or invalid value for "${def.key}" in ${filePath}: expected ${describeType(def)}.`,
      fix: `Update "${def.key}" in ${filePath} to ${describeType(def)} or remove it.`,
    });
    return;
  }
  if (isProject && def.projectAllowed === false) {
    problems.push({
      code: "disallowed-project-key",
      message: `Config key "${def.key}" is ignored in project config ${filePath}.`,
      fix: `Move "${def.key}" from ${filePath} to your user config or environment variables.`,
    });
  } else if (isProject && def.projectAllowed === "insideProject") {
    if (!isInsideDir(path.resolve(projectRoot, value.trim()), projectRoot)) {
      problems.push({
        code: "disallowed-project-key",
        message: `Config key "handoffDir" in ${filePath} points outside the project root.`,
        fix: `Set "handoffDir" in ${filePath} to a path inside ${projectRoot}, or move it to user config.`,
      });
    }
  }
}

function validateEnvConfig(env, problems) {
  for (const def of CONFIG_KEYS) {
    for (const varName of [def.env, def.pluginOption]) {
      if (env[varName] === undefined) continue;
      if (!isValidConfigValue(def, env[varName], true)) {
        problems.push({
          code: "wrong-type-env",
          message: `Invalid value for ${varName}: expected ${describeType(def)}.`,
          fix: `Set ${varName} to ${describeType(def)} or unset it.`,
        });
      }
    }
  }
}

function extractCommandScript(command, { projectRoot, env }) {
  if (typeof command !== "string") return null;
  const exeToken = takeCommandToken(command.trim());
  if (!exeToken || !isNodeExecutable(exeToken.value)) return null;
  if (!/^\s/.test(exeToken.rest)) return null;
  const scriptToken = takeCommandToken(exeToken.rest);
  const rawPath = scriptToken ? scriptToken.value : null;
  if (!rawPath) return null;

  const homeDir = env.HOME || env.USERPROFILE || os.homedir();
  const pluginRoot = typeof env.CLAUDE_PLUGIN_ROOT === "string" ? env.CLAUDE_PLUGIN_ROOT.trim() : "";
  const expanded = rawPath
    .replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g, projectRoot)
    .replace(/\$\{CLAUDE_PLUGIN_ROOT\}|\$CLAUDE_PLUGIN_ROOT\b/g, pluginRoot)
    .replace(/\$\{HOME\}|\$HOME\b/g, homeDir);

  return path.isAbsolute(expanded) ? expanded : path.resolve(projectRoot, expanded);
}

function checkSkillFiles(rootDir, relDir, label, fixCmd, problems) {
  for (const relFile of ["SKILL.md", path.join("scripts", "learnings.js")]) {
    const full = path.join(rootDir, relDir, relFile);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      problems.push({
        code: "missing-skill-script",
        message: `Missing ${label} file: ${full}.`,
        fix: fixCmd,
      });
    }
  }
}

function inspectSettingsAndInstalls({ projectRoot, claudeDir, env, effectiveCfg, problems }) {
  const settingsPaths = [
    path.join(claudeDir, "settings.json"),
    path.join(projectRoot, ".claude", "settings.json"),
    path.join(projectRoot, ".claude", "settings.local.json"),
  ];

  const copiedSources = [];
  const pluginSignals = [];
  const disabledPlugins = new Set();
  const checkedSkillCheckers = new Set();
  const checkedLearningsSkills = new Set();

  for (const settingsPath of settingsPaths) {
    const diag = readJsonDiagnostic(settingsPath);
    if (!diag.exists) continue;
    if (!diag.valid) {
      problems.push({
        code: "invalid-settings-json",
        message: `Invalid JSON in ${settingsPath}: ${diag.error}.`,
        fix: `Fix the JSON syntax in ${settingsPath} so Claude Code can read it.`,
      });
      continue;
    }

    const enabledPlugins = diag.data.enabledPlugins;
    if (isPlainObject(enabledPlugins)) {
      for (const [pluginId, enabled] of Object.entries(enabledPlugins)) {
        if (/^handoff(?:@|$)/.test(pluginId)) {
          if (enabled === true) {
            pluginSignals.push(`${settingsPath} (${pluginId})`);
          } else if (enabled === false) {
            disabledPlugins.add(pluginId);
          }
        }
      }
    }

    const hooks = diag.data.hooks;
    if (!isPlainObject(hooks)) continue;
    const missingHookScripts = new Map();
    for (const [eventName, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        if (!group || !Array.isArray(group.hooks)) continue;
        for (const handler of group.hooks) {
          for (const scriptName of [GUARD_NAME, RESUME_NAME, AUTO_SAVE_NAME]) {
            if (!handlerMatchesScript(handler, scriptName)) continue;
            copiedSources.push(`${settingsPath} (${eventName})`);
            const scriptPath = extractCommandScript(handler.command, { projectRoot, env });
            if (!scriptPath || !fs.existsSync(scriptPath) || !fs.statSync(scriptPath).isFile()) {
              const target = scriptPath || handler.command;
              const groupKey = `${scriptName}\0${normCase(target)}`;
              let entry = missingHookScripts.get(groupKey);
              if (!entry) {
                entry = { scriptName, target, events: [] };
                missingHookScripts.set(groupKey, entry);
              }
              if (!entry.events.includes(eventName)) {
                entry.events.push(eventName);
              }
            } else if (scriptName === GUARD_NAME) {
              const installRoot = path.resolve(path.dirname(scriptPath), "..");
              const checkNotePath = path.join(installRoot, "skills", "handoff", "scripts", "check-note.js");
              const key = normCase(checkNotePath);
              if (!checkedSkillCheckers.has(key)) {
                checkedSkillCheckers.add(key);
                if (!fs.existsSync(checkNotePath) || !fs.statSync(checkNotePath).isFile()) {
                  problems.push({
                    code: "missing-skill-script",
                    message: `Copied guard hook ${scriptPath} is missing skill checker ${checkNotePath}.`,
                    fix: `Re-run "node scripts/install.js" (or "--project") to install skills/handoff/scripts/check-note.js.`,
                  });
                }
              }
              const learningsDir = path.join(installRoot, "skills", "handoff-learnings");
              const learningsKey = normCase(learningsDir);
              if (!checkedLearningsSkills.has(learningsKey)) {
                checkedLearningsSkills.add(learningsKey);
                if (fs.existsSync(learningsDir) || (effectiveCfg && effectiveCfg.learnings === true)) {
                  checkSkillFiles(
                    installRoot,
                    path.join("skills", "handoff-learnings"),
                    "copied learnings skill",
                    `Re-run "node scripts/install.js" (or "--project") to install skills/handoff-learnings/.`,
                    problems
                  );
                }
              }
            }
          }
        }
      }
    }
    for (const entry of missingHookScripts.values()) {
      problems.push({
        code: "missing-hook-script",
        message: `Missing hook script for ${entry.scriptName} referenced in ${settingsPath} (${entry.events.join(", ")}): ${entry.target}.`,
        fix: `Re-run "node scripts/install.js" (or "--project") to restore ${entry.scriptName}, or fix the command path in ${settingsPath}.`,
      });
    }
  }

  const installedPluginsPath = path.join(claudeDir, "plugins", "installed_plugins.json");
  const installedDiag = readJsonDiagnostic(installedPluginsPath);
  if (installedDiag.exists && installedDiag.valid) {
    const pluginMap = isPlainObject(installedDiag.data.plugins)
      ? installedDiag.data.plugins
      : installedDiag.data;
    for (const [pluginId, entry] of Object.entries(pluginMap)) {
      if (!/^handoff(?:@|$)/.test(pluginId)) continue;
      if (disabledPlugins.has(pluginId)) continue;
      const hasEntry = Array.isArray(entry) ? entry.length > 0 : isPlainObject(entry);
      if (hasEntry) {
        pluginSignals.push(`${installedPluginsPath} (${pluginId})`);
      }
    }
  }

  const pluginRoot = typeof env.CLAUDE_PLUGIN_ROOT === "string" ? env.CLAUDE_PLUGIN_ROOT.trim() : "";
  if (pluginRoot) {
    pluginSignals.push("CLAUDE_PLUGIN_ROOT");
    for (const scriptName of [GUARD_NAME, RESUME_NAME, AUTO_SAVE_NAME]) {
      const p = path.join(pluginRoot, "hooks", scriptName);
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
        problems.push({
          code: "missing-hook-script",
          message: `Missing hook script in plugin directory: ${p}.`,
          fix: `Reinstall the handoff plugin or verify CLAUDE_PLUGIN_ROOT points to a valid handoff checkout.`,
        });
      }
    }
    checkSkillFiles(
      pluginRoot,
      path.join("skills", "learnings"),
      "plugin learnings skill",
      `Reinstall the handoff plugin or verify CLAUDE_PLUGIN_ROOT points to a valid handoff checkout.`,
      problems
    );
  }

  if (copiedSources.length > 0 && pluginSignals.length > 0) {
    problems.push({
      code: "duplicate-install",
      message: `Both plugin install (${pluginSignals[0]}) and copied hook install (${copiedSources[0]}) are active.`,
      fix: `Run "node scripts/install.js --uninstall" (or "--project --uninstall") to remove the copied install, or disable the plugin in Claude Code.`,
    });
  }
}

function checkHandoffDirWritable(handoffAbsDir, problems) {
  if (fs.existsSync(handoffAbsDir)) {
    const stat = fs.statSync(handoffAbsDir);
    if (!stat.isDirectory()) {
      problems.push({
        code: "handoff-dir-not-writable",
        message: `Handoff path ${handoffAbsDir} exists but is not a directory.`,
        fix: `Remove or rename ${handoffAbsDir}, or set handoffDir in config to a writable directory.`,
      });
      return;
    }
    try {
      fs.accessSync(handoffAbsDir, fs.constants.W_OK);
    } catch {
      problems.push({
        code: "handoff-dir-not-writable",
        message: `Handoff directory ${handoffAbsDir} is not writable.`,
        fix: `Grant write permissions to ${handoffAbsDir} or set handoffDir in config to a writable directory.`,
      });
    }
    return;
  }

  let cur = path.dirname(handoffAbsDir);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (!fs.existsSync(cur)) {
    problems.push({
      code: "handoff-dir-not-writable",
      message: `Handoff directory ${handoffAbsDir} has no existing writable parent directory.`,
      fix: `Create a writable parent directory or set handoffDir in config to a valid path.`,
    });
    return;
  }
  const stat = fs.statSync(cur);
  if (!stat.isDirectory()) {
    problems.push({
      code: "handoff-dir-not-writable",
      message: `Handoff directory ${handoffAbsDir} cannot be created because ${cur} is not a directory.`,
      fix: `Remove or rename ${cur}, or set handoffDir in config to a writable directory.`,
    });
    return;
  }
  try {
    fs.accessSync(cur, fs.constants.W_OK);
  } catch {
    problems.push({
      code: "handoff-dir-not-writable",
      message: `Handoff directory ${handoffAbsDir} is not writable (parent ${cur} is not writable).`,
      fix: `Grant write permissions to ${cur} or set handoffDir in config to a writable directory.`,
    });
  }
}

/**
 * Run read-only diagnostics on handoff configuration and installation state.
 */
function runDoctor({ cwd = process.cwd(), env = process.env, nodeVersion = process.versions.node } = {}) {
  const safeEnv = isPlainObject(env) ? env : {};
  const effectiveCfg = loadConfig({ cwd, env: safeEnv });
  const projectRoot = effectiveCfg.projectRoot;
  const claudeDir = resolveClaudeDir(safeEnv);
  const problems = [];

  const major = Number(String(nodeVersion).split(".")[0]);
  if (!Number.isFinite(major) || major < 18) {
    problems.push({
      code: "node-version",
      message: `Node.js ${nodeVersion} is below the required >=18.`,
      fix: "Upgrade Node.js to version 18 or newer.",
    });
  }

  const projectCfgPath = path.join(projectRoot, ".handoff", "config.json");
  const userCfgPath = path.join(claudeDir, "handoff", "config.json");
  const projectDiag = readJsonDiagnostic(projectCfgPath);
  const userDiag = readJsonDiagnostic(userCfgPath);

  validateConfigFile(projectDiag, projectCfgPath, true, projectRoot, problems);
  validateConfigFile(userDiag, userCfgPath, false, projectRoot, problems);
  validateEnvConfig(safeEnv, problems);

  const config = {};
  for (const def of CONFIG_KEYS) {
    config[def.key] = {
      value: getEffectiveValue(effectiveCfg, def.key),
      source: resolveKeySource(def, {
        env: safeEnv,
        projectCfg: projectDiag.data,
        userCfg: userDiag.data,
        projectRoot,
      }),
    };
  }

  inspectSettingsAndInstalls({ projectRoot, claudeDir, env: safeEnv, effectiveCfg, problems });
  checkHandoffDirWritable(effectiveCfg.handoffAbsDir, problems);

  return {
    ok: problems.length === 0,
    nodeVersion,
    projectRoot,
    claudeDir,
    config,
    problems,
  };
}

function formatTextReport(result) {
  const lines = [
    `handoff doctor (Node ${result.nodeVersion})`,
    `Project root: ${result.projectRoot}`,
    `Claude dir:   ${result.claudeDir}`,
    "",
    "Effective config:",
  ];
  for (const def of CONFIG_KEYS) {
    const entry = result.config[def.key];
    lines.push(`  ${def.key} = ${JSON.stringify(entry.value)} (source: ${entry.source})`);
  }
  lines.push("");
  if (result.problems.length === 0) {
    lines.push("No problems found.");
  } else {
    lines.push(`Problems found (${result.problems.length}):`);
    for (const p of result.problems) {
      lines.push(`  - ${p.message} Fix: ${p.fix}`);
    }
  }
  return lines.join("\n");
}

const AGENT_SKILL_REQUIRED_FILES = Object.freeze([
  "SKILL.md",
  path.join("scripts", "check-note.js"),
  path.join("scripts", "write-log.js"),
  path.join("scripts", "loose-ends.js"),
  path.join("scripts", "handoff-config.js"),
]);

function isRegularFile(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function runAgentDoctor({
  agent: agentName,
  cwd = process.cwd(),
  isProject = false,
  env = process.env,
  nodeVersion = process.versions.node,
} = {}) {
  const safeEnv = isPlainObject(env) ? env : {};
  const agent = AGENTS[agentName];
  const adapter = HOOK_ADAPTERS[agentName];
  const projectRoot = path.resolve(cwd);
  const homeDir = resolveHomeDir(safeEnv);
  const paths = resolveAgentInstallPaths(agentName, {
    projectRoot,
    homeDir,
    env: safeEnv,
    isProject,
  });
  const scope = isProject ? "project" : "global";
  const skipped = readJsonDiagnostic(path.join(paths.installDir, AGENT_OPTIONS_NAME)).data;
  const fixCmd = [
    `handoff install --agent ${agentName} --hooks`,
    isProject ? `--target "${projectRoot}"` : "",
    skipped.noResume === true ? "--no-resume" : "",
    skipped.noAutoSave === true ? "--no-auto-save" : "",
  ].filter(Boolean).join(" ");
  const problems = [];

  const major = Number(String(nodeVersion).split(".")[0]);
  if (!Number.isFinite(major) || major < 18) {
    problems.push({
      code: "node-version",
      message: `Node.js ${nodeVersion} is below the required >=18.`,
      fix: "Upgrade Node.js to version 18 or newer.",
    });
  }

  let skillPresent = true;
  for (const rel of AGENT_SKILL_REQUIRED_FILES) {
    const full = path.join(paths.skillDest, rel);
    if (!isRegularFile(full)) {
      skillPresent = false;
      problems.push({
        code: "missing-skill-file",
        message: `Missing ${agent.label} skill file: ${full}.`,
        fix: `Run "${fixCmd}".`,
      });
    }
  }

  const requiredScripts = [
    ...getAgentHookScriptFiles(agentName),
    path.join("skills", "handoff", "scripts", "handoff-config.js"),
    path.join("skills", "handoff", "scripts", "check-note.js"),
  ];
  let scriptsPresent = true;
  for (const rel of requiredScripts) {
    const full = path.join(paths.installDir, rel);
    if (!isRegularFile(full)) {
      scriptsPresent = false;
      problems.push({
        code: "missing-hook-script",
        message: `Missing ${agent.label} script: ${full}.`,
        fix: `Run "${fixCmd}".`,
      });
    }
  }

  const expectedEvents = [
    ...adapter.eventGroups.guard,
    ...(skipped.noResume === true ? [] : adapter.eventGroups.resume),
    ...(skipped.noAutoSave === true ? [] : adapter.eventGroups.autoSave),
  ].map((def) => def.event);

  const events = {};
  let hooksPresent = true;
  const diag = readJsonDiagnostic(paths.hooksFile);
  if (!diag.exists) {
    hooksPresent = false;
    problems.push({
      code: "missing-hook-file",
      message: `Missing ${agent.label} hook file: ${paths.hooksFile}.`,
      fix: `Run "${fixCmd}".`,
    });
    for (const ev of expectedEvents) {
      events[ev] = { present: false, command: null, scriptExists: false };
    }
  } else if (!diag.valid) {
    hooksPresent = false;
    problems.push({
      code: "invalid-hooks-json",
      message: `Invalid JSON in ${paths.hooksFile}: ${diag.error}.`,
      fix: `Fix the JSON syntax in ${paths.hooksFile} so ${agent.label} can read it.`,
    });
    for (const ev of expectedEvents) {
      events[ev] = { present: false, command: null, scriptExists: false };
    }
  } else {
    const handlers = adapter.listHandlers(diag.data);
    const byEvent = new Map();
    for (const item of handlers) {
      if (!byEvent.has(item.event)) byEvent.set(item.event, []);
      byEvent.get(item.event).push(item.handler);
    }

    for (const ev of expectedEvents) {
      const list = byEvent.get(ev) || [];
      let matched = null;
      let matchedParsed = null;
      for (const handler of list) {
        if (!handler || typeof handler !== "object") continue;
        const parsed = parseAgentHookCommand(handler.command, { projectRoot, env: safeEnv });
        if (
          parsed &&
          parsed.agent === agentName &&
          normCase(parsed.scriptPath) === normCase(path.resolve(paths.hookScriptPath))
        ) {
          matched = handler;
          matchedParsed = parsed;
          break;
        }
      }

      if (!matched) {
        hooksPresent = false;
        events[ev] = { present: false, command: null, scriptExists: false };
        problems.push({
          code: "missing-hook-entry",
          message: `Missing ${agent.label} hook entry for ${ev} in ${paths.hooksFile}.`,
          fix: `Run "${fixCmd}".`,
        });
      } else {
        const scriptExists = isRegularFile(matchedParsed.scriptPath);
        events[ev] = {
          present: true,
          command: matched.command,
          scriptExists,
        };
        if (!scriptExists) {
          hooksPresent = false;
          problems.push({
            code: "missing-hook-script",
            message: `Hook entry for ${ev} in ${paths.hooksFile} points to missing file: ${matchedParsed.scriptPath}.`,
            fix: `Run "${fixCmd}".`,
          });
        }
      }
    }
  }

  return {
    ok: problems.length === 0,
    agent: agentName,
    label: agent.label,
    scope,
    nodeVersion,
    skillDir: paths.skillDest,
    installDir: paths.installDir,
    hooksFile: paths.hooksFile,
    skillPresent,
    scriptsPresent,
    hooksPresent,
    events,
    problems,
  };
}

function formatAgentTextReport(result) {
  const lines = [
    `handoff doctor --agent ${result.agent} (${result.label}, ${result.scope}, Node ${result.nodeVersion})`,
    `Skill dir:   ${result.skillDir} (${result.skillPresent ? "ok" : "missing"})`,
    `Scripts dir: ${result.installDir} (${result.scriptsPresent ? "ok" : "missing"})`,
    `Hooks file:  ${result.hooksFile} (${result.hooksPresent ? "ok" : "issues"})`,
    "",
    "Hook events:",
  ];
  for (const [ev, info] of Object.entries(result.events)) {
    const status = info.present ? (info.scriptExists ? "ok" : "missing script") : "missing entry";
    lines.push(`  ${ev}: ${status}`);
  }
  lines.push("");
  if (result.problems.length === 0) {
    lines.push("No problems found.");
  } else {
    lines.push(`Problems found (${result.problems.length}):`);
    for (const p of result.problems) {
      lines.push(`  - ${p.message} Fix: ${p.fix}`);
    }
  }
  return lines.join("\n");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.agent) {
    const result = runAgentDoctor({
      agent: opts.agent,
      cwd: opts.project || process.cwd(),
      isProject: Boolean(opts.project),
      env: process.env,
    });
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatAgentTextReport(result));
    }
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  const result = runDoctor({
    cwd: opts.project || process.cwd(),
    env: process.env,
  });
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatTextReport(result));
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (require.main === module) {
  main();
}

module.exports = {
  runDoctor,
  formatTextReport,
  runAgentDoctor,
  formatAgentTextReport,
};
