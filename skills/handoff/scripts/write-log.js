#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_LOG_TEMPLATE = [
  "## <HH:MM>",
  "",
  "### State",
  "- ",
  "",
  "### Done this session",
  "- ",
  "",
  "### Open",
  "- ",
  "",
  "### Killed / abandoned",
  "- none",
  "",
  "### Decisions",
  "- ",
  "",
  "### Next",
  "- ",
  "",
].join("\n");

const CONFIG_DEFS = Object.freeze({
  layout: Object.freeze({
    key: "layout",
    env: "HANDOFF_LAYOUT",
    pluginOption: "CLAUDE_PLUGIN_OPTION_LAYOUT",
    type: "enum",
    values: Object.freeze(["default", "obsidian"]),
    projectAllowed: true,
  }),
  handoffDir: Object.freeze({
    key: "handoffDir",
    env: "HANDOFF_DIR",
    pluginOption: "CLAUDE_PLUGIN_OPTION_HANDOFF_DIR",
    type: "nonEmptyString",
    projectAllowed: "insideProject",
  }),
  templatePath: Object.freeze({
    key: "templatePath",
    env: "HANDOFF_TEMPLATE_PATH",
    pluginOption: "CLAUDE_PLUGIN_OPTION_TEMPLATE_PATH",
    type: "string",
    projectAllowed: "insideProject",
  }),
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readJsonObjectSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function resolveUserConfigPath(env) {
  const cfgDir = typeof env.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR.trim() : "";
  const base = cfgDir ? path.resolve(cfgDir) : path.join(os.homedir(), ".claude");
  return path.join(base, "handoff", "config.json");
}

function normCase(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function isInsideDir(candidateAbs, rootAbs) {
  const c = normCase(path.resolve(candidateAbs));
  const r = normCase(path.resolve(rootAbs));
  return c === r || c.startsWith(r + path.sep);
}

function parseConfigValue(def, value) {
  switch (def.type) {
    case "enum":
      return typeof value === "string" && def.values.includes(value)
        ? { ok: true, value }
        : { ok: false };
    case "nonEmptyString": {
      if (typeof value !== "string") return { ok: false };
      const trimmed = value.trim();
      return trimmed.length > 0 ? { ok: true, value: trimmed } : { ok: false };
    }
    case "string":
      return typeof value === "string" ? { ok: true, value } : { ok: false };
    default:
      return { ok: false };
  }
}

function resolveConfigKey(key, { env, projectCfg, userCfg, projectRoot, fallback }) {
  const def = CONFIG_DEFS[key];
  const sources = [
    { name: "env", value: env[def.env] },
    { name: "plugin", value: env[def.pluginOption] },
    { name: "project", value: Object.prototype.hasOwnProperty.call(projectCfg, def.key) ? projectCfg[def.key] : undefined },
    { name: "user", value: Object.prototype.hasOwnProperty.call(userCfg, def.key) ? userCfg[def.key] : undefined },
  ];

  for (const source of sources) {
    if (source.value === undefined) continue;
    const parsed = parseConfigValue(def, source.value);
    if (!parsed.ok) continue;

    if (source.name === "project" && def.projectAllowed === "insideProject") {
      if (!isInsideDir(path.resolve(projectRoot, parsed.value), projectRoot)) {
        continue;
      }
    }

    return parsed.value;
  }

  return fallback;
}

function loadConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const safeEnv = isPlainObject(env) ? env : {};
  const envRoot = typeof safeEnv.CLAUDE_PROJECT_DIR === "string" ? safeEnv.CLAUDE_PROJECT_DIR.trim() : "";
  const projectRoot = path.resolve(envRoot || cwd || process.cwd());
  const projectCfg = readJsonObjectSafe(path.join(projectRoot, ".handoff", "config.json"));
  const userCfg = readJsonObjectSafe(resolveUserConfigPath(safeEnv));
  const ctx = { env: safeEnv, projectCfg, userCfg, projectRoot };

  const hasObsidian = fs.existsSync(path.join(projectRoot, "obsidian-memory"));
  const layout = resolveConfigKey("layout", {
    ...ctx,
    fallback: hasObsidian ? "obsidian" : "default",
  });

  const defaultDir = layout === "obsidian" ? "obsidian-memory" : ".handoff";
  const handoffDir = resolveConfigKey("handoffDir", { ...ctx, fallback: defaultDir });
  const handoffAbsDir = path.resolve(projectRoot, handoffDir);
  const templatePath = resolveConfigKey("templatePath", { ...ctx, fallback: "" });

  return {
    projectRoot,
    layout,
    handoffDir,
    handoffAbsDir,
    templatePath,
  };
}

function loadLogTemplate(config) {
  const raw = config && typeof config.templatePath === "string" ? config.templatePath.trim() : "";
  if (raw) {
    const resolved = path.resolve(config.projectRoot, raw);
    try {
      if (fs.statSync(resolved).isFile()) {
        return { content: fs.readFileSync(resolved, "utf8"), path: resolved, source: "custom" };
      }
    } catch {}
  }
  return { content: DEFAULT_LOG_TEMPLATE, path: null, source: "default" };
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatLocalDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatLocalTime(date = new Date()) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function parseArgs(argv) {
  const opts = { date: null, time: null, cwd: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--date") {
      if (i + 1 >= argv.length) return { error: "missing value for --date" };
      opts.date = argv[++i];
    } else if (arg === "--time") {
      if (i + 1 >= argv.length) return { error: "missing value for --time" };
      opts.time = argv[++i];
    } else if (arg === "--cwd") {
      if (i + 1 >= argv.length) return { error: "missing value for --cwd" };
      opts.cwd = argv[++i];
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  const now = new Date();
  const date = opts.date === null ? formatLocalDate(now) : opts.date;
  const time = opts.time === null ? formatLocalTime(now) : opts.time;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { error: `invalid --date "${date}" (expected YYYY-MM-DD)` };
  }
  if (!/^\d{2}:\d{2}$/.test(time)) {
    return { error: `invalid --time "${time}" (expected HH:MM)` };
  }
  return { date, time, cwd: opts.cwd };
}

function writeLogEntry({ cwd = process.cwd(), env = process.env, date, time } = {}) {
  const now = new Date();
  const resolvedDate = date || formatLocalDate(now);
  const resolvedTime = time || formatLocalTime(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(resolvedDate)) {
    throw new Error(`invalid date "${resolvedDate}" (expected YYYY-MM-DD)`);
  }
  if (!/^\d{2}:\d{2}$/.test(resolvedTime)) {
    throw new Error(`invalid time "${resolvedTime}" (expected HH:MM)`);
  }

  const config = loadConfig({ cwd, env });
  const tpl = loadLogTemplate(config);
  const logsDir = path.join(config.handoffAbsDir, "logs");
  const filename = config.layout === "obsidian" ? `handoff-${resolvedDate}.md` : `${resolvedDate}.md`;
  const logPath = path.join(logsDir, filename);

  fs.mkdirSync(logsDir, { recursive: true });

  const rendered = tpl.content.replace(/<HH:MM>/g, () => resolvedTime).replace(/\r?\n$/, "");
  let existing = "";
  try {
    existing = fs.readFileSync(logPath, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }

  const isEmpty = existing.trim().length === 0;
  let nextContent;
  if (isEmpty) {
    if (config.layout === "obsidian" && !/^##\s+Current\b/m.test(rendered)) {
      nextContent = `## Current\n- **Live state:** updated ${resolvedDate}.\n- **Next:** \n\n${rendered}\n`;
    } else {
      nextContent = `${rendered}\n`;
    }
  } else {
    const trimmedEnd = existing.replace(/\s+$/, "");
    nextContent = `${trimmedEnd}\n\n${rendered}\n`;
  }

  fs.writeFileSync(logPath, nextContent, "utf8");
  return {
    path: logPath,
    source: tpl.source,
    templatePath: tpl.path,
  };
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(`usage: node write-log.js [--date YYYY-MM-DD] [--time HH:MM] [--cwd <dir>]\n${parsed.error}`);
    return 1;
  }
  try {
    const result = writeLogEntry({
      cwd: parsed.cwd,
      env: process.env,
      date: parsed.date,
      time: parsed.time,
    });
    console.log(`Wrote ${result.path} (template: ${result.source})`);
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  formatLocalDate,
  formatLocalTime,
  parseArgs,
  writeLogEntry,
  main,
};
