#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { loadConfig, loadLogTemplate } = require(path.resolve(__dirname, "..", "..", "..", "hooks", "handoff-config.js"));

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatLocalDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatLocalTime(date = new Date()) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function parseArgs(argv) {
  const opts = { date: null, time: null, cwd: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--date") {
      if (i + 1 >= argv.length) return { error: "missing value for --date" };
      opts.date = argv[++i];
    } else if (arg === "--time") {
      if (i + 1 >= argv.length) return { error: "missing value for --time" };
      opts.time = argv[++i];
    } else if (arg === "--cwd") {
      if (i + 1 >= argv.length) return { error: "missing value for --cwd" };
      opts.cwd = argv[++i];
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  const now = new Date();
  const date = opts.date === null ? formatLocalDate(now) : opts.date;
  const time = opts.time === null ? formatLocalTime(now) : opts.time;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { error: `invalid --date "${date}" (expected YYYY-MM-DD)` };
  }
  if (!/^\d{2}:\d{2}$/.test(time)) {
    return { error: `invalid --time "${time}" (expected HH:MM)` };
  }
  return { date, time, cwd: opts.cwd };
}

function writeLogEntry({ cwd = process.cwd(), env = process.env, date, time } = {}) {
  const now = new Date();
  const resolvedDate = date || formatLocalDate(now);
  const resolvedTime = time || formatLocalTime(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(resolvedDate)) {
    throw new Error(`invalid date "${resolvedDate}" (expected YYYY-MM-DD)`);
  }
  if (!/^\d{2}:\d{2}$/.test(resolvedTime)) {
    throw new Error(`invalid time "${resolvedTime}" (expected HH:MM)`);
  }

  const config = loadConfig({ cwd, env });
  const tpl = loadLogTemplate(config);
  const logsDir = path.join(config.handoffAbsDir, "logs");
  const filename = config.layout === "obsidian" ? `handoff-${resolvedDate}.md` : `${resolvedDate}.md`;
  const logPath = path.join(logsDir, filename);

  fs.mkdirSync(logsDir, { recursive: true });

  const rendered = tpl.content.replace(/<HH:MM>/g, () => resolvedTime).replace(/\r?\n$/, "");
  let existing = "";
  try {
    existing = fs.readFileSync(logPath, "utf8");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }

  const isEmpty = existing.trim().length === 0;
  let nextContent;
  if (isEmpty) {
    if (config.layout === "obsidian" && !/^##\s+Current\b/m.test(rendered)) {
      nextContent = `## Current\n- **Live state:** updated ${resolvedDate}.\n- **Next:** \n\n${rendered}\n`;
    } else {
      nextContent = `${rendered}\n`;
    }
  } else {
    const trimmedEnd = existing.replace(/\s+$/, "");
    nextContent = `${trimmedEnd}\n\n${rendered}\n`;
  }

  fs.writeFileSync(logPath, nextContent, "utf8");
  return {
    path: logPath,
    source: tpl.source,
    templatePath: tpl.path,
  };
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(`usage: node write-log.js [--date YYYY-MM-DD] [--time HH:MM] [--cwd <dir>]\n${parsed.error}`);
    return 1;
  }
  try {
    const result = writeLogEntry({
      cwd: parsed.cwd,
      env: process.env,
      date: parsed.date,
      time: parsed.time,
    });
    console.log(`Wrote ${result.path} (template: ${result.source})`);
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  formatLocalDate,
  formatLocalTime,
  parseArgs,
  writeLogEntry,
  main,
};
