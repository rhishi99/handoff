#!/usr/bin/env node
"use strict";

const guard = require("./session-length-guard");
const resume = require("./resume-pointer");
const autoSave = require("./auto-save");

const AGENTS = Object.freeze({
  codex: () => require("./agents/codex"),
  antigravity: () => require("./agents/antigravity"),
  copilot: () => require("./agents/copilot"),
});

const STRIPPED_ENV_KEYS = new Set([
  "CLAUDE_PROJECT_DIR",
  "CLAUDE_PLUGIN_ROOT",
  "CLAUDE_CODE_ENTRYPOINT",
]);

function cleanEnv(baseEnv = process.env) {
  const env = {};
  if (!baseEnv || typeof baseEnv !== "object") return env;
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!STRIPPED_ENV_KEYS.has(key.toUpperCase())) {
      env[key] = value;
    }
  }
  return env;
}

function getAgent(agentName) {
  if (typeof agentName !== "string") return null;
  if (!Object.prototype.hasOwnProperty.call(AGENTS, agentName)) return null;
  return AGENTS[agentName]();
}

function handleHook(agentName, payload, baseEnv = process.env) {
  const agent = getAgent(agentName);
  if (!agent) return "";
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";

  const event = agent.toEvent(payload);
  if (!event || typeof event !== "object" || Array.isArray(event)) return "";

  const env = cleanEnv(baseEnv);
  let result = null;

  if (event.kind === "session-start") {
    result = resume.decide(event, {
      env,
      skillCommand: agent.skillCommand,
      learningsCommand: agent.learningsCommand,
    });
  } else if (event.kind === "save") {
    autoSave.decide(event, {
      env,
      readSummary: agent.readSummary,
    });
    return "";
  } else if (
    event.kind === "prompt" ||
    event.kind === "before-tool" ||
    event.kind === "after-tool"
  ) {
    if (event.kind === "prompt" && typeof agent.recordPrompt === "function") {
      agent.recordPrompt(event, env);
    }
    if (event.kind === "after-tool" && typeof agent.recordTool === "function") {
      agent.recordTool(event, env);
    }
    result = guard.decide(event, {
      env,
      readTokens: agent.readTokens,
      skillCommand: agent.skillCommand,
      statePrefix: agentName,
      allowReadShell: true,
      allowPatch: true,
      allowedWork: agent.allowedWork,
      getSkillRoots: agent.getSkillRoots,
    });
  } else {
    return "";
  }

  if (!result) return "";
  const reply = agent.toReply(event.kind, result);
  return typeof reply === "string" ? reply : "";
}

function main() {
  const agentName = process.argv[2];
  if (!getAgent(agentName)) process.exit(0);

  let raw = "";
  process.stdin.on("error", () => process.exit(0));
  process.stdin.on("data", (chunk) => {
    raw += chunk;
  });
  process.stdin.on("end", () => {
    try {
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        process.exit(0);
      }
      const reply = handleHook(agentName, payload, process.env);
      if (reply) {
        process.stdout.write(reply + "\n");
      }
    } catch {
      // Fail open: print nothing and never fail the agent.
    }
    process.exit(0);
  });
}

if (require.main === module) {
  main();
}

module.exports = { AGENTS, cleanEnv, getAgent, handleHook };
