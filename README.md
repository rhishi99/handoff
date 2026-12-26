<p align="center">
  <a href="https://rhishi99.github.io/handoff/">
    <img src="assets/banner.svg" alt="handoff: Stop at 150k. Start again from a note." width="100%">
  </a>
</p>

<p align="center">
  <strong>Forgot to hand off? It is already saved.</strong><br><span>A local session-handoff skill and token guard for Claude Code, with hook adapters for Codex CLI, Antigravity, and Copilot CLI.</span>
</p>

<p align="center">
  <a href="https://github.com/rhishi99/handoff/actions/workflows/test.yml"><img src="https://github.com/rhishi99/handoff/actions/workflows/test.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/rhishi99/handoff/releases/latest"><img src="https://img.shields.io/github/v/release/rhishi99/handoff?style=flat-square&color=2343c9&labelColor=0e1433" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2343c9?style=flat-square&labelColor=0e1433" alt="MIT License"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-%3E%3D18-2343c9?style=flat-square&labelColor=0e1433" alt="Node.js >= 18"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/deps-0-ffd23a?style=flat-square&labelColor=0e1433" alt="Zero dependencies"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> &#183;
  <a href="#what-handoff-does">Features</a> &#183;
  <a href="#how-it-works">How it works</a> &#183;
  <a href="#configuration">Config</a> &#183;
  <a href="#other-agents">Other agents</a> &#183;
  <a href="#numbers">Numbers</a> &#183;
  <a href="#troubleshooting">Troubleshooting</a> &#183;
  <a href="https://rhishi99.github.io/handoff/">Website</a>
</p>

<p align="center"><img src="assets/terminal-demo.svg" alt="Terminal demo of handoff default thresholds: warns at 100k tokens, blocks non-handoff tools at 150k with override length adding 30k, runs /handoff to write .handoff/CURRENT.md and a dated log, and prints a one-line SessionStart resume pointer in the next session." width="860"></p>

<p align="center">
  <a href="https://youtu.be/a8ODlwq9NRE"><img src="https://i.ytimg.com/vi/a8ODlwq9NRE/maxresdefault.jpg" alt="Watch the 46-second quick start on YouTube" width="49%"></a>
  <a href="https://youtu.be/Yxz-NH8A3is"><img src="https://i.ytimg.com/vi/Yxz-NH8A3is/maxresdefault.jpg" alt="Watch the 2-minute video on YouTube: why limits run out early" width="49%"></a>
</p>
<p align="center">Watch on YouTube: <a href="https://youtu.be/a8ODlwq9NRE">46-second quick start</a> &#183; <a href="https://youtu.be/Yxz-NH8A3is">2-minute video</a></p>

## Why handoff
Usage limits running out early? A common cause is long chats.

