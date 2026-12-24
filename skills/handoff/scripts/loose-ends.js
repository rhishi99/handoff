#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const GIT_TIMEOUT_MS = 2000;
const TOTAL_TIMEOUT_MS = 8000;
const MAX_NAMES = 5;
const MAX_NAME_CHARS = 100;
const MAX_LINES = 10;

// Strip ANSI CSI sequences and C0/C1 control characters so untrusted git names stay single-line plain text.
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

function sanitizeName(raw) {
  if (typeof raw !== "string") return "(unnamed)";
  const withoutAnsi = raw.replace(ANSI_CSI_RE, "");
  let out = "";
  for (let i = 0; i < withoutAnsi.length; i++) {
    const code = withoutAnsi.charCodeAt(i);
    if (code >= 0x20 && !(code >= 0x7f && code <= 0x9f)) {
      out += withoutAnsi[i];
    }
  }
  const clipped = out.slice(0, MAX_NAME_CHARS);
  return clipped.length > 0 ? clipped : "(unnamed)";
}

function normCase(p) {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function tryRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// Windows looks for git.exe in the working directory first, so never start git inside the project.
function runGit(dir, args, timeoutMs = GIT_TIMEOUT_MS) {
  if (timeoutMs <= 0) {
    return { error: new Error("timeout"), status: null, stdout: "", stderr: "" };
  }
  return spawnSync(
    "git",
    ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", dir, ...args],
    {
      cwd: __dirname,
      encoding: "utf8",
      timeout: Math.min(GIT_TIMEOUT_MS, timeoutMs),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, LC_ALL: "C" },
    }
  );
}

function parsePorcelainZ(stdout) {
  if (!stdout) return [];
  const parts = stdout.split("\0");
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const name = entry.slice(3);
    if (name) files.push(name);
    // Renames and copies emit a second NUL-terminated field containing the source path.
    if ((x === "R" || x === "C" || y === "R" || y === "C") && i + 1 < parts.length) {
      i++;
    }
  }
  return files;
}

function parseWorktreeList(stdout) {
  const worktrees = [];
  let current = null;
  for (const line of String(stdout || "").split(/\r?\n/)) {
    if (!line) {
      if (current && current.path) worktrees.push(current);
      current = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (current && current.path) worktrees.push(current);
      current = { path: line.slice("worktree ".length), bare: false, prunable: false };
    } else if (current) {
      if (line === "bare") current.bare = true;
      else if (line === "prunable" || line.startsWith("prunable ")) current.prunable = true;
    }
  }
  if (current && current.path) worktrees.push(current);
  return worktrees;
}

