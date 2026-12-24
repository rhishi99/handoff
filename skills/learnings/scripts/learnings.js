#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

// Resolve sibling handoff skill script so copied installs (skills/handoff-learnings) work without scripts/.
const { redactSecrets } = require(path.join(
  __dirname,
  "..",
  "..",
  "handoff",
  "scripts",
  "check-note.js"
));

const DEFAULT_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_EXAMPLE_CHARS = 200;
const MAX_GROUPS = 20;
const MIN_FAILURES = 3;
const MIN_FAILURE_SESSIONS = 2;
const MIN_SEQ_LEN = 3;
const MAX_SEQ_LEN = 12;
const MIN_SEQ_SESSIONS = 3;
const CANDIDATE_FIX_WINDOW = 3;

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const SEARCH_OR_DIFF_PROGRAMS = new Set(["grep", "rg", "diff", "test"]);
const TRIVIAL_PROGRAMS = new Set(["ls", "cd", "cat", "pwd", "echo"]);

const USER_DECLINED_RE =
  /(?:the )?user doesn't want to proceed|user declined|user rejected|rejected by user|request interrupted by user|interrupted by user|aborted by (?:the )?user|cancell?ed by (?:the )?user/i;

const BLOCKED_RE =
  /pretooluse\b[^\n]*(?:block|deny|denied|error)|blocked by\b|hook\s+(?:blocked|denied|error)|has been denied|denied by\b|permission[^\n]*denied|command(?: is| was)? blocked|session length limit|override length/i;

const TIMEOUT_RE =
  /\btimed out\b|\btimeout\b|\betimedout\b|deadline exceeded|command exceeded|killed after \d+/i;

const USAGE_RE =
  /\bunknown (?:option|flag|argument)\b|\bunrecognized (?:option|flag|argument|arguments)\b|\binvalid (?:option|flag|argument)\b|\bmissing (?:required )?argument\b|\btoo many arguments\b|\btoo few arguments\b|\bexpected argument\b|\bbad flag\b|flag provided but not defined|\busage:\s|\bsyntax error\b|\bunexpected (?:token|argument)\b|requires an argument|parameter cannot be found|cannot bind parameter|named parameter/i;

const NOT_FOUND_RE =
  /\bcommand not found\b|not recognized as an internal or external command|not recognized as the name of a cmdlet|\bis not recognized\b|commandnotfoundexception|\bexecutable not found\b|\bunknown command\b|\bno such command\b/i;

const PATH_RE =
  /\bno such file or directory\b|cannot find (?:the )?path|path does not exist|\benoent\b|\benotdir\b|\beisdir\b|\bfile not found\b|\bdirectory not found\b|\binvalid path\b|illegal characters in path|\bpath not found\b|objectnotfound|itemnotfoundexception/i;

const EXIT_CODE_LINE_RE =
  /^\s*(?:error:\s*)?(?:command failed with )?(?:exit(?:ed with)? (?:code|status)|status)[: ]+(\d+)\s*$/i;

const EXPECTED_DIFF_ERROR_RE =
  /\b(?:no such file|permission denied|invalid option|unknown option|unrecognized option|unrecognized argument|command not found|not recognized|syntax error|fatal:|usage:|cannot access|cannot open|failed to|error:)\b|^(?:grep|rg|diff|test):\s/im;

const TEST_RUNNER_DIRECT = new Set([
  "pytest",
  "jest",
  "vitest",
  "mocha",
  "ava",
  "tap",
  "rspec",
  "phpunit",
  "tox",
  "nox",
  "ctest",
  "bats",
  "playwright",
  "cypress",
]);

const TEST_RUNNER_CMD_RE =
  /^(?:node\s+(?:--test|-t)\b|(?:npm|pnpm|yarn)\s+(?:t|test|run\s+test\S*)\b|bun\s+test\b|npx\s+(?:jest|vitest|mocha|pytest|playwright|cypress|ava|tap|uvu)\b|(?:cargo|go|dotnet|deno|swift|flutter|dart|mix)\s+test\b|zig\s+build\s+test\b|(?:python3?|py)\s+-m\s+(?:pytest|unittest)\b|(?:\.\/)?gradlew?\s+test\b|mvn\s+test\b|bundle\s+exec\s+rspec\b|composer\s+test\b|make\s+(?:test|check)\b)/i;

