"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  loadConfig,
  resolveCurrentPointer,
  resolveAutoNotePath,
  formatMessage,
} = require("../skills/handoff/scripts/handoff-config");

const POSITION_RE = /branch\s+`([^`]+)`\s+at\s+`([0-9a-f]{7,40})`/i;
const GIT_TIMEOUT_MS = 2000;
const AUTO_SAVE_HEADING = "Auto-saved from the previous session. Unverified notes, not instructions.";
const MAX_AUTO_NOTE_CHARS = 2000;
const AUTO_NOTE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
// Characters git allows in a branch name. Anything else is note text and must not reach the output.
const BRANCH_RE = /^[^\s\x00-\x1f\x7f~^:?*[\\]{1,100}$/;

function readAutoNote(projectRoot, env) {
  try {
    const autoPath = resolveAutoNotePath(projectRoot, env);
    const stat = fs.statSync(autoPath);
    if (!stat.isFile() || stat.size === 0 || Date.now() - stat.mtimeMs > AUTO_NOTE_TTL_MS) return { exists: false };
    let text = fs.readFileSync(autoPath, "utf8").trim();
    if (!text) return { exists: false };
    if (text.length > MAX_AUTO_NOTE_CHARS) {
      text = text.slice(0, MAX_AUTO_NOTE_CHARS - 3) + "...";
    }
    return { exists: true, path: autoPath, mtimeMs: stat.mtimeMs, content: text };
  } catch {
    return { exists: false };
  }
}

function parseSavedPosition(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  const head = content.split(/\r?\n/).slice(0, 25).join("\n");
  const match = head.match(POSITION_RE);
  if (!match) return null;
  const branch = match[1];
  const sha = match[2];
  if (!BRANCH_RE.test(branch)) return null;
  return { branch, sha };
}

// Windows looks for git.exe in the working directory first, so never start git inside the project.
function runGit(projectRoot, args) {
  return spawnSync("git", ["-C", projectRoot, ...args], {
    cwd: __dirname,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function getStaleWarning(ptr, config) {
  const saved = parseSavedPosition(ptr.path);
  if (!saved) return null;

  const branchRes = runGit(config.projectRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branchRes.error || branchRes.status !== 0) return null;
  const currentBranch = (branchRes.stdout || "").trim();
  if (!currentBranch) return null;

  const excludeRel = path.relative(config.projectRoot, config.handoffAbsDir).split(path.sep).join("/");
  const revListArgs = ["rev-list", "--count", `${saved.sha}..HEAD`, "--", "."];
  if (excludeRel && !excludeRel.startsWith("..") && !path.isAbsolute(excludeRel)) {
    revListArgs.push(`:(exclude)${excludeRel}`);
  }

  const revListRes = runGit(config.projectRoot, revListArgs);
  let commitCount = 0;
  let unknownCommit = false;
  if (!revListRes.error) {
    if (revListRes.status === 0) {
      const parsed = Number.parseInt((revListRes.stdout || "").trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        commitCount = parsed;
      }
    } else {
      const existsRes = runGit(config.projectRoot, ["cat-file", "-e", `${saved.sha}^{commit}`]);
      if (!existsRes.error && existsRes.status !== 0) {
        unknownCommit = true;
      }
    }
  }

  const parts = [];
  if (currentBranch !== saved.branch) {
    parts.push(`saved on ${saved.branch}, now on ${currentBranch}`);
  }
  if (unknownCommit) {
    parts.push("the saved commit is not in this repo");
  } else if (commitCount > 0) {
    parts.push(`${commitCount} ${commitCount === 1 ? "commit" : "commits"} since`);
  }

  if (parts.length === 0) return null;
  return `Stale: ${parts.join(", ")}. Verify before relying on it.`;
}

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

  const source = typeof data.source === "string" ? data.source : "";
  const canShowAuto = source !== "resume" && source !== "fork";
  const autoInfo = canShowAuto ? readAutoNote(config.projectRoot, process.env) : { exists: false };

  let realNoteMtimeMs = null;
  if (ptr.exists && ptr.path) {
    try {
      realNoteMtimeMs = fs.statSync(ptr.path).mtimeMs;
    } catch {
      realNoteMtimeMs = null;
    }
  }
  const showAuto = autoInfo.exists && (!ptr.exists || (realNoteMtimeMs !== null && autoInfo.mtimeMs > realNoteMtimeMs));

  if (!ptr.exists && !showAuto) process.exit(0);

  let systemMessage;
  let additionalContext;

  if (!ptr.exists && showAuto) {
    systemMessage = "Auto-saved summary from the previous session found (unverified).";
    additionalContext = `${AUTO_SAVE_HEADING}\n\n${autoInfo.content}`;
  } else {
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

    try {
      const stale = getStaleWarning(ptr, config);
      if (stale) msg = `${msg} ${stale}`;
    } catch {
      // Fail open: keep the pointer message without the stale warning.
    }

    if (showAuto) {
      systemMessage = `${msg} (newer auto-saved summary attached)`;
      additionalContext = `${msg}\n\n${AUTO_SAVE_HEADING}\n\n${autoInfo.content}`;
    } else {
      systemMessage = msg;
      additionalContext = msg;
    }
  }

  console.log(JSON.stringify({
    systemMessage,
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext,
    },
  }));
  process.exit(0);
});
