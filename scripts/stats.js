#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const OVER_150K_THRESHOLD = 150000;
const SPLIT_NOTE = "A before/after difference is not proof of cause.";

const BUCKET_DEFS = [
  { label: "0-50k", min: 0, max: 50000 },
  { label: "50-100k", min: 50000, max: 100000 },
  { label: "100-150k", min: 100000, max: 150000 },
  { label: "150-200k", min: 150000, max: 200000 },
  { label: "200-300k", min: 200000, max: 300000 },
  { label: "over 300k", min: 300000, max: null },
];

function printHelp() {
  console.log(
    [
      "Usage: handoff stats [options]",
      "",
      "Reads local Claude Code transcripts read-only, prints totals, and sends nothing.",
      "",
      "Options:",
      "  --dir <path>            Override transcript projects folder",
      "  --since <YYYY-MM-DD>    Include sessions started on or after date",
      "  --until <YYYY-MM-DD>    Include sessions started on or before date",
      "  --split <YYYY-MM-DD>    Compare sessions started before and from date",
      "  --include-automated     Include sessions whose entrypoint contains \"sdk\"",
      "  --json                  Print summary as JSON",
      "  -h, --help              Show this help message",
    ].join("\n")
  );
}

function isValidIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

function parseArgs(argv) {
  const opts = {
    dir: null,
    since: null,
    until: null,
    split: null,
    includeAutomated: false,
    json: false,
    help: false,
  };

  function readFlagValue(flag, inlineValue, index) {
    if (inlineValue !== undefined) {
      if (inlineValue.length === 0) {
        return { error: `Missing value for ${flag}.` };
      }
      return { value: inlineValue, nextIndex: index };
    }
    if (index + 1 >= argv.length) {
      return { error: `Missing value for ${flag}.` };
    }
    return { value: argv[index + 1], nextIndex: index + 1 };
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      return { opts };
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "--include-automated") {
      opts.includeAutomated = true;
      continue;
    }

    const eqIdx = arg.indexOf("=");
    const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const inlineValue = eqIdx === -1 ? undefined : arg.slice(eqIdx + 1);

    if (flag === "--dir") {
      const res = readFlagValue(flag, inlineValue, i);
      if (res.error) return { error: res.error };
      opts.dir = path.resolve(res.value);
      i = res.nextIndex;
    } else if (flag === "--since" || flag === "--until" || flag === "--split") {
      const res = readFlagValue(flag, inlineValue, i);
      if (res.error) return { error: res.error };
      if (!isValidIsoDate(res.value)) {
        return { error: `Invalid date for ${flag} (expected YYYY-MM-DD).` };
      }
      if (flag === "--since") opts.since = res.value;
      else if (flag === "--until") opts.until = res.value;
      else opts.split = res.value;
      i = res.nextIndex;
    } else {
      return { error: "Unknown option. Run with --help for usage." };
    }
  }

  if (opts.since && opts.until && opts.since > opts.until) {
    return { error: "Invalid date range: --since must not be after --until." };
  }

  return { opts };
}

function resolveProjectsDir(opts, env = process.env) {
  if (opts && opts.dir) return opts.dir;
  const cfgDir =
    env && typeof env.CLAUDE_CONFIG_DIR === "string"
      ? env.CLAUDE_CONFIG_DIR.trim()
      : "";
  const base = cfgDir ? path.resolve(cfgDir) : path.join(os.homedir(), ".claude");
  return path.join(base, "projects");
}

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function findTranscriptFiles(rootDir) {
  const files = [];

  function walk(dir, relParts) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareLex(a.name, b.name));

    for (const entry of entries) {
      const name = entry.name;
      if (entry.isDirectory()) {
        if (name.toLowerCase() === "subagents") continue;
        walk(path.join(dir, name), relParts.concat(name));
      } else if (entry.isFile() && name.toLowerCase().endsWith(".jsonl")) {
        if (relParts.some((p) => p.toLowerCase() === "subagents")) continue;
        files.push(path.join(dir, name));
      }
    }
  }

  walk(rootDir, []);
  return files;
}

function parseTimestampMs(raw) {
  if (typeof raw === "string" && raw.length > 0) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return null;
}

