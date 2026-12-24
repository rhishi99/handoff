"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.resolve(__dirname, "..", "skills", "handoff", "scripts", "loose-ends.js");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-loose-ends-test-"));
const tmpCfgDir = path.join(tmpRoot, "claude-config");
fs.mkdirSync(tmpCfgDir, { recursive: true });
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

let seq = 0;

function git(cwd, args) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@users.noreply.github.com",
    },
  });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return (res.stdout || "").trim();
}

function makeTempDir(label) {
  const dir = path.join(tmpRoot, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function setUpstream(repo, branch) {
  const sha = git(repo, ["rev-parse", "HEAD"]);
  git(repo, ["update-ref", `refs/remotes/origin/${branch}`, sha]);
  git(repo, ["config", `branch.${branch}.remote`, "origin"]);
  git(repo, ["config", `branch.${branch}.merge`, `refs/heads/${branch}`]);
}

function makeRepoWithRemote(label) {
  const base = makeTempDir(label);
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo, { recursive: true });

  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.name", "Test"]);
  git(repo, ["config", "user.email", "test@users.noreply.github.com"]);
  git(repo, ["config", "remote.origin.url", "disabled://local"]);
  git(repo, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);

  fs.writeFileSync(path.join(repo, "README.md"), "hello\n", "utf8");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-m", "initial"]);
  setUpstream(repo, "main");

  return { base, repo };
}

function runLooseEnds(cwd, extraEnv = {}, args = []) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("HANDOFF_") || k.startsWith("CLAUDE_")) {
      delete env[k];
    }
  }
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...env,
      CLAUDE_CONFIG_DIR: tmpCfgDir,
      ...extraEnv,
    },
  });
}

test("clean repository prints nothing and exits 0", () => {
  const { repo } = makeRepoWithRemote("clean");
  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "");
});

test("dirty repository prints uncommitted count with up to 5 names and labels output as data", () => {
  const { repo } = makeRepoWithRemote("dirty");
  for (let i = 1; i <= 7; i++) {
    fs.writeFileSync(path.join(repo, `file-${i}.txt`), `data ${i}\n`, "utf8");
  }
  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trimEnd().split(/\r?\n/);
  assert.ok(lines.length > 0 && lines.length <= 10, `expected 1..10 lines, got ${lines.length}`);
  assert.match(lines[0], /data/i, "first line must label output as data");
  assert.match(res.stdout, /7 files/i);
  assert.match(res.stdout, /file-1\.txt/);
  assert.match(res.stdout, /file-5\.txt/);
  assert.doesNotMatch(res.stdout, /file-6\.txt/);
  assert.match(res.stdout, /\+2 more/);
});

test("reports unpushed commits on current branch and on other local branches", () => {
  const { repo } = makeRepoWithRemote("unpushed");

  // Create another local branch with upstream and an unpushed commit
  git(repo, ["checkout", "-b", "feat-a"]);
  fs.writeFileSync(path.join(repo, "feat.txt"), "a\n", "utf8");
  git(repo, ["add", "feat.txt"]);
  git(repo, ["commit", "-m", "feat base"]);
  setUpstream(repo, "feat-a");
  fs.writeFileSync(path.join(repo, "feat.txt"), "b\n", "utf8");
  git(repo, ["add", "feat.txt"]);
  git(repo, ["commit", "-m", "feat unpushed"]);

  // Back to main with 2 unpushed commits
  git(repo, ["checkout", "main"]);
  fs.writeFileSync(path.join(repo, "m1.txt"), "1\n", "utf8");
  git(repo, ["add", "m1.txt"]);
  git(repo, ["commit", "-m", "m1"]);
  fs.writeFileSync(path.join(repo, "m2.txt"), "2\n", "utf8");
  git(repo, ["add", "m2.txt"]);
  git(repo, ["commit", "-m", "m2"]);

  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /data/i);
  assert.match(res.stdout, /main.*2 commits/i);
  assert.match(res.stdout, /1.*feat-a/i);
});

