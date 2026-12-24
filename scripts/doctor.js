#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { CONFIG_KEYS, loadConfig } = require("../skills/handoff/scripts/handoff-config");
const { GUARD_NAME, RESUME_NAME, AUTO_SAVE_NAME, handlerMatchesScript } = require("./install");

const CONFIG_KEY_MAP = new Map(CONFIG_KEYS.map((def) => [def.key, def]));
const NESTED_GROUPS = new Set(["gate", "messages"]);

function parseArgs(argv) {
  const opts = { json: false, project: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--project" && argv[i + 1]) {
      opts.project = path.resolve(argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/doctor.js [--json] [--project <dir>]");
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

function takeCommandToken(input) {
  const s = input.trimStart();
  if (!s) return null;
  if (s[0] === '"' || s[0] === "'") {
    const quote = s[0];
    const end = s.indexOf(quote, 1);
    if (end === -1) return null;
    const value = s.slice(1, end);
    const rest = s.slice(end + 1);
    if (rest && !/^\s/.test(rest)) return null;
    return { value, rest };
  }
  const match = s.match(/^(\S+)([\s\S]*)$/);
  if (!match) return null;
  return { value: match[1], rest: match[2] };
}

function isNodeExecutable(token) {
  if (/^node(?:\.exe)?$/i.test(token)) return true;
  if (!/^(?:[a-z]:[\\/]|[\\/])/i.test(token)) return false;
  return /[\\/]node(?:\.exe)?$/i.test(token);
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

function main() {
  const opts = parseArgs(process.argv.slice(2));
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
};
