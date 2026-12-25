#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const GUARD_NAME = "session-length-guard.js";
const RESUME_NAME = "resume-pointer.js";
const AUTO_SAVE_NAME = "auto-save.js";
const GUARD_EVENTS = ["UserPromptSubmit", "PostToolUse", "PreToolUse"];
const RESUME_EVENTS = ["SessionStart"];
const AUTO_SAVE_EVENTS = ["SessionEnd", "PreCompact"];
const AGENT_HOOK_NAME = "agent-hook.js";
// Records --no-resume and --no-auto-save so the doctor does not report those hooks as missing.
const AGENT_OPTIONS_NAME = "install-options.json";
const AGENT_SHARED_HOOKS = Object.freeze([
  AGENT_HOOK_NAME,
  GUARD_NAME,
  RESUME_NAME,
  AUTO_SAVE_NAME,
]);
const AGENTS = Object.freeze({
  codex: Object.freeze({
    label: "Codex CLI",
    projectSkillDir: ".agents/skills/handoff",
    docUrl: "https://developers.openai.com/codex/skills",
  }),
  gemini: Object.freeze({
    label: "Gemini CLI",
    projectSkillDir: ".gemini/skills/handoff",
    docUrl: "https://geminicli.com/docs/cli/skills/",
  }),
  antigravity: Object.freeze({
    label: "Antigravity",
    projectSkillDir: ".agents/skills/handoff",
    docUrl: "https://antigravity.google/docs/skills/",
  }),
  cursor: Object.freeze({
    label: "Cursor",
    projectSkillDir: ".cursor/skills/handoff",
    docUrl: "https://docs.grok.com/build/agents-window/skills",
  }),
  opencode: Object.freeze({
    label: "OpenCode",
    projectSkillDir: ".opencode/skills/handoff",
    docUrl: "https://opencode.ai/docs/skills",
  }),
  copilot: Object.freeze({
    label: "GitHub Copilot",
    projectSkillDir: ".github/skills/handoff",
    docUrl: "https://docs.github.com/en/copilot/concepts/customizations/agent-skills",
  }),
});
const VALID_AGENT_NAMES = Object.freeze(Object.keys(AGENTS));

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normCase(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function resolveHomeDir(env = process.env) {
  const raw = process.platform === "win32"
    ? (env.USERPROFILE || env.HOME)
    : (env.HOME || env.USERPROFILE);
  return raw && typeof raw === "string" && raw.trim()
    ? path.resolve(raw.trim())
    : os.homedir();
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

function makeAgentHookCommand(scriptAbsPath, agentName) {
  const normalized = path.resolve(scriptAbsPath).split(path.sep).join("/");
  return `node "${normalized}" ${agentName}`;
}

function parseAgentHookCommand(command, { projectRoot = process.cwd(), env = process.env } = {}) {
  if (typeof command !== "string") return null;
  const exeToken = takeCommandToken(command.trim());
  if (!exeToken || !isNodeExecutable(exeToken.value)) return null;
  if (!/^\s/.test(exeToken.rest)) return null;
  const scriptToken = takeCommandToken(exeToken.rest);
  if (!scriptToken || !scriptToken.value) return null;

  const homeDir = resolveHomeDir(env);
  const expanded = scriptToken.value.replace(/\$\{HOME\}|\$HOME\b/g, homeDir);
  const scriptPath = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(projectRoot, expanded);

  const agentToken = takeCommandToken(scriptToken.rest);
  if (!agentToken || !agentToken.value || agentToken.rest.trim() !== "") return null;
  return { scriptPath, agent: agentToken.value };
}

function handlerMatchesAgentHook(handler, expectedScriptPath, agentName, ctx) {
  if (!handler || typeof handler !== "object") return false;
  const parsed = parseAgentHookCommand(handler.command, ctx);
  if (!parsed) return false;
  return (
    normCase(parsed.scriptPath) === normCase(path.resolve(expectedScriptPath)) &&
    parsed.agent === agentName
  );
}

function mergeEventGroups(data, eventDefs, cmd, makeHandlerFn, matchFn) {
  if (!isPlainObject(data.hooks)) data.hooks = {};
  for (const { event, timeout } of eventDefs) {
    const nextHandler = makeHandlerFn(cmd, timeout);
    const arr = Array.isArray(data.hooks[event]) ? data.hooks[event] : [];
    let updated = false;
    for (const group of arr) {
      if (!group || !Array.isArray(group.hooks)) continue;
      const idx = group.hooks.findIndex((h) => matchFn(h));
      if (idx !== -1) {
        group.hooks[idx] = nextHandler;
        updated = true;
        break;
      }
    }
    if (!updated) {
      arr.push({ hooks: [nextHandler] });
    }
    data.hooks[event] = arr;
  }
}

function removeEventGroups(data, matchFn, onlyEvents = null) {
  if (!isPlainObject(data.hooks)) return false;
  const targetEvents = onlyEvents ? new Set(onlyEvents) : null;
  let changed = false;
  for (const ev of Object.keys(data.hooks)) {
    if (targetEvents && !targetEvents.has(ev)) continue;
    if (!Array.isArray(data.hooks[ev])) continue;
    let evChanged = false;
    const nextGroups = [];
    for (const group of data.hooks[ev]) {
      if (!group || !Array.isArray(group.hooks)) {
        nextGroups.push(group);
        continue;
      }
      const remaining = group.hooks.filter((h) => !matchFn(h));
      if (remaining.length !== group.hooks.length) {
        evChanged = true;
        changed = true;
        if (remaining.length > 0) {
          group.hooks = remaining;
          nextGroups.push(group);
        }
      } else {
        nextGroups.push(group);
      }
    }
    if (evChanged) {
      if (nextGroups.length > 0) data.hooks[ev] = nextGroups;
      else delete data.hooks[ev];
    }
  }
  return changed;
}

function listEventGroups(data) {
  const entries = [];
  if (!isPlainObject(data) || !isPlainObject(data.hooks)) return entries;
  for (const [event, groups] of Object.entries(data.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!group || !Array.isArray(group.hooks)) continue;
      for (const handler of group.hooks) {
        entries.push({ event, handler });
      }
    }
  }
  return entries;
}

const ANTIGRAVITY_GROUP = "handoff";
const ANTIGRAVITY_MATCHER_EVENTS = new Set(["PreToolUse", "PostToolUse"]);

function mergeAntigravityHooks(data, eventDefs, cmd, makeHandlerFn, matchFn) {
  for (const { event, timeout, matcher } of eventDefs) {
    const nextHandler = makeHandlerFn(cmd, timeout);
    const isMatcherEvent = ANTIGRAVITY_MATCHER_EVENTS.has(event);
    let updated = false;

    for (const group of Object.values(data)) {
      if (!isPlainObject(group) || !Array.isArray(group[event])) continue;
      if (isMatcherEvent) {
        for (const entry of group[event]) {
          if (!isPlainObject(entry) || !Array.isArray(entry.hooks)) continue;
          const idx = entry.hooks.findIndex((h) => matchFn(h));
          if (idx !== -1) {
            entry.hooks[idx] = nextHandler;
            updated = true;
            break;
          }
        }
      } else {
        const idx = group[event].findIndex((h) => matchFn(h));
        if (idx !== -1) {
          group[event][idx] = nextHandler;
          updated = true;
        }
      }
      if (updated) break;
    }

    if (updated) continue;
    if (!isPlainObject(data[ANTIGRAVITY_GROUP])) data[ANTIGRAVITY_GROUP] = {};
    const target = data[ANTIGRAVITY_GROUP];
    const arr = Array.isArray(target[event]) ? target[event] : [];
    if (isMatcherEvent) {
      const entry = { hooks: [nextHandler] };
      if (matcher) entry.matcher = matcher;
      arr.push(entry);
    } else {
      arr.push(nextHandler);
    }
    target[event] = arr;
  }
}

function removeAntigravityHooks(data, matchFn, onlyEvents = null) {
  const targetEvents = onlyEvents ? new Set(onlyEvents) : null;
  let changed = false;

  for (const groupName of Object.keys(data)) {
    const group = data[groupName];
    if (!isPlainObject(group)) continue;
    for (const ev of Object.keys(group)) {
      if (targetEvents && !targetEvents.has(ev)) continue;
      if (!Array.isArray(group[ev])) continue;
      const isMatcherEvent = ANTIGRAVITY_MATCHER_EVENTS.has(ev);
      let evChanged = false;
      const nextEntries = [];

      if (isMatcherEvent) {
        for (const entry of group[ev]) {
          if (!isPlainObject(entry) || !Array.isArray(entry.hooks)) {
            nextEntries.push(entry);
            continue;
          }
          const remaining = entry.hooks.filter((h) => !matchFn(h));
          if (remaining.length !== entry.hooks.length) {
            evChanged = true;
            changed = true;
            if (remaining.length > 0) {
              entry.hooks = remaining;
              nextEntries.push(entry);
            }
          } else {
            nextEntries.push(entry);
          }
        }
      } else {
        for (const handler of group[ev]) {
          if (matchFn(handler)) {
            evChanged = true;
            changed = true;
          } else {
            nextEntries.push(handler);
          }
        }
      }

      if (evChanged) {
        if (nextEntries.length > 0) group[ev] = nextEntries;
        else delete group[ev];
      }
    }

    if (groupName === ANTIGRAVITY_GROUP && Object.keys(group).length === 0) {
      delete data[groupName];
    }
  }

  return changed;
}

function listAntigravityHandlers(data) {
  const entries = [];
  if (!isPlainObject(data)) return entries;
  for (const group of Object.values(data)) {
    if (!isPlainObject(group) || group.enabled === false) continue;
    for (const [event, list] of Object.entries(group)) {
      if (!Array.isArray(list)) continue;
      if (ANTIGRAVITY_MATCHER_EVENTS.has(event)) {
        for (const entry of list) {
          if (!isPlainObject(entry) || !Array.isArray(entry.hooks)) continue;
          for (const handler of entry.hooks) {
            entries.push({ event, handler });
          }
        }
      } else {
        for (const handler of list) {
          entries.push({ event, handler });
        }
      }
    }
  }
  return entries;
}

function mergeCopilotHooks(data, eventDefs, cmd, makeHandlerFn, matchFn) {
  if (data.version === undefined) data.version = 1;
  if (!isPlainObject(data.hooks)) data.hooks = {};
  for (const { event, timeout } of eventDefs) {
    const nextHandler = makeHandlerFn(cmd, timeout);
    const arr = Array.isArray(data.hooks[event]) ? data.hooks[event] : [];
    const idx = arr.findIndex((h) => matchFn(h));
    if (idx !== -1) {
      arr[idx] = nextHandler;
    } else {
      arr.push(nextHandler);
    }
    data.hooks[event] = arr;
  }
}

function removeCopilotHooks(data, matchFn, onlyEvents = null) {
  if (!isPlainObject(data.hooks)) return false;
  const targetEvents = onlyEvents ? new Set(onlyEvents) : null;
  let changed = false;
  for (const ev of Object.keys(data.hooks)) {
    if (targetEvents && !targetEvents.has(ev)) continue;
    if (!Array.isArray(data.hooks[ev])) continue;
    const remaining = data.hooks[ev].filter((h) => !matchFn(h));
    if (remaining.length !== data.hooks[ev].length) {
      changed = true;
      if (remaining.length > 0) data.hooks[ev] = remaining;
      else delete data.hooks[ev];
    }
  }
  return changed;
}

function listCopilotHandlers(data) {
  const entries = [];
  if (!isPlainObject(data) || data.disableAllHooks === true || !isPlainObject(data.hooks)) {
    return entries;
  }
  for (const [event, list] of Object.entries(data.hooks)) {
    if (!Array.isArray(list)) continue;
    for (const handler of list) {
      entries.push({ event, handler });
    }
  }
  return entries;
}

// The merge functions replace a value of the wrong type, which would lose another
// tool's entry. These name the first such value so the caller can refuse the file.
function findListProblem(container, prefix, eventDefs) {
  if (container === undefined) return null;
  if (!isPlainObject(container)) return `${prefix} must be an object`;
  const bad = eventDefs.find(
    ({ event }) => container[event] !== undefined && !Array.isArray(container[event])
  );
  return bad ? `${prefix}.${bad.event} must be a list` : null;
}

// One entry per agent with a hook adapter. Antigravity and Copilot add one entry each.
const HOOK_ADAPTERS = Object.freeze({
  codex: Object.freeze({
    agentFile: "codex.js",
    rootKey: "hooks",
    globalSkillDir: ".agents/skills/handoff",
    hookFileRel: "hooks.json",
    docUrl: "https://learn.chatgpt.com/docs/hooks",
    resolveConfigDir({ projectRoot, homeDir, env, isProject }) {
      if (isProject) return path.join(projectRoot, ".codex");
      const codexHome = typeof env.CODEX_HOME === "string" ? env.CODEX_HOME.trim() : "";
      return codexHome ? path.resolve(codexHome) : path.join(homeDir, ".codex");
    },
    eventGroups: Object.freeze({
      guard: Object.freeze([
        Object.freeze({ event: "UserPromptSubmit", timeout: 10 }),
        Object.freeze({ event: "PostToolUse", timeout: 10 }),
        Object.freeze({ event: "PreToolUse", timeout: 10 }),
      ]),
      resume: Object.freeze([
        Object.freeze({ event: "SessionStart", timeout: 10 }),
      ]),
      autoSave: Object.freeze([
        Object.freeze({ event: "PreCompact", timeout: 10 }),
        Object.freeze({ event: "SessionEnd", timeout: 3 }),
      ]),
    }),
    makeHandler(cmd, timeout) {
      return { type: "command", command: cmd, timeout };
    },
    mergeHooks(data, eventDefs, cmd, matchFn) {
      mergeEventGroups(data, eventDefs, cmd, this.makeHandler, matchFn);
    },
    removeHooks(data, matchFn, onlyEvents) {
      return removeEventGroups(data, matchFn, onlyEvents);
    },
    listHandlers(data) {
      return listEventGroups(data);
    },
    postInstallNotes({ isProject, hooksFile }) {
      const lines = [
        "Next steps for Codex CLI:",
        "  - Review and trust the new hooks with /hooks before they will run (Codex skips untrusted hooks).",
        "  - Start the skill in Codex CLI by typing $handoff.",
        `  - Docs: ${this.docUrl}`,
      ];
      if (isProject) {
        lines.splice(
          2,
          0,
          `  - Project hooks in ${hooksFile} only load when this project is trusted in Codex CLI.`
        );
      }
      return lines;
    },
  }),
  antigravity: Object.freeze({
    agentFile: "antigravity.js",
    rootKey: ANTIGRAVITY_GROUP,
    globalSkillDir: ".gemini/config/skills/handoff",
    hookFileRel: "hooks.json",
    docUrl: "https://antigravity.google/docs/hooks/",
    resolveConfigDir({ projectRoot, homeDir, isProject }) {
      return isProject
        ? path.join(projectRoot, ".agents")
        : path.join(homeDir, ".gemini", "config");
    },
    eventGroups: Object.freeze({
      guard: Object.freeze([]),
      resume: Object.freeze([
        Object.freeze({ event: "SessionStart", timeout: 10 }),
      ]),
      autoSave: Object.freeze([
        Object.freeze({ event: "PostToolUse", timeout: 10, matcher: "write_file|edit_file" }),
        Object.freeze({ event: "Stop", timeout: 10 }),
      ]),
    }),
    makeHandler(cmd, timeout) {
      return { type: "command", command: cmd, timeout };
    },
    mergeHooks(data, eventDefs, cmd, matchFn) {
      mergeAntigravityHooks(data, eventDefs, cmd, this.makeHandler, matchFn);
    },
    removeHooks(data, matchFn, onlyEvents) {
      return removeAntigravityHooks(data, matchFn, onlyEvents);
    },
    listHandlers(data) {
      return listAntigravityHandlers(data);
    },
    postInstallNotes({ isProject, hooksFile }) {
      const lines = [
        "Next steps for Antigravity:",
        "  - Token warnings and the pause limit are not available in Antigravity (token count is not verified in hook payloads or transcript logs).",
        "  - The resume pointer (SessionStart) and auto-saved note (Stop + write_file/edit_file) are installed.",
        "  - Start the skill in Antigravity by typing /handoff.",
        `  - Docs: ${this.docUrl}`,
      ];
      if (isProject) {
        lines.splice(
          3,
          0,
          `  - Workspace hooks in ${hooksFile} are blocked in Restricted Mode until the workspace is trusted.`
        );
      }
      return lines;
    },
  }),
  copilot: Object.freeze({
    agentFile: "copilot.js",
    rootKey: "hooks",
    globalSkillDir: ".copilot/skills/handoff",
    hookFileRel: "hooks/handoff.json",
    docUrl: "https://docs.github.com/en/copilot/reference/hooks-reference",
    resolveConfigDir({ projectRoot, homeDir, env, isProject }) {
      if (isProject) return path.join(projectRoot, ".github");
      const copilotHome = typeof env.COPILOT_HOME === "string" ? env.COPILOT_HOME.trim() : "";
      return copilotHome ? path.resolve(copilotHome) : path.join(homeDir, ".copilot");
    },
    eventGroups: Object.freeze({
      guard: Object.freeze([]),
      resume: Object.freeze([
        Object.freeze({ event: "SessionStart", timeout: 10 }),
      ]),
      autoSave: Object.freeze([
        Object.freeze({ event: "UserPromptSubmit", timeout: 10 }),
        Object.freeze({ event: "PreCompact", timeout: 10 }),
        Object.freeze({ event: "SessionEnd", timeout: 10 }),
      ]),
    }),
    makeHandler(cmd, timeout) {
      return { type: "command", command: cmd, timeoutSec: timeout };
    },
    mergeHooks(data, eventDefs, cmd, matchFn) {
      mergeCopilotHooks(data, eventDefs, cmd, this.makeHandler, matchFn);
    },
    removeHooks(data, matchFn, onlyEvents) {
      return removeCopilotHooks(data, matchFn, onlyEvents);
    },
    listHandlers(data) {
      return listCopilotHandlers(data);
    },
    postInstallNotes({ isProject, hooksFile }) {
      const lines = [
        "Next steps for Copilot CLI:",
        "  - Token warnings and the pause limit are not available in Copilot CLI (token count is not verified in hook payloads or events.jsonl).",
        "  - The resume pointer (SessionStart) and auto-saved note (UserPromptSubmit + PreCompact + SessionEnd) are installed.",
        "  - On CLI quit, Copilot CLI gives all sessionEnd hooks 1.5 seconds total; on /clear they run in the background.",
        "  - Start the skill in Copilot CLI by typing /handoff.",
        `  - Docs: ${this.docUrl}`,
      ];
      if (isProject) {
        lines.splice(
          4,
          0,
          `  - Repository hooks in ${hooksFile} only load when the folder is trusted (or with --trust-folder for one non-interactive run).`
        );
      }
      return lines;
    },
  }),
});
const VALID_HOOK_AGENT_NAMES = Object.freeze(Object.keys(HOOK_ADAPTERS));

function resolveAgentInstallPaths(agentName, {
  projectRoot = process.cwd(),
  homeDir = resolveHomeDir(process.env),
  env = process.env,
  isProject = false,
} = {}) {
  const agent = AGENTS[agentName];
  const adapter = HOOK_ADAPTERS[agentName];
  if (!agent || !adapter) return null;
  const configDir = adapter.resolveConfigDir({ projectRoot, homeDir, env, isProject });
  const installDir = path.join(configDir, "handoff");
  const hooksFile = path.join(configDir, ...adapter.hookFileRel.split("/"));
  const hookScriptPath = path.join(installDir, "hooks", AGENT_HOOK_NAME);
  const skillRel = isProject ? agent.projectSkillDir : adapter.globalSkillDir;
  const skillDest = path.join(isProject ? projectRoot : homeDir, ...skillRel.split("/"));
  return { configDir, installDir, hooksFile, hookScriptPath, skillDest };
}

function getAgentHookScriptFiles(agentName) {
  const adapter = HOOK_ADAPTERS[agentName];
  if (!adapter) return [];
  return [
    ...AGENT_SHARED_HOOKS.map((name) => path.join("hooks", name)),
    path.join("hooks", "agents", adapter.agentFile),
  ];
}

function formatValidAgents() {
  return VALID_AGENT_NAMES.join(", ");
}

function parseAgentValue(raw) {
  if (!raw || raw.startsWith("--")) {
    console.error(`Missing value for --agent. Valid agents: ${formatValidAgents()}`);
    process.exit(1);
  }
  const key = raw.toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(AGENTS, key)) {
    console.error(
      `Unknown or unverified agent: ${raw}. Valid agents: ${formatValidAgents()} (omit --agent for Claude Code)`
    );
    process.exit(1);
  }
  return key;
}