function positiveFinite(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function contextTokens(usage) {
  return (
    positiveFinite(usage.input_tokens) +
    positiveFinite(usage.cache_read_input_tokens) +
    positiveFinite(usage.cache_creation_input_tokens)
  );
}

function bucketIndex(context) {
  if (context <= 50000) return 0;
  if (context <= 100000) return 1;
  if (context <= 150000) return 2;
  if (context <= 200000) return 3;
  if (context <= 300000) return 4;
  return 5;
}

function medianOfSorted(sorted) {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarizeSessions(sessions) {
  const bucketCounts = BUCKET_DEFS.map(() => 0);
  const bucketSums = BUCKET_DEFS.map(() => 0);
  const peaks = [];
  let totalSteps = 0;
  let totalInputTokens = 0;
  let stepsOver150k = 0;
  let sessionsOver150k = 0;

  for (const session of sessions) {
    if (session.contexts.length === 0) continue;
    let peak = 0;
    for (const ctx of session.contexts) {
      totalSteps += 1;
      totalInputTokens += ctx;
      if (ctx > peak) peak = ctx;
      if (ctx > OVER_150K_THRESHOLD) stepsOver150k += 1;
      const bi = bucketIndex(ctx);
      bucketCounts[bi] += 1;
      bucketSums[bi] += ctx;
    }
    peaks.push(peak);
    if (peak > OVER_150K_THRESHOLD) sessionsOver150k += 1;
  }

  peaks.sort((a, b) => a - b);
  const sessionCount = peaks.length;

  return {
    sessions: sessionCount,
    steps: totalSteps,
    inputTokens: totalInputTokens,
    medianPeakContext: medianOfSorted(peaks),
    meanContextPerStep: totalSteps > 0 ? totalInputTokens / totalSteps : 0,
    stepsOver150k: {
      count: stepsOver150k,
      share: totalSteps > 0 ? stepsOver150k / totalSteps : 0,
    },
    sessionsOver150k: {
      count: sessionsOver150k,
      share: sessionCount > 0 ? sessionsOver150k / sessionCount : 0,
    },
    buckets: BUCKET_DEFS.map((def, i) => ({
      label: def.label,
      min: def.min,
      max: def.max,
      steps: bucketCounts[i],
      meanInputTokens: bucketCounts[i] > 0 ? bucketSums[i] / bucketCounts[i] : null,
    })),
  };
}

function streamTranscriptFile(filePath, fileIndex, sessionsMap) {
  return new Promise((resolve) => {
    let done = false;
    let stream;
    let rl;

    function finish() {
      if (done) return;
      done = true;
      resolve();
    }

    try {
      stream = fs.createReadStream(filePath, { encoding: "utf8", flags: "r" });
    } catch {
      finish();
      return;
    }

    rl = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });

    stream.on("error", () => {
      try {
        rl.close();
      } catch {}
      try {
        stream.destroy();
      } catch {}
      finish();
    });

    rl.on("error", () => {
      try {
        stream.destroy();
      } catch {}
      finish();
    });

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let d;
      try {
        d = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!d || typeof d !== "object" || Array.isArray(d)) return;
      if (d.isSidechain) return;

      const sessionKey =
        typeof d.sessionId === "string" && d.sessionId.length > 0
          ? `s:${d.sessionId}`
          : `f:${fileIndex}`;

      let session = sessionsMap.get(sessionKey);
      if (!session) {
        session = {
          isSdk: false,
          startMs: null,
          steps: [],
        };
        sessionsMap.set(sessionKey, session);
      }

      if (
        typeof d.entrypoint === "string" &&
        d.entrypoint.toLowerCase().includes("sdk")
      ) {
        session.isSdk = true;
      }

      const ts = parseTimestampMs(d.timestamp);
      if (ts !== null && (session.startMs === null || ts < session.startMs)) {
        session.startMs = ts;
      }

      const msg = d.message;
      const usage = msg && msg.usage;
      if (
        d.type === "assistant" &&
        usage &&
        typeof usage === "object" &&
        !Array.isArray(usage)
      ) {
        const msgId =
          typeof msg.id === "string" && msg.id.length > 0 ? msg.id : null;
        session.steps.push({ msgId, context: contextTokens(usage) });
      }
    });

    rl.on("close", finish);
  });
}

async function collectStats(opts = {}, env = process.env) {
  const rootDir = resolveProjectsDir(opts, env);

  let rootStat;
  try {
    rootStat = fs.statSync(rootDir);
  } catch {
    return {
      ...summarizeSessions([]),
      message: "No transcript folder found.",
    };
  }
  if (!rootStat.isDirectory()) {
    return {
      ...summarizeSessions([]),
      message: "No transcript folder found.",
    };
  }

  const files = findTranscriptFiles(rootDir);
  const sessionsMap = new Map();

  for (let i = 0; i < files.length; i++) {
    await streamTranscriptFile(files[i], i, sessionsMap);
  }

  const requireDate = Boolean(opts.since || opts.until);
  const candidateSessions = [];

  for (const session of sessionsMap.values()) {
    if (session.isSdk && !opts.includeAutomated) continue;
    if (session.steps.length === 0) continue;

    const startDate =
      session.startMs !== null
        ? new Date(session.startMs).toISOString().slice(0, 10)
        : null;

    if (requireDate && startDate === null) continue;
    if (opts.since && startDate < opts.since) continue;
    if (opts.until && startDate > opts.until) continue;

    candidateSessions.push({
      startDate,
      steps: session.steps,
    });
  }

  const seenMsgIds = new Set();
  const dedupedSessions = [];

  for (const session of candidateSessions) {
    const contexts = [];
    for (const step of session.steps) {
      if (step.msgId !== null) {
        if (seenMsgIds.has(step.msgId)) continue;
        seenMsgIds.add(step.msgId);
      }
      contexts.push(step.context);
    }
    if (contexts.length > 0) {
      dedupedSessions.push({
        startDate: session.startDate,
        contexts,
      });
    }
  }

  const summary = summarizeSessions(dedupedSessions);
  if (summary.sessions === 0) {
    return {
      ...summary,
      message: "No matching sessions found.",
    };
  }

  if (opts.split) {
    const before = dedupedSessions.filter(
      (s) => s.startDate !== null && s.startDate < opts.split
    );
    const from = dedupedSessions.filter(
      (s) => s.startDate !== null && s.startDate >= opts.split
    );
    summary.split = {
      date: opts.split,
      before: summarizeSessions(before),
      from: summarizeSessions(from),
      note: SPLIT_NOTE,
    };
  }

  return summary;
}

