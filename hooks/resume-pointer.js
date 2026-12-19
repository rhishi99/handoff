"use strict";

const { loadConfig, resolveCurrentPointer } = require("./handoff-config");

let raw = "";
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  let data = {};
  try {
    data = JSON.parse(raw || "{}");
  } catch {
    process.exit(0);
  }
  const event = data.hook_event_name || "SessionStart";
  let config;
  let ptr;
  try {
    config = loadConfig({ cwd: data.cwd, env: process.env });
    ptr = resolveCurrentPointer(config);
  } catch {
    process.exit(0);
  }
  if (!ptr.exists) process.exit(0);

  const action = ptr.readHint
    ? `run ${ptr.readHint} on it to read the Current block`
    : `read it to resume where the last session left off`;
  const msg = `Handoff found: ${ptr.displayPath} — ${action}.`;

  console.log(JSON.stringify({
    systemMessage: msg,
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: msg,
    },
  }));
  process.exit(0);
});
