"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig } = require("../../skills/handoff/scripts/handoff-config");
const { redactSecrets } = require("../../skills/handoff/scripts/check-note");

const SKILL_COMMAND = "/handoff";
const ALLOWED_WORK = "{command}, patches or reads (cat, type, Get-Content) for files in {dir}, and safe git commands";
const STATE_DIR = path.join(os.tmpdir(), "claude-handoff-state");
const STATE_PREFIX = "copilot-";
const STATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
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

function mapTool(toolName, toolInput) {
  const name = typeof toolName === "string" ? toolName : "";
  const inp = isPlainObject(toolInput) ? toolInput : {};
  // In VS Code compatible PascalCase hooks, Copilot maps tool names to Claude names.
  // Only bash's { command } input shape is verified in the Copilot CLI docs.
  if (name === "Bash") {
    return {
      tool: "Bash",
      input: { command: typeof inp.command === "string" ? inp.command : "" },
    };
  }
  return { tool: name, input: inp };
}

function toEvent(payload) {
  if (!isPlainObject(payload)) return null;
  const hookEventName = payload.hook_event_name;
  const sessionId = typeof payload.session_id === "string" ? payload.session_id : undefined;
  const isSubagent = Boolean(
    payload.agent_id || payload.parent_agent_id || payload.agentId || payload.parentAgentId
  );

  let kind = null;
  let prompt;
  let tool;
  let input = {};
  let reason;

  if (hookEventName === "SessionStart") {
    kind = "session-start";
    reason = typeof payload.source === "string" ? payload.source : "";
  } else if (hookEventName === "UserPromptSubmit") {
    kind = "prompt";
    prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  } else if (hookEventName === "PreToolUse") {
    kind = "before-tool";
    ({ tool, input } = mapTool(payload.tool_name, payload.tool_input));
  } else if (hookEventName === "PostToolUse") {
    kind = "after-tool";
    ({ tool, input } = mapTool(payload.tool_name, payload.tool_input));
  } else if (hookEventName === "PreCompact") {
    if (isSubagent) return null;
    kind = "save";
    reason = formatSaveReason("PreCompact", payload.trigger || "unknown");
  } else if (hookEventName === "SessionEnd") {
    if (isSubagent) return null;
    kind = "save";
    reason = formatSaveReason("SessionEnd", payload.reason);
  } else {
    return null;
  }

  return {
    kind,
    sessionId,
    transcript: typeof payload.transcript_path === "string" ? payload.transcript_path : null,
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
  if (kind === "save" || kind === "prompt") return "";

  if (kind === "session-start") {
    const text = result.context || result.systemMessage;
    if (!text) return "";
    return JSON.stringify({ additionalContext: text });
  }

  if (kind === "before-tool") {
    if (!result.deny) return "";
    return JSON.stringify({
      permissionDecision: "deny",
      permissionDecisionReason: result.deny,
    });
  }

  if (kind === "after-tool") {
    const text = result.context || result.systemMessage;
    if (!text) return "";
    return JSON.stringify({ additionalContext: text });
  }

  return "";
}

// Copilot CLI events.jsonl schema and token count fields are NOT VERIFIED.
function readTokens(_transcript) {
  return null;
}

function stateFilePath(sessionId) {
  return path.join(STATE_DIR, `${STATE_PREFIX}${safeSessionId(sessionId)}.json`);
}

function emptyState() {
  return {
    requests: [],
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

function recordPrompt(event, env = process.env) {
  if (!event || event.kind !== "prompt") return;
  if (event.isSubagent || !event.sessionId) return;

  const rawPrompt = typeof event.prompt === "string" ? event.prompt.trim() : "";
  if (!rawPrompt) return;

  const config = loadConfig({ cwd: event.cwd, env });
  if (!config.enabled || !config.autoSave) return;

  const cleaned = redactSecrets(rawPrompt);
  const state = readState(event.sessionId);
  if (state.requests[state.requests.length - 1] !== cleaned) {
    state.requests.push(cleaned);
    if (state.requests.length > MAX_REQUESTS) {
      state.requests = state.requests.slice(-MAX_REQUESTS);
    }
  }
  state.lastRequestTs = Date.now();
  writeState(event.sessionId, state);
}

function readSummary(_transcript, _config, event) {
  if (!event || event.isSubagent || !event.sessionId) return null;

  const state = readState(event.sessionId);
  if (state.requests.length === 0) return null;

  return {
    requests: state.requests,
    editedFiles: [],
    lastReply: null,
    lastEditOutsideTs: null,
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
    path.join(config.projectRoot, ".github"),
    path.join(config.projectRoot, ".agents"),
    path.join(homeDir, ".copilot"),
    path.join(homeDir, ".agents"),
  ];
}

module.exports = {
  name: "copilot",
  skillCommand: SKILL_COMMAND,
  allowedWork: ALLOWED_WORK,
  getSkillRoots,
  toEvent,
  toReply,
  readTokens,
  recordPrompt,
  readSummary,
};
