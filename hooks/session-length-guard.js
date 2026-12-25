"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig, loadLogTemplate, isAllowedHandoffPath, formatMessage } = require("../skills/handoff/scripts/handoff-config");

const CHUNK_BYTES = 400000;
const MAX_SCAN_BYTES = 16 * 1024 * 1024;
const STATE_DIR = path.join(os.tmpdir(), "claude-handoff-state");
const STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SIMPLE_SHELL_CMDS = new Set([
  "head", "tail", "ls", "dir", "cut", "wc", "date", "pwd",
  "ps", "kill", "taskkill", "tasklist", "echo", "true",
]);

const SAFE_GIT_SUBCMDS = new Set([
  "status", "diff", "log", "show", "rev-parse", "add", "commit",
  "branch", "worktree", "stash",
]);

const DANGEROUS_GIT_FLAGS = [
  /^-c$/, /^-c=/, /^--exec-path/, /^--upload-pack/, /^--receive-pack/,
  /^--git-dir/, /^--work-tree/, /^--config-env/, /^--paginate/,
  /^--output(=|$)/, /^--ext-diff$/, /^--textconv$/,
];

const SAFE_BRANCH_FLAGS = new Set([
  "-a", "-r", "-v", "-vv", "--show-current", "--list",
]);

function safeSessionId(sid) {
  return String(sid || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128) || "default";
}

function pruneOldState() {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(STATE_DIR)) {
      const full = path.join(STATE_DIR, name);
      try {
        if (now - fs.statSync(full).mtimeMs > STATE_TTL_MS) {
          fs.unlinkSync(full);
        }
      } catch {}
    }
  } catch {}
}

function markAt(n, config) {
  const marks = [config.warnTokens, config.wrapTokens, config.blockTokens];
  return n <= marks.length
    ? marks[n - 1]
    : marks[marks.length - 1] + (n - marks.length) * config.stepTokens;
}

const COMPACT_BOUNDARY = Symbol("COMPACT_BOUNDARY");
const UNKNOWN_TOKENS = Symbol("UNKNOWN_TOKENS");

function inspectTranscriptLine(lineBuf) {
  if (!lineBuf || lineBuf.length === 0) return null;
  const hasBoundary = lineBuf.indexOf('"compact_boundary"') !== -1;
  const hasUsage = lineBuf.indexOf('"usage"') !== -1;
  if (!hasBoundary && !hasUsage) return null;
  try {
    const d = JSON.parse(lineBuf.toString("utf8"));
    if (d && d.type === "system" && d.subtype === "compact_boundary") {
      return COMPACT_BOUNDARY;
    }
    const u = d && d.message && d.message.usage;
    if (!d || d.type !== "assistant" || !u) return null;
    return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  } catch {
    return null;
  }
}

function readTranscriptBackwards(file, inspectLine, { missingValue = 0 } = {}) {
  const size = fs.statSync(file).size;
  if (size <= 0) return missingValue;
  const fd = fs.openSync(file, "r");
  try {
    let pos = size;
    let scanned = 0;
    let carry = Buffer.alloc(0);

    while (pos > 0 && scanned < MAX_SCAN_BYTES) {
      const readLen = Math.min(CHUNK_BYTES, pos);
      pos -= readLen;
      scanned += readLen;

      const chunk = Buffer.alloc(readLen);
      fs.readSync(fd, chunk, 0, readLen, pos);
      const buf = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;

      // Split on raw 0x0A byte so multi-byte UTF-8 sequences are never corrupted.
      let end = buf.length;
      while (end > 0) {
        const nl = buf.lastIndexOf(0x0a, end - 1);
        if (nl === -1) {
          if (pos === 0) {
            const res = inspectLine(buf.subarray(0, end));
            if (res === COMPACT_BOUNDARY) return 0;
            if (res === UNKNOWN_TOKENS) return null;
            if (res !== null) return res;
          } else {
            carry = buf.subarray(0, end);
          }
          break;
        }
        const line = buf.subarray(nl + 1, end);
        const res = inspectLine(line);
        if (res === COMPACT_BOUNDARY) return 0;
        if (res === UNKNOWN_TOKENS) return null;
        if (res !== null) return res;
        end = nl;
        if (end === 0 && pos > 0) carry = Buffer.alloc(0);
      }
      if (pos === 0) break;
    }
    return missingValue;
  } finally {
    fs.closeSync(fd);
  }
}

