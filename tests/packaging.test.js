"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

function readJson(relPath) {
  const fullPath = path.join(ROOT, relPath);
  const raw = fs.readFileSync(fullPath, "utf8");
  return JSON.parse(raw);
}

test("package, plugin, marketplace, hooks, and snippet JSON files are valid", () => {
  const files = [
    "package.json",
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
    "hooks/hooks.json",
    "examples/settings.snippet.json",
  ];
  for (const rel of files) {
    const data = readJson(rel);
    assert.equal(typeof data, "object", `${rel} should parse to an object`);
    assert.notEqual(data, null, `${rel} should not be null`);
  }
});

test("plugin.json matches package.json version and sets repository", () => {
  const pkg = readJson("package.json");
  const plugin = readJson(".claude-plugin/plugin.json");

  assert.equal(plugin.name, "handoff");
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.repository, "https://github.com/rhishi99/handoff");
});

test("marketplace.json has required metadata and single handoff plugin", () => {
  const marketplace = readJson(".claude-plugin/marketplace.json");

  assert.equal(marketplace.name, "handoff-marketplace");
  assert.deepEqual(marketplace.owner, { name: "rhishi99" });
  assert.ok(Array.isArray(marketplace.plugins), "plugins must be an array");
  assert.equal(marketplace.plugins.length, 1);
  assert.equal(marketplace.plugins[0].name, "handoff");
  assert.equal(marketplace.plugins[0].source, "./");
});

test("examples/settings.snippet.json uses $HOME and never ~ inside quotes", () => {
  const snippet = readJson("examples/settings.snippet.json");
  assert.ok(snippet.hooks && typeof snippet.hooks === "object");

  const events = Object.keys(snippet.hooks);
  assert.ok(events.length >= 4, "expected all hook events in snippet");

  for (const eventName of events) {
    const groups = snippet.hooks[eventName];
    assert.ok(Array.isArray(groups) && groups.length > 0, `${eventName} must be non-empty`);
    for (const group of groups) {
      for (const hook of group.hooks || []) {
        const cmd = String(hook.command || "");
        assert.ok(cmd.includes("$HOME/"), `${eventName} command should use $HOME/: ${cmd}`);
        assert.ok(!cmd.includes("~/"), `${eventName} command must not use ~/: ${cmd}`);
        assert.ok(!/"[^"]*~[^"]*"/.test(cmd), `${eventName} command must not have ~ inside quotes: ${cmd}`);
      }
    }
  }
});

test("every hook command in hooks/hooks.json references an existing script", () => {
  const hooksJson = readJson("hooks/hooks.json");
  assert.ok(hooksJson.hooks && typeof hooksJson.hooks === "object");

  let checked = 0;
  for (const [eventName, groups] of Object.entries(hooksJson.hooks)) {
    assert.ok(Array.isArray(groups), `${eventName} must be an array`);
    for (const group of groups) {
      for (const hook of group.hooks || []) {
        assert.equal(hook.type, "command");
        const expanded = String(hook.command || "").replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, ROOT);
        const match = expanded.match(/^node\s+"([^"]+)"(?:\s|$)/) || expanded.match(/^node\s+(\S+)/);
        assert.ok(match, `could not parse script path from ${eventName} command: ${hook.command}`);
        const scriptPath = path.resolve(match[1]);
        assert.ok(
          fs.existsSync(scriptPath) && fs.statSync(scriptPath).isFile(),
          `missing hook script for ${eventName}: ${scriptPath}`
        );
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 4, "expected at least 4 hook commands");
});

test("skills/handoff/SKILL.md has valid frontmatter and required instructions", () => {
  const content = fs.readFileSync(path.join(ROOT, "skills/handoff/SKILL.md"), "utf8");
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(fmMatch, "SKILL.md must start with YAML frontmatter delimited by ---");

  const fmText = fmMatch[1];
  const body = fmMatch[2];
  const nameMatch = fmText.match(/^name:\s*(.+)$/m);
  const descMatch = fmText.match(/^description:\s*(.+)$/m);
  assert.ok(nameMatch && nameMatch[1].trim().length > 0, "frontmatter must have non-empty name");
  assert.ok(descMatch && descMatch[1].trim().length > 0, "frontmatter must have non-empty description");
  assert.equal(nameMatch[1].trim(), "handoff");

  // Root resolution: session-start directory / CLAUDE_PROJECT_DIR, not a cd subdirectory
  assert.match(body, /CLAUDE_PROJECT_DIR/, "SKILL.md should document CLAUDE_PROJECT_DIR");
  assert.match(body, /started in/i, "SKILL.md should document resolving root as the directory the session started in");

  // Config and layout precedence matching hooks/handoff-config.js
  assert.match(body, /\.handoff\/config\.json/, "SKILL.md should document .handoff/config.json");
  assert.match(body, /HANDOFF_LAYOUT/, "SKILL.md should document HANDOFF_LAYOUT");
  assert.match(body, /HANDOFF_DIR/, "SKILL.md should document HANDOFF_DIR");
  assert.match(body, /handoffDir/, "SKILL.md should document config.json handoffDir");

  // Write tool preference over shell redirects
  assert.match(body, /`Write`/, "SKILL.md should mention the Write tool");
  assert.match(body, /shell redirect/i, "SKILL.md should warn against shell redirects");
});