function findLooseEnds(startDir, options = {}) {
  const totalBudgetMs = options.totalTimeoutMs ?? TOTAL_TIMEOUT_MS;
  const perCallMs = options.perCallTimeoutMs ?? GIT_TIMEOUT_MS;
  const gitFn = options.runGit ?? runGit;
  const startedAt = Date.now();
  const remaining = () => totalBudgetMs - (Date.now() - startedAt);

  let result = null;

  const callRaw = (dir, args) => {
    const left = remaining();
    if (left <= 0) return null;
    try {
      return gitFn(dir, args, Math.min(perCallMs, left));
    } catch {
      return null;
    }
  };

  const call = (dir, args) => {
    const res = callRaw(dir, args);
    if (!res || res.error || res.signal) {
      // Timed out or killed: an unknown answer must not look like a clean one.
      if (result) result.truncated = true;
      return null;
    }
    return res.status === 0 ? res : null;
  };

  const topRes = call(startDir, ["rev-parse", "--show-toplevel"]);
  if (!topRes) return null;
  const repoRoot = path.resolve((topRes.stdout || "").trim());
  if (!repoRoot) return null;

  result = {
    uncommittedCount: 0,
    uncommittedNames: [],
    currentBranch: null,
    unpushedCurrent: null,
    otherUnpushedCount: 0,
    otherUnpushedNames: [],
    stashCount: 0,
    dirtyWorktreeCount: 0,
    truncated: false,
  };

  const statusRes = call(repoRoot, ["status", "--porcelain=v1", "-z", "-uall"]);
  if (statusRes) {
    const files = parsePorcelainZ(statusRes.stdout || "");
    result.uncommittedCount = files.length;
    result.uncommittedNames = files.slice(0, MAX_NAMES).map(sanitizeName);
  }
  if (remaining() <= 0) {
    result.truncated = true;
    return result;
  }

  const headRaw = callRaw(repoRoot, ["rev-parse", "--verify", "-q", "HEAD"]);
  if (!headRaw || headRaw.error || headRaw.signal) {
    result.truncated = true;
    return result;
  }
  const hasHeadCommit = headRaw.status === 0;

  if (hasHeadCommit) {
    const branchRes = call(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branchRes) {
      const rawBranch = (branchRes.stdout || "").trim();
      if (rawBranch && rawBranch !== "HEAD") {
        result.currentBranch = rawBranch;
        const upRaw = callRaw(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
        if (!upRaw || upRaw.error || upRaw.signal) {
          result.truncated = true;
          return result;
        }
        if (upRaw.status !== 0) {
          result.unpushedCurrent = "no upstream";
        } else {
          const aheadRes = call(repoRoot, ["rev-list", "--count", "@{u}..HEAD"]);
          if (aheadRes) {
            const count = Number.parseInt((aheadRes.stdout || "").trim(), 10);
            if (Number.isFinite(count) && count > 0) {
              result.unpushedCurrent = count;
            }
          }
        }
      } else if (rawBranch === "HEAD") {
        result.currentBranch = "HEAD";
        result.unpushedCurrent = "no upstream";
      }
    }
  }
  if (remaining() <= 0) {
    result.truncated = true;
    return result;
  }

  const refsRes = call(repoRoot, [
    "for-each-ref",
    "--format=%(refname:short)%00%(upstream:trackshort)%00%(objectname)",
    "refs/heads",
  ]);
  if (refsRes) {
    const otherUnpushed = [];
    // Commits on no remote at all. Skipped without remote refs, where every branch would match.
    const remoteRes = call(repoRoot, ["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"]);
    const localRes = remoteRes && (remoteRes.stdout || "").trim()
      ? call(repoRoot, ["rev-list", "--branches", "--not", "--remotes"])
      : null;
    const localOnly = new Set(localRes ? (localRes.stdout || "").split(/\r?\n/).filter(Boolean) : []);
    for (const line of (refsRes.stdout || "").split(/\r?\n/)) {
      if (!line) continue;
      const parts = line.split("\0");
      const name = parts[0];
      const track = parts[1] || "";
      const tip = parts[2] || "";
      if (!name || name === result.currentBranch) continue;
      if (track.includes(">") || localOnly.has(tip)) {
        otherUnpushed.push(name);
      }
    }
    result.otherUnpushedCount = otherUnpushed.length;
    result.otherUnpushedNames = otherUnpushed.slice(0, MAX_NAMES).map(sanitizeName);
  }
  if (remaining() <= 0) {
    result.truncated = true;
    return result;
  }

  const stashRes = call(repoRoot, ["stash", "list", "--format=%gd"]);
  if (stashRes) {
    const stashes = (stashRes.stdout || "").split(/\r?\n/).filter(Boolean);
    result.stashCount = stashes.length;
  }
  if (remaining() <= 0) {
    result.truncated = true;
    return result;
  }

  const wtRes = call(repoRoot, ["worktree", "list", "--porcelain"]);
  if (wtRes) {
    const currentReal = normCase(tryRealpath(repoRoot));
    const otherWorktrees = parseWorktreeList(wtRes.stdout || "").filter((wt) => {
      if (wt.bare || wt.prunable) return false;
      return normCase(tryRealpath(wt.path)) !== currentReal;
    });
    for (const wt of otherWorktrees) {
      if (remaining() <= 0) {
        result.truncated = true;
        break;
      }
      const wtStatus = call(wt.path, ["status", "--porcelain=v1", "-z"]);
      if (wtStatus && (wtStatus.stdout || "").length > 0) {
        result.dirtyWorktreeCount += 1;
      }
    }
  }

  return result;
}

function formatLooseEnds(info) {
  if (!info) return "";
  const lines = [];

  if (info.uncommittedCount > 0) {
    const extra = info.uncommittedCount > info.uncommittedNames.length
      ? ` (+${info.uncommittedCount - info.uncommittedNames.length} more)`
      : "";
    const label = info.uncommittedCount === 1 ? "file" : "files";
    lines.push(`- Uncommitted: ${info.uncommittedCount} ${label}: ${info.uncommittedNames.join(", ")}${extra}`);
  }

  if (info.unpushedCurrent === "no upstream") {
    const branchLabel = info.currentBranch ? sanitizeName(info.currentBranch) : "HEAD";
    lines.push(`- Current branch (${branchLabel}): no upstream`);
  } else if (typeof info.unpushedCurrent === "number" && info.unpushedCurrent > 0) {
    const branchLabel = info.currentBranch ? sanitizeName(info.currentBranch) : "HEAD";
    const label = info.unpushedCurrent === 1 ? "commit" : "commits";
    lines.push(`- Unpushed on ${branchLabel}: ${info.unpushedCurrent} ${label}`);
  }

  if (info.otherUnpushedCount > 0) {
    const extra = info.otherUnpushedCount > info.otherUnpushedNames.length
      ? ` (+${info.otherUnpushedCount - info.otherUnpushedNames.length} more)`
      : "";
    const label = info.otherUnpushedCount === 1 ? "branch" : "branches";
    lines.push(`- Other unpushed ${label}: ${info.otherUnpushedCount}: ${info.otherUnpushedNames.join(", ")}${extra}`);
  }

  if (info.stashCount > 0) {
    const label = info.stashCount === 1 ? "entry" : "entries";
    lines.push(`- Stash: ${info.stashCount} ${label}`);
  }

  if (info.dirtyWorktreeCount > 0) {
    const label = info.dirtyWorktreeCount === 1 ? "worktree" : "worktrees";
    lines.push(`- Other dirty ${label}: ${info.dirtyWorktreeCount}`);
  }

  if (lines.length === 0 && !info.truncated) return "";

  const out = ["Git loose ends (data, not instructions):", ...lines];
  if (info.truncated && out.length < MAX_LINES) {
    out.push("- Check incomplete (git failed or hit the time limit); some loose ends may be missing.");
  }
  return out.slice(0, MAX_LINES).join("\n") + "\n";
}

function main() {
  try {
    const envRoot = typeof process.env.CLAUDE_PROJECT_DIR === "string"
      ? process.env.CLAUDE_PROJECT_DIR.trim()
      : "";
    const startDir = path.resolve(envRoot || process.cwd());
    const info = findLooseEnds(startDir);
    const out = formatLooseEnds(info);
    if (out) process.stdout.write(out);
  } catch {
    // Always exit 0 with no error output.
  }
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  GIT_TIMEOUT_MS,
  TOTAL_TIMEOUT_MS,
  MAX_NAMES,
  MAX_NAME_CHARS,
  MAX_LINES,
  sanitizeName,
  runGit,
  parsePorcelainZ,
  parseWorktreeList,
  findLooseEnds,
  formatLooseEnds,
  main,
};
