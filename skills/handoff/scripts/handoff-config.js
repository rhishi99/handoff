"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_WARN = 100000;
const DEFAULT_WRAP = 130000;
const DEFAULT_BLOCK = 150000;
const DEFAULT_HEADLESS_BLOCK = 200000;
const DEFAULT_STEP = 30000;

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
  "### Failed attempts",
  "- none",
  "",
  "### Decisions",
  "- ",
  "",
  "### Next",
  "- ",
  "",
].join("\n");

const CONFIG_KEYS = Object.freeze([
  Object.freeze({
    key: "enabled",
    env: "HANDOFF_ENABLED",
    pluginOption: "CLAUDE_PLUGIN_OPTION_ENABLED",
    type: "boolean",
    default: true,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "resume",
    env: "HANDOFF_RESUME",
    pluginOption: "CLAUDE_PLUGIN_OPTION_RESUME",
    type: "boolean",
    default: true,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "autoSave",
    env: "HANDOFF_AUTO_SAVE",
    pluginOption: "CLAUDE_PLUGIN_OPTION_AUTO_SAVE",
    type: "boolean",
    default: true,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "learnings",
    env: "HANDOFF_LEARNINGS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_LEARNINGS",
    type: "boolean",
    default: false,
    projectAllowed: false,
  }),
  Object.freeze({
    key: "learningsEveryDays",
    env: "HANDOFF_LEARNINGS_EVERY_DAYS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_LEARNINGS_EVERY_DAYS",
    type: "positiveInt",
    min: 1,
    max: 90,
    default: 7,
    projectAllowed: false,
  }),
  Object.freeze({
    key: "layout",
    env: "HANDOFF_LAYOUT",
    pluginOption: "CLAUDE_PLUGIN_OPTION_LAYOUT",
    type: "enum",
    values: Object.freeze(["default", "obsidian"]),
    default: "default",
    projectAllowed: true,
  }),
  Object.freeze({
    key: "handoffDir",
    env: "HANDOFF_DIR",
    pluginOption: "CLAUDE_PLUGIN_OPTION_HANDOFF_DIR",
    type: "nonEmptyString",
    default: ".handoff",
    projectAllowed: "insideProject",
  }),
  Object.freeze({
    key: "mode",
    env: "HANDOFF_MODE",
    pluginOption: "CLAUDE_PLUGIN_OPTION_MODE",
    type: "enum",
    values: Object.freeze(["block", "warn"]),
    default: "block",
    projectAllowed: true,
  }),
  Object.freeze({
    key: "warnTokens",
    env: "HANDOFF_WARN_TOKENS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_WARN_TOKENS",
    type: "positiveInt",
    default: DEFAULT_WARN,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "wrapTokens",
    env: "HANDOFF_WRAP_TOKENS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_WRAP_TOKENS",
    type: "positiveInt",
    default: DEFAULT_WRAP,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "blockTokens",
    env: "HANDOFF_BLOCK_TOKENS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_BLOCK_TOKENS",
    type: "positiveInt",
    default: DEFAULT_BLOCK,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "stepTokens",
    env: "HANDOFF_STEP_TOKENS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_STEP_TOKENS",
    type: "positiveInt",
    default: DEFAULT_STEP,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "extraShell",
    env: "HANDOFF_EXTRA_SHELL",
    pluginOption: "CLAUDE_PLUGIN_OPTION_EXTRA_SHELL",
    type: "stringArray",
    default: Object.freeze([]),
    projectAllowed: false,
  }),
  Object.freeze({
    key: "gate.allowTools",
    env: "HANDOFF_GATE_ALLOW_TOOLS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_GATE_ALLOW_TOOLS",
    type: "stringArray",
    default: Object.freeze([]),
    projectAllowed: false,
  }),
  Object.freeze({
    key: "gate.exemptSubagents",
    env: "HANDOFF_GATE_EXEMPT_SUBAGENTS",
    pluginOption: "CLAUDE_PLUGIN_OPTION_GATE_EXEMPT_SUBAGENTS",
    type: "boolean",
    default: true,
    projectAllowed: true,
  }),
  Object.freeze({
    key: "messages.warn",
    env: "HANDOFF_MESSAGES_WARN",
    pluginOption: "CLAUDE_PLUGIN_OPTION_MESSAGES_WARN",
    type: "string",
    default: "",
    projectAllowed: true,
  }),
  Object.freeze({
    key: "messages.wrap",
    env: "HANDOFF_MESSAGES_WRAP",
    pluginOption: "CLAUDE_PLUGIN_OPTION_MESSAGES_WRAP",
    type: "string",
    default: "",
    projectAllowed: true,
  }),
  Object.freeze({
    key: "messages.block",
    env: "HANDOFF_MESSAGES_BLOCK",
    pluginOption: "CLAUDE_PLUGIN_OPTION_MESSAGES_BLOCK",
    type: "string",
    default: "",
    projectAllowed: true,
  }),
  Object.freeze({
    key: "messages.resume",
    env: "HANDOFF_MESSAGES_RESUME",
    pluginOption: "CLAUDE_PLUGIN_OPTION_MESSAGES_RESUME",
    type: "string",
    default: "",
    projectAllowed: true,
  }),
  Object.freeze({
    key: "templatePath",
    env: "HANDOFF_TEMPLATE_PATH",
    pluginOption: "CLAUDE_PLUGIN_OPTION_TEMPLATE_PATH",
    type: "string",
    default: "",
    projectAllowed: "insideProject",
  }),
]);

