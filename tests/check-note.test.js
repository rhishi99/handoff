"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const CHECKER = path.resolve(__dirname, "..", "skills", "handoff", "scripts", "check-note.js");

function makeTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "handoff-check-note-"));
}

function runChecker(files, cwd) {
  return spawnSync(process.execPath, [CHECKER, ...files], {
    cwd,
    encoding: "utf8",
  });
}

function validLogBody(heading = "###") {
  return [
    `${heading} State`,
    "- Branch main, tests passing as of 2026-12-19.",
    "",
    `${heading} Done this session`,
    "- Updated skills/handoff/SKILL.md.",
    "",
    `${heading} Open`,
    "- None.",
    "",
    `${heading} Killed / abandoned`,
    "- none",
    "",
    `${heading} Failed attempts`,
    "- none",
    "",
    `${heading} Decisions`,
    "- Keep SKILL.md under 120 lines.",
    "",
    `${heading} Next`,
    "- Run node --test.",
    "",
  ].join("\n");
}

function writeRel(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  return full;
}

test("passes on valid CURRENT.md with exactly 25 lines", () => {
  const dir = makeTmp();
  try {
    const lines = Array.from({ length: 25 }, (_, i) => `Line ${i + 1}: 2026-12-19 ok`);
    writeRel(dir, ".handoff/CURRENT.md", lines.join("\n") + "\n");
    const r = runChecker([".handoff/CURRENT.md"], dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails on CURRENT.md over 25 lines with file, line, and reason", () => {
  const dir = makeTmp();
  try {
    const lines = Array.from({ length: 26 }, (_, i) => `Line ${i + 1}: 2026-12-19 ok`);
    writeRel(dir, ".handoff/CURRENT.md", lines.join("\n") + "\n");
    const r = runChecker([".handoff/CURRENT.md"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /CURRENT\.md:26:/);
    assert.match(r.stderr, /25 lines/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("passes on valid default and obsidian dated logs", () => {
  const dir = makeTmp();
  try {
    writeRel(
      dir,
      ".handoff/logs/2026-12-19.md",
      `## 09:30\n\n${validLogBody()}\n## 14:15\n\n${validLogBody()}`
    );
    writeRel(
      dir,
      "obsidian-memory/logs/handoff-2026-12-19.md",
      `## Current\n- Live: ok as of 2026-12-19.\n- Next: verify.\n\n## 14:15\n\n${validLogBody()}`
    );
    const r = runChecker(
      [".handoff/logs/2026-12-19.md", "obsidian-memory/logs/handoff-2026-12-19.md"],
      dir
    );
    assert.equal(r.status, 0, r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails on missing required log heading", () => {
  const dir = makeTmp();
  try {
    const body = [
      "## 10:00",
      "### State",
      "- ok",
      "### Done this session",
      "- ok",
      "### Open",
      "- ok",
      "### Decisions",
      "- ok",
      "### Next",
      "- ok",
    ].join("\n");
    writeRel(dir, ".handoff/logs/2026-12-19.md", body + "\n");
    const r = runChecker([".handoff/logs/2026-12-19.md"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /2026-12-19\.md:\d+:/);
    assert.match(r.stderr, /missing/i);
    assert.match(r.stderr, /Killed \/ abandoned/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails on reordered log heading", () => {
  const dir = makeTmp();
  try {
    const body = [
      "## 10:00",
      "### State",
      "- ok",
      "### Done this session",
      "- ok",
      "### Decisions",
      "- ok",
      "### Open",
      "- ok",
      "### Killed / abandoned",
      "- none",
      "### Failed attempts",
      "- none",
      "### Next",
      "- ok",
    ].join("\n");
    writeRel(dir, ".handoff/logs/2026-12-19.md", body + "\n");
    const r = runChecker([".handoff/logs/2026-12-19.md"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /2026-12-19\.md:8:/);
    assert.match(r.stderr, /order/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails on missing heading in second HH:MM entry of a log", () => {
  const dir = makeTmp();
  try {
    const content = `## 09:00\n\n${validLogBody()}\n## 15:00\n\n### State\n- ok\n`;
    writeRel(dir, ".handoff/logs/2026-12-19.md", content);
    const r = runChecker([".handoff/logs/2026-12-19.md"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /2026-12-19\.md:\d+:/);
    assert.match(r.stderr, /Missing required log heading: "Next"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails on relative dates such as today and yesterday but ignores fenced code", () => {
  const dir = makeTmp();
  try {
    const content = [
      "Live state: deployed today and tested yesterday.",
      "```md",
      "Do not write today or yesterday inside prose.",
      "```",
      "Follow-up: check last week notes.",
      "Also note 2 days ago was fine.",
      "Absolute date 2026-12-19 is fine.",
    ].join("\n");
    writeRel(dir, ".handoff/CURRENT.md", content + "\n");
    const r = runChecker([".handoff/CURRENT.md"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /CURRENT\.md:1:.*today/i);
    assert.match(r.stderr, /CURRENT\.md:1:.*yesterday/i);
    assert.doesNotMatch(r.stderr, /CURRENT\.md:3:/);
    assert.match(r.stderr, /CURRENT\.md:5:.*last week/i);
    assert.match(r.stderr, /CURRENT\.md:6:.*2 days ago/i);
    assert.doesNotMatch(r.stderr, /CURRENT\.md:7:/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails on likely secrets (private key block and common token prefixes) without printing the secret", () => {
  const dir = makeTmp();
  try {
    // Build synthetic secret-like strings at runtime so source files stay clean.
    const pemHeader = ["-----BEGIN ", "RSA ", "PRIVATE KEY", "-----"].join("");
    const awsKey = ["AK", "IA", "IOSFODNN7EXAMPLE"].join("");
    const ghToken = ["ghp", "_", "AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("");
    const ghPat = ["github_pat", "_", "11AAABBBCCC0123456789_xyzXYZ"].join("");
    const skToken = ["sk", "-", "ant-", "api03-", "AbCdEfGhIjKlMnOpQrStUvWxYz1234"].join("");
    const slackToken = ["xox", "b-", "1234567890-abcdef"].join("");
    const googleKey = ["AI", "za", "SyAbCdEfGhIjKlMnOpQrStUvWxYz0123456"].join("");
    const bearerTok = ["Bearer ", "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc123"].join("");

    const secrets = [pemHeader, awsKey, ghToken, ghPat, skToken, slackToken, googleKey, bearerTok];
    const lines = [
      "Note on 2026-12-19:",
      `k1=${pemHeader}`,
      `k2=${awsKey}`,
      `k3=${ghToken}`,
      `k4=${ghPat}`,
      `k5=${skToken}`,
      `k6=${slackToken}`,
      "```",
      `k7=${googleKey}`,
      `k8=${bearerTok}`,
      "```",
    ];
    writeRel(dir, ".handoff/CURRENT.md", lines.join("\n") + "\n");
    const r = runChecker([".handoff/CURRENT.md"], dir);
    assert.equal(r.status, 1);

    for (let i = 0; i < secrets.length; i++) {
      assert.ok(!r.stderr.includes(secrets[i]), `output leaked secret #${i + 1}`);
      assert.ok(!r.stdout.includes(secrets[i]), `stdout leaked secret #${i + 1}`);
    }
    for (const lineNo of [2, 3, 4, 5, 6, 7, 9, 10]) {
      assert.match(r.stderr, new RegExp(`CURRENT\\.md:${lineNo}:.*secret`, "i"));
    }
    assert.doesNotMatch(r.stderr, /IOSFODNN7EXAMPLE/);
    assert.doesNotMatch(r.stderr, /AbCdEfGhIjKlMnOpQrStUvWxYz/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("exits non-zero when no files or missing file passed", () => {
  const dir = makeTmp();
  try {
    const noArgs = runChecker([], dir);
    assert.equal(noArgs.status, 1);
    const missing = runChecker([".handoff/does-not-exist.md"], dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /does-not-exist\.md/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails when Failed attempts heading is missing (e.g. old custom template)", () => {
  const dir = makeTmp();
  try {
    const body = [
      "## 10:00",
      "### State",
      "- ok",
      "### Done this session",
      "- ok",
      "### Open",
      "- ok",
      "### Killed / abandoned",
      "- none",
      "### Decisions",
      "- ok",
      "### Next",
      "- ok",
    ].join("\n");
    writeRel(dir, ".handoff/logs/2026-12-19.md", body + "\n");
    const r = runChecker([".handoff/logs/2026-12-19.md"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Missing required log heading: "Failed attempts"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fails when Failed attempts heading is out of order", () => {
  const dir = makeTmp();
  try {
    const body = [
      "## 10:00",
      "### State",
      "- ok",
      "### Done this session",
      "- ok",
      "### Open",
      "- ok",
      "### Killed / abandoned",
      "- none",
      "### Decisions",
      "- ok",
      "### Failed attempts",
      "- none",
      "### Next",
      "- ok",
    ].join("\n");
    writeRel(dir, ".handoff/logs/2026-12-19.md", body + "\n");
    const r = runChecker([".handoff/logs/2026-12-19.md"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /2026-12-19\.md:12:/);
    assert.match(r.stderr, /out of order.*"Failed attempts"/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validates suffixed obsidian dated logs and skips topic-prefixed names", () => {
  const dir = makeTmp();
  try {
    writeRel(
      dir,
      "obsidian-memory/logs/handoff-2026-12-24b.md",
      `## Current\n- Live: ok as of 2026-12-24.\n- Next: verify.\n\n## 14:15\n\n${validLogBody()}`
    );
    const passRes = runChecker(["obsidian-memory/logs/handoff-2026-12-24b.md"], dir);
    assert.equal(passRes.status, 0, passRes.stderr);

    writeRel(
      dir,
      "obsidian-memory/logs/handoff-2026-12-24e.md",
      `## Current\n- Live: ok as of 2026-12-24.\n\n## 16:00\n\n### State\n- ok\n`
    );
    const failRes = runChecker(["obsidian-memory/logs/handoff-2026-12-24e.md"], dir);
    assert.equal(failRes.status, 1);
    assert.match(failRes.stderr, /handoff-2026-12-24e\.md:\d+:.*Missing required log heading/);

    writeRel(
      dir,
      "obsidian-memory/logs/handoff-topic-2026-12-24.md",
      "# Topic note as of 2026-12-24\nNo log headings here.\n"
    );
    const topicRes = runChecker(["obsidian-memory/logs/handoff-topic-2026-12-24.md"], dir);
    assert.equal(topicRes.status, 0, topicRes.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
