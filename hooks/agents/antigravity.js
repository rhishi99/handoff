"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { toDisplayFilePath } = require("../auto-save");
const { isInsideDir, loadConfig } = require("../../skills/handoff/scripts/handoff-config");
const { redactSecrets } = require("../../skills/handoff/scripts/check-note");

const SKILL_COMMAND = "/handoff";
const ALLOWED_WORK = "{command}, files in {dir}, and safe git commands";
const STATE_DIR = path.join(os.tmpdir(), "claude-handoff-state");
const STATE_PREFIX = "antigravity-";
const STATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_FILES = 10;
const MAX_REQUESTS = 3;

function safeSingleLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function safeSessionId(raw) {
  return String(raw || "unknown").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128) || "unknown";
}

function formatSaveReason(eventName, detail) {
  const clean = typeof detail === "string" ? safeSingleLine(detail) : "";
  return clean ? `${eventName}: ${clean}` : eventName;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function mapTool(toolCall) {
  const call = isPlainObject(toolCall) ? toolCall : {};
  const toolName = typeof call.name === "string" ? call.name : "";
  const args = isPlainObject(call.args) ? call.args : {};

  if (toolName === "run_command") {
    return {
      tool: "Bash",
      input: { command: typeof args.CommandLine === "string" ? args.CommandLine : "" },
    };
  }
  if (toolName === "read_file") {
    return {
      tool: "Read",
      input: { file_path: typeof args.Path === "string" ? args.Path : "" },
    };
  }
  if (toolName === "write_file") {
    return {
      tool: "Write",
      input: { file_path: typeof args.Path === "string" ? args.Path : "" },
    };
  }
  if (toolName === "edit_file") {
    return {
      tool: "Edit",
      input: { file_path: typeof args.Path === "string" ? args.Path : "" },
    };
  }
  return { tool: toolName, input: args };
}

function toEvent(payload) {
  if (!isPlainObject(payload)) return null;
  const hookEventName = payload.hookEventName;
  const conversationId = typeof payload.conversationId === "string" ? payload.conversationId : undefined;
  const rootConversationId = typeof payload.rootConversationId === "string" ? payload.rootConversationId : undefined;
  const isSubagent = Boolean(rootConversationId && conversationId && rootConversationId !== conversationId);

  let kind = null;
  let prompt;
  let tool;
  let input = {};
  let reason;

  if (hookEventName === "SessionStart") {
    kind = "session-start";
    reason = "";
  } else if (hookEventName === "PreToolUse") {
    kind = "before-tool";
    ({ tool, input } = mapTool(payload.toolCall));
  } else if (hookEventName === "PostToolUse") {
    if (isSubagent) return null;
    kind = "after-tool";
    ({ tool, input } = mapTool(payload.toolCall));
    reason = typeof payload.error === "string" ? payload.error : "";
  } else if (hookEventName === "Stop") {
    if (isSubagent) return null;
    kind = "save";
    prompt = typeof payload.lastUserInput === "string" ? payload.lastUserInput : "";
    reason = formatSaveReason("Stop", payload.terminationReason);
  } else {
    return null;
  }

  return {
    kind,
    sessionId: conversationId,
    transcript: typeof payload.transcriptPath === "string" ? payload.transcriptPath : null,
    cwd: typeof payload.cwd === "string" ? payload.cwd : undefined,
    prompt,
    tool,
    input,
    isSubagent,
    reason,
  };
}

function toReply(kind, result) {
  if (!result || typeof result !== "object") return "";
  if (kind === "save") return "";

  if (kind === "session-start") {
    const text = result.context || result.systemMessage;
    if (!text) return "";
    return JSON.stringify({
      injectSteps: [{ systemMessage: { systemMessage: text } }],
    });
  }

  if (kind === "before-tool" && result.deny) {
    return JSON.stringify({
      decision: "deny",
      reason: result.deny,
    });
  }

  // No non-error user-facing warning field is documented for Antigravity.
  return "";
}

// Antigravity transcript.jsonl format and token count fields are NOT VERIFIED.
function readTokens(_transcript) {
  return null;
}

function stateFilePath(sessionId) {
  return path.join(STATE_DIR, `${STATE_PREFIX}${safeSessionId(sessionId)}.json`);
}

function emptyState() {
  return {
    requests: [],
    editedFiles: [],
    lastEditOutsideTs: null,
    lastRequestTs: null,
  };
}

function readState(sessionId) {
  try {
    const raw = fs.readFileSync(stateFilePath(sessionId), "utf8");
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return emptyState();
    return {
      requests: Array.isArray(parsed.requests)
        ? parsed.requests.filter((r) => typeof r === "string")
        : [],
      editedFiles: Array.isArray(parsed.editedFiles)
        ? parsed.editedFiles.filter((f) => typeof f === "string")
        : [],
      lastEditOutsideTs: Number.isFinite(parsed.lastEditOutsideTs) ? parsed.lastEditOutsideTs : null,
      lastRequestTs: Number.isFinite(parsed.lastRequestTs) ? parsed.lastRequestTs : null,
    };
  } catch {
    return emptyState();
  }
}

function pruneOldState(now = Date.now()) {
  let entries;
  try {
    entries = fs.readdirSync(STATE_DIR);
  } catch {
    return;
  }
  for (const name of entries) {
    // Temporary files are the state file name with a leading dot.
    const base = name.replace(/^\./, "");
    if (!base.startsWith(STATE_PREFIX) || (!name.endsWith(".json") && !name.includes(".tmp-"))) continue;
    const full = path.join(STATE_DIR, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile() && now - stat.mtimeMs > STATE_TTL_MS) {
        fs.unlinkSync(full);
      }
    } catch {}
  }
}