const CONFIG_KEY_MAP = new Map(CONFIG_KEYS.map((def) => [def.key, def]));

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getNested(obj, keyPath) {
  if (!isPlainObject(obj)) return undefined;
  const parts = keyPath.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, part)) {
      return undefined;
    }
    cur = cur[part];
  }
  return cur;
}

function readJsonObject(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function resolveClaudeConfigDir(env = {}) {
  const cfgDir = typeof env.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR.trim() : "";
  return cfgDir ? path.resolve(cfgDir) : path.join(os.homedir(), ".claude");
}

function resolveUserConfigPath(env) {
  return path.join(resolveClaudeConfigDir(env), "handoff", "config.json");
}

function resolveAutoDir(env = {}) {
  return path.join(resolveClaudeConfigDir(env), "handoff", "auto");
}

function resolveAutoNotePath(projectRoot, env = {}) {
  const normalized = path.resolve(projectRoot);
  const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
  return path.join(resolveAutoDir(env), `${hash}.md`);
}

function resolveLessonsStatePath(env = {}) {
  return path.join(resolveClaudeConfigDir(env), "handoff", "lessons", "state.json");
}

function normCase(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function isInsideDir(candidateAbs, rootAbs) {
  const c = normCase(path.resolve(candidateAbs));
  const r = normCase(path.resolve(rootAbs));
  return c === r || c.startsWith(r + path.sep);
}

function parseValue(def, value, fromEnv) {
  switch (def.type) {
    case "boolean": {
      if (fromEnv) {
        if (typeof value !== "string") return { ok: false };
        const norm = value.trim().toLowerCase();
        if (norm === "true") return { ok: true, value: true };
        if (norm === "false") return { ok: true, value: false };
        return { ok: false };
      }
      return typeof value === "boolean" ? { ok: true, value } : { ok: false };
    }
    case "positiveInt": {
      const min = def.min !== undefined ? def.min : 1;
      const max = def.max !== undefined ? def.max : Infinity;
      if (fromEnv) {
        if (typeof value !== "string") return { ok: false };
        const trimmed = value.trim();
        if (!/^\d+$/.test(trimmed)) return { ok: false };
        const n = Number(trimmed);
        return Number.isSafeInteger(n) && n >= min && n <= max ? { ok: true, value: n } : { ok: false };
      }
      return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
        ? { ok: true, value }
        : { ok: false };
    }
    case "enum": {
      return typeof value === "string" && def.values.includes(value)
        ? { ok: true, value }
        : { ok: false };
    }
    case "nonEmptyString": {
      if (typeof value !== "string") return { ok: false };
      const trimmed = value.trim();
      return trimmed.length > 0 ? { ok: true, value: trimmed } : { ok: false };
    }
    case "string": {
      return typeof value === "string" ? { ok: true, value } : { ok: false };
    }
    case "stringArray": {
      if (fromEnv) {
        if (typeof value !== "string") return { ok: false };
        return {
          ok: true,
          value: value.split(",").map((s) => s.trim()).filter(Boolean),
        };
      }
      if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
        return { ok: false };
      }
      return {
        ok: true,
        value: value.map((s) => s.trim()).filter(Boolean),
      };
    }
    default:
      return { ok: false };
  }
}

function resolveKey(key, { env, projectCfg, userCfg, projectRoot, fallback }) {
  const def = CONFIG_KEY_MAP.get(key);
  const sources = [
    { name: "env", fromEnv: true, value: env[def.env] },
    { name: "plugin", fromEnv: true, value: env[def.pluginOption] },
    { name: "project", fromEnv: false, value: getNested(projectCfg, def.key) },
    { name: "user", fromEnv: false, value: getNested(userCfg, def.key) },
  ];

  for (const source of sources) {
    if (source.value === undefined) continue;
    if (source.name === "project" && def.projectAllowed === false) continue;

    const parsed = parseValue(def, source.value, source.fromEnv);
    if (!parsed.ok) continue;

    if (source.name === "project" && def.projectAllowed === "insideProject") {
      if (!isInsideDir(path.resolve(projectRoot, parsed.value), projectRoot)) {
        continue;
      }
    }

    return Array.isArray(parsed.value) ? parsed.value.slice() : parsed.value;
  }

  const dflt = fallback !== undefined ? fallback : def.default;
  return Array.isArray(dflt) ? dflt.slice() : dflt;
}

function formatMessage(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return match;
    return String(vars[name]);
  });
}

