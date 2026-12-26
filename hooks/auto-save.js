"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_REQUESTS = 3;
const MAX_REQUEST_CHARS = 200;
const MAX_REPLY_CHARS = 400;
const MAX_FILE_CHARS = 160;
const MAX_NOTE_LINES = 25;
const MAX_NOTE_CHARS = 2000;
const AUTO_NOTE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const NOT_TYPED_RE =
  /^\s*(?:<(?:task-notification|local-command-[a-z]+|bash-(?:input|stdout|stderr)|system-reminder)\b|\[Request interrupted by user)/;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function safeSingleLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function cleanAndTruncate(text, maxChars, redactSecrets) {
  const redacted = redactSecrets(String(text || ""));
  const single = safeSingleLine(redacted);
  if (single.length <= maxChars) return single;
  return single.slice(0, Math.max(0, maxChars - 3)) + "...";
}

function readTextIfFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function findGitDirs(startDir) {
  let cur = path.resolve(startDir);
  for (;;) {
    const dotGit = path.join(cur, ".git");
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        return { gitDir: dotGit, commonDir: dotGit };
      }
      if (stat.isFile()) {
        const content = fs.readFileSync(dotGit, "utf8");
        const match = content.match(/^gitdir:\s*(.+)$/m);
        if (!match) return null;
        const gitDir = path.resolve(cur, match[1].trim());
        const commonText = readTextIfFile(path.join(gitDir, "commondir"));
        const commonDir = commonText ? path.resolve(gitDir, commonText.trim()) : gitDir;
        return { gitDir, commonDir };
      }
    } catch {
      // keep walking up
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function lookupPackedRef(dir, refName) {
  const packed = readTextIfFile(path.join(dir, "packed-refs"));
  if (!packed) return null;
  const lines = packed.split(/\r?\n/);
  for (const line of lines) {
    if (!line || line[0] === "#" || line[0] === "^") continue;
    const spaceIdx = line.indexOf(" ");
    if (spaceIdx === -1) continue;
    const sha = line.slice(0, spaceIdx).trim();
    const name = line.slice(spaceIdx + 1).trim();
    if (name === refName && /^[0-9a-f]{7,40}$/i.test(sha)) {
      return sha;
    }
  }
  return null;
}

function readGitPosition(projectRoot) {
  const dirs = findGitDirs(projectRoot);
  if (!dirs) return null;
  const { gitDir, commonDir } = dirs;

  const headRaw = readTextIfFile(path.join(gitDir, "HEAD"));
  if (!headRaw) return null;
  const head = headRaw.trim();
  if (!head) return null;

  if (head.startsWith("ref:")) {
    const refName = head.slice(4).trim();
    if (!refName || refName.includes("\0") || refName.includes("..") || path.isAbsolute(refName)) {
      return null;
    }
    const branch = refName.startsWith("refs/heads/")
      ? refName.slice("refs/heads/".length)
      : refName;
    const refParts = refName.split("/");

    let sha = readTextIfFile(path.join(gitDir, ...refParts));
    if (sha) sha = sha.trim();
    if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha)) {
      const commonLoose = readTextIfFile(path.join(commonDir, ...refParts));
      if (commonLoose) sha = commonLoose.trim();
    }
    if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha)) {
      sha = lookupPackedRef(gitDir, refName) || lookupPackedRef(commonDir, refName);
    }

    const shortSha = sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : null;
    return { branch: safeSingleLine(branch), sha: shortSha };
  }

  if (/^[0-9a-f]{7,40}$/i.test(head)) {
    return { branch: "detached", sha: head.slice(0, 7) };
  }
  return null;
}

