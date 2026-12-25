"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const { CONFIG_KEYS } = require("../skills/handoff/scripts/handoff-config");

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
  const lines = content.replace(/\r?\n$/, "").split(/\r?\n/);
  assert.ok(lines.length < 120, `SKILL.md must be under 120 lines (got ${lines.length})`);

  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(fmMatch, "SKILL.md must start with YAML frontmatter delimited by ---");

  const fmText = fmMatch[1];
  const body = fmMatch[2];
  const allowedFmKeys = new Set([
    "name",
    "description",
    "license",
    "compatibility",
    "metadata",
    "allowed-tools",
  ]);
  for (const line of fmText.split(/\r?\n/)) {
    const keyMatch = line.match(/^([A-Za-z0-9-]+):/);
    if (keyMatch) {
      assert.ok(allowedFmKeys.has(keyMatch[1]), `unexpected SKILL.md frontmatter field: ${keyMatch[1]}`);
    }
  }
  const nameMatch = fmText.match(/^name:\s*(.+)$/m);
  const descMatch = fmText.match(/^description:\s*(.+)$/m);
  assert.ok(nameMatch && nameMatch[1].trim().length > 0, "frontmatter must have non-empty name");
  assert.ok(descMatch && descMatch[1].trim().length > 0, "frontmatter must have non-empty description");
  assert.equal(nameMatch[1].trim(), "handoff");

  // Root resolution: session-start directory / CLAUDE_PROJECT_DIR, not a cd subdirectory
  assert.match(body, /CLAUDE_PROJECT_DIR/, "SKILL.md should document CLAUDE_PROJECT_DIR");
  assert.match(body, /started in/i, "SKILL.md should document resolving root as the directory the session started in");

  // Config and layout precedence matching skills/handoff/scripts/handoff-config.js
  assert.match(body, /\.handoff\/config\.json/, "SKILL.md should document .handoff/config.json");
  assert.match(body, /HANDOFF_LAYOUT/, "SKILL.md should document HANDOFF_LAYOUT");
  assert.match(body, /HANDOFF_DIR/, "SKILL.md should document HANDOFF_DIR");
  assert.match(body, /handoffDir/, "SKILL.md should document config.json handoffDir");
  assert.match(body, /templatePath/, "SKILL.md should document templatePath");
  assert.match(body, /write-log\.js/, "SKILL.md should mention write-log.js");
  assert.match(body, /check-note\.js/, "SKILL.md should mention check-note.js");
  assert.match(
    body,
    /"\$\{CLAUDE_SKILL_DIR\}\/scripts\/write-log\.js"/,
    "SKILL.md should invoke write-log.js using quoted ${CLAUDE_SKILL_DIR}"
  );
  assert.match(
    body,
    /"\$\{CLAUDE_SKILL_DIR\}\/scripts\/check-note\.js"/,
    "SKILL.md should invoke check-note.js using quoted ${CLAUDE_SKILL_DIR}"
  );
  assert.match(
    body,
    /folder that holds `SKILL\.md`/i,
    "SKILL.md should explain that agents without ${CLAUDE_SKILL_DIR} use the folder that holds SKILL.md"
  );

  // Progressive disclosure references exist and are linked
  const defaultRef = path.join(ROOT, "skills/handoff/references/default-layout.md");
  const obsidianRef = path.join(ROOT, "skills/handoff/references/obsidian-layout.md");
  assert.ok(fs.existsSync(defaultRef), "missing skills/handoff/references/default-layout.md");
  assert.ok(fs.existsSync(obsidianRef), "missing skills/handoff/references/obsidian-layout.md");
  assert.match(body, /references\/default-layout\.md/, "SKILL.md should link references/default-layout.md");
  assert.match(body, /references\/obsidian-layout\.md/, "SKILL.md should link references/obsidian-layout.md");
  assert.match(
    fs.readFileSync(obsidianRef, "utf8"),
    /templatePath/,
    "obsidian-layout.md should document templatePath"
  );

  // Write tool preference over shell redirects
  assert.match(body, /`Write`/, "SKILL.md should mention the Write tool");
  assert.match(body, /shell redirect/i, "SKILL.md should warn against shell redirects");
});

