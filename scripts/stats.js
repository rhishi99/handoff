#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");

const OVER_100K_THRESHOLD = 100000;
const OVER_150K_THRESHOLD = 150000;
const PER_MILLION = 1000000;
const SPLIT_NOTE = "A before/after difference is not proof of cause.";

// USD per million tokens, read 2026-12-23 from https://platform.claude.com/docs/en/about-claude/pricing
const PRICING_DATE = "2026-12-23";
const PRICING_URL = "https://platform.claude.com/docs/en/about-claude/pricing";

const MODEL_PRICES = new Map([
  ["claude-fable-5-2", { input: 8, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2 }],
  ["claude-fable-5-1", { input: 10, cacheWrite5m: 12.5, cacheWrite1h: 20, cacheRead: 0.25 }],
  ["claude-fable-5", { input: 10, cacheWrite5m: 12.5, cacheWrite1h: 20, cacheRead: 1 }],
  ["claude-opus-5-6", { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 }],
  ["claude-opus-5-5", { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 }],
  ["claude-opus-5", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
  ["claude-opus-4-8", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
  ["claude-opus-4-7", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
  ["claude-opus-4-6", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
  ["claude-opus-4-5", { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 }],
  ["claude-sonnet-5-6", { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 }],
  ["claude-sonnet-5-5", { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 }],
  ["claude-sonnet-5", { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2 }],
  ["claude-sonnet-4-6", { input: 3, cacheWrite5m: 3.75, cacheWrite1h: 6, cacheRead: 0.3 }],
  ["claude-sonnet-4-5", { input: 3, cacheWrite5m: 3.75, cacheWrite1h: 6, cacheRead: 0.3 }],
  ["claude-haiku-4-5", { input: 1, cacheWrite5m: 1.25, cacheWrite1h: 2, cacheRead: 0.1 }],
]);

const HAIKU_5_5_LOW = { input: 0.1, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01 };
const HAIKU_5_5_HIGH = { input: 0.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05 };

function getModelRates(model, promptTokens = 0) {
  if (typeof model !== "string") return null;
  const trimmed = model.trim().toLowerCase();
  if (!trimmed) return null;
  const baseId = trimmed.replace(/-\d{8}$/, "");
  if (baseId === "claude-haiku-5-5") {
    return promptTokens > OVER_100K_THRESHOLD ? { ...HAIKU_5_5_HIGH } : { ...HAIKU_5_5_LOW };
  }
  const rates = MODEL_PRICES.get(baseId);
  return rates ? { ...rates } : null;
}

function stepCostUsd(step) {
  const rates = getModelRates(step.model, step.context);
  if (!rates) return null;
  return (
    (step.input * rates.input +
      step.cacheWrite5m * rates.cacheWrite5m +
      step.cacheWrite1h * rates.cacheWrite1h +
      step.cacheRead * rates.cacheRead) /
    PER_MILLION
  );
}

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

function extractStep(msg) {
  const usage = msg.usage;
  const input = positiveFinite(usage.input_tokens);
  const cacheRead = positiveFinite(usage.cache_read_input_tokens);
  const cacheCreateTotal = positiveFinite(usage.cache_creation_input_tokens);
  const cc =
    usage.cache_creation &&
    typeof usage.cache_creation === "object" &&
    !Array.isArray(usage.cache_creation)
      ? usage.cache_creation
      : null;

  const has5m =
    cc !== null &&
    Object.prototype.hasOwnProperty.call(cc, "ephemeral_5m_input_tokens") &&
    cc.ephemeral_5m_input_tokens !== undefined &&
    cc.ephemeral_5m_input_tokens !== null;
  const has1h =
    cc !== null &&
    Object.prototype.hasOwnProperty.call(cc, "ephemeral_1h_input_tokens") &&
    cc.ephemeral_1h_input_tokens !== undefined &&
    cc.ephemeral_1h_input_tokens !== null;

  let cacheWrite5m = 0;
  let cacheWrite1h = 0;
  if (has5m || has1h) {
    cacheWrite5m = positiveFinite(cc.ephemeral_5m_input_tokens);
    cacheWrite1h = positiveFinite(cc.ephemeral_1h_input_tokens);
    const remainder = cacheCreateTotal - (cacheWrite5m + cacheWrite1h);
    if (remainder > 0) {
      cacheWrite5m += remainder;
    }
  } else {
    cacheWrite5m = cacheCreateTotal;
  }

  const context = input + cacheRead + Math.max(cacheCreateTotal, cacheWrite5m + cacheWrite1h);
  const model =
    typeof msg.model === "string" && msg.model.trim().length > 0
      ? msg.model.trim()
      : null;

  return {
    msgId: typeof msg.id === "string" && msg.id.length > 0 ? msg.id : null,
    context,
    model,
    input,
    cacheRead,
    cacheWrite5m,
    cacheWrite1h,
  };
}

function summarizeSessions(sessions) {
  const bucketCounts = BUCKET_DEFS.map(() => 0);
  const bucketSums = BUCKET_DEFS.map(() => 0);
  const bucketCosts = BUCKET_DEFS.map(() => 0);
  const bucketUnpriced = BUCKET_DEFS.map(() => 0);
  const peaks = [];
  let totalSteps = 0;
  let totalInputTokens = 0;
  let totalCostUsd = 0;
  let stepsWithoutPrice = 0;
  let tokensOver100k = 0;
  let costOver100kLowerBound = 0;
  let stepsOver150k = 0;
  let sessionsOver150k = 0;

  for (const session of sessions) {
    const steps = Array.isArray(session.steps)
      ? session.steps
      : Array.isArray(session.contexts)
        ? session.contexts.map((ctx) => ({
            context: ctx,
            model: null,
            input: ctx,
            cacheRead: 0,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
          }))
        : [];
    if (steps.length === 0) continue;
    let peak = 0;
    for (const step of steps) {
      const ctx = step.context;
      totalSteps += 1;
      totalInputTokens += ctx;
      if (ctx > peak) peak = ctx;
      if (ctx > OVER_150K_THRESHOLD) stepsOver150k += 1;
      const bi = bucketIndex(ctx);
      bucketCounts[bi] += 1;
      bucketSums[bi] += ctx;

      const over100k = ctx > OVER_100K_THRESHOLD ? ctx - OVER_100K_THRESHOLD : 0;
      tokensOver100k += over100k;

      const rates = getModelRates(step.model, ctx);
      if (rates === null) {
        stepsWithoutPrice += 1;
        bucketUnpriced[bi] += 1;
      } else {
        const cost =
          (step.input * rates.input +
            step.cacheWrite5m * rates.cacheWrite5m +
            step.cacheWrite1h * rates.cacheWrite1h +
            step.cacheRead * rates.cacheRead) /
          PER_MILLION;
        totalCostUsd += cost;
        bucketCosts[bi] += cost;
        if (over100k > 0) {
          costOver100kLowerBound += (over100k * rates.cacheRead) / PER_MILLION;
        }
      }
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
    costUsd: totalCostUsd,
    stepsWithoutPrice,
    tokensOver100k: {
      tokens: tokensOver100k,
      share: totalInputTokens > 0 ? tokensOver100k / totalInputTokens : 0,
      costUsdLowerBound: costOver100kLowerBound,
    },
    pricing: {
      date: PRICING_DATE,
      url: PRICING_URL,
      basis: "input only, API list prices",
    },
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
      inputTokens: bucketSums[i],
      tokenShare: totalInputTokens > 0 ? bucketSums[i] / totalInputTokens : 0,
      costUsd: bucketCosts[i],
      stepsWithoutPrice: bucketUnpriced[i],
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
        session.steps.push(extractStep(msg));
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
    const steps = [];
    for (const step of session.steps) {
      if (step.msgId !== null) {
        if (seenMsgIds.has(step.msgId)) continue;
        seenMsgIds.add(step.msgId);
      }
      steps.push(step);
    }
    if (steps.length > 0) {
      dedupedSessions.push({
        startDate: session.startDate,
        steps,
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

function fmtUsd(val) {
  if (val === 0) return "$0.00";
  if (val > 0 && val < 0.0001) return "<$0.0001";
  if (val > 0 && val < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatTextReport(data) {
  if (data.message && data.sessions === 0) {
    return data.message;
  }

  const allUnpriced = data.steps > 0 && data.stepsWithoutPrice === data.steps;
  const over100kUnpriced =
    data.tokensOver100k.tokens > 0 && data.tokensOver100k.costUsdLowerBound === 0;
  const costDisplay = allUnpriced ? "-" : fmtUsd(data.costUsd);
  const over100kCostDisplay = over100kUnpriced
    ? "-"
    : fmtUsd(data.tokensOver100k.costUsdLowerBound);

  const lines = [
    "Session stats (local only, nothing sent)",
    "",
    `Sessions:              ${fmtInt(data.sessions)}`,
    `Steps:                 ${fmtInt(data.steps)}`,
    `Input tokens:          ${fmtInt(data.inputTokens)}`,
    `Est. input cost:       ${costDisplay} (input only, API list prices)`,
    `Steps without a price: ${fmtInt(data.stepsWithoutPrice)}`,
    `Median peak context:   ${fmtInt(data.medianPeakContext)}`,
    `Mean context/step:     ${fmtInt(data.meanContextPerStep)}`,
    `Tokens over 100k:      ${fmtPct(data.tokensOver100k.share)} (${fmtInt(data.tokensOver100k.tokens)})`,
    `  Cost at cache-read:  ${over100kCostDisplay} (lower bound; some were cache writes)`,
    `Steps over 150k:       ${fmtPct(data.stepsOver150k.share)} (${fmtInt(data.stepsOver150k.count)})`,
    `Sessions over 150k:    ${fmtPct(data.sessionsOver150k.share)} (${fmtInt(data.sessionsOver150k.count)})`,
    "",
    "Context size   Steps      Mean input tokens/step  Share of tokens    Est. cost",
    "-------------  ---------  ----------------------  ---------------  -----------",
  ];

  for (const bucket of data.buckets) {
    const label = bucket.label.padEnd(13);
    const steps = fmtInt(bucket.steps).padStart(9);
    const mean = fmtMean(bucket.meanInputTokens).padStart(22);
    const share = (bucket.steps > 0 ? fmtPct(bucket.tokenShare) : "-").padStart(15);
    const hasPriced = bucket.steps > (bucket.stepsWithoutPrice || 0);
    const cost = (hasPriced ? fmtUsd(bucket.costUsd) : "-").padStart(11);
    lines.push(`${label}  ${steps}  ${mean}  ${share}  ${cost}`);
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
        "Token share over 100k",
        before.steps > 0 ? fmtPct(before.tokensOver100k.share) : "-",
        from.steps > 0 ? fmtPct(from.tokensOver100k.share) : "-"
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

  lines.push(
    "",
    `Cost note: Input only, at API list prices (read ${PRICING_DATE} from ${PRICING_URL}). Subscription users do not pay per token.`
  );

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
  OVER_100K_THRESHOLD,
  OVER_150K_THRESHOLD,
  PRICING_DATE,
  PRICING_URL,
  bucketIndex,
  collectStats,
  formatTextReport,
  getModelRates,
  isValidIsoDate,
  parseArgs,
  resolveProjectsDir,
  stepCostUsd,
  summarizeSessions,
};