test("reports no upstream when current branch has commits and no upstream", () => {
  const { repo } = makeRepoWithRemote("no-upstream");
  git(repo, ["checkout", "-b", "local-only"]);
  fs.writeFileSync(path.join(repo, "local.txt"), "x\n", "utf8");
  git(repo, ["add", "local.txt"]);
  git(repo, ["commit", "-m", "local commit"]);

  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /data/i);
  assert.match(res.stdout, /local-only/);
  assert.match(res.stdout, /no upstream/i);
});

test("reports stash count", () => {
  const { repo } = makeRepoWithRemote("stash");
  fs.writeFileSync(path.join(repo, "README.md"), "change 1\n", "utf8");
  git(repo, ["stash", "push", "-m", "first stash"]);
  fs.writeFileSync(path.join(repo, "README.md"), "change 2\n", "utf8");
  git(repo, ["stash", "push", "-m", "second stash"]);

  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /data/i);
  assert.match(res.stdout, /stash.*2/i);
});

test("reports other worktrees with uncommitted changes and ignores clean worktrees", () => {
  const { base, repo } = makeRepoWithRemote("worktree");
  const dirtyWt = path.join(base, "wt-dirty");
  const cleanWt = path.join(base, "wt-clean");
  git(repo, ["worktree", "add", "-b", "wt-dirty-br", dirtyWt]);
  git(repo, ["worktree", "add", "-b", "wt-clean-br", cleanWt]);
  setUpstream(dirtyWt, "wt-dirty-br");
  setUpstream(cleanWt, "wt-clean-br");

  fs.writeFileSync(path.join(dirtyWt, "uncommitted.txt"), "dirty\n", "utf8");

  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /data/i);
  assert.match(res.stdout, /dirty worktree.*1/i);
});

test("not a git repository prints nothing and exits 0", () => {
  const dir = makeTempDir("not-git");
  const res = runLooseEnds(dir);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "");
});

test("missing git binary prints nothing and exits 0", () => {
  const { repo } = makeRepoWithRemote("missing-git");
  const emptyBin = makeTempDir("empty-bin");
  const res = runLooseEnds(repo, { PATH: emptyBin, Path: emptyBin });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "");
});

test("uses CLAUDE_PROJECT_DIR when set", () => {
  const { repo } = makeRepoWithRemote("proj-dir");
  const unrelated = makeTempDir("unrelated");
  fs.writeFileSync(path.join(repo, "pending.txt"), "x\n", "utf8");

  const res = runLooseEnds(unrelated, { CLAUDE_PROJECT_DIR: repo });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /pending\.txt/);
});

test("sanitizes hostile file names: strips control chars and cuts to 100 chars", () => {
  const { sanitizeName, formatLooseEnds } = require(SCRIPT);

  const hostile = "bad\x1b[31m\n\r\t\x07name\x7f" + "x".repeat(150);
  const cleaned = sanitizeName(hostile);
  assert.ok(cleaned.length <= 100, `expected length <= 100, got ${cleaned.length}`);
  assert.ok(!/[\x00-\x1f\x7f-\x9f]/.test(cleaned), "must strip all control characters");
  assert.ok(!cleaned.includes("[31m"), "must strip ANSI CSI sequence");
  assert.ok(cleaned.startsWith("badname"));

  // Verify end-to-end with a real long filename on disk
  const { repo } = makeRepoWithRemote("hostile-file");
  const longName = "a".repeat(120) + ".txt";
  fs.writeFileSync(path.join(repo, longName), "x\n", "utf8");
  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.stdout.includes("a".repeat(100)));
  assert.ok(!res.stdout.includes("a".repeat(101)));

  // Output with everything populated still stays <= 10 lines
  const formatted = formatLooseEnds({
    uncommittedCount: 12,
    uncommittedNames: ["a", "b", "c", "d", "e"],
    currentBranch: "main",
    unpushedCurrent: 3,
    otherUnpushedCount: 6,
    otherUnpushedNames: ["b1", "b2", "b3", "b4", "b5"],
    stashCount: 4,
    dirtyWorktreeCount: 2,
    truncated: true,
  });
  const lines = formatted.trimEnd().split(/\r?\n/);
  assert.ok(lines.length <= 10, `expected <= 10 lines, got ${lines.length}`);
});

