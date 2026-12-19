#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const GUARD_NAME = "session-length-guard.js";
const RESUME_NAME = "resume-pointer.js";
const GUARD_EVENTS = ["UserPromptSubmit", "PostToolUse", "PreToolUse"];
const RESUME_EVENTS = ["SessionStart", "PostCompact"];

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

function entryMatchesScript(entry, scriptName) {
  const list = Array.isArray(entry && entry.hooks) ? entry.hooks : [];
  return list.some((h) => typeof h.command === "string" && h.command.includes(scriptName));
}

function makeHookEntry(scriptAbsPath) {
  const cmd = `node "${scriptAbsPath.split(path.sep).join("/")}"`;
  return { hooks: [{ type: "command", command: cmd, timeout: 10 }] };
}

function copyFile(src, dest, dryRun) {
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
    removePath(path.join(target, "hooks", "lib", "config.js"), opts.dryRun);

    if (exists && settings.hooks && typeof settings.hooks === "object") {
      for (const ev of Object.keys(settings.hooks)) {
        if (!Array.isArray(settings.hooks[ev])) continue;
        const filtered = settings.hooks[ev].filter(
          (e) => !entryMatchesScript(e, GUARD_NAME) && !entryMatchesScript(e, RESUME_NAME)
        );
        if (filtered.length > 0) settings.hooks[ev] = filtered;
        else delete settings.hooks[ev];
      }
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
    [path.join(REPO_ROOT, "hooks", "lib", "config.js"), path.join(target, "hooks", "lib", "config.js")],
    [path.join(REPO_ROOT, "hooks", GUARD_NAME), path.join(target, "hooks", GUARD_NAME)],
  ];
  if (!opts.noResume) {
    copies.push([path.join(REPO_ROOT, "hooks", RESUME_NAME), path.join(target, "hooks", RESUME_NAME)]);
  }
  for (const [src, dest] of copies) copyFile(src, dest, opts.dryRun);

  if (!settings.hooks || typeof settings.hooks !== "object") settings.hooks = {};

  const guardPath = path.join(target, "hooks", GUARD_NAME);
  for (const ev of GUARD_EVENTS) {
    const arr = Array.isArray(settings.hooks[ev]) ? settings.hooks[ev] : [];
    const idx = arr.findIndex((e) => entryMatchesScript(e, GUARD_NAME));
    const entry = makeHookEntry(guardPath);
    if (idx === -1) arr.push(entry);
    else arr[idx] = entry;
    settings.hooks[ev] = arr;
  }

  if (!opts.noResume) {
    const resumePath = path.join(target, "hooks", RESUME_NAME);
    for (const ev of RESUME_EVENTS) {
      const arr = Array.isArray(settings.hooks[ev]) ? settings.hooks[ev] : [];
      const idx = arr.findIndex((e) => entryMatchesScript(e, RESUME_NAME));
      const entry = makeHookEntry(resumePath);
      if (idx === -1) arr.push(entry);
      else arr[idx] = entry;
      settings.hooks[ev] = arr;
    }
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

main();
