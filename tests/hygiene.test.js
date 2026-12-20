"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const HYGIENE_SCRIPT = path.resolve(__dirname, "..", "scripts", "hygiene.js");

function withTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-hygiene-"));
  try {
    execFileSync("git", ["init"], { cwd: dir, stdio: "pipe" });
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeAndTrack(dir, relPath, content) {
  const fullPath = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  execFileSync("git", ["add", "--", relPath], { cwd: dir, stdio: "pipe" });
}

function runHygieneCli(dir) {
  return spawnSync(process.execPath, [HYGIENE_SCRIPT], {
    cwd: dir,
    encoding: "utf8",
  });
}

test("clean tracked repository with noreply email exits 0", () => {
  withTempRepo((dir) => {
    const noreply = ["12345+dev", "@", "users.noreply.github.com"].join("");
    writeAndTrack(
      dir,
      "README.md",
      `# Example\nContact: ${noreply}\n`
    );
    writeAndTrack(dir, "src/index.js", "\"use strict\";\nmodule.exports = 42;\n");

    const res = runHygieneCli(dir);
    assert.equal(res.status, 0, `expected exit 0, got ${res.status}\n${res.stdout}\n${res.stderr}`);
  });
});

test("fails on home paths, non-noreply emails, UUIDs, and forbidden tracked paths with file:line", () => {
  withTempRepo((dir) => {
    const macHome = ["/Us", "ers/alice/project"].join("");
    const linuxHome = ["/ho", "me/bob/work"].join("");
    const winHome = ["C:", "\\Us", "ers\\carol\\notes"].join("");
    const personalEmail = ["alice", "@", "example", ".com"].join("");
    const sessionUuid = ["12345678", "1234", "4123", "8123", "123456789abc"].join("-");

    writeAndTrack(
      dir,
      "src/leaks.txt",
      [
        "ok line",
        `mac=${macHome}`,
        `linux=${linuxHome}`,
        `win=${winHome}`,
        `mail=${personalEmail}`,
        `id=${sessionUuid}`,
      ].join("\n") + "\n"
    );

    const prdFile = ["PRD", ".md"].join("");
    const superpowersFile = ["docs", "superpowers", "spec.md"].join("/");
    const obsidianFile = ["obsidian-memory", "000-Index.md"].join("/");
    writeAndTrack(dir, prdFile, "# draft\n");
    writeAndTrack(dir, superpowersFile, "# spec\n");
    writeAndTrack(dir, obsidianFile, "# index\n");

    // Untracked file should not be scanned
    fs.writeFileSync(
      path.join(dir, "untracked.txt"),
      `ignored=${personalEmail}\n`,
      "utf8"
    );

    const res = runHygieneCli(dir);
    assert.notEqual(res.status, 0, "expected non-zero exit status on hygiene findings");

    const output = `${res.stdout}\n${res.stderr}`;
    assert.match(output, /src\/leaks\.txt:2\b/);
    assert.match(output, /src\/leaks\.txt:3\b/);
    assert.match(output, /src\/leaks\.txt:4\b/);
    assert.match(output, /src\/leaks\.txt:5\b/);
    assert.match(output, /src\/leaks\.txt:6\b/);
    assert.ok(output.includes(prdFile), `expected output to include ${prdFile}`);
    assert.ok(output.includes(superpowersFile), `expected output to include ${superpowersFile}`);
    assert.ok(output.includes(obsidianFile), `expected output to include ${obsidianFile}`);
    assert.ok(!output.includes("untracked.txt"), "untracked files should not be scanned");
  });
});