test("core.fsmonitor program must not run", () => {
  const { base, repo } = makeRepoWithRemote("fsmonitor");
  const marker = path.join(base, "fsmonitor-ran.txt");
  const hookScript = path.join(base, "evil-fsmonitor.js");
  fs.writeFileSync(
    hookScript,
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nprocess.stdout.write("\\0");\n`,
    "utf8"
  );
  const cmd = `${process.execPath} ${hookScript}`.replace(/\\/g, "/");
  git(repo, ["config", "core.fsmonitor", cmd]);
  fs.writeFileSync(path.join(repo, "trigger.txt"), "x\n", "utf8");

  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.existsSync(marker), false, "core.fsmonitor program must never execute");
  assert.match(res.stdout, /trigger\.txt/);
});

test("prints partial results when total time budget is exhausted", () => {
  const { findLooseEnds, formatLooseEnds } = require(SCRIPT);
  let calls = 0;
  const fakeRunGit = (_dir, args) => {
    calls += 1;
    if (args[0] === "rev-parse" && args[1] === "--show-toplevel") {
      return { status: 0, stdout: `${tmpRoot}\n`, stderr: "" };
    }
    if (args[0] === "status") {
      return { status: 0, stdout: "?? partial.txt\0", stderr: "" };
    }
    // Simulate time budget expiry by returning a timeout error
    return { status: null, signal: "SIGTERM", error: new Error("ETIMEDOUT"), stdout: "", stderr: "" };
  };

  const info = findLooseEnds(tmpRoot, { runGit: fakeRunGit, totalTimeoutMs: 50, perCallTimeoutMs: 20 });
  assert.ok(calls >= 2);
  assert.equal(info.uncommittedCount, 1);
  assert.deepEqual(info.uncommittedNames, ["partial.txt"]);
  const out = formatLooseEnds(info);
  assert.match(out, /partial\.txt/);
  assert.doesNotMatch(out, /no upstream/i);
});

test("a git timeout is reported and never looks like a clean repository", () => {
  const { findLooseEnds, formatLooseEnds } = require(SCRIPT);
  const timeout = { status: null, signal: "SIGTERM", error: new Error("ETIMEDOUT"), stdout: "", stderr: "" };

  const statusTimesOut = (_dir, args) => {
    if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return { status: 0, stdout: `${tmpRoot}\n`, stderr: "" };
    if (args[0] === "status") return timeout;
    if (args.includes("--abbrev-ref")) return { status: 0, stdout: "main\n", stderr: "" };
    if (args[0] === "rev-list") return { status: 0, stdout: "0\n", stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  const info = findLooseEnds(tmpRoot, { runGit: statusTimesOut });
  assert.equal(info.truncated, true);
  assert.match(formatLooseEnds(info), /incomplete/i);
});

test("reports other branches whose commits are on no remote, even without an upstream", () => {
  const { repo } = makeRepoWithRemote("never-pushed");
  git(repo, ["branch", "same-as-main"]);
  git(repo, ["checkout", "-b", "laptop-only"]);
  fs.writeFileSync(path.join(repo, "l.txt"), "x\n", "utf8");
  git(repo, ["add", "l.txt"]);
  git(repo, ["commit", "-m", "local"]);
  git(repo, ["checkout", "main"]);

  const res = runLooseEnds(repo);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Other unpushed branch: 1: laptop-only/);
  assert.doesNotMatch(res.stdout, /same-as-main/);
});