function lastContextTokens(file) {
  return readTranscriptBackwards(file, inspectTranscriptLine, { missingValue: 0 });
}

// Splits command string into segments on unquoted &&, ||, ;, |, \n.
// Returns null on unmatched quotes or forbidden command/process substitution.
function splitSafeSegments(raw) {
  const segments = [];
  let cur = "";
  let quote = null; // "'" | '"' | null

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = null;
      continue;
    }

    if (quote === '"') {
      if (ch === "\\" && next !== undefined && '"\\$`'.includes(next)) {
        cur += ch + next;
        i++;
        continue;
      }
      if ((ch === "$" && next === "(") || ch === "`") return null;
      cur += ch;
      if (ch === '"') quote = null;
      continue;
    }

    // Outside quotes
    if (ch === "\\" && (next === "'" || next === '"')) return null;
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "`") return null;
    if ((ch === "$" || ch === "@" || ch === "<" || ch === ">") && next === "(") return null;
    if (ch === "{" || ch === "}") return null;

    if (ch === ";" || ch === "\n" || ch === "\r") {
      segments.push(cur.trim());
      cur = "";
      continue;
    }
    if (ch === "|") {
      if (next === "|") i++;
      segments.push(cur.trim());
      cur = "";
      continue;
    }
    if (ch === "&") {
      if (next === "&") {
        segments.push(cur.trim());
        cur = "";
        i++;
        continue;
      }
      // Allow fd dup like 2>&1 / 1>&2 / >&2, reject bare background/PowerShell call operator '&'
      const prev = cur[cur.length - 1];
      if (prev === ">") {
        cur += ch;
        continue;
      }
      return null;
    }

    cur += ch;
  }

  if (quote !== null) return null;
  segments.push(cur.trim());
  return segments.filter(Boolean);
}

function isAllowedRedirectTarget(target, config) {
  if (!target) return false;
  const lower = target.toLowerCase();
  if (target === "/dev/null" || lower === "nul" || lower === "$null") return true;
  if (
    target.includes("$") ||
    target.includes('"') ||
    target.includes("`") ||
    /%[^%]+%/.test(target)
  ) {
    return false;
  }
  return isAllowedHandoffPath(target, config);
}

function parseSegment(seg, config) {
  const argv = [];
  let cur = "";
  let quote = null;
  let started = false;
  let curHasQuote = false;
  let i = 0;

  while (i < seg.length) {
    const ch = seg[i];
    const next = seg[i + 1];

    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      i++;
      continue;
    }

    if (quote === '"') {
      if (ch === "\\" && next !== undefined && '"\\$`'.includes(next)) {
        cur += next;
        i += 2;
      } else if (ch === '"') {
        quote = null;
        i++;
      } else {
        cur += ch;
        i++;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (started) {
        argv.push(cur);
        cur = "";
        started = false;
        curHasQuote = false;
      }
      i++;
      continue;
    }

    if (ch === ">") {
      if (started && !curHasQuote && /^\d+$/.test(cur)) {
        cur = "";
        started = false;
        curHasQuote = false;
      } else if (started) {
        argv.push(cur);
        cur = "";
        started = false;
        curHasQuote = false;
      }

      let op = ">";
      i++;
      if (seg[i] === ">" || seg[i] === "|" || seg[i] === "&") {
        op += seg[i];
        i++;
      }

      while (i < seg.length && /\s/.test(seg[i])) i++;

      let target = "";
      let targetQuote = null;
      while (i < seg.length) {
        const tc = seg[i];
        const tnext = seg[i + 1];
        if (targetQuote === "'") {
          if (tc === "'") targetQuote = null;
          else target += tc;
          i++;
          continue;
        }
        if (targetQuote === '"') {
          if (tc === "\\" && tnext !== undefined && '"\\$`'.includes(tnext)) {
            target += tnext;
            i += 2;
          } else if (tc === '"') {
            targetQuote = null;
            i++;
          } else {
            target += tc;
            i++;
          }
          continue;
        }
        if (/\s/.test(tc) || tc === ">") break;
        if ("&|;<()\n\r".includes(tc)) return null;
        if (tc === "'" || tc === '"') {
          targetQuote = tc;
          i++;
          continue;
        }
        target += tc;
        i++;
      }

      if (targetQuote !== null || !target) return null;
      if (!(op === ">&" && /^\d+$/.test(target)) && !isAllowedRedirectTarget(target, config)) {
        return null;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      curHasQuote = true;
      i++;
      continue;
    }

    cur += ch;
    started = true;
    i++;
  }

  if (quote !== null) return null;
  if (started) argv.push(cur);
  return { argv, ok: true };
}

function isSafeGitArgs(args) {
  if (args.length === 0) return false;
  for (const a of args) {
    if (DANGEROUS_GIT_FLAGS.some((re) => re.test(a))) return false;
  }
  const sub = args[0];
  if (!SAFE_GIT_SUBCMDS.has(sub)) return false;
  // git accepts any unambiguous prefix of a long option, down to --am.
  if (sub === "commit" && args.slice(1).some((a) => a.startsWith("--am") && "--amend".startsWith(a))) {
    return false;
  }
  if (sub === "worktree" || sub === "stash") {
    return args[1] === "list";
  }
  if (sub === "branch") {
    return args.length === 1 || (args.length === 2 && SAFE_BRANCH_FLAGS.has(args[1]));
  }
  return true;
}

function isSafeMkdirArgs(args, config) {
  const targets = args.filter((a) => !a.startsWith("-"));
  return targets.length > 0 && targets.every((t) => isAllowedHandoffPath(t, config));
}

function normCase(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function hasAnyShellOperator(raw) {
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && next !== undefined && '"\\$`'.includes(next)) {
        i++;
        continue;
      }
      if ((ch === "$" && next === "(") || ch === "`") return true;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (";|&<>\n\r`{}".includes(ch)) return true;
    if ((ch === "$" || ch === "@") && next === "(") return true;
  }
  return quote !== null;
}

