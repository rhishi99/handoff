"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT, "scripts", "cli.js");
const IS_WIN = process.platform === "win32";

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

function runNpm(args, cwd = ROOT) {
  if (IS_WIN) {
    return execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `npm ${args.join(" ")}`], {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  }
  return execFileSync("npm", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

test("cli.js --help exits 0 and unknown command exits 1", () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /install/i);
  assert.match(help.stdout, /uninstall/i);
  assert.match(help.stdout, /doctor/i);
  assert.match(help.stdout, /stats/i);

  const unknown = runCli(["bogus-command"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown command/i);
});

test("cli.js install, uninstall, and doctor pass flags to existing scripts in temp dir", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-cli-"));
  const fakeHome = path.join(tmpRoot, "home");
  const claudeDir = path.join(tmpRoot, "claude");
  const projectDir = path.join(tmpRoot, "project");
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });

  const env = {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    CLAUDE_CONFIG_DIR: claudeDir,
  };

  try {
    const inst = runCli(["install", "--target", claudeDir, "--no-resume"], env);
    assert.equal(inst.status, 0, inst.stderr);
    assert.ok(fs.existsSync(path.join(claudeDir, "hooks", "session-length-guard.js")));
    assert.ok(!fs.existsSync(path.join(claudeDir, "hooks", "resume-pointer.js")));

    const doc = runCli(["doctor", "--json", "--project", projectDir], env);
    assert.equal(doc.status, 0, doc.stdout + doc.stderr);
    const report = JSON.parse(doc.stdout);
    assert.equal(report.ok, true);

    const uninst = runCli(["uninstall", "--target", claudeDir], env);
    assert.equal(uninst.status, 0, uninst.stderr);
    assert.ok(!fs.existsSync(path.join(claudeDir, "hooks", "session-length-guard.js")));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("npm pack --dry-run --json includes install/doctor files and excludes dev/site/harness/assets/github", () => {
  const raw = runNpm(["pack", "--dry-run", "--json"]);
  const parsed = JSON.parse(raw);
  assert.ok(Array.isArray(parsed) && parsed.length === 1);
  const files = parsed[0].files.map((f) => f.path.replace(/\\/g, "/"));

  const required = [
    "package.json",
    "scripts/cli.js",
    "scripts/install.js",
    "scripts/doctor.js",
    "scripts/stats.js",
    "skills/handoff/scripts/handoff-config.js",
    "hooks/session-length-guard.js",
    "hooks/resume-pointer.js",
    "skills/handoff/SKILL.md",
    "skills/handoff/references/default-layout.md",
    "skills/handoff/references/obsidian-layout.md",
    "skills/handoff/scripts/check-note.js",
    "skills/handoff/scripts/write-log.js",
  ];
  for (const rel of required) {
    assert.ok(files.includes(rel), `npm pack missing required file: ${rel}`);
  }

  const forbiddenPrefixes = ["tests/", "site/", ".harness/", "assets/", ".github/"];
  for (const file of files) {
    for (const prefix of forbiddenPrefixes) {
      assert.ok(!file.startsWith(prefix), `npm pack must exclude ${prefix} (found ${file})`);
    }
  }
});

test("unpacked tarball runs cli.js install --target <temp> and doctor without touching real home", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-pack-"));
  const packDir = path.join(tmpRoot, "pack");
  const unpackDir = path.join(tmpRoot, "unpack");
  const fakeHome = path.join(tmpRoot, "home");
  const claudeDir = path.join(tmpRoot, "claude");
  const projectDir = path.join(tmpRoot, "project");
  fs.mkdirSync(packDir, { recursive: true });
  fs.mkdirSync(unpackDir, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });

  const env = {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    CLAUDE_CONFIG_DIR: claudeDir,
  };

  try {
    const out = runNpm(["pack", "--pack-destination", packDir]);
    const tgzName = out
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();
    const tgzPath = path.join(packDir, tgzName);
    assert.ok(fs.existsSync(tgzPath), `missing packed tarball at ${tgzPath}`);

    execFileSync("tar", ["-xzf", "-", "-C", unpackDir], {
      input: fs.readFileSync(tgzPath),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const unpackedCli = path.join(unpackDir, "package", "scripts", "cli.js");
    assert.ok(fs.existsSync(unpackedCli), "unpacked tarball missing scripts/cli.js");

    const inst = spawnSync(process.execPath, [unpackedCli, "install", "--target", claudeDir], {
      cwd: unpackDir,
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
    assert.equal(inst.status, 0, inst.stderr);

    const doc = spawnSync(process.execPath, [unpackedCli, "doctor", "--project", projectDir], {
      cwd: unpackDir,
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
    assert.equal(doc.status, 0, doc.stdout + doc.stderr);
    assert.match(doc.stdout, /No problems found\./);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