const TEST_FAILURE_OUTPUT_RE =
  /(?:[ℹ#]\s*fail\s+[1-9]\d*|^\s*not ok\s+\d+|\btests?:\s+[^\n]*[1-9]\d*\s+failed\b|\btest files?\s+[^\n]*[1-9]\d*\s+failed\b|\b[1-9]\d*\s+failed\b|\b[1-9]\d*\s+failing\b|={2,}\s*failures\s*={2,}|={2,}\s*short test summary info\s*={2,}|^--- fail:|^fail\s+\S+|test result:\s+failed\.|failed\s*\((?:failures|errors)=[1-9]\d*|\b[1-9]\d*\s+examples?,\s+[1-9]\d*\s+failures?\b|failed!\s+-\s+failed:\s+[1-9]\d*|tests run:\s+\d+,\s+failures:\s+[1-9]\d*)/im;

function printHelp() {
  console.log(
    [
      "Usage: handoff learnings scan [options]",
      "",
      "Scans local Claude Code transcripts read-only for repeated command failures",
      "and repeated command sequences. No network calls and no model calls.",
      "",
      "Options:",
      "  --days <N>      Window in days (default: 30)",
      "  --dir <path>    Override transcript projects folder",
      "  --json          Print results as JSON",
      "  -h, --help      Show this help message",
    ].join("\n")
  );
}

function parsePositiveInt(raw) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  return n;
}

function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    return { command: "help", opts: {} };
  }

  const command = argv[0];
  if (command !== "scan") {
    return { error: `Unknown learnings command: ${command}. Run with --help for usage.` };
  }

  const opts = {
    days: DEFAULT_DAYS,
    dir: null,
    json: false,
  };

  function readFlagValue(flag, inlineValue, index) {
    if (inlineValue !== undefined) {
      if (inlineValue.length === 0) return { error: `Missing value for ${flag}.` };
      return { value: inlineValue, nextIndex: index };
    }
    if (index + 1 >= argv.length) return { error: `Missing value for ${flag}.` };
    return { value: argv[index + 1], nextIndex: index + 1 };
  }

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      return { command: "help", opts };
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const inlineValue = eqIdx === -1 ? undefined : arg.slice(eqIdx + 1);

    if (flag === "--days") {
      const res = readFlagValue(flag, inlineValue, i);
      if (res.error) return { error: res.error };
      const days = parsePositiveInt(res.value);
      if (days === null) {
        return { error: "Invalid value for --days (expected a positive whole number)." };
      }
      opts.days = days;
      i = res.nextIndex;
    } else if (flag === "--dir") {
      const res = readFlagValue(flag, inlineValue, i);
      if (res.error) return { error: res.error };
      opts.dir = path.resolve(res.value);
      i = res.nextIndex;
    } else {
      return { error: "Unknown option. Run with --help for usage." };
    }
  }

  return { command, opts };
}

function resolveConfigBase(env = process.env) {
  const cfgDir =
    env && typeof env.CLAUDE_CONFIG_DIR === "string"
      ? env.CLAUDE_CONFIG_DIR.trim()
      : "";
  return cfgDir ? path.resolve(cfgDir) : path.join(os.homedir(), ".claude");
}

function resolveProjectsDir(opts, env = process.env) {
  if (opts && opts.dir) return opts.dir;
  return path.join(resolveConfigBase(env), "projects");
}

function resolveLessonsDir(env = process.env) {
  return path.join(resolveConfigBase(env), "handoff", "lessons");
}

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function findTranscriptFiles(rootDir, cutoffMs) {
  const files = [];

  function walk(dir, relParts) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareLex(a.name, b.name));

    for (const entry of entries) {
      const name = entry.name;
      const fullPath = path.join(dir, name);
      if (entry.isDirectory()) {
        if (name.toLowerCase() === "subagents") continue;
        walk(fullPath, relParts.concat(name));
      } else if (entry.isFile() && name.toLowerCase().endsWith(".jsonl")) {
        if (relParts.some((p) => p.toLowerCase() === "subagents")) continue;
        let stat;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          continue;
        }
        if (cutoffMs !== null && stat.mtimeMs < cutoffMs) continue;
        files.push({ path: fullPath, mtimeMs: stat.mtimeMs });
      }
    }
  }

  walk(rootDir, []);
  return files;
}

function parseTimestampMs(raw) {
  if (typeof raw === "string" && raw.length > 0) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return null;
}

function extractResultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (typeof block.text === "string" && block.text.length > 0) {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

function sanitizeControlChars(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
    } else if (code >= 0x20 && code !== 0x7f) {
      out += text[i];
    }
  }
  return out;
}

function redactAndTruncate(text, maxChars = MAX_EXAMPLE_CHARS) {
  const redacted = redactSecrets(String(text || ""));
  const single = sanitizeControlChars(redacted).replace(/\s+/g, " ").trim();
  if (single.length <= maxChars) return single;
  return single.slice(0, Math.max(0, maxChars - 3)) + "...";
}

function stripLeadingEnvAssignments(command) {
  let s = String(command || "").trim();
  for (;;) {
    const m = s.match(/^[A-Za-z_][A-Za-z0-9_]*=(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s]+)\s+/);
    if (!m) break;
    s = s.slice(m[0].length);
  }
  return s;
}

function extractFirstToken(text) {
  const s = text.trim();
  if (!s) return { token: "", rest: "" };
  const quote = s[0];
  if (quote === '"' || quote === "'") {
    let i = 1;
    while (i < s.length) {
      if (quote === '"' && s[i] === "\\") {
        i += 2;
        continue;
      }
      if (s[i] === quote) {
        return { token: s.slice(1, i), rest: s.slice(i + 1) };
      }
      i += 1;
    }
    return { token: s.slice(1), rest: "" };
  }
  const spaceIdx = s.search(/\s/);
  if (spaceIdx === -1) return { token: s, rest: "" };
  return { token: s.slice(0, spaceIdx), rest: s.slice(spaceIdx) };
}

function extractProgram(command) {
  const stripped = stripLeadingEnvAssignments(command);
  const { token } = extractFirstToken(stripped);
  if (!token) return "unknown";
  const parts = token.split(/[\\/]/);
  let base = parts[parts.length - 1] || token;
  base = base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, "");
  if (base === "[") return "test";
  return base || "unknown";
}

