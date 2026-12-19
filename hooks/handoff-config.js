"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_WARN = 100000;
const DEFAULT_WRAP = 130000;
const DEFAULT_BLOCK = 150000;
const DEFAULT_HEADLESS_BLOCK = 200000;
const DEFAULT_STEP = 30000;

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function parseMode(value, fallback) {
  return value === "block" || value === "warn" ? value : fallback;
}

function parseLayout(value, fallback) {
  return value === "default" || value === "obsidian" ? value : fallback;
}

function parseExtraShell(value, fallback) {
  if (Array.isArray(value)) {
    return value.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return fallback;
}

function readProjectConfig(projectRoot) {
  const file = path.join(projectRoot, ".handoff", "config.json");
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isHeadless(env) {
  return /^sdk/.test(String(env.CLAUDE_CODE_ENTRYPOINT || ""));
}

function loadConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const envRoot = typeof env.CLAUDE_PROJECT_DIR === "string" ? env.CLAUDE_PROJECT_DIR.trim() : "";
  const projectRoot = path.resolve(envRoot || cwd || process.cwd());
  const fileCfg = readProjectConfig(projectRoot);
  const hasObsidian = fs.existsSync(path.join(projectRoot, "obsidian-memory"));

  const detectedLayout = hasObsidian ? "obsidian" : "default";

  const rawLayout = env.HANDOFF_LAYOUT !== undefined ? env.HANDOFF_LAYOUT : fileCfg.layout;
  const layout = parseLayout(rawLayout, detectedLayout);
  const defaultDir = layout === "obsidian" ? "obsidian-memory" : ".handoff";

  const rawDir =
    env.HANDOFF_DIR !== undefined && env.HANDOFF_DIR !== ""
      ? env.HANDOFF_DIR
      : typeof fileCfg.handoffDir === "string" && fileCfg.handoffDir.trim()
        ? fileCfg.handoffDir.trim()
        : defaultDir;
  const handoffDir = rawDir;
  const handoffAbsDir = path.resolve(projectRoot, handoffDir);

  const rawMode = env.HANDOFF_MODE !== undefined ? env.HANDOFF_MODE : fileCfg.mode;
  const mode = parseMode(rawMode, "block");

  const defaultBlock = isHeadless(env) ? DEFAULT_HEADLESS_BLOCK : DEFAULT_BLOCK;
  const blockTokens = parsePositiveInt(
    env.HANDOFF_BLOCK_TOKENS !== undefined ? env.HANDOFF_BLOCK_TOKENS : fileCfg.blockTokens,
    defaultBlock
  );
  let wrapTokens = parsePositiveInt(
    env.HANDOFF_WRAP_TOKENS !== undefined ? env.HANDOFF_WRAP_TOKENS : fileCfg.wrapTokens,
    DEFAULT_WRAP
  );
  let warnTokens = parsePositiveInt(
    env.HANDOFF_WARN_TOKENS !== undefined ? env.HANDOFF_WARN_TOKENS : fileCfg.warnTokens,
    DEFAULT_WARN
  );
  if (wrapTokens > blockTokens) wrapTokens = blockTokens;
  if (warnTokens > wrapTokens) warnTokens = wrapTokens;

  const stepTokens = parsePositiveInt(
    env.HANDOFF_STEP_TOKENS !== undefined ? env.HANDOFF_STEP_TOKENS : fileCfg.stepTokens,
    DEFAULT_STEP
  );

  const extraShell =
    env.HANDOFF_EXTRA_SHELL !== undefined
      ? parseExtraShell(env.HANDOFF_EXTRA_SHELL, [])
      : parseExtraShell(fileCfg.extraShell, []);

  return {
    projectRoot,
    handoffDir,
    handoffAbsDir,
    layout,
    mode,
    warnTokens,
    wrapTokens,
    blockTokens,
    stepTokens,
    extraShell,
  };
}

function normCase(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function isInsideDir(candidateAbs, rootAbs) {
  const c = normCase(path.resolve(candidateAbs));
  const r = normCase(path.resolve(rootAbs));
  return c === r || c.startsWith(r + path.sep);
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
    const dated = entries
      .filter((name) => /^handoff-\d{4}-\d{2}-\d{2}\.md$/.test(name))
      .sort()
      .reverse();
    for (const name of dated) {
      const full = path.join(logsDir, name);
      if (isNonEmptyFile(full)) {
        return {
          exists: true,
          path: full,
          displayPath: toPosixRelative(config.projectRoot, full),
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
  loadConfig,
  resolveCurrentPointer,
  isAllowedHandoffPath,
};