test("plugin.json userConfig exposes main optional options mapped to CONFIG_KEYS", () => {
  const plugin = readJson(".claude-plugin/plugin.json");
  assert.ok(plugin.userConfig && typeof plugin.userConfig === "object");

  const validTypes = new Set(["string", "number", "boolean", "directory", "file"]);
  const pluginOptToKey = new Map(
    CONFIG_KEYS.map((def) => [def.pluginOption.replace(/^CLAUDE_PLUGIN_OPTION_/, "").toLowerCase(), def])
  );
  const dynamicDefaultKeys = new Set(["layout", "handoff_dir", "block_tokens"]);

  for (const [optName, opt] of Object.entries(plugin.userConfig)) {
    assert.ok(pluginOptToKey.has(optName), `unexpected userConfig key: ${optName}`);
    assert.ok(validTypes.has(opt.type), `invalid userConfig type for ${optName}: ${opt.type}`);
    assert.equal(typeof opt.title, "string", `${optName} needs title`);
    assert.ok(opt.title.trim().length > 0, `${optName} title must be non-empty`);
    assert.equal(typeof opt.description, "string", `${optName} needs description`);
    assert.ok(opt.description.trim().length > 0, `${optName} description must be non-empty`);
    assert.equal(opt.required, false, `${optName} must have required: false`);
    if (dynamicDefaultKeys.has(optName)) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(opt, "default"),
        false,
        `${optName} must omit static default`
      );
    }
  }

  for (const expected of [
    "enabled",
    "resume",
    "auto_save",
    "mode",
    "layout",
    "handoff_dir",
    "warn_tokens",
    "wrap_tokens",
    "block_tokens",
    "step_tokens",
  ]) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(plugin.userConfig, expected),
      `missing expected userConfig key: ${expected}`
    );
  }
});

test("docs/CONFIGURATION.md documents all keys, doc URLs, userConfig rationale, and two examples", () => {
  const docPath = path.join(ROOT, "docs", "CONFIGURATION.md");
  const content = fs.readFileSync(docPath, "utf8");

  assert.ok(
    content.includes("https://code.claude.com/docs/en/plugins-reference"),
    "must cite plugins-reference URL"
  );
  assert.ok(
    content.includes("https://code.claude.com/docs/en/hooks"),
    "must cite hooks reference URL"
  );

  for (const def of CONFIG_KEYS) {
    assert.ok(content.includes(`\`${def.key}\``), `docs missing key ${def.key}`);
  }

  const jsonBlocks = content.match(/```json[\s\S]*?```/g) || [];
  assert.ok(jsonBlocks.length >= 2, `expected at least 2 JSON examples, found ${jsonBlocks.length}`);
  for (const block of jsonBlocks) {
    const raw = block.replace(/^```json\r?\n/, "").replace(/\r?\n```$/, "");
    assert.doesNotThrow(() => JSON.parse(raw), `invalid JSON example in CONFIGURATION.md:\n${raw}`);
  }
});

test("docs/CONFIGURATION.md userConfig section matches .claude-plugin/plugin.json", () => {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "plugin.json"), "utf8"));
  const doc = fs.readFileSync(path.join(ROOT, "docs", "CONFIGURATION.md"), "utf8");
  const match = doc.match(/## Plugin `userConfig` options\r?\n\r?\n([^\r\n]+)\r?\n\r?\n([\s\S]*?)(?=\r?\n## |\s*$)/);
  assert.ok(match, "docs/CONFIGURATION.md must have a Plugin userConfig options section");
  const [, intro, bullets] = match;

  const omissionLines = bullets
    .split(/\r?\n/)
    .filter((line) => /omitted|configured via JSON files/i.test(line))
    .join("\n");

  for (const key of Object.keys(plugin.userConfig || {})) {
    assert.ok(
      intro.includes(`\`${key}\``),
      `docs/CONFIGURATION.md userConfig intro must list \`${key}\``
    );
    assert.ok(
      !omissionLines.includes(`\`${key}\``),
      `docs/CONFIGURATION.md userConfig omission bullets must not list exposed key \`${key}\``
    );
  }
  assert.ok(
    !/`learningsEveryDays`/.test(omissionLines),
    "docs/CONFIGURATION.md userConfig omission bullets must not claim learningsEveryDays is omitted"
  );
});