function readTranscriptTail(filePath) {
  if (!filePath || typeof filePath !== "string") return [];
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0) return [];
    const start = Math.max(0, stat.size - MAX_TAIL_BYTES);
    const readLen = stat.size - start;
    const buf = Buffer.allocUnsafe(readLen);
    let offset = 0;
    while (offset < readLen) {
      const bytesRead = fs.readSync(fd, buf, offset, readLen - offset, start + offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    const slice = offset === readLen ? buf : buf.subarray(0, offset);
    let textStart = 0;
    if (start > 0) {
      const firstNl = slice.indexOf(0x0a);
      if (firstNl === -1) return [];
      textStart = firstNl + 1;
    }
    return slice.subarray(textStart).toString("utf8").split(/\r?\n/);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function parseTimestampMs(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const ts = typeof raw === "number" ? raw : Date.parse(raw);
  return Number.isFinite(ts) ? ts : null;
}

function extractUserText(content) {
  if (typeof content === "string") {
    return content.trim() ? content : null;
  }
  if (!Array.isArray(content)) return null;
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "tool_result") return null;
    if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
      parts.push(block.text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

// Claude Code stores notifications, command output and summaries as user messages too.
function typedRequest(entry, text) {
  const kind = entry.origin && entry.origin.kind;
  if ((kind && kind !== "human") || entry.isCompactSummary === true || NOT_TYPED_RE.test(text)) return null;
  if (!/^\s*<command-(?:name|message)>/.test(text)) return text;
  const name = /<command-name>([^<]*)<\/command-name>/.exec(text);
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
  return name && args && args[1].trim() ? `${name[1].trim()} ${args[1].trim()}` : null;
}

function toDisplayFilePath(rawPath, projectRoot) {
  const abs = path.resolve(projectRoot, rawPath);
  const rel = path.relative(projectRoot, abs);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join("/");
  }
  return rawPath;
}

function parseTranscript(lines, config, isInsideDir) {
  const requests = [];
  const editedFiles = [];
  let lastEditOutsideTs = null;
  let lastRequestTs = null;
  let lastReply = null;

  for (const rawLine of lines) {
    if (!rawLine || rawLine.trim().length === 0) continue;
    let entry;
    try {
      entry = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (entry.isSidechain === true || entry.isMeta === true) continue;

    const ts = parseTimestampMs(entry.timestamp);
    const msg = entry.message;
    if (!msg || typeof msg !== "object") continue;

    if (entry.type === "user") {
      const raw = extractUserText(msg.content);
      const text = raw && typedRequest(entry, raw);
      if (!text) continue;
      requests.push(text);
      if (ts !== null && (lastRequestTs === null || ts > lastRequestTs)) {
        lastRequestTs = ts;
      }
      continue;
    }

    if (entry.type === "assistant") {
      const content = msg.content;
      if (typeof content === "string" && content.trim()) {
        lastReply = content;
        continue;
      }
      if (!Array.isArray(content)) continue;
      const textParts = [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          textParts.push(block.text);
        } else if (block.type === "tool_use" && EDIT_TOOLS.has(block.name)) {
          const input = block.input;
          if (!input || typeof input !== "object") continue;
          const filePath = input.file_path || input.notebook_path || input.path;
          if (typeof filePath !== "string" || !filePath.trim()) continue;
          const absPath = path.resolve(config.projectRoot, filePath.trim());
          if (!isInsideDir(absPath, config.handoffAbsDir)) {
            if (ts !== null && (lastEditOutsideTs === null || ts > lastEditOutsideTs)) {
              lastEditOutsideTs = ts;
            }
            const display = toDisplayFilePath(filePath.trim(), config.projectRoot);
            const existingIdx = editedFiles.indexOf(display);
            if (existingIdx !== -1) editedFiles.splice(existingIdx, 1);
            editedFiles.push(display);
          }
        }
      }
      if (textParts.length > 0) {
        lastReply = textParts.join("\n");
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

function getRealNoteMtimeMs(resolveCurrentPointer, config) {
  try {
    const ptr = resolveCurrentPointer(config);
    if (!ptr.exists || !ptr.path) return null;
    return fs.statSync(ptr.path).mtimeMs;
  } catch {
    return null;
  }
}

function formatReason(data) {
  const event = typeof data.hook_event_name === "string" ? safeSingleLine(data.hook_event_name) : "SessionEnd";
  if (event === "PreCompact") {
    const trigger = typeof data.trigger === "string" ? safeSingleLine(data.trigger) : "unknown";
    return `PreCompact: ${trigger || "unknown"}`;
  }
  const reason = typeof data.reason === "string" ? safeSingleLine(data.reason) : "";
  return reason ? `${event}: ${reason}` : event;
}

function buildNote({ reason, gitPos, summary, redactSecrets }) {
  const lines = [];
  const nowIso = new Date().toISOString();
  const reasonText = typeof reason === "string" ? reason : "SessionEnd";
  const cleanReason = cleanAndTruncate(reasonText, 80, redactSecrets);
  lines.push(`Auto-saved: ${nowIso} (${cleanReason})`);

  if (gitPos && gitPos.branch) {
    const branch = cleanAndTruncate(gitPos.branch, 100, redactSecrets);
    if (gitPos.sha) {
      lines.push(`Position: branch \`${branch}\` at \`${gitPos.sha}\``);
    } else {
      lines.push(`Position: branch \`${branch}\``);
    }
  }

  const recentFiles = summary.editedFiles.slice(-MAX_FILES);
  if (recentFiles.length > 0) {
    lines.push("Files edited:");
    for (const f of recentFiles) {
      lines.push(`- ${cleanAndTruncate(f, MAX_FILE_CHARS, redactSecrets)}`);
    }
  }

  const recentRequests = summary.requests.slice(-MAX_REQUESTS);
  if (recentRequests.length > 0) {
    lines.push("Last requests:");
    for (const req of recentRequests) {
      lines.push(`- ${cleanAndTruncate(req, MAX_REQUEST_CHARS, redactSecrets)}`);
    }
  }

  if (summary.lastReply) {
    lines.push("Last reply:");
    lines.push(cleanAndTruncate(summary.lastReply, MAX_REPLY_CHARS, redactSecrets));
  }

  let out = lines.slice(0, MAX_NOTE_LINES).join("\n") + "\n";
  if (out.length > MAX_NOTE_CHARS) {
    out = out.slice(0, MAX_NOTE_CHARS - 4) + "...\n";
  }
  return out;
}

function pruneOldAutoNotes(autoDir, now = Date.now()) {
  let entries;
  try {
    entries = fs.readdirSync(autoDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name.endsWith(".md") && !name.includes(".tmp-")) continue;
    const full = path.join(autoDir, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      if (now - stat.mtimeMs > AUTO_NOTE_TTL_MS) {
        fs.unlinkSync(full);
      }
    } catch {}
  }
}

function writeAtomic(autoDir, destPath, content) {
  fs.mkdirSync(autoDir, { recursive: true, mode: 0o700 });
  const tmpName = `.${path.basename(destPath)}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const tmpPath = path.join(autoDir, tmpName);
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {}
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

function decide(event, { env = process.env, readSummary } = {}) {
  const {
    isHeadless,
    isInsideDir,
    loadConfig,
    resolveAutoDir,
    resolveAutoNotePath,
    resolveCurrentPointer,
  } = require("../skills/handoff/scripts/handoff-config");
  const { redactSecrets } = require("../skills/handoff/scripts/check-note");

  if (!event || typeof event !== "object" || Array.isArray(event)) return null;
  if (event.isHeadless || isHeadless(env)) return null;

  const config = loadConfig({ cwd: event.cwd, env });
  if (!config.enabled || !config.autoSave) return null;

  let rawSummary;
  if (readSummary) {
    rawSummary = readSummary(event.transcript, config, event);
  } else {
    const lines = readTranscriptTail(event.transcript);
    if (lines.length === 0) return null;
    rawSummary = parseTranscript(lines, config, isInsideDir);
  }
  if (!rawSummary || typeof rawSummary !== "object") return null;

  const summary = {
    requests: Array.isArray(rawSummary.requests) ? rawSummary.requests : [],
    editedFiles: Array.isArray(rawSummary.editedFiles) ? rawSummary.editedFiles : [],
    lastReply: typeof rawSummary.lastReply === "string" ? rawSummary.lastReply : null,
    lastEditOutsideTs: Number.isFinite(rawSummary.lastEditOutsideTs) ? rawSummary.lastEditOutsideTs : null,
    lastRequestTs: Number.isFinite(rawSummary.lastRequestTs) ? rawSummary.lastRequestTs : null,
  };

  if (summary.editedFiles.length === 0 && summary.requests.length < MAX_REQUESTS) {
    return null;
  }

  const realNoteMtimeMs = getRealNoteMtimeMs(resolveCurrentPointer, config);
  if (realNoteMtimeMs !== null) {
    const compareTs = summary.editedFiles.length > 0 ? summary.lastEditOutsideTs : summary.lastRequestTs;
    if (compareTs !== null && realNoteMtimeMs > compareTs) {
      return null;
    }
  }

  const gitPos = readGitPosition(config.projectRoot);
  const content = buildNote({ reason: event.reason, gitPos, summary, redactSecrets });
  const autoDir = resolveAutoDir(env);
  const destPath = resolveAutoNotePath(config.projectRoot, env);

  writeAtomic(autoDir, destPath, content);
  pruneOldAutoNotes(autoDir);
  return null;
}

function main() {
  let raw = "";
  process.stdin.on("error", () => process.exit(0));
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    try {
      let data;
      try {
        data = JSON.parse(raw || "{}");
      } catch {
        process.exit(0);
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) process.exit(0);
      const event = {
        kind: "save",
        sessionId: data.session_id,
        transcript: data.transcript_path,
        cwd: data.cwd,
        isSubagent: Boolean(data.agent_id),
        reason: formatReason(data),
      };
      decide(event, { env: process.env });
    } catch {
      // Fail open: print nothing and never fail the session.
    }
    process.exit(0);
  });
}

if (require.main === module) {
  main();
}

module.exports = { decide, buildNote, parseTranscript, readTranscriptTail, toDisplayFilePath };