function isHeadless(env) {
  return /^sdk/.test(String(env.CLAUDE_CODE_ENTRYPOINT || ""));
}

function loadConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const safeEnv = isPlainObject(env) ? env : {};
  const envRoot = typeof safeEnv.CLAUDE_PROJECT_DIR === "string" ? safeEnv.CLAUDE_PROJECT_DIR.trim() : "";
  const projectRoot = path.resolve(envRoot || cwd || process.cwd());
  const projectCfg = readJsonObject(path.join(projectRoot, ".handoff", "config.json"));
  const userCfg = readJsonObject(resolveUserConfigPath(safeEnv));
  const ctx = { env: safeEnv, projectCfg, userCfg, projectRoot };

  const hasObsidian = fs.existsSync(path.join(projectRoot, "obsidian-memory"));
  const detectedLayout = hasObsidian ? "obsidian" : "default";

  const layout = resolveKey("layout", { ...ctx, fallback: detectedLayout });
  const defaultDir = layout === "obsidian" ? "obsidian-memory" : ".handoff";
  const handoffDir = resolveKey("handoffDir", { ...ctx, fallback: defaultDir });
  const handoffAbsDir = path.resolve(projectRoot, handoffDir);

  const defaultBlock = isHeadless(safeEnv) ? DEFAULT_HEADLESS_BLOCK : DEFAULT_BLOCK;
  const blockTokens = resolveKey("blockTokens", { ...ctx, fallback: defaultBlock });
  let wrapTokens = resolveKey("wrapTokens", ctx);
  let warnTokens = resolveKey("warnTokens", ctx);
  if (wrapTokens > blockTokens) wrapTokens = blockTokens;
  if (warnTokens > wrapTokens) warnTokens = wrapTokens;

  return {
    projectRoot,
    enabled: resolveKey("enabled", ctx),
    resume: resolveKey("resume", ctx),
    autoSave: resolveKey("autoSave", ctx),
    learnings: resolveKey("learnings", ctx),
    learningsEveryDays: resolveKey("learningsEveryDays", ctx),
    handoffDir,
    handoffAbsDir,
    layout,
    mode: resolveKey("mode", ctx),
    warnTokens,
    wrapTokens,
    blockTokens,
    stepTokens: resolveKey("stepTokens", ctx),
    extraShell: resolveKey("extraShell", ctx),
    gate: {
      allowTools: resolveKey("gate.allowTools", ctx),
      exemptSubagents: resolveKey("gate.exemptSubagents", ctx),
    },
    messages: {
      warn: resolveKey("messages.warn", ctx),
      wrap: resolveKey("messages.wrap", ctx),
      block: resolveKey("messages.block", ctx),
      resume: resolveKey("messages.resume", ctx),
    },
    templatePath: resolveKey("templatePath", ctx),
  };
}