function getAllowedSkillScriptRoots(env = process.env, extraSkillRoots = []) {
  const roots = [
    path.resolve(__dirname, ".."),
  ];
  const pluginRoot = typeof env.CLAUDE_PLUGIN_ROOT === "string"
    ? env.CLAUDE_PLUGIN_ROOT.trim()
    : "";
  if (pluginRoot) roots.push(path.resolve(pluginRoot));

  const cfgDir = typeof env.CLAUDE_CONFIG_DIR === "string"
    ? env.CLAUDE_CONFIG_DIR.trim()
    : "";
  roots.push(cfgDir ? path.resolve(cfgDir) : path.join(os.homedir(), ".claude"));

  if (Array.isArray(extraSkillRoots)) {
    for (const root of extraSkillRoots) {
      if (typeof root === "string" && root.trim()) {
        roots.push(path.resolve(root.trim()));
      }
    }
  }

  return roots;
}

function isAllowedSkillScript(scriptArg, scriptName, config, env = process.env, extraSkillRoots = []) {
  if (!scriptArg || typeof scriptArg !== "string") return false;
  if (scriptArg.includes("$") || scriptArg.includes("`") || /%[^%]+%/.test(scriptArg)) {
    return false;
  }
  const rel = path.join("skills", "handoff", "scripts", scriptName);
  const candidate = path.resolve(config.projectRoot, scriptArg);
  const candidateNorm = normCase(candidate);
  const roots = getAllowedSkillScriptRoots(env, extraSkillRoots);

  try {
    if (fs.existsSync(candidate)) {
      const real = normCase(fs.realpathSync(candidate));
      for (const root of roots) {
        let rootReal;
        try {
          rootReal = fs.realpathSync(root);
        } catch {
          continue;
        }
        const expectedReal = normCase(path.join(rootReal, rel));
        if (real === expectedReal) return true;
      }
      return false;
    }
  } catch {
    return false;
  }

  return roots.some((root) => normCase(path.resolve(root, rel)) === candidateNorm);
}

