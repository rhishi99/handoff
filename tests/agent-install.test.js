const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO_ROOT = path.join(__dirname, "..");
const INSTALL = path.join(REPO_ROOT, "scripts", "install.js");
const DOC_PATH = path.join(REPO_ROOT, "docs", "AGENT-SUPPORT.md");

const EXPECTED_AGENTS = [
  { name: "codex", label: "Codex CLI", skillDir: ".agents/skills/handoff" },
  { name: "gemini", label: "Gemini CLI", skillDir: ".gemini/skills/handoff" },
  { name: "antigravity", label: "Antigravity", skillDir: ".agents/skills/handoff" },
  { name: "cursor", label: "Cursor", skillDir: ".cursor/skills/handoff" },
  { name: "opencode", label: "OpenCode", skillDir: ".opencode/skills/handoff" },
  { name: "copilot", label: "GitHub Copilot", skillDir: ".github/skills/handoff" },
];

const EXPECTED_SKILL_FILES = [
  "SKILL.md",
  "references/default-layout.md",
  "references/obsidian-layout.md",
  "scripts/check-note.js",
  "scripts/write-log.js",
];

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-agent-"));
}

function runInstall(args, opts = {}) {
  return spawnSync(process.execPath, [INSTALL, ...args], { encoding: "utf8", ...opts });
}

for (const agent of EXPECTED_AGENTS) {
  test(`--agent ${agent.name} installs skill bundle to ${agent.skillDir} without hooks or settings.json`, () => {
    const cwd = makeTempDir();
    try {
      const r = runInstall(["--agent", agent.name], { cwd });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /Claude Code only/i);

      const destDir = path.join(cwd, ...agent.skillDir.split("/"));
      for (const rel of EXPECTED_SKILL_FILES) {
        const destFile = path.join(destDir, ...rel.split("/"));
        const srcFile = path.join(REPO_ROOT, "skills", "handoff", ...rel.split("/"));
        assert.ok(fs.existsSync(destFile), `missing ${rel} for ${agent.name}`);
        assert.deepEqual(fs.readFileSync(destFile), fs.readFileSync(srcFile));
      }

      const agentRoot = path.join(cwd, agent.skillDir.split("/")[0]);
      assert.equal(fs.existsSync(path.join(agentRoot, "skills", "handoff-learnings")), false);
      assert.equal(fs.existsSync(path.join(agentRoot, "skills", "learnings")), false);
      assert.equal(fs.existsSync(path.join(agentRoot, "hooks")), false);
      assert.equal(fs.existsSync(path.join(agentRoot, "settings.json")), false);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
}

test("--agent works with --target as project root override", () => {
  const target = makeTempDir();
  try {
    const r = runInstall(["--agent", "opencode", "--target", target]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(target, ".opencode", "skills", "handoff", "SKILL.md")));
    assert.equal(fs.existsSync(path.join(target, ".opencode", "settings.json")), false);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--agent --dry-run makes zero filesystem changes for install and uninstall", () => {
  const cwd = makeTempDir();
  try {
    const dryInstall = runInstall(["--agent", "cursor", "--dry-run"], { cwd });
    assert.equal(dryInstall.status, 0, dryInstall.stderr);
    assert.match(dryInstall.stdout, /\[dry-run\] copy/);
    assert.deepEqual(fs.readdirSync(cwd), []);

    assert.equal(runInstall(["--agent", "cursor"], { cwd }).status, 0);
    const skillPath = path.join(cwd, ".cursor", "skills", "handoff", "SKILL.md");
    assert.ok(fs.existsSync(skillPath));

    const dryUninstall = runInstall(["--agent", "cursor", "--uninstall", "--dry-run"], { cwd });
    assert.equal(dryUninstall.status, 0, dryUninstall.stderr);
    assert.match(dryUninstall.stdout, /\[dry-run\] remove/);
    assert.ok(fs.existsSync(skillPath));
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("--agent --uninstall removes only the handoff skill and preserves sibling skills", () => {
  const cwd = makeTempDir();
  try {
    const siblingDir = path.join(cwd, ".github", "skills", "other-skill");
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(path.join(siblingDir, "SKILL.md"), "# keep me\n");

    assert.equal(runInstall(["--agent", "copilot"], { cwd }).status, 0);
    assert.ok(fs.existsSync(path.join(cwd, ".github", "skills", "handoff", "SKILL.md")));

    const r = runInstall(["--agent", "copilot", "--uninstall"], { cwd });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(path.join(cwd, ".github", "skills", "handoff")), false);
    assert.ok(fs.existsSync(path.join(siblingDir, "SKILL.md")));

    // Re-running uninstall when nothing is installed is a no-op
    const noop = runInstall(["--agent", "copilot", "--uninstall"], { cwd });
    assert.equal(noop.status, 0, noop.stderr);
    assert.ok(fs.existsSync(path.join(siblingDir, "SKILL.md")));
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("--agent re-install backs up modified files and skips backup when identical", () => {
  const cwd = makeTempDir();
  try {
    const skillPath = path.join(cwd, ".gemini", "skills", "handoff", "SKILL.md");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.writeFileSync(skillPath, "custom handoff skill\n");

    assert.equal(runInstall(["--agent", "gemini"], { cwd }).status, 0);
    const baks = fs.readdirSync(path.dirname(skillPath)).filter((f) => f.startsWith("SKILL.md.bak-"));
    assert.equal(baks.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(skillPath), baks[0]), "utf8"), "custom handoff skill\n");

    assert.equal(runInstall(["--agent", "gemini"], { cwd }).status, 0);
    const baksAfter = fs.readdirSync(path.dirname(skillPath)).filter((f) => f.startsWith("SKILL.md.bak-"));
    assert.equal(baksAfter.length, 1);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("unknown, unverified, or missing --agent value exits non-zero and lists valid names", () => {
  const cwd = makeTempDir();
  try {
    for (const args of [
      ["--agent", "unknown-agent"],
      ["--agent", "windsurf"],
      ["--agent=nope"],
      ["--agent"],
    ]) {
      const r = runInstall(args, { cwd });
      assert.notEqual(r.status, 0, `expected failure for ${args.join(" ")}`);
      for (const agent of EXPECTED_AGENTS) {
        assert.ok(
          r.stderr.includes(agent.name),
          `expected stderr for ${args.join(" ")} to list ${agent.name}, got: ${r.stderr}`
        );
      }
    }
    assert.deepEqual(fs.readdirSync(cwd), []);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("docs/AGENT-SUPPORT.md documents every agent with location, token guard, official URL, and date checked", () => {
  assert.ok(fs.existsSync(DOC_PATH), "docs/AGENT-SUPPORT.md must exist");
  const doc = fs.readFileSync(DOC_PATH, "utf8");
  assert.match(doc, /token warnings and the gate work in Claude Code only/i);

  const tableRows = doc.split(/\r?\n/).filter((line) => line.startsWith("|"));
  for (const agent of EXPECTED_AGENTS) {
    const row = tableRows.find((line) => line.includes(agent.label));
    assert.ok(row, `missing table row for ${agent.label}`);
    assert.ok(row.includes(agent.skillDir), `row for ${agent.label} missing ${agent.skillDir}`);
    assert.match(row, /https:\/\//, `row for ${agent.label} missing official doc URL`);
    assert.match(row, /\b\d{4}-\d{2}-\d{2}\b/, `row for ${agent.label} missing ISO date checked`);
    assert.match(row, /\bNo\b/i, `row for ${agent.label} should state token guard does not work`);
  }
});