function loadLogTemplate(config) {
  const raw = config && typeof config.templatePath === "string" ? config.templatePath.trim() : "";
  if (raw) {
    const resolved = path.resolve(config.projectRoot, raw);
    try {
      if (fs.statSync(resolved).isFile()) {
        return {
          content: fs.readFileSync(resolved, "utf8"),
          path: resolved,
          source: "custom",
        };
      }
    } catch {}
  }
  return {
    content: DEFAULT_LOG_TEMPLATE,
    path: null,
    source: "default",
  };
}

function isClaudeProjectMemoryPath(candidateAbs) {
  const projectsRoot = path.resolve(os.homedir(), ".claude", "projects");
  const c = normCase(path.resolve(candidateAbs));
  const r = normCase(projectsRoot);
  if (!c.startsWith(r + path.sep)) return false;
  const rel = path.resolve(candidateAbs).slice(projectsRoot.length + 1);
  const parts = rel.split(path.sep);
  // Expect <projectKey>/memory or <projectKey>/memory/<...>
  return parts.length >= 2 && parts[0].length > 0 && parts[1].toLowerCase() === "memory";
}

function isAllowedHandoffPath(targetPath, config) {
  if (!targetPath || typeof targetPath !== "string") return false;
  const trimmed = targetPath.trim();
  if (!trimmed) return false;
  const resolved = path.resolve(config.projectRoot, trimmed);
  if (isInsideDir(resolved, config.handoffAbsDir)) return true;
  if (isClaudeProjectMemoryPath(resolved)) return true;
  return false;
}

function isNonEmptyFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return false;
    return fs.readFileSync(filePath, "utf8").trim().length > 0;
  } catch {
    return false;
  }
}

function toPosixRelative(projectRoot, absPath) {
  const rel = path.relative(projectRoot, absPath);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join("/");
  }
  return absPath;
}

const OBSIDIAN_LOG_NAME_RE = /^handoff-(\d{4}-\d{2}-\d{2})([a-z]?)\.md$/;

function parseObsidianLogName(name) {
  if (typeof name !== "string") return null;
  const match = OBSIDIAN_LOG_NAME_RE.exec(name);
  if (!match) return null;
  return { date: match[1], suffix: match[2] };
}

function resolveCurrentPointer(config) {
  const empty = { exists: false, path: null, displayPath: null, readHint: null };
  if (config.layout === "obsidian") {
    const logsDir = path.join(config.handoffAbsDir, "logs");
    let entries = [];
    try {
      entries = fs.readdirSync(logsDir);
    } catch {
      return empty;
    }
    const candidates = [];
    for (const name of entries) {
      const parsed = parseObsidianLogName(name);
      if (!parsed) continue;
      const full = path.join(logsDir, name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size === 0) continue;
      candidates.push({
        full,
        date: parsed.date,
        suffix: parsed.suffix,
        mtimeMs: stat.mtimeMs,
      });
    }
    candidates.sort((a, b) => {
      if (a.date !== b.date) return a.date > b.date ? -1 : 1;
      if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
      if (a.suffix !== b.suffix) return a.suffix > b.suffix ? -1 : 1;
      return 0;
    });
    for (const candidate of candidates) {
      if (isNonEmptyFile(candidate.full)) {
        return {
          exists: true,
          path: candidate.full,
          displayPath: toPosixRelative(config.projectRoot, candidate.full),
          readHint: "head -25",
        };
      }
    }
    return empty;
  }

  const currentFile = path.join(config.handoffAbsDir, "CURRENT.md");
  if (!isNonEmptyFile(currentFile)) return empty;
  return {
    exists: true,
    path: currentFile,
    displayPath: toPosixRelative(config.projectRoot, currentFile),
    readHint: null,
  };
}

module.exports = {
  CONFIG_KEYS,
  DEFAULT_LOG_TEMPLATE,
  formatMessage,
  isHeadless,
  isInsideDir,
  loadConfig,
  loadLogTemplate,
  parseObsidianLogName,
  resolveAutoDir,
  resolveAutoNotePath,
  resolveCurrentPointer,
  resolveLessonsStatePath,
  isAllowedHandoffPath,
};