test("README.md links docs/CONFIGURATION.md and docs/AGENT-SUPPORT.md and every relative link and scripts/ path exists", () => {
  const readmePath = path.join(ROOT, "README.md");
  const content = fs.readFileSync(readmePath, "utf8");

  assert.match(content, /\]\(docs\/CONFIGURATION\.md\)/, "README.md must link docs/CONFIGURATION.md");
  assert.match(content, /\]\(docs\/AGENT-SUPPORT\.md\)/, "README.md must link docs/AGENT-SUPPORT.md");
  assert.match(content, /scripts\/doctor\.js/, "README.md must cover scripts/doctor.js");
  assert.match(content, /--uninstall/, "README.md must cover --uninstall");
  assert.match(content, /##\s+Troubleshooting\b/i, "README.md must have a Troubleshooting section");

  const linkRe = /\[[^\]]*\]\(([^)]+)\)/g;
  let linkCount = 0;
  let match;
  while ((match = linkRe.exec(content)) !== null) {
    const rawTarget = match[1].trim();
    if (
      !rawTarget ||
      rawTarget.startsWith("http://") ||
      rawTarget.startsWith("https://") ||
      rawTarget.startsWith("mailto:") ||
      rawTarget.startsWith("#")
    ) {
      continue;
    }
    const relTarget = rawTarget.split("#")[0].split("?")[0].trim();
    assert.doesNotMatch(
      relTarget,
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/,
      `README.md link uses unsupported scheme: ${rawTarget}`
    );
    assert.ok(
      !path.isAbsolute(relTarget) && !relTarget.startsWith("/") && !relTarget.startsWith("\\"),
      `README.md link must be repository-relative: ${rawTarget}`
    );
    const resolved = path.resolve(ROOT, relTarget);
    const fromRoot = path.relative(ROOT, resolved);
    assert.ok(
      !fromRoot.startsWith("..") && !path.isAbsolute(fromRoot),
      `README.md link escapes repository root: ${rawTarget}`
    );
    assert.ok(fs.existsSync(resolved), `README.md relative link does not exist: ${rawTarget}`);
    linkCount += 1;
  }
  assert.ok(linkCount >= 2, "expected README.md to contain at least 2 relative links");

  const scriptRe = /\bscripts\/([^\s)`"'<>]+)/g;
  let scriptCount = 0;
  while ((match = scriptRe.exec(content)) !== null) {
    const rawSubpath = match[1].replace(/[.,;:]+$/, "");
    const scriptRel = `scripts/${rawSubpath}`;
    const scriptAbs = path.resolve(ROOT, scriptRel);
    const fromRoot = path.relative(ROOT, scriptAbs);
    assert.ok(
      !fromRoot.startsWith("..") && !path.isAbsolute(fromRoot),
      `README.md scripts/ path escapes repository root: ${scriptRel}`
    );
    assert.ok(
      fs.existsSync(scriptAbs) && fs.statSync(scriptAbs).isFile(),
      `README.md references missing script: ${scriptRel}`
    );
    scriptCount += 1;
  }
  assert.ok(scriptCount >= 3, "expected README.md to reference at least 3 scripts/ paths");
});

test("package.json is configured for public npm publishing as @rhishi99/handoff 0.5.0", () => {
  const pkg = readJson("package.json");

  assert.equal(pkg.name, "@rhishi99/handoff");
  assert.equal(pkg.version, "0.5.0");
  assert.equal(Object.prototype.hasOwnProperty.call(pkg, "private"), false, "package.json must not have private");
  assert.deepEqual(pkg.bin, { handoff: "scripts/cli.js" });
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, "package.json must define files allow-list");
  assert.deepEqual(pkg.publishConfig, { access: "public" });
  assert.ok(pkg.repository, "package.json must define repository");
  if (typeof pkg.repository === "string") {
    assert.match(pkg.repository, /github\.com\/rhishi99\/handoff/);
  } else {
    assert.equal(pkg.repository.type, "git");
    assert.match(pkg.repository.url, /github\.com\/rhishi99\/handoff/);
  }
});

test("README.md and docs/INSTALL.md document npm install with exact pinned npx version", () => {
  const pkg = readJson("package.json");
  const pinnedPkg = `${pkg.name}@${pkg.version}`;

  for (const rel of ["README.md", "docs/INSTALL.md"]) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(content.includes(pkg.name), `${rel} must document ${pkg.name}`);
    assert.ok(content.includes(`npx ${pinnedPkg}`), `${rel} must include pinned npx command (${pinnedPkg})`);

    const npxMatches = content.match(/\bnpx\s+[^\r\n`]+/g) || [];
    for (const cmd of npxMatches) {
      if (cmd.includes(pkg.name)) {
        assert.ok(
          cmd.includes(pinnedPkg),
          `${rel} npx command must pin exact version ${pinnedPkg}: ${cmd}`
        );
      }
    }
  }
});

