const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REPO_ROOT = path.join(__dirname, "..");
const INSTALL = path.join(REPO_ROOT, "scripts", "install.js");

function listFilesRecursive(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

function makeTarget() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-inst-"));
}

function runInstall(args, opts = {}) {
  return spawnSync(process.execPath, [INSTALL, ...args], { encoding: "utf8", ...opts });
}

test("fresh install copies files and writes valid settings.json", () => {
  const target = makeTarget();
  try {
    const r = runInstall(["--target", target]);
    assert.equal(r.status, 0, r.stderr);
    const expectedSkillFiles = listFilesRecursive(path.join(REPO_ROOT, "skills", "handoff"));
    assert.ok(expectedSkillFiles.includes(path.join("references", "default-layout.md")));
    assert.ok(expectedSkillFiles.includes(path.join("scripts", "write-log.js")));
    assert.ok(expectedSkillFiles.includes(path.join("scripts", "check-note.js")));
    assert.ok(expectedSkillFiles.includes(path.join("scripts", "handoff-config.js")));
    for (const rel of expectedSkillFiles) {
      const destFile = path.join(target, "skills", "handoff", rel);
      const srcFile = path.join(REPO_ROOT, "skills", "handoff", rel);
      assert.ok(fs.existsSync(destFile), `missing installed skill file: ${rel}`);
      assert.deepEqual(fs.readFileSync(destFile), fs.readFileSync(srcFile));
    }
    const expectedLearningsFiles = listFilesRecursive(path.join(REPO_ROOT, "skills", "learnings"));
    assert.ok(expectedLearningsFiles.includes("SKILL.md"));
    assert.ok(expectedLearningsFiles.includes(path.join("scripts", "learnings.js")));
    for (const rel of expectedLearningsFiles) {
      const destFile = path.join(target, "skills", "handoff-learnings", rel);
      const srcFile = path.join(REPO_ROOT, "skills", "learnings", rel);
      assert.ok(fs.existsSync(destFile), `missing installed learnings skill file: ${rel}`);
      assert.deepEqual(fs.readFileSync(destFile), fs.readFileSync(srcFile));
    }
    const copiedLearningsSkill = fs.readFileSync(
      path.join(target, "skills", "handoff-learnings", "SKILL.md"),
      "utf8"
    );
    const copiedFm = copiedLearningsSkill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    assert.ok(copiedFm, "copied handoff-learnings/SKILL.md must have YAML frontmatter");
    assert.doesNotMatch(
      copiedFm[1],
      /^name:/m,
      "copied handoff-learnings/SKILL.md must omit name so Claude Code registers /handoff-learnings"
    );
    assert.equal(fs.existsSync(path.join(target, "hooks", "handoff-config.js")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "lib", "config.js")), false);
    assert.ok(fs.existsSync(path.join(target, "hooks", "session-length-guard.js")));
    assert.ok(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")));
    assert.ok(fs.existsSync(path.join(target, "hooks", "auto-save.js")));
    const settings = JSON.parse(fs.readFileSync(path.join(target, "settings.json"), "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 1);
    assert.equal(settings.hooks.SessionStart.length, 1);
    assert.equal(settings.hooks.SessionEnd.length, 1);
    assert.equal(settings.hooks.PreCompact.length, 1);
    assert.equal(settings.hooks.PostCompact, undefined);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("re-run is idempotent and backs up existing settings.json", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    fs.writeFileSync(sp, JSON.stringify({
      custom: true,
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "echo keep-me" }] }],
      },
    }, null, 2));

    assert.equal(runInstall(["--target", target]).status, 0);
    assert.equal(runInstall(["--target", target]).status, 0);

    const baks = fs.readdirSync(target).filter((f) => f.startsWith("settings.json.bak-"));
    assert.ok(baks.length >= 1);

    const settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.custom, true);
    assert.equal(settings.hooks.PreToolUse.length, 2); // keep-me + guard (not duplicated)
    assert.equal(settings.hooks.PostToolUse.length, 1);
    assert.equal(settings.hooks.SessionStart.length, 1);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--dry-run makes zero filesystem changes", () => {
  const target = makeTarget();
  try {
    const r = runInstall(["--target", target, "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /handoff-learnings/);
    assert.deepEqual(fs.readdirSync(target), []);

    assert.equal(runInstall(["--target", target]).status, 0);
    const learningsSkill = path.join(target, "skills", "handoff-learnings", "SKILL.md");
    assert.ok(fs.existsSync(learningsSkill));
    const dryUninstall = runInstall(["--target", target, "--uninstall", "--dry-run"]);
    assert.equal(dryUninstall.status, 0, dryUninstall.stderr);
    assert.match(dryUninstall.stdout, /\[dry-run\] remove.*handoff-learnings/);
    assert.ok(fs.existsSync(learningsSkill));
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--no-resume omits resume-pointer hook", () => {
  const target = makeTarget();
  try {
    const r = runInstall(["--target", target, "--no-resume"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")), false);
    const settings = JSON.parse(fs.readFileSync(path.join(target, "settings.json"), "utf8"));
    assert.equal(settings.hooks.SessionStart, undefined);
    assert.equal(settings.hooks.PreToolUse.length, 1);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--uninstall removes only handoff files and hook entries", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    fs.writeFileSync(sp, JSON.stringify({
      hooks: {
        PreToolUse: [{ hooks: [{ type: "command", command: "echo keep-me" }] }],
      },
    }, null, 2));

    assert.equal(runInstall(["--target", target]).status, 0);
    const autoNoteDir = path.join(target, "handoff", "auto");
    const autoNoteFile = path.join(autoNoteDir, "0123456789abcdef.md");
    fs.mkdirSync(autoNoteDir, { recursive: true });
    fs.writeFileSync(autoNoteFile, "keep auto note\n", "utf8");
    const lessonsDir = path.join(target, "handoff", "lessons");
    const lessonsState = path.join(lessonsDir, "state.json");
    fs.mkdirSync(lessonsDir, { recursive: true });
    fs.writeFileSync(lessonsState, "{\"lastScanAt\":null,\"accepted\":[],\"rejected\":[]}\n", "utf8");
    assert.equal(runInstall(["--target", target, "--uninstall"]).status, 0);

    assert.equal(fs.existsSync(path.join(target, "skills", "handoff")), false);
    assert.equal(fs.existsSync(path.join(target, "skills", "handoff-learnings")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "handoff-config.js")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "session-length-guard.js")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")), false);
    assert.equal(fs.existsSync(path.join(target, "hooks", "auto-save.js")), false);
    assert.equal(fs.existsSync(autoNoteFile), true, "uninstall must keep auto-saved notes");
    assert.equal(fs.existsSync(lessonsState), true, "uninstall must keep saved lessons");
    const settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 1);
    assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, "echo keep-me");
    assert.equal(settings.hooks.SessionStart, undefined);
    assert.equal(settings.hooks.SessionEnd, undefined);
    assert.equal(settings.hooks.PreCompact, undefined);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("re-install and --uninstall remove stale hooks/handoff-config.js from older copies", () => {
  const target = makeTarget();
  try {
    const staleConfig = path.join(target, "hooks", "handoff-config.js");
    fs.mkdirSync(path.dirname(staleConfig), { recursive: true });
    fs.writeFileSync(staleConfig, "// stale 0.1.0 config\n");

    const r1 = runInstall(["--target", target]);
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(fs.existsSync(staleConfig), false, "install must remove stale hooks/handoff-config.js");
    assert.ok(fs.existsSync(path.join(target, "skills", "handoff", "scripts", "handoff-config.js")));

    // Also verify --uninstall removes a stale hooks/handoff-config.js
    fs.writeFileSync(staleConfig, "// stale 0.1.0 config\n");
    const r2 = runInstall(["--target", target, "--uninstall"]);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(fs.existsSync(staleConfig), false, "uninstall must remove stale hooks/handoff-config.js");
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("refuses to overwrite invalid settings.json", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    fs.writeFileSync(sp, "{invalid json");
    const r = runInstall(["--target", target]);
    assert.notEqual(r.status, 0);
    assert.equal(fs.readFileSync(sp, "utf8"), "{invalid json");
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("preserves foreign handlers and matchers in hook groups across install, re-install, and uninstall", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    const guardCmd = `node "${path.join(target, "hooks", "session-length-guard.js").split(path.sep).join("/")}"`;
    fs.writeFileSync(sp, JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "echo foreign" }] },
          {
            matcher: "Edit",
            hooks: [
              { type: "command", command: "echo foreign-edit" },
              { type: "command", command: guardCmd, timeout: 5 },
            ],
          },
        ],
      },
    }, null, 2));

    assert.equal(runInstall(["--target", target]).status, 0);
    let settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 2);
    assert.equal(settings.hooks.PreToolUse[0].matcher, "Bash");
    assert.deepEqual(settings.hooks.PreToolUse[0].hooks, [{ type: "command", command: "echo foreign" }]);
    assert.equal(settings.hooks.PreToolUse[1].matcher, "Edit");
    assert.equal(settings.hooks.PreToolUse[1].hooks.length, 2);
    assert.deepEqual(settings.hooks.PreToolUse[1].hooks[0], { type: "command", command: "echo foreign-edit" });
    assert.equal(settings.hooks.PreToolUse[1].hooks[1].timeout, 10);

    assert.equal(runInstall(["--target", target]).status, 0);
    settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 2);
    assert.equal(settings.hooks.PreToolUse[1].matcher, "Edit");
    assert.equal(settings.hooks.PreToolUse[1].hooks.length, 2);

    assert.equal(runInstall(["--target", target, "--uninstall"]).status, 0);
    settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 2);
    assert.equal(settings.hooks.PreToolUse[0].matcher, "Bash");
    assert.deepEqual(settings.hooks.PreToolUse[0].hooks, [{ type: "command", command: "echo foreign" }]);
    assert.equal(settings.hooks.PreToolUse[1].matcher, "Edit");
    assert.deepEqual(settings.hooks.PreToolUse[1].hooks, [{ type: "command", command: "echo foreign-edit" }]);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("matches exact script filename and ignores similarly named foreign scripts", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    fs.writeFileSync(sp, JSON.stringify({
      hooks: {
        PreToolUse: [
          { hooks: [{ type: "command", command: 'node "/tmp/my-session-length-guard.js"' }] },
        ],
        SessionStart: [
          { hooks: [{ type: "command", command: 'node "/tmp/my-resume-pointer.js"' }] },
        ],
      },
    }, null, 2));

    assert.equal(runInstall(["--target", target]).status, 0);
    let settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 2);
    assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'node "/tmp/my-session-length-guard.js"');
    assert.equal(settings.hooks.SessionStart.length, 2);
    assert.equal(settings.hooks.SessionStart[0].hooks[0].command, 'node "/tmp/my-resume-pointer.js"');

    assert.equal(runInstall(["--target", target]).status, 0);
    settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 2);
    assert.equal(settings.hooks.SessionStart.length, 2);

    assert.equal(runInstall(["--target", target, "--uninstall"]).status, 0);
    settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.PreToolUse.length, 1);
    assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'node "/tmp/my-session-length-guard.js"');
    assert.equal(settings.hooks.SessionStart.length, 1);
    assert.equal(settings.hooks.SessionStart[0].hooks[0].command, 'node "/tmp/my-resume-pointer.js"');
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--project writes hook commands using $CLAUDE_PROJECT_DIR", () => {
  const cwd = makeTarget();
  try {
    const r = runInstall(["--project"], { cwd });
    assert.equal(r.status, 0, r.stderr);
    const target = path.join(cwd, ".claude");
    assert.ok(fs.existsSync(path.join(target, "skills", "handoff", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(target, "hooks", "session-length-guard.js")));
    assert.ok(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")));
    const settings = JSON.parse(fs.readFileSync(path.join(target, "settings.json"), "utf8"));
    const guardCmd = settings.hooks.PreToolUse[0].hooks[0].command;
    const resumeCmd = settings.hooks.SessionStart[0].hooks[0].command;
    assert.equal(guardCmd, 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/session-length-guard.js"');
    assert.equal(resumeCmd, 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/resume-pointer.js"');
    assert.equal(guardCmd.includes(cwd.split(path.sep).join("/")), false);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("backs up existing different SKILL.md and hook files before overwriting, and skips backup when identical", () => {
  const target = makeTarget();
  try {
    const skillPath = path.join(target, "skills", "handoff", "SKILL.md");
    const guardPath = path.join(target, "hooks", "session-length-guard.js");
    fs.mkdirSync(path.dirname(skillPath), { recursive: true });
    fs.mkdirSync(path.dirname(guardPath), { recursive: true });
    fs.writeFileSync(skillPath, "custom skill content\n");
    fs.writeFileSync(guardPath, "custom guard content\n");

    assert.equal(runInstall(["--target", target]).status, 0);

    const skillBaks = fs.readdirSync(path.dirname(skillPath)).filter((f) => f.startsWith("SKILL.md.bak-"));
    const guardBaks = fs.readdirSync(path.dirname(guardPath)).filter((f) => f.startsWith("session-length-guard.js.bak-"));
    assert.equal(skillBaks.length, 1);
    assert.equal(guardBaks.length, 1);
    assert.equal(fs.readFileSync(path.join(path.dirname(skillPath), skillBaks[0]), "utf8"), "custom skill content\n");
    assert.equal(fs.readFileSync(path.join(path.dirname(guardPath), guardBaks[0]), "utf8"), "custom guard content\n");

    assert.equal(runInstall(["--target", target]).status, 0);
    const skillBaksAfter = fs.readdirSync(path.dirname(skillPath)).filter((f) => f.startsWith("SKILL.md.bak-"));
    const guardBaksAfter = fs.readdirSync(path.dirname(guardPath)).filter((f) => f.startsWith("session-length-guard.js.bak-"));
    assert.equal(skillBaksAfter.length, 1);
    assert.equal(guardBaksAfter.length, 1);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--no-resume on re-install removes earlier resume-pointer handler and file while preserving foreign SessionStart", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    assert.equal(runInstall(["--target", target]).status, 0);
    assert.ok(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")));

    assert.equal(runInstall(["--target", target, "--no-resume"]).status, 0);
    assert.equal(fs.existsSync(path.join(target, "hooks", "resume-pointer.js")), false);
    let settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.SessionStart, undefined);

    // Now test with a foreign SessionStart handler
    fs.writeFileSync(sp, JSON.stringify({
      hooks: {
        SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo foreign-start" }] }],
      },
    }, null, 2));
    assert.equal(runInstall(["--target", target]).status, 0);
    assert.equal(runInstall(["--target", target, "--no-resume"]).status, 0);
    settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.SessionStart.length, 1);
    assert.equal(settings.hooks.SessionStart[0].matcher, "startup");
    assert.deepEqual(settings.hooks.SessionStart[0].hooks, [{ type: "command", command: "echo foreign-start" }]);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("--uninstall is a no-op when nothing is installed", () => {
  const emptyTarget = makeTarget();
  const foreignTarget = makeTarget();
  try {
    assert.equal(runInstall(["--target", emptyTarget, "--uninstall"]).status, 0);
    assert.deepEqual(fs.readdirSync(emptyTarget), []);

    const sp = path.join(foreignTarget, "settings.json");
    const foreignContent = JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo foreign" }] }],
      },
    }, null, 2);
    fs.writeFileSync(sp, foreignContent);

    assert.equal(runInstall(["--target", foreignTarget, "--uninstall"]).status, 0);
    assert.deepEqual(fs.readdirSync(foreignTarget), ["settings.json"]);
    assert.equal(fs.readFileSync(sp, "utf8"), foreignContent);
  } finally {
    fs.rmSync(emptyTarget, { recursive: true, force: true });
    fs.rmSync(foreignTarget, { recursive: true, force: true });
  }
});

test("--no-auto-save omits auto-save hook and removes prior install while preserving foreign SessionEnd", () => {
  const target = makeTarget();
  try {
    const sp = path.join(target, "settings.json");
    const r = runInstall(["--target", target, "--no-auto-save"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(path.join(target, "hooks", "auto-save.js")), false);
    let settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.SessionEnd, undefined);
    assert.equal(settings.hooks.PreCompact, undefined);
    assert.equal(settings.hooks.SessionStart.length, 1);
    assert.equal(settings.hooks.PreToolUse.length, 1);

    // Re-install with auto-save, add foreign SessionEnd, then remove via --no-auto-save
    fs.writeFileSync(sp, JSON.stringify({
      hooks: {
        SessionEnd: [{ hooks: [{ type: "command", command: "echo foreign-end" }] }],
      },
    }, null, 2));
    assert.equal(runInstall(["--target", target]).status, 0);
    assert.ok(fs.existsSync(path.join(target, "hooks", "auto-save.js")));
    assert.equal(runInstall(["--target", target, "--no-auto-save"]).status, 0);
    assert.equal(fs.existsSync(path.join(target, "hooks", "auto-save.js")), false);
    settings = JSON.parse(fs.readFileSync(sp, "utf8"));
    assert.equal(settings.hooks.SessionEnd.length, 1);
    assert.deepEqual(settings.hooks.SessionEnd[0].hooks, [{ type: "command", command: "echo foreign-end" }]);
    assert.equal(settings.hooks.PreCompact, undefined);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("refuses a settings.json whose hooks have an unexpected shape and leaves it untouched", () => {
  const foreign = { type: "command", command: "other-tool" };
  const cases = [
    { hooks: { PreToolUse: foreign } },
    { hooks: { SessionStart: foreign } },
    { hooks: { PreCompact: "other-tool" } },
    { hooks: [foreign] },
    { hooks: "other-tool" },
  ];
  for (const data of cases) {
    const target = makeTarget();
    try {
      const sp = path.join(target, "settings.json");
      const raw = JSON.stringify(data);
      fs.writeFileSync(sp, raw);
      for (const extra of [[], ["--uninstall"]]) {
        const r = runInstall(["--target", target, ...extra]);
        assert.notEqual(r.status, 0, `${raw} ${extra}`);
        assert.match(r.stderr, /Refusing to modify/);
        assert.equal(fs.readFileSync(sp, "utf8"), raw);
      }
      // Refused before anything else is written
      assert.deepEqual(fs.readdirSync(target), ["settings.json"]);
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
});
