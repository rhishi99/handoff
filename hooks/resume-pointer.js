"use strict";

const { loadConfig, resolveCurrentPointer, formatMessage } = require("../skills/handoff/scripts/handoff-config");

let raw = "";
process.stdin.on("error", () => process.exit(0));
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  let data = {};
  try {
    data = JSON.parse(raw || "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) process.exit(0);
  } catch {
    process.exit(0);
  }
  const event = data.hook_event_name || "SessionStart";
  let config;
  let ptr;
  try {
    config = loadConfig({ cwd: data.cwd, env: process.env });
    if (!config.enabled || !config.resume) process.exit(0);
    ptr = resolveCurrentPointer(config);
  } catch {
    process.exit(0);
  }
  if (!ptr.exists) process.exit(0);

  let msg;
  if (config.messages.resume) {
    const skillCmd = process.env.CLAUDE_PLUGIN_ROOT ? "/handoff:handoff" : "/handoff";
    msg = formatMessage(config.messages.resume, {
      tokens: "",
      limit: "",
      dir: config.handoffDir,
      command: skillCmd,
    });
  } else {
    const action = ptr.readHint
      ? `run ${ptr.readHint} on it to read the Current block`
      : `read it to resume where the last session left off`;
    msg = `Handoff found: ${ptr.displayPath} — ${action}.`;
  }

  console.log(JSON.stringify({
    systemMessage: msg,
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: msg,
    },
  }));
  process.exit(0);
});