- **Every step reads the whole chat again.** One step at 150-200k tokens reads 2.25x the input of one at 50-100k. The [Claude Code docs](https://code.claude.com/docs/en/costs) say a session open for hours "can use far more of your plan limits than your activity suggests".
- **A new chat remembers nothing.** Decisions are lost and failed fixes get tried again.
- **People forget to write a note** before they close a chat or it is compacted.

handoff warns you in time, has Claude write a short note, and points the next chat to it. It runs on your machine, makes no model calls, and has no dependencies.

## Quick start
Needs Claude Code and Node.js 18 or newer. Install it as a plugin:

```bash
claude plugin marketplace add rhishi99/handoff
claude plugin install handoff@handoff-marketplace
```

Use **one** install method only. The plugin and a copied install together run every hook twice.

<details><summary><strong>Install via npm or a repo clone instead</strong></summary>

```bash
npx @rhishi99/handoff@0.5.0 install
# or global: npm install -g @rhishi99/handoff@0.5.0 && handoff install
# or clone:  node scripts/install.js
```

See [docs/INSTALL.md](docs/INSTALL.md) for `--project`, `--target`, `--no-resume`, `--no-auto-save`, `--dry-run`, manual copy ([examples/settings.snippet.json](examples/settings.snippet.json)), and `--uninstall`.
</details>

Then open a new chat and work as normal:

1. **At 100k tokens** handoff warns you. At 130k it says to start nothing new, and at 150k it pauses everything except saving the note.
2. **Claude writes the note**, or you run `/handoff:handoff` (`/handoff` for copied installs) at any time.
3. **Open a new chat** and say `continue`. It is pointed to the note, with a warning if the branch or commit has changed since.

## What handoff does

| Feature | What it does | Details |
| --- | --- | --- |
| **Token guard** | Warns at 100k, wraps at 130k, and blocks non-handoff tools at 150k (`200k` headless `sdk*`). | [HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#token-thresholds-and-gate) |
| **Handoff skill** | Saves `.handoff/CURRENT.md` (max 25 lines) and a dated log with `Failed attempts`. | [HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#handoff-skill) |
| **Loose-ends check** | Reports uncommitted files, unpushed commits, stashes, and dirty worktrees locally. | [HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#handoff-skill) |
| **Auto-save net** | Writes a redacted fallback summary on exit or compact if you forget. | [HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#auto-save) |
| **Stale-note warning** | Points to the current note on start and flags branch or commit changes. | [HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#resume-pointer-and-stale-check) |
| **Learnings review** | Finds repeated command failures; every fix needs approval. | [LEARNINGS.md](docs/LEARNINGS.md) |
| **Stats and doctor** | Measures transcripts locally and checks hook health. | [HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#local-stats-and-doctor) |

## How it works

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#2343c9', 'primaryTextColor': '#f4f5f8', 'primaryBorderColor': '#ffd23a', 'lineColor': '#4b6ee8', 'secondaryColor': '#0e1433', 'secondaryTextColor': '#f4f5f8', 'tertiaryColor': '#11131c', 'tertiaryTextColor': '#f4f5f8', 'fontFamily': 'ui-monospace, Menlo, Consolas, monospace', 'edgeLabelBackground': '#0e1433' }}}%%
flowchart LR
  A["Active session<br/>(&lt; 100k)"] --> B["100k Warn<br/>Finish step"]
  B --> C["130k Wrap<br/>No new work"]
  C --> D["150k Block<br/>200k sdk*"]
  D --> E["/handoff<br/>CURRENT.md (&lt;=25 lines)<br/>+ dated log"]
  E --> F["Next session<br/>SessionStart pointer<br/>+ stale check"]
  style E fill:#ffd23a,stroke:#0e1433,color:#0e1433,stroke-width:2px
  style D fill:#0e1433,stroke:#ffd23a,color:#f4f5f8,stroke-width:2px
  style F fill:#2343c9,stroke:#ffd23a,color:#f4f5f8,stroke-width:2px
```

- `hooks/session-length-guard.js` runs on `UserPromptSubmit`, `PostToolUse`, and `PreToolUse`. Subagents are exempted by default.
- `hooks/resume-pointer.js` prints a one-line pointer without auto-injecting the full note.
- `hooks/auto-save.js` runs on `SessionEnd` and `PreCompact` as a redacted local fallback.

Nothing is sent over the network, and hooks fail open (exit `0` with no output) on internal errors. Full hook lifecycle, gate rules, stale check, and stats details live in [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## Auto-save and learnings
- **Auto-save:** stored under `<config>/handoff/auto/` (mode `0600`, 14-day retention, kept on uninstall). It never touches your project folder or overwrites your real note. Turn it off with `--no-auto-save`, `"autoSave": false`, or `HANDOFF_AUTO_SAVE=false`. See [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md#auto-save).
- **Learnings:** run `/handoff:learnings` (plugin), `/handoff-learnings` (copied install), or `handoff learnings scan` to review repeated command failures. Decisions save to `<config>/handoff/lessons/state.json` (dir `0700`, file `0600`, kept on uninstall). Every fix needs approval, and nothing leaves the machine. See [docs/LEARNINGS.md](docs/LEARNINGS.md).

## Configuration
Zero configuration works out of the box. All 20 keys resolve across env, plugin `userConfig`, project JSON, user JSON, and defaults. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Other agents
<p align="center"><img src="assets/agents.svg" alt="Claude Code, Codex CLI, Antigravity, GitHub Copilot CLI, Gemini CLI, Cursor and OpenCode" width="100%"></p>

Hook adapters also work in Codex CLI, Antigravity, and Copilot CLI, where each agent's documented hooks allow it. All agents share the same config file and auto-save folder under `<CLAUDE_CONFIG_DIR or ~/.claude>/handoff/`.

```bash
node scripts/install.js --agent <name> --hooks
# or via npm: npx @rhishi99/handoff@0.5.0 install --agent <name> --hooks
```

The new adapters were tested with made-up input, not in a real run of those agents, and Learnings stays Claude Code only. Gemini CLI, Cursor, and OpenCode get `skills/handoff/` only (omit `--hooks`). See the feature table in [docs/AGENT-SUPPORT.md](docs/AGENT-SUPPORT.md).

<sub>Names and logos belong to their owners. handoff is an independent project, not affiliated with, endorsed by or sponsored by any of them.</sub>

## Numbers
**2.25x** — One step at 150-200k context reads 2.25x the input tokens of one step at 50-100k. A step is one model call, such as one tool use.

| Context size | Input tokens read per step | Compared with 50-100k |
| --- | --- | --- |
| 50-100k | 75k | 1x |
| 100-150k | 116k | 1.55x |
| 150-200k | 168k | 2.25x |
| 200-300k | 219k | 2.9x |
| over 300k | 333k | 4.5x (only 26 steps) |

> **What this does not show:** handoff is not a way to cut your bill. Replaying these sessions with a restart at 150k read 1 to 3 percent fewer input tokens. It cost about 1 to 5 percent more, because only 3.7 percent of steps ran past 150k. The gain is in sessions that would otherwise run long, which is the case the limits table below shows.

<details><summary><strong>How long your limits could last, method, and measuring your own sessions</strong></summary>

**How long your limits could last\*:** Say you work at a pace that uses up each limit just as it resets. Restart at 150k instead of letting sessions grow, and the same limit would last this long.

| Without handoff, sessions grow to | 5-hour limit lasts | Weekly limit lasts |
| --- | --- | --- |
| 200k | about 5 h 5 min | about 7 days |
| 300k | about 5 h 40 min | about 8 days |
| 500k | about 7 h 20 min | about 10 days |
| 900k | about 10 h 50 min | about 15 days |

\* An estimate from a model, not a measurement. It uses the average step of 351 of one developer's Claude Code sessions, and few of those ran past 300k. It assumes limits count tokens in proportion to API prices on current Opus and Sonnet. Anthropic publishes no formula, and users have reported the rate changing. The 5-hour column applies to Pro and Max; Ultra has no 5-hour limit.

Restart at 150k and you read fewer tokens in total by step 7; at 200k or 300k, by step 5. Cost breaks even later because cached input is cheap. On Opus and Sonnet 5.5 and 5.6 it is step 40 at 150k, step 26 at 200k, and step 17 at 300k. *Method: one developer, 507 interactive Claude Code sessions, 17,441 steps, 1.48 billion input tokens (23 November to 23 December 2026). Automated runs and subagent steps were excluded. Most sessions were already stopped early (median peak 109k). Restart figures are a model, not a measurement. The note takes 3 steps at full context with 3k output. The new session writes 65k tokens to the 1-hour cache. [Price weights](https://platform.claude.com/docs/en/build-with-claude/prompt-caching).* Run `node scripts/stats.js` (`--split YYYY-MM-DD`, `--json`) to measure your own transcripts locally.
</details>

## Troubleshooting
Run `node scripts/doctor.js` to check Node, config values, hook wiring, and directory permissions. For duplicate hooks, remove one install via `node scripts/install.js --uninstall` or `claude plugin uninstall handoff@handoff-marketplace`. Type `override length` to add `30k` for this session, or set `HANDOFF_MODE=warn`. See [docs/INSTALL.md](docs/INSTALL.md) and [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Contributing and security
Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and run `node --test` and `node scripts/hygiene.js` before opening a pull request. `session-length-guard` is a cost guard, not a security sandbox, and fails open on errors; report issues privately as described in [SECURITY.md](SECURITY.md).

## Related project
[agy-headless-bridge](https://github.com/rhishi99/agy-headless-bridge): call Google's Antigravity CLI (`agy`) from scripts, CI and other agents, and get its output back. Python library, CLI and MCP server.

## License
[MIT](LICENSE)
