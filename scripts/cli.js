#!/usr/bin/env node
"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const SCRIPTS_DIR = __dirname;

function printHelp() {
  console.log(
    [
      "Usage: handoff <command> [options]",
      "",
      "Commands:",
      "  install [options]     Install handoff skill and hooks",
      "  uninstall [options]   Remove handoff skill and hooks",
      "  doctor [options]      Run read-only diagnostics",
      "  stats [options]       Measure local Claude Code sessions",
      "  learnings <cmd>       Find repeated command failures and sequences",
      "",
      "Options:",
      "  -h, --help            Show this help message",
      "  -v, --version         Show package version",
    ].join("\n")
  );
}

function runScriptPath(scriptPath, scriptName, args) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`Failed to run ${scriptName}: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status === null ? 1 : result.status);
}

function runScript(scriptName, args) {
  runScriptPath(path.join(SCRIPTS_DIR, scriptName), scriptName, args);
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printHelp();
    process.exit(0);
  }

  if (argv[0] === "--version" || argv[0] === "-v") {
    const pkg = require("../package.json");
    console.log(pkg.version);
    process.exit(0);
  }

  const [command, ...rest] = argv;
  if (command === "install") {
    runScript("install.js", rest);
  } else if (command === "uninstall") {
    const forwardArgs = rest.includes("--uninstall") ? rest : ["--uninstall", ...rest];
    runScript("install.js", forwardArgs);
  } else if (command === "doctor") {
    runScript("doctor.js", rest);
  } else if (command === "stats") {
    runScript("stats.js", rest);
  } else if (command === "learnings") {
    const learningsPath = path.join(SCRIPTS_DIR, "..", "skills", "learnings", "scripts", "learnings.js");
    runScriptPath(learningsPath, "learnings.js", rest);
  } else {
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