function parseArgs(argv) {
  const opts = {
    project: false,
    dryRun: false,
    uninstall: false,
    noResume: false,
    noAutoSave: false,
    hooks: false,
    target: null,
    agent: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--project") opts.project = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--uninstall") opts.uninstall = true;
    else if (a === "--no-resume") opts.noResume = true;
    else if (a === "--no-auto-save") opts.noAutoSave = true;
    else if (a === "--hooks") opts.hooks = true;
    else if (a === "--target" && argv[i + 1]) opts.target = path.resolve(argv[++i]);
    else if (a === "--agent") opts.agent = parseAgentValue(argv[++i]);
    else if (a.startsWith("--agent=")) opts.agent = parseAgentValue(a.slice("--agent=".length));
    else if (a === "--help" || a === "-h") {
      console.log(
        `Usage: node scripts/install.js [--project | --target <dir>] [--agent <name> [--hooks]] [--no-resume] [--no-auto-save] [--dry-run] [--uninstall]\nValid --agent values: ${formatValidAgents()} (omit --agent for Claude Code)\nAgents with --hooks adapter: ${VALID_HOOK_AGENT_NAMES.join(", ")}`
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${a}`);
      process.exit(1);
    }
  }
  return opts;
}

function resolveTarget(opts) {
  if (opts.target) return opts.target;
  return opts.project ? path.join(process.cwd(), ".claude") : path.join(os.homedir(), ".claude");
}

function readJsonObjectFile(filePath, { label = filePath } = {}) {
  if (!fs.existsSync(filePath)) return { exists: false, data: {}, raw: null };
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    console.error(`Cannot read ${label}: ${err.message}`);
    process.exit(1);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      throw new Error("root must be a JSON object");
    }
    return { exists: true, data: parsed, raw };
  } catch (err) {
    console.error(`Refusing to modify invalid JSON in ${label}: ${err.message}`);
    process.exit(1);
  }
}

function readSettings(settingsPath) {
  return readJsonObjectFile(settingsPath);
}

function backupFile(filePath, dryRun) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const bak = `${filePath}.bak-${stamp}`;
  if (dryRun) console.log(`[dry-run] backup ${filePath} -> ${bak}`);
  else fs.copyFileSync(filePath, bak);
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function handlerMatchesScript(handler, scriptName) {
  if (!handler || typeof handler.command !== "string") return false;
  const re = new RegExp(`(?:^|[\\s"'/\\\\])${escapeRegex(scriptName)}(?:$|[\\s"'])`);
  return re.test(handler.command);
}

function makeHandler(cmd) {
  return { type: "command", command: cmd, timeout: 10 };
}

function makeHookCommand(target, scriptName, opts) {
  if (opts.project && !opts.target) {
    return `node "$CLAUDE_PROJECT_DIR/.claude/hooks/${scriptName}"`;
  }
  const scriptAbsPath = path.join(target, "hooks", scriptName).split(path.sep).join("/");
  return `node "${scriptAbsPath}"`;
}

function upsertHookHandler(settings, events, scriptName, scriptCmd) {
  if (!settings.hooks || typeof settings.hooks !== "object") settings.hooks = {};
  const nextHandler = makeHandler(scriptCmd);
  for (const ev of events) {
    const arr = Array.isArray(settings.hooks[ev]) ? settings.hooks[ev] : [];
    let updated = false;
    for (const group of arr) {
      if (!group || !Array.isArray(group.hooks)) continue;
      const idx = group.hooks.findIndex((h) => handlerMatchesScript(h, scriptName));
      if (idx !== -1) {
        group.hooks[idx] = nextHandler;
        updated = true;
        break;
      }
    }
    if (!updated) {
      arr.push({ hooks: [nextHandler] });
    }
    settings.hooks[ev] = arr;
  }
}

function removeHookHandlers(settings, scriptNames) {
  if (!settings.hooks || typeof settings.hooks !== "object") return false;
  let changed = false;
  for (const ev of Object.keys(settings.hooks)) {
    if (!Array.isArray(settings.hooks[ev])) continue;
    let evChanged = false;
    const nextGroups = [];
    for (const group of settings.hooks[ev]) {
      if (!group || !Array.isArray(group.hooks)) {
        nextGroups.push(group);
        continue;
      }
      const remaining = group.hooks.filter(
        (h) => !scriptNames.some((name) => handlerMatchesScript(h, name))
      );
      if (remaining.length !== group.hooks.length) {
        evChanged = true;
        changed = true;
        if (remaining.length > 0) {
          group.hooks = remaining;
          nextGroups.push(group);
        }
      } else {
        nextGroups.push(group);
      }
    }
    if (evChanged) {
      if (nextGroups.length > 0) settings.hooks[ev] = nextGroups;
      else delete settings.hooks[ev];
    }
  }
  return changed;
}

function copyFile(src, dest, dryRun) {
  if (fs.existsSync(dest)) {
    const srcBuf = fs.readFileSync(src);
    const destBuf = fs.readFileSync(dest);
    if (srcBuf.equals(destBuf)) {
      return;
    }
    backupFile(dest, dryRun);
  }
  if (dryRun) {
    console.log(`[dry-run] copy ${src} -> ${dest}`);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function pruneEmptyDir(dirPath, dryRun) {
  if (dryRun || !fs.existsSync(dirPath)) return;
  try {
    if (fs.readdirSync(dirPath).length === 0) {
      fs.rmdirSync(dirPath);
    }
  } catch {}
}

function removePath(p, dryRun) {
  if (!fs.existsSync(p)) return;
  if (dryRun) {
    console.log(`[dry-run] remove ${p}`);
    return;
  }
  fs.rmSync(p, { recursive: true, force: true });
}

function copyDir(srcDir, destDir, dryRun) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) copyDir(srcPath, destPath, dryRun);
    else if (entry.isFile()) copyFile(srcPath, destPath, dryRun);
  }
}

function handleAgentHooksInstall(opts) {
  const agent = AGENTS[opts.agent];
  const adapter = HOOK_ADAPTERS[opts.agent];
  const isProject = Boolean(opts.project || opts.target);
  const projectRoot = opts.target || process.cwd();
  const homeDir = resolveHomeDir(process.env);
  const paths = resolveAgentInstallPaths(opts.agent, {
    projectRoot,
    homeDir,
    env: process.env,
    isProject,
  });
  const hookCtx = { projectRoot, env: process.env };
  const matchFn = (handler) => handlerMatchesAgentHook(handler, paths.hookScriptPath, opts.agent, hookCtx);

  const { exists, data: hooksData, raw } = readJsonObjectFile(paths.hooksFile, {
    label: paths.hooksFile,
  });
  const shapeProblem = findListProblem(
    hooksData[adapter.rootKey],
    adapter.rootKey,
    Object.values(adapter.eventGroups).flat()
  );
  if (shapeProblem) {
    console.error(`Refusing to modify ${paths.hooksFile}: ${shapeProblem}`);
    process.exit(1);
  }

  const scriptFiles = getAgentHookScriptFiles(opts.agent);

  if (opts.uninstall) {
    removePath(paths.skillDest, opts.dryRun);
    for (const rel of scriptFiles) {
      removePath(path.join(paths.installDir, rel), opts.dryRun);
    }
    removePath(path.join(paths.installDir, "skills", "handoff"), opts.dryRun);
    removePath(path.join(paths.installDir, AGENT_OPTIONS_NAME), opts.dryRun);
    pruneEmptyDir(path.join(paths.installDir, "hooks", "agents"), opts.dryRun);
    pruneEmptyDir(path.join(paths.installDir, "hooks"), opts.dryRun);
    pruneEmptyDir(path.join(paths.installDir, "skills"), opts.dryRun);
    pruneEmptyDir(paths.installDir, opts.dryRun);

    if (exists && adapter.removeHooks(hooksData, matchFn)) {
      backupFile(paths.hooksFile, opts.dryRun);
      const nextContent = JSON.stringify(hooksData, null, 2) + "\n";
      if (opts.dryRun) {
        console.log(`[dry-run] update ${paths.hooksFile}`);
      } else {
        fs.writeFileSync(paths.hooksFile, nextContent);
      }
    }
    console.log(`Uninstalled handoff skill and hooks for ${agent.label} from ${paths.configDir}`);
    return;
  }

  copyDir(path.join(REPO_ROOT, "skills", "handoff"), paths.skillDest, opts.dryRun);
  copyDir(path.join(REPO_ROOT, "skills", "handoff"), path.join(paths.installDir, "skills", "handoff"), opts.dryRun);
  for (const rel of scriptFiles) {
    copyFile(path.join(REPO_ROOT, rel), path.join(paths.installDir, rel), opts.dryRun);
  }

  const optionsFile = path.join(paths.installDir, AGENT_OPTIONS_NAME);
  if (!opts.noResume && !opts.noAutoSave) {
    removePath(optionsFile, opts.dryRun);
  } else if (opts.dryRun) {
    console.log(`[dry-run] write ${optionsFile}`);
  } else {
    const skipped = { noResume: Boolean(opts.noResume), noAutoSave: Boolean(opts.noAutoSave) };
    fs.writeFileSync(optionsFile, JSON.stringify(skipped) + "\n");
  }

  const cmd = makeAgentHookCommand(paths.hookScriptPath, opts.agent);
  const toMerge = [...adapter.eventGroups.guard];
  if (!opts.noResume) {
    toMerge.push(...adapter.eventGroups.resume);
  }
  if (!opts.noAutoSave) {
    toMerge.push(...adapter.eventGroups.autoSave);
  }
  adapter.mergeHooks(hooksData, toMerge, cmd, matchFn);
  if (opts.noResume) {
    adapter.removeHooks(
      hooksData,
      matchFn,
      adapter.eventGroups.resume.map((def) => def.event)
    );
  }
  if (opts.noAutoSave) {
    adapter.removeHooks(
      hooksData,
      matchFn,
      adapter.eventGroups.autoSave.map((def) => def.event)
    );
  }

  const nextContent = JSON.stringify(hooksData, null, 2) + "\n";
  if (!exists || raw !== nextContent) {
    if (exists) backupFile(paths.hooksFile, opts.dryRun);
    if (opts.dryRun) {
      console.log(`[dry-run] write ${paths.hooksFile}`);
    } else {
      fs.mkdirSync(path.dirname(paths.hooksFile), { recursive: true });
      fs.writeFileSync(paths.hooksFile, nextContent);
    }
  }

  console.log(`Installed handoff skill and hooks for ${agent.label} into ${paths.configDir}`);
  for (const line of adapter.postInstallNotes({ isProject, hooksFile: paths.hooksFile })) {
    console.log(line);
  }
}

function handleAgentInstall(opts) {
  const agent = AGENTS[opts.agent];
  const projectRoot = opts.target || process.cwd();
  const skillDest = path.join(projectRoot, ...agent.projectSkillDir.split("/"));

  if (opts.uninstall) {
    removePath(skillDest, opts.dryRun);
    console.log(`Uninstalled handoff skill for ${agent.label} from ${skillDest}`);
    return;
  }

  copyDir(path.join(REPO_ROOT, "skills", "handoff"), skillDest, opts.dryRun);
  console.log(
    `Installed handoff skill for ${agent.label} into ${skillDest} (note: token warnings and the gate work in Claude Code only)`
  );
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.hooks) {
    if (!opts.agent) {
      console.error(
        `--hooks requires --agent <name>. Agents with hook adapters: ${VALID_HOOK_AGENT_NAMES.join(", ")}`
      );
      process.exit(1);
    }
    if (!Object.prototype.hasOwnProperty.call(HOOK_ADAPTERS, opts.agent)) {
      console.error(
        `--hooks is not available for ${AGENTS[opts.agent].label} (${opts.agent}): no hook adapter yet. Agents with hook adapters: ${VALID_HOOK_AGENT_NAMES.join(", ")}`
      );
      process.exit(1);
    }
    handleAgentHooksInstall(opts);
    return;
  }
  if (opts.agent) {
    handleAgentInstall(opts);
    return;
  }
  const target = resolveTarget(opts);
  const settingsPath = path.join(target, "settings.json");
  const { exists, data: settings } = readSettings(settingsPath);
  const shapeProblem = findListProblem(
    settings.hooks,
    "hooks",
    [...GUARD_EVENTS, ...RESUME_EVENTS, ...AUTO_SAVE_EVENTS].map((event) => ({ event }))
  );
  if (shapeProblem) {
    console.error(`Refusing to modify ${settingsPath}: ${shapeProblem}`);
    process.exit(1);
  }

  if (opts.uninstall) {
    removePath(path.join(target, "skills", "handoff"), opts.dryRun);
    removePath(path.join(target, "skills", "handoff-learnings"), opts.dryRun);
    removePath(path.join(target, "hooks", GUARD_NAME), opts.dryRun);
    removePath(path.join(target, "hooks", RESUME_NAME), opts.dryRun);
    removePath(path.join(target, "hooks", AUTO_SAVE_NAME), opts.dryRun);
    removePath(path.join(target, "hooks", "handoff-config.js"), opts.dryRun);

    if (exists && removeHookHandlers(settings, [GUARD_NAME, RESUME_NAME, AUTO_SAVE_NAME])) {
      backupFile(settingsPath, opts.dryRun);
      if (opts.dryRun) {
        console.log(`[dry-run] update ${settingsPath}`);
      } else {
        fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
      }
    }
    console.log(`Uninstalled handoff from ${target}`);
    return;
  }

  copyDir(path.join(REPO_ROOT, "skills", "handoff"), path.join(target, "skills", "handoff"), opts.dryRun);
  copyDir(path.join(REPO_ROOT, "skills", "learnings"), path.join(target, "skills", "handoff-learnings"), opts.dryRun);
  removePath(path.join(target, "hooks", "handoff-config.js"), opts.dryRun);

  const copies = [
    [path.join(REPO_ROOT, "hooks", GUARD_NAME), path.join(target, "hooks", GUARD_NAME)],
  ];
  if (!opts.noResume) {
    copies.push([path.join(REPO_ROOT, "hooks", RESUME_NAME), path.join(target, "hooks", RESUME_NAME)]);
  }
  if (!opts.noAutoSave) {
    copies.push([path.join(REPO_ROOT, "hooks", AUTO_SAVE_NAME), path.join(target, "hooks", AUTO_SAVE_NAME)]);
  }
  for (const [src, dest] of copies) copyFile(src, dest, opts.dryRun);

  upsertHookHandler(settings, GUARD_EVENTS, GUARD_NAME, makeHookCommand(target, GUARD_NAME, opts));

  if (opts.noResume) {
    removeHookHandlers(settings, [RESUME_NAME]);
    removePath(path.join(target, "hooks", RESUME_NAME), opts.dryRun);
  } else {
    upsertHookHandler(settings, RESUME_EVENTS, RESUME_NAME, makeHookCommand(target, RESUME_NAME, opts));
  }

  if (opts.noAutoSave) {
    removeHookHandlers(settings, [AUTO_SAVE_NAME]);
    removePath(path.join(target, "hooks", AUTO_SAVE_NAME), opts.dryRun);
  } else {
    upsertHookHandler(settings, AUTO_SAVE_EVENTS, AUTO_SAVE_NAME, makeHookCommand(target, AUTO_SAVE_NAME, opts));
  }

  if (exists) backupFile(settingsPath, opts.dryRun);
  if (opts.dryRun) {
    console.log(`[dry-run] write ${settingsPath}`);
  } else {
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  }
  console.log(`Installed handoff into ${target}`);
}

if (require.main === module) {
  main();
}

module.exports = {
  GUARD_NAME,
  RESUME_NAME,
  AUTO_SAVE_NAME,
  AGENT_HOOK_NAME,
  AGENT_OPTIONS_NAME,
  GUARD_EVENTS,
  RESUME_EVENTS,
  AUTO_SAVE_EVENTS,
  AGENTS,
  VALID_AGENT_NAMES,
  HOOK_ADAPTERS,
  VALID_HOOK_AGENT_NAMES,
  handlerMatchesScript,
  resolveHomeDir,
  resolveAgentInstallPaths,
  getAgentHookScriptFiles,
  makeAgentHookCommand,
  parseAgentHookCommand,
  handlerMatchesAgentHook,
  takeCommandToken,
  isNodeExecutable,
};
