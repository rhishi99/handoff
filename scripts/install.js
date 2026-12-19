#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const GUARD_NAME = "session-length-guard.js";
const RESUME_NAME = "resume-pointer.js";
const GUARD_EVENTS = ["UserPromptSubmit", "PostToolUse", "PreToolUse"];
const RESUME_EVENTS = ["SessionStart"];

function parseArgs(argv) {
  const opts = { project: false, dryRun: false, uninstall: false, noResume: false, target: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--project") opts.project = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--uninstall") opts.uninstall = true;
    else if (a === "--no-resume") opts.noResume = true;
    else if (a === "--target" && argv[i + 1]) opts.target = path.resolve(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/install.js [--project | --target <dir>] [--no-resume] [--dry-run] [--uninstall]"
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

function readSettings(settingsPath) {
  if (!fs.existsSync(settingsPath)) return { exists: false, data: {} };
  const raw = fs.readFileSync(settingsPath, "utf8");
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("settings.json root must be an object");
    }
    return { exists: true, data: parsed };
  } catch (err) {
    console.error(`Refusing to modify invalid JSON in ${settingsPath}: ${err.message}`);
    process.exit(1);
  }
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
    if (!srcBuf.equals(destBuf)) {
      backupFile(dest, dryRun);
    }
  }
  if (dryRun) {
    console.log(`[dry-run] copy ${src} -> ${dest}`);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function removePath(p, dryRun) {
  if (!fs.existsSync(p)) return;
  if (dryRun) {
    console.log(`[dry-run] remove ${p}`);
    return;
  }
  fs.rmSync(p, { recursive: true, force: true });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const target = resolveTarget(opts);
  const settingsPath = path.join(target, "settings.json");
  const { exists, data: settings } = readSettings(settingsPath);

  if (opts.uninstall) {
    removePath(path.join(target, "skills", "handoff"), opts.dryRun);
    removePath(path.join(target, "hooks", GUARD_NAME), opts.dryRun);
    removePath(path.join(target, "hooks", RESUME_NAME), opts.dryRun);
    removePath(path.join(target, "hooks", "handoff-config.js"), opts.dryRun);

    if (exists && removeHookHandlers(settings, [GUARD_NAME, RESUME_NAME])) {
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

  const copies = [
    [path.join(REPO_ROOT, "skills", "handoff", "SKILL.md"), path.join(target, "skills", "handoff", "SKILL.md")],
    [path.join(REPO_ROOT, "hooks", "handoff-config.js"), path.join(target, "hooks", "handoff-config.js")],
    [path.join(REPO_ROOT, "hooks", GUARD_NAME), path.join(target, "hooks", GUARD_NAME)],
  ];
  if (!opts.noResume) {
    copies.push([path.join(REPO_ROOT, "hooks", RESUME_NAME), path.join(target, "hooks", RESUME_NAME)]);
  }
  for (const [src, dest] of copies) copyFile(src, dest, opts.dryRun);

  upsertHookHandler(settings, GUARD_EVENTS, GUARD_NAME, makeHookCommand(target, GUARD_NAME, opts));

  if (opts.noResume) {
    removeHookHandlers(settings, [RESUME_NAME]);
    removePath(path.join(target, "hooks", RESUME_NAME), opts.dryRun);
  } else {
    upsertHookHandler(settings, RESUME_EVENTS, RESUME_NAME, makeHookCommand(target, RESUME_NAME, opts));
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
  GUARD_EVENTS,
  RESUME_EVENTS,
  handlerMatchesScript,
};