function writeState(sessionId, state) {
  const dest = stateFilePath(sessionId);
  const tmpName = `.${path.basename(dest)}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const tmpPath = path.join(STATE_DIR, tmpName);
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmpPath, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {}
    fs.renameSync(tmpPath, dest);
    pruneOldState();
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
}

function recordTool(event, env = process.env) {
  if (!event || event.kind !== "after-tool") return;
  if (event.isSubagent || !event.sessionId) return;
  if (event.tool !== "Write" && event.tool !== "Edit") return;
  if (event.reason) return;

  const filePath = event.input && typeof event.input.file_path === "string"
    ? event.input.file_path.trim()
    : "";
  if (!filePath) return;

  const config = loadConfig({ cwd: event.cwd, env });
  if (!config.enabled || !config.autoSave) return;

  const absPath = path.resolve(config.projectRoot, filePath);
  if (isInsideDir(absPath, config.handoffAbsDir)) return;

  const display = toDisplayFilePath(filePath, config.projectRoot);
  const state = readState(event.sessionId);
  const existingIdx = state.editedFiles.indexOf(display);
  if (existingIdx !== -1) state.editedFiles.splice(existingIdx, 1);
  state.editedFiles.push(display);
  if (state.editedFiles.length > MAX_FILES) {
    state.editedFiles = state.editedFiles.slice(-MAX_FILES);
  }
  state.lastEditOutsideTs = Date.now();
  writeState(event.sessionId, state);
}

function readSummary(_transcript, _config, event) {
  if (!event || event.isSubagent || !event.sessionId) return null;

  const state = readState(event.sessionId);
  const rawPrompt = typeof event.prompt === "string" ? event.prompt.trim() : "";
  if (rawPrompt) {
    const cleaned = redactSecrets(rawPrompt);
    if (state.requests[state.requests.length - 1] !== cleaned) {
      state.requests.push(cleaned);
      if (state.requests.length > MAX_REQUESTS) {
        state.requests = state.requests.slice(-MAX_REQUESTS);
      }
    }
    state.lastRequestTs = Date.now();
    writeState(event.sessionId, state);
  }

  return {
    requests: state.requests,
    editedFiles: state.editedFiles,
    lastReply: null,
    lastEditOutsideTs: state.lastEditOutsideTs,
    lastRequestTs: state.lastRequestTs,
  };
}

function resolveHomeDir(env = process.env) {
  const raw = process.platform === "win32"
    ? (env.USERPROFILE || env.HOME)
    : (env.HOME || env.USERPROFILE);
  return raw && typeof raw === "string" && raw.trim()
    ? path.resolve(raw.trim())
    : os.homedir();
}

function getSkillRoots(config, env = process.env) {
  const homeDir = resolveHomeDir(env);
  return [
    path.join(config.projectRoot, ".agents"),
    path.join(homeDir, ".gemini", "config"),
    path.join(homeDir, ".agents"),
  ];
}

module.exports = {
  name: "antigravity",
  skillCommand: SKILL_COMMAND,
  allowedWork: ALLOWED_WORK,
  getSkillRoots,
  toEvent,
  toReply,
  readTokens,
  recordTool,
  readSummary,
};
