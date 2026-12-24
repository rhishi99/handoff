#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseObsidianLogName } = require("./handoff-config");

const CURRENT_MAX_LINES = 25;

const REQUIRED_LOG_HEADINGS = Object.freeze([
  "State",
  "Done this session",
  "Open",
  "Killed / abandoned",
  "Failed attempts",
  "Decisions",
  "Next",
]);

const RELATIVE_DATE_PATTERNS = Object.freeze([
  /\b(?:today|yesterday|tomorrow|tonight)\b/gi,
  /\b(?:last|next|this)\s+(?:night|morning|afternoon|evening|week|month|year)\b/gi,
  /\b(?:a|an|\d+)\s+(?:day|days|week|weeks|month|months)\s+ago\b/gi,
]);

// Reasons intentionally never include the matched secret value or line text.
const SECRET_PATTERNS = Object.freeze([
  { re: /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY(?: BLOCK)?-----/, reason: "possible private key block" },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, reason: "possible AWS access key" },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, reason: "possible GitHub token" },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, reason: "possible GitHub token" },
  { re: /\bsk-(?:ant-|proj-|live_|test_)?[A-Za-z0-9_-]{20,}\b/, reason: "possible API key token" },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, reason: "possible Slack token" },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, reason: "possible Google API key" },
  { re: /\bnpm_[A-Za-z0-9]{20,}\b/, reason: "possible npm token" },
  { re: /\bhf_[A-Za-z0-9]{20,}\b/, reason: "possible Hugging Face token" },
  { re: /\bglpat-[A-Za-z0-9_-]{20,}\b/, reason: "possible GitLab token" },
  { re: /\bBearer\s+[A-Za-z0-9._~+/-]{24,}=*/, reason: "possible bearer token" },
]);

const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY(?: BLOCK)?-----|$)/g;

const REDACT_PATTERNS = Object.freeze(
  SECRET_PATTERNS.map(
    (rule) => new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : `${rule.re.flags}g`)
  )
);

function redactSecrets(text) {
  if (typeof text !== "string" || text.length === 0) return "";
  let out = text.replace(PRIVATE_KEY_BLOCK_RE, "[REDACTED]");
  for (const re of REDACT_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

function splitLines(content) {
  if (content === "") return [];
  const lines = content.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function normalizeHeading(raw) {
  return raw
    .replace(/\s+#+\s*$/, "")
    .replace(/^\*\*(.+)\*\*$/, "$1")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const HEADING_INDEX = new Map(
  REQUIRED_LOG_HEADINGS.map((name, idx) => [name.toLowerCase(), idx])
);

function isDatedLogFile(filePath) {
  const base = path.basename(filePath);
  return /^\d{4}-\d{2}-\d{2}\.md$/.test(base) || parseObsidianLogName(base) !== null;
}

function isCurrentFile(filePath) {
  return path.basename(filePath) === "CURRENT.md";
}

function checkLogHeadings(filePath, lines, findings) {
  const sections = [];
  let current = { startLine: 1, headings: [], isCurrentBlock: false };
  let fenceChar = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!fenceChar) fenceChar = ch;
      else if (fenceChar === ch) fenceChar = null;
      continue;
    }
    if (fenceChar) continue;

    const entryMatch = line.match(/^##\s+(\d{1,2}:\d{2})\b/);
    if (entryMatch) {
      if (current.headings.length > 0 || (sections.length === 0 && !current.isCurrentBlock && current.hasContent)) {
        sections.push(current);
      }
      current = { startLine: lineNo, headings: [], isCurrentBlock: false };
      continue;
    }

    const headingMatch = line.match(/^(#{2,6})\s+(.+?)\s*$/);
    if (headingMatch) {
      const norm = normalizeHeading(headingMatch[2]);
      if (headingMatch[1] === "##" && norm === "current") {
        if (current.headings.length > 0) sections.push(current);
        current = { startLine: lineNo, headings: [], isCurrentBlock: true };
        continue;
      }
      if (HEADING_INDEX.has(norm)) {
        if (current.isCurrentBlock) {
          current = { startLine: lineNo, headings: [], isCurrentBlock: false };
        }
        current.headings.push({
          index: HEADING_INDEX.get(norm),
          line: lineNo,
          name: REQUIRED_LOG_HEADINGS[HEADING_INDEX.get(norm)],
        });
      }
      continue;
    }

    if (line.trim() !== "") {
      current.hasContent = true;
    }
  }

  if (current.headings.length > 0 || sections.length === 0) {
    if (!current.isCurrentBlock) {
      sections.push(current);
    }
  }

  for (const section of sections) {
    const seen = new Set();
    let lastIndex = -1;
    let lastName = "";

    for (const h of section.headings) {
      if (h.index < lastIndex) {
        findings.push({
          file: filePath,
          line: h.line,
          reason: `Log heading out of order: "${h.name}" (appeared after "${lastName}")`,
        });
      } else {
        lastIndex = h.index;
        lastName = h.name;
      }
      seen.add(h.index);
    }

    for (let idx = 0; idx < REQUIRED_LOG_HEADINGS.length; idx++) {
      if (!seen.has(idx)) {
        findings.push({
          file: filePath,
          line: section.startLine,
          reason: `Missing required log heading: "${REQUIRED_LOG_HEADINGS[idx]}"`,
        });
      }
    }
  }
}

function checkNote(filePath, content) {
  const findings = [];
  const lines = splitLines(content);

  if (isCurrentFile(filePath) && lines.length > CURRENT_MAX_LINES) {
    findings.push({
      file: filePath,
      line: CURRENT_MAX_LINES + 1,
      reason: `CURRENT.md exceeds ${CURRENT_MAX_LINES} lines (${lines.length} lines)`,
    });
  }

  if (isDatedLogFile(filePath)) {
    checkLogHeadings(filePath, lines, findings);
  }

  let fenceChar = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    // Secret scan runs on every line, including inside fenced code blocks.
    for (const rule of SECRET_PATTERNS) {
      if (rule.re.test(line)) {
        findings.push({
          file: filePath,
          line: lineNo,
          reason: `possible secret (${rule.reason})`,
        });
      }
    }

    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!fenceChar) fenceChar = ch;
      else if (fenceChar === ch) fenceChar = null;
      continue;
    }
    if (fenceChar) continue;

    for (const re of RELATIVE_DATE_PATTERNS) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(line)) !== null) {
        findings.push({
          file: filePath,
          line: lineNo,
          reason: `relative date "${match[0]}" (use ISO date YYYY-MM-DD)`,
        });
      }
    }
  }

  return findings;
}

function checkFile(filePath) {
  const resolved = path.resolve(filePath);
  let content;
  try {
    content = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    return [{ file: filePath, line: 1, reason: `cannot read file (${err.code || err.message})` }];
  }
  return checkNote(filePath, content);
}

function main(argv = process.argv.slice(2)) {
  if (argv.length === 0) {
    console.error("usage: node check-note.js <file> [file...]");
    return 1;
  }

  const findings = [];
  for (const fileArg of argv) {
    findings.push(...checkFile(fileArg));
  }

  if (findings.length > 0) {
    for (const f of findings) {
      console.error(`${f.file}:${f.line}: ${f.reason}`);
    }
    return 1;
  }
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  CURRENT_MAX_LINES,
  REQUIRED_LOG_HEADINGS,
  SECRET_PATTERNS,
  redactSecrets,
  checkNote,
  checkFile,
  main,
};