function isAllowedSkillScriptCommand(rawCommand, config, env = process.env, extraSkillRoots = []) {
  if (hasAnyShellOperator(rawCommand)) return false;
  const parsed = parseSegment(rawCommand.trim(), config);
  if (!parsed || parsed.argv.length < 2) return false;

  const cmd = parsed.argv[0].toLowerCase();
  if (cmd !== "node" && cmd !== "node.exe") return false;

  const scriptArg = parsed.argv[1];
  const extraArgs = parsed.argv.slice(2);

  if (isAllowedSkillScript(scriptArg, "loose-ends.js", config, env, extraSkillRoots)) {
    return extraArgs.length === 0;
  }

  if (isAllowedSkillScript(scriptArg, "check-note.js", config, env, extraSkillRoots)) {
    if (extraArgs.length === 0) return false;
    return extraArgs.every((arg) => {
      if (!arg || arg.startsWith("-")) return false;
      if (arg.includes("$") || arg.includes("`") || /%[^%]+%/.test(arg)) return false;
      return isAllowedHandoffPath(arg, config);
    });
  }

  return false;
}

function normalizeCrossPlatformPath(rawPath) {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed || /[\x00-\x1f]/.test(trimmed)) return null;
  if (trimmed.split(/[\\/]/).includes("..")) return null;
  return trimmed.replace(/\\/g, path.sep);
}

function isAllowedPatchPath(rawPath, config) {
  const normalized = normalizeCrossPlatformPath(rawPath);
  if (!normalized) return false;
  if (normalized.includes("$") || normalized.includes("`") || /%[^%]+%/.test(normalized)) {
    return false;
  }
  return isAllowedHandoffPath(normalized, config);
}

function isAllowedPatch(patchText, config) {
  if (typeof patchText !== "string" || !patchText.trim()) return false;
  const lines = patchText.split(/\r?\n/);

  let start = 0;
  while (start < lines.length && lines[start].trim() === "") start++;
  let end = lines.length - 1;
  while (end >= start && lines[end].trim() === "") end--;

  if (start >= end) return false;
  if (lines[start] !== "*** Begin Patch" || lines[end] !== "*** End Patch") {
    return false;
  }

  let fileCount = 0;
  let currentOp = null;

  for (let i = start + 1; i < end; i++) {
    const line = lines[i];

    if (line === "*** Begin Patch" || line === "*** End Patch") return false;
    if (line.startsWith("*** Delete File:")) return false;
    if (line.startsWith("*** Move to:")) return false;

    if (line.startsWith("*** Add File:")) {
      const target = line.slice("*** Add File:".length);
      if (!isAllowedPatchPath(target, config)) return false;
      fileCount += 1;
      currentOp = "add";
      continue;
    }

    if (line.startsWith("*** Update File:")) {
      const target = line.slice("*** Update File:".length);
      if (!isAllowedPatchPath(target, config)) return false;
      fileCount += 1;
      currentOp = "update";
      continue;
    }

    if (line === "*** End of File") {
      if (currentOp !== "update") return false;
      continue;
    }

    if (line.startsWith("*** ")) return false;

    if (currentOp === "add") {
      if (!line.startsWith("+")) return false;
      continue;
    }

    if (currentOp === "update") {
      if (
        line === "" ||
        line.startsWith("@@") ||
        line.startsWith(" ") ||
        line.startsWith("-") ||
        line.startsWith("+")
      ) {
        continue;
      }
      return false;
    }

    return false;
  }

  return fileCount > 0;
}

const SAFE_CAT_FLAGS = new Set([
  "-n", "-b", "-s", "-v", "-e", "-t", "-u", "-A", "-E", "-T",
  "--number", "--show-all", "--squeeze-blank",
]);

const PS_READ_COUNT_FLAGS = new Set(["-totalcount", "-head", "-first", "-tail", "-last"]);
const PS_READ_PATH_FLAGS = new Set(["-path", "-literalpath"]);