function fmtInt(n) {
  return Math.round(n).toLocaleString("en-US");
}

function fmtPct(share) {
  return `${(share * 100).toFixed(1)}%`;
}

function fmtMean(val) {
  return val === null ? "-" : fmtInt(val);
}

function formatTextReport(data) {
  if (data.message && data.sessions === 0) {
    return data.message;
  }

  const lines = [
    "Session stats (local only, nothing sent)",
    "",
    `Sessions:             ${fmtInt(data.sessions)}`,
    `Steps:                ${fmtInt(data.steps)}`,
    `Input tokens:         ${fmtInt(data.inputTokens)}`,
    `Median peak context:  ${fmtInt(data.medianPeakContext)}`,
    `Mean context/step:    ${fmtInt(data.meanContextPerStep)}`,
    `Steps over 150k:      ${fmtPct(data.stepsOver150k.share)} (${fmtInt(data.stepsOver150k.count)})`,
    `Sessions over 150k:   ${fmtPct(data.sessionsOver150k.share)} (${fmtInt(data.sessionsOver150k.count)})`,
    "",
    "Context size   Steps      Mean input tokens/step",
    "-------------  ---------  ----------------------",
  ];

  for (const bucket of data.buckets) {
    const label = bucket.label.padEnd(13);
    const steps = fmtInt(bucket.steps).padStart(9);
    const mean = fmtMean(bucket.meanInputTokens).padStart(22);
    lines.push(`${label}  ${steps}  ${mean}`);
  }

  if (data.split) {
    const { date, before, from, note } = data.split;
    const colA = `Before ${date}`;
    const colB = `From ${date}`;
    const colWidth = Math.max(18, colA.length, colB.length);
    const row = (name, a, b) =>
      `${name.padEnd(21)}  ${String(a).padStart(colWidth)}  ${String(b).padStart(colWidth)}`;

    lines.push(
      "",
      row("Split comparison", colA, colB),
      row("----------------", "-".repeat(colWidth), "-".repeat(colWidth)),
      row("Sessions", fmtInt(before.sessions), fmtInt(from.sessions)),
      row("Steps", fmtInt(before.steps), fmtInt(from.steps)),
      row(
        "Mean context/step",
        before.steps > 0 ? fmtInt(before.meanContextPerStep) : "-",
        from.steps > 0 ? fmtInt(from.meanContextPerStep) : "-"
      ),
      row(
        "Median peak context",
        before.sessions > 0 ? fmtInt(before.medianPeakContext) : "-",
        from.sessions > 0 ? fmtInt(from.medianPeakContext) : "-"
      ),
      row(
        "Steps over 150k",
        before.steps > 0 ? fmtPct(before.stepsOver150k.share) : "-",
        from.steps > 0 ? fmtPct(from.stepsOver150k.share) : "-"
      ),
      row(
        "Sessions over 150k",
        before.sessions > 0 ? fmtPct(before.sessionsOver150k.share) : "-",
        from.sessions > 0 ? fmtPct(from.sessionsOver150k.share) : "-"
      ),
      "",
      `Note: ${note}`
    );
  }

  return lines.join("\n");
}

async function main() {
  const { opts, error } = parseArgs(process.argv.slice(2));
  if (error) {
    console.error(error);
    process.exit(1);
  }
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const data = await collectStats(opts, process.env);
  if (opts.json) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(formatTextReport(data));
  }
}

if (require.main === module) {
  main().catch(() => {
    console.error("Failed to read session stats.");
    process.exit(1);
  });
}

module.exports = {
  BUCKET_DEFS,
  OVER_150K_THRESHOLD,
  bucketIndex,
  collectStats,
  formatTextReport,
  isValidIsoDate,
  parseArgs,
  resolveProjectsDir,
  summarizeSessions,
};
