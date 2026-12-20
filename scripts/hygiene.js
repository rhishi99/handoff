#!/usr/bin/env node
"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const FORBIDDEN_PATH_PREFIXES = ["docs/superpowers", "obsidian-memory"];
const USER_HOME_POSIX_RE = /(?:^|[^A-Za-z0-9_.-])(\/(?:Users|home)\/[A-Za-z0-9._-]+)/;
const USER_HOME_WIN_RE = /([A-Za-z]:[/\\]Users[/\\][A-Za-z0-9._-]+)/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

function checkTrackedPath(relPath) {
  const norm = relPath.replace(/\\/g, "/");
  if (path.posix.basename(norm) === "PRD.md") {
    return `${norm}: forbidden tracked path (PRD.md)`;
  }
  for (const prefix of FORBIDDEN_PATH_PREFIXES) {
    if (norm === prefix || norm.startsWith(`${prefix}/`)) {
      return `${norm}: forbidden tracked path (${prefix}/)`;
    }
  }
  return null;
}

function scanLine(line) {
  const hits = [];

  const posixMatch = line.match(USER_HOME_POSIX_RE);
  if (posixMatch) {
    hits.push({ category: "absolute user-home path", detail: posixMatch[1] });
  }

  const winMatch = line.match(USER_HOME_WIN_RE);
  if (winMatch) {
    hits.push({ category: "absolute user-home path", detail: winMatch[1] });
  }

  EMAIL_RE.lastIndex = 0;
  let emailMatch;
  while ((emailMatch = EMAIL_RE.exec(line)) !== null) {
    const email = emailMatch[0];
    if (!/noreply/i.test(email)) {
      hits.push({ category: "non-noreply email", detail: email });
      break;
    }
  }

  const uuidMatch = line.match(UUID_RE);
  if (uuidMatch) {
    hits.push({ category: "UUID session id", detail: uuidMatch[0] });
  }

  return hits;
}

function listTrackedFiles(rootDir) {
  const buf = execFileSync("git", ["ls-files", "-z"], {
    cwd: rootDir,
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  return buf
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function runHygiene(rootDir = process.cwd()) {
  const tracked = listTrackedFiles(rootDir);
  const findings = [];

  for (const relPath of tracked) {
    const norm = relPath.replace(/\\/g, "/");
    const pathFinding = checkTrackedPath(norm);
    if (pathFinding) {
      findings.push(pathFinding);
    }

    const fullPath = path.join(rootDir, relPath);
    let buf;
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      buf = fs.readFileSync(fullPath);
    } catch {
      continue;
    }

    if (buf.includes(0)) continue;

    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const hits = scanLine(lines[i]);
      for (const hit of hits) {
        findings.push(`${norm}:${i + 1}: ${hit.category} (${hit.detail})`);
      }
    }
  }

  return findings;
}

if (require.main === module) {
  try {
    const findings = runHygiene(process.cwd());
    if (findings.length > 0) {
      for (const f of findings) {
        console.error(f);
      }
      process.exit(1);
    }
    process.exit(0);
  } catch (err) {
    console.error(`hygiene check failed: ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  checkTrackedPath,
  scanLine,
  runHygiene,
};