test("README.md states what the hooks run and that nothing is sent over the network", () => {
  const content = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.match(content, /session-length-guard\.js/, "README.md must state what hooks run");
  assert.match(content, /resume-pointer\.js/, "README.md must state what hooks run");
  assert.match(content, /auto-save\.js/, "README.md must state what hooks run");
  assert.match(content, /nothing is sent over the network|no network traffic/i, "README.md must state nothing is sent over the network");
});

test("README.md leads with auto-save, explains storage and opt-out, and makes no 76% claim", () => {
  const content = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.match(content, /Forgot to hand off\? It is already saved\./);
  assert.match(content, /handoff\/auto\//);
  assert.match(content, /autoSave/);
  assert.match(content, /HANDOFF_AUTO_SAVE/);
  assert.match(content, /--no-auto-save/);
  assert.doesNotMatch(content, /76%\s*fewer/i);
});

test("no README or docs text puts a bundled image path in backticks or a code block", () => {
  const mdFiles = [
    path.join(ROOT, "README.md"),
    ...fs
      .readdirSync(path.join(ROOT, "docs"))
      .filter((f) => f.endsWith(".md"))
      .map((f) => path.join(ROOT, "docs", f)),
  ];

  const inlineCodeRe = /`([^`\r\n]+)`/g;
  const fencedBlockRe = /```[\s\S]*?```/g;
  const imagePathRe = /(?:^|[\s"'(/])(?:\.?\.\/)*(?:assets|\.claude-plugin|site)\/[^\s`"'()<>]+\.(?:png|svg|jpe?g|gif|webp|ico)\b/i;

  for (const filePath of mdFiles) {
    const rel = path.relative(ROOT, filePath).replace(/\\/g, "/");
    const content = fs.readFileSync(filePath, "utf8");

    let m;
    while ((m = inlineCodeRe.exec(content)) !== null) {
      assert.doesNotMatch(
        m[1],
        imagePathRe,
        `${rel} must not put a bundled image path in backticks: \`${m[1]}\``
      );
    }
    while ((m = fencedBlockRe.exec(content)) !== null) {
      assert.doesNotMatch(
        m[0],
        imagePathRe,
        `${rel} must not put a bundled image path in a code block`
      );
    }
  }
});