function isAllowedReadFileArg(arg, config) {
  if (!arg || arg === "-") return false;
  if (/[<>`$]/.test(arg) || /%[^%]+%/.test(arg)) return false;
  // A shell expands wildcards (`.*` can match `..`), and PowerShell reads each item of a comma list.
  if (/[*?[,]/.test(arg)) return false;
  // Bash drops unquoted backslashes, so `\.\.` reaches the parent folder.
  if (arg.replace(/\\/g, "").split("/").includes("..")) return false;
  const normalized = normalizeCrossPlatformPath(arg);
  if (!normalized) return false;
  return isAllowedHandoffPath(normalized, config) || isAllowedTemplateReadPath(normalized, config);
}

function isSafeReadShellArgs(cmd, args, config) {
  if (!Array.isArray(args) || args.length === 0) return false;
  let targets = 0;
  let endOfFlags = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (cmd === "cat") {
      if (!endOfFlags && arg === "--") {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && arg.startsWith("-") && arg !== "-") {
        if (!SAFE_CAT_FLAGS.has(arg)) return false;
        continue;
      }
      if (!isAllowedReadFileArg(arg, config)) return false;
      targets += 1;
      continue;
    }

    // type or Get-Content
    const lower = arg.toLowerCase();
    if (lower === "-raw") continue;
    if (PS_READ_PATH_FLAGS.has(lower)) {
      if (i + 1 >= args.length) return false;
      i += 1;
      if (!isAllowedReadFileArg(args[i], config)) return false;
      targets += 1;
      continue;
    }
    if (PS_READ_COUNT_FLAGS.has(lower)) {
      if (i + 1 >= args.length || !/^\d+$/.test(args[i + 1])) return false;
      i += 1;
      continue;
    }
    if (lower === "-encoding") {
      if (i + 1 >= args.length || !/^[a-zA-Z0-9_-]+$/.test(args[i + 1])) return false;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) return false;
    if (!isAllowedReadFileArg(arg, config)) return false;
    targets += 1;
  }

  return targets > 0;
}

function isSafeShellCommand(rawCommand, config, env = process.env, opts = {}) {
  if (typeof rawCommand !== "string" || !rawCommand.trim()) return false;
  const extraSkillRoots = opts && Array.isArray(opts.extraSkillRoots) ? opts.extraSkillRoots : [];
  if (isAllowedSkillScriptCommand(rawCommand, config, env, extraSkillRoots)) return true;
  const segments = splitSafeSegments(rawCommand);
  if (!segments || segments.length === 0) return false;

  const extra = new Set((config.extraShell || []).map((s) => s.toLowerCase()));
  const allowReadShell = Boolean(opts && opts.allowReadShell);

  for (const seg of segments) {
    const parsed = parseSegment(seg, config);
    if (!parsed || parsed.argv.length === 0) return false;
    const tokens = parsed.argv;

    let idx = 0;
    if (extra.has(tokens[idx].toLowerCase())) {
      idx++;
      if (idx >= tokens.length) continue;
    }

    const cmd = tokens[idx].toLowerCase();
    const args = tokens.slice(idx + 1);

    if (cmd === "git") {
      if (!isSafeGitArgs(args)) return false;
      continue;
    }
    if (cmd === "mkdir") {
      if (!isSafeMkdirArgs(args, config)) return false;
      continue;
    }
    if (allowReadShell && (cmd === "cat" || cmd === "type" || cmd === "get-content")) {
      if (!isSafeReadShellArgs(cmd, args, config)) return false;
      continue;
    }
    if (SIMPLE_SHELL_CMDS.has(cmd)) {
      continue;
    }
    return false;
  }
  return true;
}

function isAllowedTemplateReadPath(targetPath, config) {
  if (!targetPath || typeof targetPath !== "string") return false;
  if (!config || !config.templatePath) return false;
  const tpl = loadLogTemplate(config);
  if (tpl.source !== "custom" || !tpl.path) return false;
  const candidate = path.resolve(config.projectRoot, targetPath.trim());
  return normCase(candidate) === normCase(tpl.path);
}

function isHandoffWork(tool, inp, config, env = process.env, opts = {}) {
  if (
    typeof tool === "string" &&
    config.gate &&
    Array.isArray(config.gate.allowTools) &&
    config.gate.allowTools.includes(tool)
  ) {
    return true;
  }
  if (/^(TaskStop|ToolSearch|AskUserQuestion|SendUserFile)$/.test(tool)) return true;
  if (tool === "Skill") return inp.skill === "handoff" || inp.skill === "handoff:handoff";
  if (opts && opts.allowPatch && tool === "Patch") {
    const patchText = inp.patch !== undefined ? inp.patch : inp.command;
    return isAllowedPatch(patchText, config);
  }
  if (/^(Read|Write|Edit|Glob|Grep)$/.test(tool)) {
    const target = inp.file_path || inp.path || "";
    if (isAllowedHandoffPath(target, config)) return true;
    if (tool === "Read" && isAllowedTemplateReadPath(target, config)) return true;
    return false;
  }
  if (/^(Bash|PowerShell)$/.test(tool)) {
    return isSafeShellCommand(inp.command || "", config, env, opts);
  }
  return false;
}

function toEventKind(hookEventName) {
  if (hookEventName === "UserPromptSubmit") return "prompt";
  if (hookEventName === "PreToolUse") return "before-tool";
  if (hookEventName === "PostToolUse") return "after-tool";
  if (hookEventName === "SessionStart") return "session-start";
  if (hookEventName === "PreCompact" || hookEventName === "SessionEnd") return "save";
  return hookEventName;
}

function decide(
  event,
  {
    env = process.env,
    readTokens = lastContextTokens,
    skillCommand,
    statePrefix = "",
    allowReadShell = false,
    allowPatch = false,
    allowedWork,
    getSkillRoots,
  } = {}
) {
  if (!event || typeof event !== "object") return null;
  if (!event.sessionId) return null;
  const transcript = event.transcript;
  if (readTokens === lastContextTokens && (!transcript || !fs.existsSync(transcript))) {
    return null;
  }

  const config = loadConfig({ cwd: event.cwd, env });
  if (!config.enabled) return null;
  const skillCmd = skillCommand || (env.CLAUDE_PLUGIN_ROOT ? "/handoff:handoff" : "/handoff");

  let ctx;
  try {
    ctx = readTokens(transcript);
  } catch {
    return null;
  }
  if (typeof ctx !== "number" || !Number.isFinite(ctx)) return null;

  const sid = safeSessionId(event.sessionId);
  const stateBase = statePrefix ? `${safeSessionId(statePrefix)}-${sid}` : sid;
  const overrideFile = path.join(STATE_DIR, `${stateBase}.override`);
  const stateFile = path.join(STATE_DIR, `${stateBase}.txt`);

  if (event.kind === "prompt" && /^\s*override length\b/i.test(event.prompt || "")) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      pruneOldState();
      const nextLimit = Math.max(ctx, config.blockTokens) + config.stepTokens;
      fs.writeFileSync(overrideFile, String(nextLimit));
      const nk = Math.round(nextLimit / 1000);
      return {
        systemMessage: `Session length limit extended to ${nk}k tokens for this session.`,
        context: `User extended the session length block limit to ${nk}k tokens.`,
        deny: null,
      };
    } catch {}
    return null;
  }

  if (event.kind === "before-tool") {
    if (config.mode !== "block") return null;
    let limit = config.blockTokens;
    try {
      limit = Math.max(limit, Number(fs.readFileSync(overrideFile, "utf8")) || 0);
    } catch {}
    const exemptHeadless = Boolean(event.isHeadless);
    const exemptSubagent = Boolean(event.isSubagent) && config.gate.exemptSubagents;
    const extraSkillRoots = typeof getSkillRoots === "function" ? getSkillRoots(config, env) : [];
    const gateOpts = {
      allowReadShell: Boolean(allowReadShell),
      allowPatch: Boolean(allowPatch),
      extraSkillRoots,
    };
    if (ctx >= limit && !exemptHeadless && !exemptSubagent && !isHandoffWork(event.tool, event.input || {}, config, env, gateOpts)) {
      const k = Math.round(ctx / 1000);
      const lk = Math.round(limit / 1000);
      const stepK = Math.round(config.stepTokens / 1000);
      const workText = allowedWork
        ? formatMessage(allowedWork, { dir: config.handoffAbsDir, command: skillCmd })
        : `${skillCmd}, files in ${config.handoffAbsDir} or Claude project memory, safe git commands, and TaskStop`;
      const reason = config.messages.block
        ? formatMessage(config.messages.block, {
            tokens: `${k}k`,
            limit: `${lk}k`,
            dir: config.handoffDir,
            command: skillCmd,
          })
        : `SESSION LENGTH BLOCK: context is ~${k}k tokens (limit ${lk}k). ` +
          `Only handoff work is allowed now: ${workText}. ` +
          `Use git commit -m with a plain string. ` +
          `Write the handoff, then tell the user to start a fresh session. Do not work around this block. ` +
          `Only the user can extend it by typing "override length" (+${stepK}k).`;
      return {
        systemMessage: null,
        context: null,
        deny: reason,
      };
    }
    return null;
  }

  let bucket = 0;
  while (ctx >= markAt(bucket + 1, config)) bucket++;

  let last = 0;
  try {
    last = parseInt(fs.readFileSync(stateFile, "utf8"), 10) || 0;
  } catch {}

  if (bucket < last) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      pruneOldState();
      fs.writeFileSync(stateFile, String(bucket));
    } catch {}
    return null;
  }

  if (bucket < 1 || bucket <= last) return null;

  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    pruneOldState();
    fs.writeFileSync(stateFile, String(bucket));
  } catch {}

  const k = Math.round(ctx / 1000);
  const blockK = Math.round(config.blockTokens / 1000);
  const stepK = Math.round(config.stepTokens / 1000);
  const markK = Math.round(markAt(bucket, config) / 1000);
  const warnOnly = config.mode === "warn";

  let templateKey;
  let defaultSysMsg;
  if (ctx >= config.blockTokens && !warnOnly) {
    templateKey = "block";
    defaultSysMsg = `SESSION LENGTH: context is ~${k}k tokens. Work is blocked except the handoff. Type ${skillCmd}, or "override length" for ${stepK}k more.`;
  } else if (ctx >= config.wrapTokens) {
    templateKey = "wrap";
    defaultSysMsg = warnOnly
      ? `SESSION LENGTH: context is ~${k}k tokens. Start no new work; run ${skillCmd}.`
      : `SESSION LENGTH: context is ~${k}k tokens. Start no new work. Type ${skillCmd} now; work blocks at ${blockK}k.`;
  } else {
    templateKey = "warn";
    defaultSysMsg = warnOnly
      ? `SESSION LENGTH: context is ~${k}k tokens. Finish the current step, then ${skillCmd}.`
      : `SESSION LENGTH: context is ~${k}k tokens. Finish the current step, then ${skillCmd}. Work blocks at ${blockK}k.`;
  }

  const customTemplate = config.messages[templateKey];
  const msgVars = {
    tokens: `${k}k`,
    limit: `${templateKey === "block" ? blockK : markK}k`,
    dir: config.handoffDir,
    command: skillCmd,
  };
  const sysMsg = customTemplate ? formatMessage(customTemplate, msgVars) : defaultSysMsg;
  const additionalContext = customTemplate
    ? formatMessage(customTemplate, msgVars)
    : `SESSION LENGTH: context is ~${k}k tokens (past ${markK}k). ` +
      `Every turn re-reads all of it from cache, so each further call now costs ~${k}k input tokens. ` +
      `Settle or record anything in flight, run the ${skillCmd} skill to save state to ${config.handoffDir}/, ` +
      `and tell the user to start a fresh session. Do not silently keep going.`;

  return {
    systemMessage: sysMsg,
    context: additionalContext,
    deny: null,
  };
}

function main() {
  let raw = "";
  process.stdin.on("error", () => process.exit(0));
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    try {
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        process.exit(0);
      }
      if (!data || typeof data !== "object") process.exit(0);

      const hookEventName = data.hook_event_name || "UserPromptSubmit";
      const event = {
        kind: toEventKind(hookEventName),
        sessionId: data.session_id,
        transcript: data.transcript_path,
        cwd: data.cwd,
        prompt: data.prompt,
        tool: data.tool_name,
        input: data.tool_input || {},
        isSubagent: Boolean(data.agent_id),
        reason: typeof data.reason === "string" ? data.reason : undefined,
      };
      const result = decide(event, { env: process.env, readTokens: lastContextTokens });
      if (!result) process.exit(0);

      if (result.deny) {
        console.log(JSON.stringify({
          hookSpecificOutput: {
            hookEventName,
            permissionDecision: "deny",
            permissionDecisionReason: result.deny,
          },
        }));
      } else {
        const output = {};
        if (result.systemMessage) output.systemMessage = result.systemMessage;
        if (result.context) {
          output.hookSpecificOutput = {
            hookEventName,
            additionalContext: result.context,
          };
        }
        if (output.systemMessage || output.hookSpecificOutput) {
          console.log(JSON.stringify(output));
        }
      }
      process.exit(0);
    } catch {
      process.exit(0);
    }
  });
}

if (require.main === module) {
  main();
}

module.exports = {
  COMPACT_BOUNDARY,
  UNKNOWN_TOKENS,
  lastContextTokens,
  readTranscriptBackwards,
  isAllowedPatch,
  isSafeShellCommand,
  isHandoffWork,
  safeSessionId,
  normalizeCrossPlatformPath,
  decide,
};