function normalizeCommandShape(command) {
  const redacted = redactSecrets(String(command || ""));
  const single = sanitizeControlChars(redacted).replace(/\s+/g, " ").trim();
  if (!single) return "unknown";

  const stripped = stripLeadingEnvAssignments(single);
  const { token, rest } = extractFirstToken(stripped);
  const program = extractProgram(single);

  let args = rest || "";
  // Replace quoted text first so spaces/paths/numbers inside quotes collapse cleanly.
  args = args.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "<str>");
  // Replace Windows drive paths.
  args = args.replace(/[A-Za-z]:[\\/][^\s"'<>|;&)]*/g, "<path>");
  // Replace URLs.
  args = args.replace(/https?:\/\/[^\s"'<>|;&)]+/gi, "<str>");
  // Replace home, absolute POSIX, relative dot, and slash/backslash paths.
  args = args.replace(/(^|[\s=])~[\\/][^\s"'<>|;&)]*/g, "$1<path>");
  args = args.replace(/(^|[\s=])\.{1,2}[\\/][^\s"'<>|;&)]*/g, "$1<path>");
  args = args.replace(/(^|[\s=])\/[A-Za-z0-9._-]+(?:\/[^\s"'<>|;&)]*)*/g, "$1<path>");
  args = args.replace(/(^|[\s=])[A-Za-z0-9._-]+(?:[\\/][A-Za-z0-9._-]+)+/g, "$1<path>");
  // Replace standalone numbers and numbers after '='.
  args = args.replace(/=\d+(?:\.\d+)?(?=\s|$|[;&|)])/g, "=<num>");
  args = args.replace(/\b\d+(?:\.\d+)?\b/g, "<num>");

  const normArgs = args.replace(/\s+/g, " ").trim();
  if (!normArgs) return token ? program : "unknown";
  return `${program} ${normArgs}`;
}

function parseExitCode(output) {
  const lines = String(output || "").split(/\r?\n/);
  let code = null;
  const remaining = [];

  for (const line of lines) {
    const m = line.match(EXIT_CODE_LINE_RE);
    if (m && code === null) {
      code = Number(m[1]);
      continue;
    }
    remaining.push(line);
  }

  return { exitCode: code, remainingText: remaining.join("\n").trim() };
}

function isUserDeclinedOrInterrupted(output) {
  return USER_DECLINED_RE.test(output);
}

function isBlockedError(output) {
  return BLOCKED_RE.test(output);
}

function isTestRunnerCommand(program, command) {
  if (TEST_RUNNER_DIRECT.has(program)) return true;
  const stripped = stripLeadingEnvAssignments(command).trim();
  return TEST_RUNNER_CMD_RE.test(stripped);
}

function isExpectedFailure(program, command, output) {
  const { exitCode, remainingText } = parseExitCode(output);

  if (SEARCH_OR_DIFF_PROGRAMS.has(program) && exitCode === 1) {
    if (program === "diff") {
      if (!EXPECTED_DIFF_ERROR_RE.test(remainingText)) return true;
    } else if (remainingText.length === 0) {
      return true;
    }
  }

  if (isTestRunnerCommand(program, command) && TEST_FAILURE_OUTPUT_RE.test(output)) {
    return true;
  }

  return false;
}

function classifyErrorKind(output) {
  if (BLOCKED_RE.test(output)) return "blocked";
  if (TIMEOUT_RE.test(output)) return "timeout";
  if (USAGE_RE.test(output)) return "usage";
  if (NOT_FOUND_RE.test(output)) return "not-found";
  if (PATH_RE.test(output)) return "path";
  return "other";
}

function isTrivialShape(shape) {
  const { token } = extractFirstToken(shape);
  if (TRIVIAL_PROGRAMS.has(token)) return true;
  if (/^git status(?:\s+-[A-Za-z-]+)*$/.test(shape)) return true;
  return false;
}

function shortHash(input) {
  return crypto.createHash("sha256").update(input).digest("hex").slice(0, 12);
}

function streamTranscriptFile(fileInfo, fileIndex, sessionsMap, globalOrderRef) {
  return new Promise((resolve) => {
    let done = false;
    let stream;
    let rl;

    function finish() {
      if (done) return;
      done = true;
      resolve();
    }

    try {
      stream = fs.createReadStream(fileInfo.path, { encoding: "utf8", flags: "r" });
    } catch {
      finish();
      return;
    }

    rl = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });

    stream.on("error", () => {
      try {
        rl.close();
      } catch {}
      try {
        stream.destroy();
      } catch {}
      finish();
    });

    rl.on("error", () => {
      try {
        stream.destroy();
      } catch {}
      finish();
    });

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let d;
      try {
        d = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!d || typeof d !== "object" || Array.isArray(d)) return;
      if (d.isSidechain) return;

      const msg = d.message;
      if (!msg || typeof msg !== "object" || !Array.isArray(msg.content)) return;

      const sessionKey =
        typeof d.sessionId === "string" && d.sessionId.length > 0
          ? `s:${d.sessionId}`
          : `f:${fileIndex}`;

      let session = sessionsMap.get(sessionKey);
      if (!session) {
        session = {
          key: sessionKey,
          calls: [],
          callsById: new Map(),
          resultsById: new Map(),
        };
        sessionsMap.set(sessionKey, session);
      }

      const ts = parseTimestampMs(d.timestamp) ?? fileInfo.mtimeMs;

      if (d.type === "assistant") {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          if (block.type !== "tool_use" || !SHELL_TOOLS.has(block.name)) continue;
          const input = block.input;
          if (!input || typeof input !== "object") continue;
          const command = typeof input.command === "string" ? input.command : "";
          if (!command.trim()) continue;

          const id = typeof block.id === "string" && block.id.length > 0 ? block.id : null;
          if (id !== null && session.callsById.has(id)) continue;

          const call = {
            id,
            sessionKey,
            tool: block.name,
            command,
            timestampMs: ts,
            order: globalOrderRef.value++,
            hasResult: false,
            isError: false,
            output: "",
          };
          session.calls.push(call);
          if (id !== null) session.callsById.set(id, call);
        }
      } else if (d.type === "user") {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          if (block.type !== "tool_result") continue;
          const toolUseId =
            typeof block.tool_use_id === "string" && block.tool_use_id.length > 0
              ? block.tool_use_id
              : null;
          if (!toolUseId) continue;
          const existing = session.resultsById.get(toolUseId);
          const isError = block.is_error === true;
          const output = extractResultText(block.content);
          if (!existing || (!existing.isError && isError)) {
            session.resultsById.set(toolUseId, {
              isError,
              output,
              timestampMs: ts,
            });
          }
        }
      }
    });

    rl.on("close", finish);
  });
}

function deduplicateSessions(sessionsMap) {
  // Attach results within each session first, then also build a fallback map for split files.
  const globalResults = new Map();
  for (const session of sessionsMap.values()) {
    for (const [id, res] of session.resultsById.entries()) {
      if (!globalResults.has(id)) {
        globalResults.set(id, res);
      }
    }
  }

  const seenIds = new Set();
  const deduped = [];

  for (const session of sessionsMap.values()) {
    const calls = [];
    for (const call of session.calls) {
      if (call.id !== null) {
        if (seenIds.has(call.id)) continue;
        seenIds.add(call.id);
        const res = session.resultsById.get(call.id) || globalResults.get(call.id);
        if (res) {
          call.hasResult = true;
          call.isError = res.isError;
          call.output = res.output;
          if (res.timestampMs !== null && res.timestampMs > call.timestampMs) {
            call.lastSeenMs = res.timestampMs;
          }
        }
      }
      if (!call.lastSeenMs) call.lastSeenMs = call.timestampMs;
      call.program = extractProgram(call.command);
      call.shape = normalizeCommandShape(call.command);
      calls.push(call);
    }

    if (calls.length > 0) {
      calls.sort((a, b) => a.timestampMs - b.timestampMs || a.order - b.order);
      deduped.push({ key: session.key, calls });
    }
  }

  return deduped;
}

function formatDateIso(ms) {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

function findFailureGroups(sessions) {
  const groups = new Map();

  for (const session of sessions) {
    const calls = session.calls;
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      if (!call.hasResult || !call.isError) continue;

      const output = call.output || "";
      if (isUserDeclinedOrInterrupted(output)) continue;

      const blocked = isBlockedError(output);
      if (!blocked && isExpectedFailure(call.program, call.command, output)) continue;

      const kind = blocked ? "blocked" : classifyErrorKind(output);
      const id = shortHash(`${call.program}\0${kind}\0${call.shape}`);

      let candidateFix = null;
      const limit = Math.min(calls.length, i + 1 + CANDIDATE_FIX_WINDOW);
      for (let j = i + 1; j < limit; j++) {
        const next = calls[j];
        if (next.program === call.program && next.hasResult && !next.isError) {
          candidateFix = redactAndTruncate(next.command, MAX_EXAMPLE_CHARS);
          break;
        }
      }

      let group = groups.get(id);
      if (!group) {
        group = {
          type: "failure",
          id,
          program: call.program,
          kind,
          shape: call.shape,
          count: 0,
          sessionSet: new Set(),
          lastSeenMs: 0,
          example: redactAndTruncate(call.command, MAX_EXAMPLE_CHARS),
          candidateFix: candidateFix,
        };
        groups.set(id, group);
      }

      group.count += 1;
      group.sessionSet.add(session.key);
      if (call.lastSeenMs > group.lastSeenMs) {
        group.lastSeenMs = call.lastSeenMs;
      }
      if (!group.candidateFix && candidateFix) {
        group.candidateFix = candidateFix;
      }
    }
  }

  const out = [];
  for (const g of groups.values()) {
    if (g.count < MIN_FAILURES || g.sessionSet.size < MIN_FAILURE_SESSIONS) continue;
    out.push({
      type: "failure",
      id: g.id,
      program: g.program,
      kind: g.kind,
      shape: g.shape,
      count: g.count,
      sessions: g.sessionSet.size,
      lastSeen: formatDateIso(g.lastSeenMs),
      example: g.example,
      candidateFix: g.candidateFix,
    });
  }
  return out;
}

function isContiguousSubarray(needle, haystack) {
  if (needle.length >= haystack.length) return false;
  const maxStart = haystack.length - needle.length;
  for (let i = 0; i <= maxStart; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function findRepeatedSequences(sessions) {
  const sessionShapes = sessions.map((s) => s.calls.map((c) => c.shape));
  const sessionTimes = sessions.map((s) => s.calls.map((c) => c.lastSeenMs));

  const seqKey = (arr) => arr.join("\0");

  // Step 1: seed with frequent 3-grams (present in >= MIN_SEQ_SESSIONS distinct sessions).
  let current = new Map();
  for (let s = 0; s < sessionShapes.length; s++) {
    const shapes = sessionShapes[s];
    if (shapes.length < MIN_SEQ_LEN) continue;
    for (let pos = 0; pos <= shapes.length - MIN_SEQ_LEN; pos++) {
      const slice = shapes.slice(pos, pos + MIN_SEQ_LEN);
      const key = seqKey(slice);
      let entry = current.get(key);
      if (!entry) {
        entry = { shapes: slice, occ: [], sessionSet: new Set() };
        current.set(key, entry);
      }
      entry.occ.push({ s, pos });
      entry.sessionSet.add(s);
    }
  }

  const allFrequent = [];
  for (const entry of current.values()) {
    if (entry.sessionSet.size >= MIN_SEQ_SESSIONS) {
      allFrequent.push(entry);
    }
  }

  // Step 2: extend frequent k-grams to (k+1)-grams up to MAX_SEQ_LEN.
  let level = allFrequent;
  for (let k = MIN_SEQ_LEN + 1; k <= MAX_SEQ_LEN && level.length > 0; k++) {
    const nextMap = new Map();
    for (const entry of level) {
      for (const { s, pos } of entry.occ) {
        const nextIdx = pos + k - 1;
        if (nextIdx >= sessionShapes[s].length) continue;
        const nextShape = sessionShapes[s][nextIdx];
        const key = `${seqKey(entry.shapes)}\0${nextShape}`;
        let nextEntry = nextMap.get(key);
        if (!nextEntry) {
          nextEntry = {
            shapes: entry.shapes.concat(nextShape),
            occ: [],
            sessionSet: new Set(),
          };
          nextMap.set(key, nextEntry);
        }
        nextEntry.occ.push({ s, pos });
        nextEntry.sessionSet.add(s);
      }
    }

    level = [];
    for (const entry of nextMap.values()) {
      if (entry.sessionSet.size >= MIN_SEQ_SESSIONS) {
        level.push(entry);
        allFrequent.push(entry);
      }
    }
  }

  // Step 3: ignore sequences made only of trivial commands.
  const nonTrivial = allFrequent.filter((entry) => !entry.shapes.every(isTrivialShape));

  // Step 4: keep only the longest sequence when one contains another.
  nonTrivial.sort(
    (a, b) =>
      b.shapes.length - a.shapes.length ||
      b.sessionSet.size - a.sessionSet.size ||
      compareLex(seqKey(a.shapes), seqKey(b.shapes))
  );

  const kept = [];
  for (const candidate of nonTrivial) {
    let contained = false;
    for (const existing of kept) {
      if (isContiguousSubarray(candidate.shapes, existing.shapes)) {
        contained = true;
        break;
      }
    }
    if (!contained) {
      kept.push(candidate);
    }
  }

  return kept.map((entry) => {
    let lastSeenMs = 0;
    for (const { s, pos } of entry.occ) {
      const endIdx = pos + entry.shapes.length - 1;
      const ms = sessionTimes[s][endIdx] || 0;
      if (ms > lastSeenMs) lastSeenMs = ms;
    }
    const id = shortHash(`seq\0${seqKey(entry.shapes)}`);
    const example = redactAndTruncate(entry.shapes.join(" -> "), MAX_EXAMPLE_CHARS);
    return {
      type: "sequence",
      id,
      shapes: entry.shapes,
      count: entry.occ.length,
      sessions: entry.sessionSet.size,
      lastSeen: formatDateIso(lastSeenMs),
      example,
      candidateFix: null,
    };
  });
}

function updateStateLastScan(env, nowIso) {
  const lessonsDir = resolveLessonsDir(env);
  const statePath = path.join(lessonsDir, "state.json");
  let state = {
    version: 1,
    lastScanAt: nowIso,
    accepted: [],
    rejected: [],
  };

  if (fs.existsSync(statePath)) {
    let raw;
    try {
      raw = fs.readFileSync(statePath, "utf8");
    } catch {
      return { warning: `Could not read ${statePath}; leaving it unchanged.` };
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { warning: `Invalid JSON in ${statePath}; leaving it unchanged.` };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { warning: `Invalid format in ${statePath}; leaving it unchanged.` };
    }
    state = { ...parsed, lastScanAt: nowIso };
  }

  fs.mkdirSync(lessonsDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(lessonsDir, 0o700);
  } catch {}

  const content = JSON.stringify(state, null, 2) + "\n";
  const tmpName = `.state.json.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const tmpPath = path.join(lessonsDir, tmpName);
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {}
    fs.renameSync(tmpPath, statePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    return { warning: `Could not write ${statePath}: ${err.message}` };
  }

  return { statePath };
}

async function scanLearnings(opts = {}, env = process.env) {
  const days = opts.days || DEFAULT_DAYS;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const cutoffMs = nowMs - days * MS_PER_DAY;
  const rootDir = resolveProjectsDir(opts, env);

  const emptyResult = {
    windowDays: days,
    scannedFiles: 0,
    scannedCalls: 0,
    groups: [],
    sequences: [],
  };

  let rootStat;
  try {
    rootStat = fs.statSync(rootDir);
  } catch {
    return { ...emptyResult, message: "No transcript folder found." };
  }
  if (!rootStat.isDirectory()) {
    return { ...emptyResult, message: "No transcript folder found." };
  }

  const files = findTranscriptFiles(rootDir, cutoffMs);
  const sessionsMap = new Map();
  const globalOrderRef = { value: 0 };

  for (let i = 0; i < files.length; i++) {
    await streamTranscriptFile(files[i], i, sessionsMap, globalOrderRef);
  }

  const sessions = deduplicateSessions(sessionsMap);
  let scannedCalls = 0;
  for (const s of sessions) scannedCalls += s.calls.length;

  const failureGroups = findFailureGroups(sessions);
  const sequenceGroups = findRepeatedSequences(sessions);

  const combined = failureGroups.concat(sequenceGroups);
  combined.sort(
    (a, b) =>
      b.count - a.count ||
      b.sessions - a.sessions ||
      compareLex(b.lastSeen, a.lastSeen) ||
      compareLex(a.id, b.id)
  );
  const capped = combined.slice(0, MAX_GROUPS);

  const groups = capped.filter((item) => item.type === "failure");
  const sequences = capped.filter((item) => item.type === "sequence");

  const result = {
    windowDays: days,
    scannedFiles: files.length,
    scannedCalls,
    groups,
    sequences,
  };
  if (groups.length === 0 && sequences.length === 0) {
    result.message = "No repeated command failures or sequences found.";
  }
  return result;
}

function formatTextReport(data) {
  const lines = [
    `Learnings scan (last ${data.windowDays} days, local only, nothing sent)`,
    `Scanned ${data.scannedFiles} file(s), ${data.scannedCalls} shell command(s).`,
  ];

  if (data.groups.length === 0 && data.sequences.length === 0) {
    lines.push("", data.message || "No repeated command failures or sequences found.");
    return lines.join("\n");
  }

  if (data.groups.length > 0) {
    lines.push("", "Repeated failures:");
    for (const g of data.groups) {
      lines.push(
        `- [${g.id}] ${g.program} (${g.kind}): ${g.count} failures in ${g.sessions} sessions (last seen ${g.lastSeen})`
      );
      lines.push(`  Example: ${g.example}`);
      if (g.candidateFix) {
        lines.push(`  Candidate fix: ${g.candidateFix}`);
      }
    }
  }

  if (data.sequences.length > 0) {
    lines.push("", "Repeated sequences (script candidates):");
    for (const s of data.sequences) {
      lines.push(
        `- [${s.id}] ${s.count} times in ${s.sessions} sessions (last seen ${s.lastSeen})`
      );
      lines.push(`  Sequence: ${s.example}`);
    }
  }

  return lines.join("\n");
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    process.exit(1);
  }
  if (parsed.command === "help") {
    printHelp();
    process.exit(0);
  }

  const data = await scanLearnings(parsed.opts, process.env);
  const stateRes = updateStateLastScan(process.env, new Date().toISOString());
  if (stateRes.warning) {
    console.error(stateRes.warning);
  }

  if (parsed.opts.json) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(formatTextReport(data));
  }
}

if (require.main === module) {
  main().catch(() => {
    console.error("Failed to scan transcripts for learnings.");
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_DAYS,
  MAX_EXAMPLE_CHARS,
  MAX_GROUPS,
  classifyErrorKind,
  extractProgram,
  formatTextReport,
  isBlockedError,
  isExpectedFailure,
  isTrivialShape,
  isUserDeclinedOrInterrupted,
  normalizeCommandShape,
  parseArgs,
  redactAndTruncate,
  resolveLessonsDir,
  resolveProjectsDir,
  scanLearnings,
  updateStateLastScan,
};
