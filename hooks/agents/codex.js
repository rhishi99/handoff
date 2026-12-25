"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  COMPACT_BOUNDARY,
  UNKNOWN_TOKENS,
  readTranscriptBackwards,
} = require("../session-length-guard");
const { readTranscriptTail, toDisplayFilePath } = require("../auto-save");
const { isInsideDir } = require("../../skills/handoff/scripts/handoff-config");

const SKILL_COMMAND = "$handoff";
const LEARNINGS_COMMAND = "$handoff-learnings";
const ALLOWED_WORK = "{command}, patches or reads (cat, type, Get-Content) for files in {dir}, and safe git commands";

const REPLY_EVENT_NAMES = Object.freeze({
  "session-start": "SessionStart",
  prompt: "UserPromptSubmit",
  "before-tool": "PreToolUse",
  "after-tool": "PostToolUse",
});

// Blocks injected by Codex into user-role response_item messages.
const CODEX_WRAPPER_TAG_NAMES = [
  "environment_context",
  "instructions",
  "user_instructions",
  "permissions instructions",
  "collaboration_mode",
  "app-context",
  "recommended_plugins",
  "skills_instructions",
  "subagent_notification",
  "turn_aborted",
  "system-reminder",
  "local-command-[a-z]+",
  "task-notification",
];

const CODEX_WRAPPER_BLOCK_RE = new RegExp(
  CODEX_WRAPPER_TAG_NAMES.map((tag) => `<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`).join("|"),
  "gi"
);

const CODEX_PREFIX_RE = /^\s*(?:#\s*AGENTS\.md instructions\b|<(?:environment_context|instructions|user_instructions|permissions instructions|collaboration_mode|app-context|recommended_plugins|skills_instructions|subagent_notification|turn_aborted|system-reminder|local-command-[a-z]+|task-notification)\b)/i;

const PATCH_PATH_RE = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s*(.+)$/;

function safeSingleLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function formatSaveReason(eventName, detail) {
  const clean = typeof detail === "string" ? safeSingleLine(detail) : "";
  return clean ? `${eventName}: ${clean}` : eventName;
}

function mapTool(toolName, toolInput) {
  const inp = toolInput && typeof toolInput === "object" && !Array.isArray(toolInput)
    ? toolInput
    : {};
  if (toolName === "Bash") {
    return {
      tool: "Bash",
      input: { command: typeof inp.command === "string" ? inp.command : "" },
    };
  }
  if (toolName === "apply_patch") {
    return {
      tool: "Patch",
      input: { patch: typeof inp.command === "string" ? inp.command : "" },
    };
  }
  return { tool: toolName, input: inp };
}

// `codex exec` has nobody to answer a block. No hook field says so; the session file's first line does.
// That line is not documented by Codex: anything unexpected counts as an interactive run.
const MAX_META_BYTES = 256 * 1024;

function isExecRun(transcript) {
  if (typeof transcript !== "string" || !transcript) return false;
  let fd;
  try {
    fd = fs.openSync(transcript, "r");
    const buf = Buffer.alloc(MAX_META_BYTES);
    const text = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, MAX_META_BYTES, 0));
    const entry = JSON.parse(text.split("\n", 1)[0]);
    return entry.type === "session_meta" && entry.payload.source === "exec";
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function toEvent(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const hookEventName = payload.hook_event_name;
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
    kind = "save";
    reason = formatSaveReason("PreCompact", payload.trigger || "unknown");
  } else if (hookEventName === "SessionEnd") {
    kind = "save";
    reason = formatSaveReason("SessionEnd", payload.reason);
  } else {
    return null;
  }

  return {
    kind,
    sessionId: typeof payload.session_id === "string" ? payload.session_id : undefined,
    transcript: typeof payload.transcript_path === "string" ? payload.transcript_path : null,
    cwd: typeof payload.cwd === "string" ? payload.cwd : undefined,
    prompt,
    tool,
    input,
    isSubagent: Boolean(payload.agent_id),
    isHeadless: (kind === "before-tool" || kind === "save") && isExecRun(payload.transcript_path),
    reason,
  };
}

function toReply(kind, result) {
  if (!result || typeof result !== "object") return "";
  if (kind === "save") return "";

  const hookEventName = Object.prototype.hasOwnProperty.call(REPLY_EVENT_NAMES, kind)
    ? REPLY_EVENT_NAMES[kind]
    : null;
  if (!hookEventName) return "";

  if (kind === "before-tool" && result.deny) {
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName,
        permissionDecision: "deny",
        permissionDecisionReason: result.deny,
      },
    });
  }

  const output = {};
  if (result.systemMessage) output.systemMessage = result.systemMessage;
  if (result.context) {
    output.hookSpecificOutput = {
      hookEventName,
      additionalContext: result.context,
    };
  }
  if (!output.systemMessage && !output.hookSpecificOutput) return "";
  return JSON.stringify(output);
}