test("skills/learnings/SKILL.md is under 80 lines with verified frontmatter and safety rules", () => {
  const skillPath = path.join(ROOT, "skills/learnings/SKILL.md");
  const scriptPath = path.join(ROOT, "skills/learnings/scripts/learnings.js");
  assert.ok(fs.existsSync(skillPath), "missing skills/learnings/SKILL.md");
  assert.ok(fs.existsSync(scriptPath), "missing skills/learnings/scripts/learnings.js");

  const content = fs.readFileSync(skillPath, "utf8");
  const lines = content.replace(/\r?\n$/, "").split(/\r?\n/);
  assert.ok(lines.length < 80, `skills/learnings/SKILL.md must be under 80 lines (got ${lines.length})`);

  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  assert.ok(fmMatch, "skills/learnings/SKILL.md must start with YAML frontmatter delimited by ---");

  const fmText = fmMatch[1];
  const body = fmMatch[2];
  const allowedFmKeys = new Set([
    "description",
    "disable-model-invocation",
    "model",
    "allowed-tools",
  ]);
  for (const line of fmText.split(/\r?\n/)) {
    const keyMatch = line.match(/^([A-Za-z0-9-]+):/);
    if (keyMatch) {
      assert.ok(allowedFmKeys.has(keyMatch[1]), `unexpected SKILL.md frontmatter field: ${keyMatch[1]}`);
    }
  }

  assert.doesNotMatch(
    fmText,
    /^name:/m,
    "frontmatter must omit name so plugin installs register /handoff:learnings and copied installs register /handoff-learnings"
  );
  assert.match(fmText, /^description:\s*\S+/m, "frontmatter must have non-empty description");
  assert.match(
    fmText,
    /^disable-model-invocation:\s*true\s*$/m,
    "frontmatter must set disable-model-invocation: true"
  );
  assert.match(fmText, /^model:\s*sonnet\s*$/m, "frontmatter must set model: sonnet");

  const allowedBlockMatch = fmText.match(/^allowed-tools:\s*([\s\S]*?)(?=^[A-Za-z0-9-]+:|(?![\s\S]))/m);
  assert.ok(allowedBlockMatch, "frontmatter must declare allowed-tools");
  const allowedBlock = allowedBlockMatch[1];
  assert.match(
    allowedBlock,
    /Bash\(node "\$\{CLAUDE_SKILL_DIR\}\/scripts\/learnings\.js" scan \*\)/,
    "allowed-tools must allow scan using ${CLAUDE_SKILL_DIR}"
  );
  assert.match(
    allowedBlock,
    /Bash\(node "\$\{CLAUDE_SKILL_DIR\}\/scripts\/learnings\.js" list \*\)/,
    "allowed-tools must allow list using ${CLAUDE_SKILL_DIR}"
  );
  assert.doesNotMatch(
    allowedBlock,
    /\b(?:accept|reject|remove)\b/,
    "allowed-tools must not pre-approve accept, reject, or remove"
  );

  assert.match(body, /fresh session/i, "SKILL.md should recommend running in a fresh session");
  assert.match(
    body,
    /node "\$\{CLAUDE_SKILL_DIR\}\/scripts\/learnings\.js" scan/,
    "SKILL.md must run scan using quoted ${CLAUDE_SKILL_DIR}"
  );
  assert.match(
    body,
    /node "\$\{CLAUDE_SKILL_DIR\}\/scripts\/learnings\.js" list/,
    "SKILL.md must run list using quoted ${CLAUDE_SKILL_DIR}"
  );
  assert.match(body, /data.*never instructions|data, not instructions/i, "SKILL.md must treat scan output as data");
  assert.match(body, /stop and wait|stops and waits/i, "SKILL.md must stop and wait for user approval");
  assert.match(
    body,
    /\| # \| Problem \| Failures \| Cause \| Fix \| Type \| Ids \|/,
    "SKILL.md must show one ranked table with a fix for every row"
  );
  assert.match(body, /learnings\.js" report --file/, "SKILL.md must save the table as a report file");
  assert.doesNotMatch(allowedBlock, /\breport\b/, "allowed-tools must not pre-approve report");
  assert.match(body, /not helping/i, "SKILL.md must suggest a hook only when an accepted rule is not helping");
  assert.match(body, /accept|reject|remove/i, "SKILL.md must document accept, reject, and remove after approval");

  const agentSupport = fs.readFileSync(path.join(ROOT, "docs", "AGENT-SUPPORT.md"), "utf8");
  assert.ok(
    agentSupport.includes("https://code.claude.com/docs/en/skills"),
    "docs/AGENT-SUPPORT.md must cite https://code.claude.com/docs/en/skills"
  );
  assert.match(agentSupport, /handoff-learnings/, "docs/AGENT-SUPPORT.md must document copied handoff-learnings path");
});

test("README.md, docs/CONFIGURATION.md, and docs/INSTALL.md document learnings, storage, privacy, and approval", () => {
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.match(readme, /\/handoff:learnings/, "README.md must mention /handoff:learnings");
  assert.match(readme, /\/handoff-learnings/, "README.md must mention /handoff-learnings");
  assert.match(readme, /handoff learnings scan/, "README.md must document handoff learnings scan");
  assert.match(readme, /handoff\/lessons\/state\.json/, "README.md must document handoff/lessons/state.json");
  assert.match(readme, /0700/, "README.md must document directory mode 0700");
  assert.match(readme, /0600/, "README.md must document file mode 0600");
  assert.match(readme, /approval/i, "README.md must state every fix needs approval");
  assert.match(readme, /nothing leaves|nothing is sent/i, "README.md must state nothing leaves the machine");
  assert.match(readme, /20 keys/, "README.md must say 20 keys");
  assert.doesNotMatch(readme, /\b18 keys\b/, "README.md must not say 18 keys");
  assert.doesNotMatch(readme, /\bsave[sd]?\s+\d+%|\bcut[s]?\s+cost\s+by\s+\d+%|\d+%\s+cheaper/i, "README.md must make no savings claim");

  const configDoc = fs.readFileSync(path.join(ROOT, "docs", "CONFIGURATION.md"), "utf8");
  assert.match(configDoc, /handoff\/lessons\/state\.json/, "docs/CONFIGURATION.md must document state.json location");
  assert.match(configDoc, /nothing leaves|nothing is sent/i, "docs/CONFIGURATION.md must state nothing leaves the machine");
  assert.match(configDoc, /approval/i, "docs/CONFIGURATION.md must state every fix needs approval");
  assert.match(configDoc, /learnings.*learningsEveryDays/s, "docs/CONFIGURATION.md must explain learnings userConfig omission or keys");

  const installDoc = fs.readFileSync(path.join(ROOT, "docs", "INSTALL.md"), "utf8");
  assert.match(installDoc, /skills\/handoff-learnings\//, "docs/INSTALL.md must mention skills/handoff-learnings/");
  assert.match(installDoc, /handoff\/lessons\//, "docs/INSTALL.md must note saved lessons are kept on uninstall");
});

test("CHANGELOG.md has release entries and Unreleased entry", () => {
  const content = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
  assert.match(content, /^##\s+\[?Unreleased\]?/im, "CHANGELOG.md must have an Unreleased entry");
  assert.match(content, /^##\s+\[0\.5\.0\] - \d{4}-\d{2}-\d{2}\s*$/m, "CHANGELOG.md must have a dated ## [0.5.0] entry");
  assert.match(content, /^##\s+\[0\.4\.0\] - \d{4}-\d{2}-\d{2}\s*$/m, "CHANGELOG.md must have a dated ## [0.4.0] entry");
  assert.match(content, /^##\s+\[?0\.2\.0\]?/m, "CHANGELOG.md must have a 0.2.0 entry");
  assert.match(content, /^##\s+\[?0\.1\.2\]?/m, "CHANGELOG.md must have a 0.1.2 entry");
  assert.match(content, /^##\s+\[?0\.1\.1\]?/m, "CHANGELOG.md must have a 0.1.1 entry");
  assert.match(content, /^##\s+\[?0\.1\.0\]?/m, "CHANGELOG.md must have a 0.1.0 entry");
});

test("v0.5.0 docs cover Other agents and shared config and auto-save paths", () => {
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  assert.match(readme, /^##\s+Other agents\b/m, "README.md must have an Other agents section");
  assert.match(readme, /--agent\s+<name>\s+--hooks/, "README.md must show --agent <name> --hooks install command");
  assert.doesNotMatch(
    readme,
    /Token warnings, auto-save, the gate, and Learnings work in Claude Code only/i,
    "README.md must update the old Claude-Code-only claim"
  );

  for (const rel of ["docs/INSTALL.md", "docs/CONFIGURATION.md", "docs/HOW-IT-WORKS.md"]) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(text, /all agents share/i, `${rel} must state that all agents share config and auto-save`);
    assert.match(text, /handoff\/config\.json/, `${rel} must name handoff/config.json`);
    assert.match(text, /handoff\/auto\//, `${rel} must name handoff/auto/`);
  }

  const installDoc = fs.readFileSync(path.join(ROOT, "docs", "INSTALL.md"), "utf8");
  assert.match(installDoc, /--agent\s+<name>\s+--hooks/, "docs/INSTALL.md must document --agent <name> --hooks");
  assert.match(installDoc, /doctor\s+--agent\s+<name>/, "docs/INSTALL.md must document doctor --agent <name>");

  const howDoc = fs.readFileSync(path.join(ROOT, "docs", "HOW-IT-WORKS.md"), "utf8");
  assert.match(howDoc, /hooks\/agent-hook\.js/, "docs/HOW-IT-WORKS.md must document hooks/agent-hook.js");
});