function inspectCodexTokenLine(lineBuf) {
  if (!lineBuf || lineBuf.length === 0) return null;
  const hasTokenCount = lineBuf.indexOf('"token_count"') !== -1;
  const hasCompacted = lineBuf.indexOf('"compacted"') !== -1;
  const hasCtxCompacted = lineBuf.indexOf('"context_compacted"') !== -1;
  if (!hasTokenCount && !hasCompacted && !hasCtxCompacted) return null;

  let entry;
  try {
    entry = JSON.parse(lineBuf.toString("utf8"));
  } catch {
    return null;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;

  if (
    entry.type === "compacted" ||
    (entry.payload && typeof entry.payload === "object" && entry.payload.type === "context_compacted")
  ) {
    return COMPACT_BOUNDARY;
  }

  if (
    entry.type === "event_msg" &&
    entry.payload &&
    typeof entry.payload === "object" &&
    entry.payload.type === "token_count"
  ) {
    const info = entry.payload.info;
    if (info === null || info === undefined) return null;
    if (typeof info !== "object" || Array.isArray(info)) return UNKNOWN_TOKENS;
    const last = info.last_token_usage;
    if (!last || typeof last !== "object" || Array.isArray(last)) return UNKNOWN_TOKENS;
    const inputTokens = last.input_tokens;
    if (typeof inputTokens !== "number" || !Number.isFinite(inputTokens) || inputTokens < 0) {
      return UNKNOWN_TOKENS;
    }
    return inputTokens;
  }

  return null;
}

function readTokens(transcript) {
  if (!transcript || typeof transcript !== "string") return null;
  try {
    return readTranscriptBackwards(transcript, inspectCodexTokenLine, { missingValue: null });
  } catch {
    return null;
  }
}

function parseTimestampMs(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const ts = typeof raw === "number" ? raw : Date.parse(raw);
  return Number.isFinite(ts) ? ts : null;
}

function stripInjectedCodexText(raw) {
  if (typeof raw !== "string") return null;
  let text = raw.replace(CODEX_WRAPPER_BLOCK_RE, "").trim();
  if (!text) return null;
  if (CODEX_PREFIX_RE.test(text)) return null;
  return text;
}

function extractMessageText(content, filterInjected) {
  if (typeof content === "string") {
    return filterInjected ? stripInjectedCodexText(content) : (content.trim() || null);
  }
  if (!Array.isArray(content)) return null;
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type !== "input_text" && block.type !== "output_text" && block.type !== "text") {
      continue;
    }
    if (typeof block.text !== "string") continue;
    const cleaned = filterInjected ? stripInjectedCodexText(block.text) : block.text.trim();
    if (cleaned) parts.push(cleaned);
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function extractPatchText(payload) {
  if (typeof payload.input === "string") return payload.input;
  const args = payload.arguments;
  if (typeof args === "string") {
    const trimmed = args.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.command === "string") return parsed.command;
          if (typeof parsed.patch === "string") return parsed.patch;
          if (typeof parsed.input === "string") return parsed.input;
        }
      } catch {
        return null;
      }
    }
    return args;
  }
  if (args && typeof args === "object" && !Array.isArray(args)) {
    if (typeof args.command === "string") return args.command;
    if (typeof args.patch === "string") return args.patch;
    if (typeof args.input === "string") return args.input;
  }
  return null;
}

function extractPatchFiles(patchText) {
  if (typeof patchText !== "string" || !patchText) return [];
  const files = [];
  for (const line of patchText.split(/\r?\n/)) {
    const match = PATCH_PATH_RE.exec(line);
    if (!match) continue;
    const rawPath = match[1].trim();
    if (rawPath) files.push(rawPath);
  }
  return files;
}

function parseCodexTranscript(lines, config, insideDir = isInsideDir) {
  const requests = [];
  const editedFiles = [];
  let lastEditOutsideTs = null;
  let lastRequestTs = null;
  let lastReply = null;

  function recordRequest(text, ts) {
    if (!text) return;
    if (requests[requests.length - 1] !== text) {
      requests.push(text);
    }
    if (ts !== null && (lastRequestTs === null || ts > lastRequestTs)) {
      lastRequestTs = ts;
    }
  }

  function recordEditedFile(rawPath, ts) {
    const normalized = rawPath.replace(/\\/g, path.sep);
    const absPath = path.resolve(config.projectRoot, normalized);
    if (insideDir(absPath, config.handoffAbsDir)) return;
    if (ts !== null && (lastEditOutsideTs === null || ts > lastEditOutsideTs)) {
      lastEditOutsideTs = ts;
    }
    const display = toDisplayFilePath(normalized, config.projectRoot);
    const existingIdx = editedFiles.indexOf(display);
    if (existingIdx !== -1) editedFiles.splice(existingIdx, 1);
    editedFiles.push(display);
  }

  for (const rawLine of lines) {
    if (!rawLine || !rawLine.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const payload = entry.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) continue;
    const ts = parseTimestampMs(entry.timestamp);

    if (entry.type === "event_msg") {
      if (payload.type === "user_message" && typeof payload.message === "string") {
        recordRequest(stripInjectedCodexText(payload.message), ts);
      } else if (payload.type === "agent_message" && typeof payload.message === "string" && payload.message.trim()) {
        lastReply = payload.message.trim();
      }
      continue;
    }

    if (entry.type !== "response_item") continue;

    if (payload.type === "message") {
      if (payload.role === "user") {
        recordRequest(extractMessageText(payload.content, true), ts);
      } else if (payload.role === "assistant") {
        const reply = extractMessageText(payload.content, false);
        if (reply) lastReply = reply;
      }
      continue;
    }

    if (
      (payload.type === "custom_tool_call" || payload.type === "function_call") &&
      payload.name === "apply_patch"
    ) {
      const patchText = extractPatchText(payload);
      for (const filePath of extractPatchFiles(patchText)) {
        recordEditedFile(filePath, ts);
      }
    }
  }

  return {
    requests,
    editedFiles,
    lastEditOutsideTs,
    lastRequestTs,
    lastReply,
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
    path.join(homeDir, ".agents"),
  ];
}

function readSummary(transcript, config) {
  const lines = readTranscriptTail(transcript);
  if (lines.length === 0) return null;
  return parseCodexTranscript(lines, config, isInsideDir);
}

module.exports = {
  name: "codex",
  skillCommand: SKILL_COMMAND,
  learningsCommand: LEARNINGS_COMMAND,
  allowedWork: ALLOWED_WORK,
  getSkillRoots,
  toEvent,
  toReply,
  readTokens,
  readSummary,
  parseCodexTranscript,
};
