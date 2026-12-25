# Verified hook facts for Codex CLI, Antigravity, and Copilot CLI

Verified from official documentation opened in a web browser on `2026-12-25`. Gaps not documented on those pages are marked `NOT VERIFIED` with the reason.

## Summary tables

### Codex CLI

| Need | Answer | Status |
| --- | --- | --- |
| warn | Return JSON `{"systemMessage": "..."}` on stdout (exit `0`) from `SessionStart`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, or `Interrupt`. | verified |
| block | On `PreToolUse`, return JSON `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}` (or legacy `{"decision":"block","reason":"..."}`), or exit `2` with reason on stderr. | verified |
| save at end | `SessionEnd` runs synchronously (default `1` s timeout, max `3` s, even if `async: true`) when the main thread closes normally, is archived/deleted, or is idle/disconnected 30 minutes; `transcript_path` is still readable. `Stop` runs at end of each turn. | verified |
| save before compaction | `PreCompact` runs before compaction (`trigger` is `"manual"` or `"auto"`), with `transcript_path`. | verified |
| pointer at start | `SessionStart` (`source`: `startup`, `resume`, `clear`, `compact`, `fork`) adds plain text on stdout or JSON `hookSpecificOutput.additionalContext` as extra developer context (including immediately after compaction when `source: "compact"`). | verified |
| token count | `PostModelRequest` receives `token_usage` (`input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens`, `total_tokens`, `cache_write_input_tokens`) for each attempt. The `transcript_path` format is explicitly undocumented/unstable and does not specify context size. | verified |

### Antigravity

| Need | Answer | Status |
| --- | --- | --- |
| warn | No non-error user-facing warning field is documented. `PreInvocation`/`PostInvocation` `errorMessage` displays an error and marks the turn as errored; `PreToolUse` `reason` is tied to a tool decision. | NOT VERIFIED |
| block | On `PreToolUse`, exit `0` with stdout JSON `{"decision":"deny","reason":"..."}` hard blocks execution. Note: user/workspace `PreToolUse` hooks fail open on non-zero exit or timeout. | verified |
| save at end | No `SessionEnd` event exists. Only `Stop` is documented, firing when the execution loop terminates at the end of a turn; no exit/close-only hook is documented. | NOT VERIFIED |
| save before compaction | No compaction hook event (such as `PreCompact`) is documented in `hooks.json`. | NOT VERIFIED |
| pointer at start | On `SessionStart` (fires once before the first model invocation), exit `0` with stdout JSON `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` (or `userMessage`). No post-compaction `SessionStart` trigger is documented. | verified |
| token count | `transcriptPath` points to `transcript.jsonl`, but no Antigravity doc describes its line format or states that token counts appear in `transcript.jsonl` or any hook payload. | NOT VERIFIED |

### Copilot CLI

| Need | Answer | Status |
| --- | --- | --- |
| warn | On non-blocking command hooks (events other than `preToolUse`, `permissionRequest`, `postToolUseFailure`), exit code `2` surfaces `stderr` as a warning to the user while the run continues (note: exit `2` skips stdout JSON parsing). Command hooks can also emit single-line `{"type":"progress","message":"..."}` status lines to the CLI timeline. | verified |
| block | On `preToolUse` (or `PreToolUse`), exit `0` with stdout JSON `{"permissionDecision":"deny","permissionDecisionReason":"..."}` denies the tool call (and non-zero exit / exit `2` also fails closed and denies). | verified |
| save at end | `sessionEnd` (`SessionEnd`) fires when the session terminates (`reason`: `complete`, `error`, `abort`, `timeout`, `user_exit`). On CLI quit, all `sessionEnd` hooks share a `1.5`-second limit even if `timeoutSec` is longer; on `/clear` they dispatch detached in the background. | verified |
| save before compaction | `preCompact` (`PreCompact`) fires before manual or automatic compaction with `transcriptPath` (`transcript_path`), though its output is ignored ("notification only"). | verified |
| pointer at start | `sessionStart` (`SessionStart`, `source`: `startup`, `resume`, `new`) injects stdout JSON `{"additionalContext":"..."}` into the session. Does not fire after compaction. | verified |
| token count | `transcriptPath` (`transcript_path`) is supplied on `agentStop`/`Stop`, `subagentStart`, `subagentStop`/`SubagentStop`, and `preCompact`/`PreCompact` (not `sessionStart` or `preToolUse`). Session history uses `events.jsonl`, but no Copilot doc specifies its schema or states that token count appears in it or in any hook payload. | NOT VERIFIED |

---

## 1. Codex CLI

Sources read on `2026-12-25`:
- Hooks docs: https://learn.chatgpt.com/docs/hooks (and `.md`: https://learn.chatgpt.com/docs/hooks.md)
- Generated JSON schemas: https://github.com/openai/codex/tree/main/codex-rs/hooks/schema/generated
- Non-interactive mode: https://learn.chatgpt.com/docs/non-interactive-mode
- Build skills: https://learn.chatgpt.com/docs/build-skills
- Skills & Plugins: https://learn.chatgpt.com/docs/skills-and-plugins
- Subagents: https://learn.chatgpt.com/docs/agent-configuration/subagents
- Slash commands: https://learn.chatgpt.com/docs/reference/slash-commands
- Agent approvals & security: https://learn.chatgpt.com/docs/agent-approvals-security
- Configuration reference: https://learn.chatgpt.com/docs/config-file/config-reference

### 1.1 Hook file

- **Exact paths (project, user, system, plugin)**:
  - Project level: `.codex/hooks.json` (checked from project root to working directory; also inline `[hooks]` in `.codex/config.toml`).
  - User level: `$CODEX_HOME/hooks.json`, or `~/.codex/hooks.json` (macOS/Linux) / `%USERPROFILE%\.codex\hooks.json` (Windows) when `CODEX_HOME` is unset (also inline `[hooks]` in `config.toml`).
  - System level: `/etc/codex/hooks.json` (macOS/Linux) or `%ProgramData%\OpenAI\Codex\hooks.json` (Windows), or `requirements.toml`.
  - Plugin level: `hooks/hooks.json` inside the plugin root by default, or overridden via `hooks` in `.codex-plugin/plugin.json`.
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"If CODEX_HOME is unset, the user file is ~/.codex/hooks.json on macOS and Linux and %USERPROFILE%\.codex\hooks.json on Windows."` and `"Trusted project | .codex/hooks.json"` and `"By default, Codex looks for hooks/hooks.json inside the plugin root."`
- **Exact JSON shape and full example**:
  - Top-level object with optional `"description"` string and `"hooks"` map of event name -> array of matcher groups `{ "matcher"?: string, "hooks": [ { "type": "command" | "mcp_tool", ... } ] }`.
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote:
    ```json
    {
      "description": "Optional lifecycle hooks for this workspace.",
      "hooks": {
        "SessionStart": [
          {
            "matcher": "startup|resume",
            "hooks": [
              {
                "type": "command",
                "command": "python3 ~/.codex/hooks/session_start.py",
                "statusMessage": "Loading session notes",
                "additionalContextLimit": 5000
              }
            ]
          }
        ],
        "PreToolUse": [
          {
            "matcher": "Bash",
            "hooks": [
              {
                "type": "command",
                "command": "/usr/bin/python3 \"$(git rev-parse --show-toplevel)/.codex/hooks/pre_tool_use_policy.py\"",
                "statusMessage": "Checking Bash command"
              }
            ]
          }
        ]
      }
    }
    ```
    (Full doc example also includes `SessionEnd`, `PermissionRequest`, `PostToolUse`, `UserPromptSubmit`, and `Stop`, plus optional `timeout`, `commandWindows`, `async`.)
- **Timeout field and unit**:
  - Field is `timeout` in **seconds**. Default is `600` seconds for most hooks; `SessionEnd` and `Interrupt` default to `1` second and support up to `3` seconds.
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"timeout is in seconds. If timeout is omitted, Codex uses 600 seconds for most hooks. SessionEnd and Interrupt use 1 second by default and support up to 3 seconds."`
- **Trust / approval for project hooks**:
  - Yes: project `.codex/hooks.json` is only loaded from trusted project layers, AND every non-managed hook must be reviewed and trusted by hash (via `/hooks` in CLI, or `--dangerously-bypass-hook-trust` for vetted one-off automation).
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"Codex checks .codex directories from the project root to the working directory and loads hooks only from trusted project layers."` and `"Before a non-managed hook can run, Codex requires you to review and trust the exact hook definition. Codex records trust against the hook’s current hash, so new or changed hooks are marked for review and skipped until trusted."`
- **Required setting**:
  - Hooks are enabled by default (`[features].hooks = true`; deprecated alias `codex_hooks`). Can be disabled with `[features] hooks = false` or restricted via `allow_managed_hooks_only = true` in `requirements.toml`.
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"Hooks are enabled by default. To turn them off in config.toml, set: [features] hooks = false"`

### 1.2 Every event name, payloads, outputs, and exit codes

- **Delivery mechanism**: Command hooks receive one JSON object on **stdin** and return output on **stdout** (or stderr for exit code `2`).
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"Every command hook receives one JSON object on stdin."`
- **Common input fields** (shared across events; note `model` and `turn_id` are Codex extensions, and generated schemas on `main` also list optional `agent_id`, `agent_type`, and `workspace_roots` on several turn events):
  - `session_id` (`string`), `transcript_path` (`string | null`), `cwd` (`string`), `hook_event_name` (`string`), `model` (`string`), plus `permission_mode` (`"default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions"`) on `SessionStart`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt` (omitted on `SessionEnd`, `PreModelRequest`, `PostModelRequest`, `PreCompact`, `PostCompact`).
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"session_id | string | Current Codex session id. Subagent hooks use the parent session id."`, `"transcript_path | string | null"`, `"cwd | string"`, `"hook_event_name | string"`, `"model | string"`, and `"SessionStart, PreToolUse, PermissionRequest, PostToolUse, UserPromptSubmit, SubagentStart, SubagentStop, Stop, and Interrupt also include permission_mode..."`
- **Common output fields**:
  - `continue` (`boolean`, default `true`), `stopReason` (`string | null`), `systemMessage` (`string | null`), `suppressOutput` (`boolean`, parsed but not yet implemented). Note `PreToolUse` and `PermissionRequest` only support `systemMessage` (returning `continue`, `stopReason`, or `suppressOutput` causes hook failure).
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"continue: If false, marks that hook run as stopped"`, `"stopReason: Recorded as the reason for stopping"`, `"systemMessage: Surfaced as a warning in the UI or event stream"`, `"suppressOutput: Parsed today but not yet implemented"`.
- **Events (14 total)**:
  1. **`SessionStart`**: Fires when a session or subagent starts? Wait—table says `"When a session or subagent starts: SessionStart, SubagentStart"`, and after compaction (`source: "compact"`). `matcher` filters `source`.
     - Input (+ common + `permission_mode`): `source` (`"startup" | "resume" | "clear" | "compact" | "fork"`).
     - Output: Common output fields + `hookSpecificOutput: { hookEventName: "SessionStart", additionalContext?: string }`; or plain text on stdout.
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
     - Quote: `"After Codex compacts a root session, SessionStart hooks that match source: \"compact\" run before the next model request."`
  2. **`SessionEnd`**: Fires when the main thread ends (archived/deleted while open, normal close, or idle and disconnected 30 min; does not run for subagents). `matcher` filters `reason`.
     - Input (`session_id`, `transcript_path`, `cwd`, `hook_event_name`, `reason`; no `permission_mode`, `model`, or `turn_id` in schema): `reason` (`"other"`).
     - Output: Advisory only; output does not steer Codex or keep the thread open.
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25` / https://raw.githubusercontent.com/openai/codex/main/codex-rs/hooks/schema/generated/session-end.command.input.schema.json | Read: `2026-12-25`
     - Quote: `"SessionEnd hooks always run synchronously, even when async is true. They are advisory, so their output won’t steer Codex or keep the thread open."`
  3. **`SubagentStart`**: Fires when a subagent starts. `matcher` filters `agent_type`.
     - Input (+ common + `permission_mode`): `turn_id`, `agent_id`, `agent_type`.
     - Output: `systemMessage`, `hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext?: string }`, or plain text on stdout (`continue: false` does not stop subagent).
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
     - Quote: `"That additionalContext text is added as extra developer context for the subagent. continue: false is parsed for compatibility, but it doesn’t stop the subagent from starting."`
  4. **`PreToolUse`**: Fires before a supported tool executes. `matcher` filters `tool_name` (or `Edit`/`Write` alias for `apply_patch`, `Agent` alias for `spawn_agent`).
     - Input (+ common + `permission_mode`): `turn_id`, `tool_name`, `tool_use_id`, `tool_input` (schema also lists optional `agent_id`, `agent_type`, `parent_tool_use_id`, `review_only`, `tool_target_is_remote`, `workspace_cwd`, `workspace_roots`).
     - Output (plain text ignored): `systemMessage`, `hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision?: "allow" | "deny", permissionDecisionReason?: string, additionalContext?: string, updatedInput?: object }` or legacy `{ decision: "block", reason: string }`. (`permissionDecision: "ask"`, `decision: "approve"`, `continue: false`, `stopReason`, `suppressOutput` cause hook failure and continue the tool call.)
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25` / https://raw.githubusercontent.com/openai/codex/main/codex-rs/hooks/schema/generated/pre-tool-use.command.input.schema.json | Read: `2026-12-25`
     - Quote: `"To rewrite a supported tool call without blocking, return permissionDecision: \"allow\" with updatedInput"`
  5. **`PermissionRequest`**: Fires when Codex is about to ask for tool/network approval (skipped if no approval needed). `matcher` filters `tool_name` (including `Edit`/`Write` for `apply_patch`).
     - Input (+ common + `permission_mode`): `turn_id`, `tool_name`, `tool_input` (optional `tool_input.description`), plus optional `agent_id`, `agent_type` in schema.
     - Output (plain text ignored): `systemMessage`, `hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } | { behavior: "deny", message?: string } }`. (`updatedInput`, `updatedPermissions`, `interrupt` fail closed.)
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
     - Quote: `"If multiple matching hooks return decisions, any deny wins. Otherwise, an allow lets the request proceed without surfacing the approval prompt."`
  6. **`PostToolUse`**: Fires after a supported tool produces output (including non-zero Bash exit). `matcher` filters `tool_name`.
     - Input (+ common + `permission_mode`): `turn_id`, `tool_name`, `tool_use_id`, `tool_input`, `tool_response` (schema also lists optional `agent_id`, `agent_type`, `parent_tool_use_id`, `tool_target_is_remote`, `workspace_cwd`, `workspace_roots`).
     - Output (plain text ignored): `systemMessage`, `continue`, `stopReason`, `decision: "block"`, `reason`, `hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext?: string }`. (`updatedMCPToolOutput` and `suppressOutput` cause hook failure.)
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
     - Quote: `"For this event, decision: \"block\" doesn’t undo the completed Bash command. Instead, Codex records the feedback, replaces the tool result with that feedback, and continues the model from the hook-provided message."`
  7. **`PreModelRequest`**: Fires before each model request attempt (including retries). No `matcher`.
     - Input (schema `model-request.command.input.schema.json`): `session_id`, `transcript_path`, `cwd`, `hook_event_name: "PreModelRequest"`, `model`, `turn_id`, `thread_id`, `request_id`, `attempt_number`, `kind` (`"sampling" | "foreground_compaction" | "background_compaction"`), optional `agent_id`, `agent_type`.
     - Output: Diagnostic only; cannot change model context or block the request.
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25` / https://raw.githubusercontent.com/openai/codex/main/codex-rs/hooks/schema/generated/model-request.command.input.schema.json | Read: `2026-12-25`
     - Quote: `"Hook output is diagnostic only. It can’t change the model’s context or block a request."`
  8. **`PostModelRequest`**: Fires after each model request attempt. No `matcher`.
     - Input: Same base fields as `PreModelRequest` plus `status` (`"completed" | "failed" | "cancelled"`), `error` (`string | null`), `response_id` (`string | null` in schema), `token_usage` (`null` or `{ input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens, cache_write_input_tokens? }`).
     - Output: Diagnostic only.
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25` / https://raw.githubusercontent.com/openai/codex/main/codex-rs/hooks/schema/generated/model-request.command.input.schema.json | Read: `2026-12-25`
     - Quote: `"PostModelRequest includes three additional fields: status (completed, failed, or cancelled), error, token_usage"`
  9. **`PreCompact`**: Fires before chat compaction. `matcher` filters `trigger`.
     - Input (+ common, no `permission_mode`): `turn_id`, `trigger` (`"manual" | "auto"`), optional `agent_id`, `agent_type` in schema.
     - Output (plain text ignored): Common output fields; `continue: false` stops before compacting.
     - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
     - Quote: `"If a matching PreCompact hook returns continue: false, Codex stops before compacting."`
  10. **`PostCompact`**: Fires after chat compaction. `matcher` filters `trigger`.
      - Input (+ common, no `permission_mode`): `turn_id`, `trigger` (`"manual" | "auto"`), optional `agent_id`, `agent_type` in schema.
      - Output (plain text ignored): Common output fields; `continue: false` stops after compacting.
      - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
      - Quote: `"If a matching PostCompact hook returns continue: false, Codex stops after compacting."`
  11. **`UserPromptSubmit`**: Fires before a user prompt is sent. `matcher` ignored.
      - Input (+ common + `permission_mode`): `turn_id`, `prompt`, optional `agent_id`, `agent_type` in schema.
      - Output: Plain text on stdout (added as developer context), or JSON with common output fields, `decision: "block"` + `reason`, or `hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext?: string }`.
      - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
      - Quote: `"To block the prompt, return: { \"decision\": \"block\", \"reason\": \"Ask for confirmation before doing that.\" }"`
  12. **`SubagentStop`**: Fires when a subagent completes a turn. `matcher` filters `agent_type`.
      - Input (+ common + `permission_mode`): `turn_id`, `agent_id`, `agent_type`, `agent_transcript_path` (`string | null`), `stop_hook_active` (`boolean`), `last_assistant_message` (`string | null`), optional `workspace_roots` in schema.
      - Output (JSON required on exit `0`; plain text invalid): Common output fields (`continue: false` overrides continuation) + `decision: "block"` + `reason` to continue subagent.
      - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
      - Quote: `"SubagentStop expects JSON on stdout when it exits 0. Plain text output is invalid for this event."`
  13. **`Stop`**: Fires when the main agent turn stops. `matcher` ignored.
      - Input (+ common + `permission_mode`): `turn_id`, `stop_hook_active` (`boolean`), `last_assistant_message` (`string | null`), optional `workspace_roots` in schema.
      - Output (JSON required on exit `0`; plain text invalid): Common output fields (`continue: false` overrides continuation) + `decision: "block"` + `reason` to inject a continuation prompt.
      - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
      - Quote: `"For this event, decision: \"block\" doesn’t reject the turn. Instead, it tells Codex to continue and automatically creates a new continuation prompt that acts as a new user prompt, using your reason as that prompt text."`
  14. **`Interrupt`**: Fires when the user interrupts an active main-thread turn (not idle threads or subagents). `matcher` ignored.
      - Input (+ common + `permission_mode`): `turn_id`.
      - Output (JSON required if non-empty; plain text invalid): `{ "systemMessage": "..." }` (cannot prevent interruption or restart turn).
      - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
      - Quote: `"Exit 0 with no output, or return JSON with an optional systemMessage to surface a warning. Plain text output is invalid for this event."`
- **Exit codes**:
  - Exit `0`: Success; no output continues; stdout JSON (or plain text for `SessionStart`, `SubagentStart`, `UserPromptSubmit`) is parsed.
  - Exit `2`: Documented for `PreToolUse` (block tool, reason on `stderr`), `PostToolUse` (replace tool result with feedback on `stderr`), `UserPromptSubmit` (block prompt, reason on `stderr`), `SubagentStop` (continue subagent, reason on `stderr`), and `Stop` (continue turn, reason on `stderr`).
  - Other non-zero exit codes: `SessionEnd` states `"If a command times out or exits with an error, Codex reports it as a hook failure."` Behavior of arbitrary non-zero exit codes (other than `2`) on all other events is `NOT VERIFIED` (not tabulated on `https://learn.chatgpt.com/docs/hooks`).
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"Exit 0 with no output is treated as success and Codex continues."` and `"You can also use exit code 2 and write the blocking reason to stderr."`

### 1.3 Which event and exact reply for UI message, model context, and tool refusal

- **Show a message to the user**: Any event supporting `systemMessage` (`SessionStart`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`) returns `{"systemMessage": "<text>"}` (exit `0`).
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"systemMessage | Surfaced as a warning in the UI or event stream"`
- **Add text to the model's context**:
  - `SessionStart`: plain text on stdout, or `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"<text>"}}`
  - `SubagentStart`: plain text on stdout, or `{"hookSpecificOutput":{"hookEventName":"SubagentStart","additionalContext":"<text>"}}`
  - `UserPromptSubmit`: plain text on stdout, or `{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"<text>"}}`
  - `PreToolUse`: `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"<text>"}}`
  - `PostToolUse`: `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"<text>"}}`
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"That additionalContext text is added as extra developer context."`
- **Refuse a tool call with a reason**: `PreToolUse` with exit `0` and stdout `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"<reason>"}}` (or legacy `{"decision":"block","reason":"<reason>"}`), or exit `2` with `<reason>` on stderr. (`PermissionRequest` can also deny pending approvals with `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"<reason>"}}}`.)
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"To deny a supported tool call, return this hook-specific shape: { \"hookSpecificOutput\": { \"hookEventName\": \"PreToolUse\", \"permissionDecision\": \"deny\", \"permissionDecisionReason\": \"Destructive command blocked by hook.\" } }"`

### 1.4 Tool names and input fields

- **Shell**: `tool_name` is `"Bash"` (covers shell commands and unified exec `exec_command`; `write_stdin` does not re-trigger `PreToolUse`). Input field: `tool_input.command` (`string`).
- **Patch / file write or edit**: `tool_name` is `"apply_patch"` (also matches `Edit` or `Write` in `matcher`). Input field: `tool_input.command` (`string`).
- **File read, standalone file write/edit, and local search tools**: `NOT VERIFIED` — `https://learn.chatgpt.com/docs/hooks` does not document separate built-in file read, standalone edit/write, or local grep/glob tool names or `tool_input` schemas (hosted `WebSearch` does not use the local hook path; local file reads/searches happen via `Bash` or MCP tools like `mcp__filesystem__read_file`).
- **Other documented local tools**: `update_plan`, `spawn_agent` (also matches `Agent`), and MCP tools `mcp__<server>__<tool>` (which send their arguments object in `tool_input`).
- URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
- Quote: `"Bash and apply_patch use tool_input.command. MCP and other local function tools send their arguments."` and `"For file edits through apply_patch, matcher values can use apply_patch, Edit, or Write; hook input still reports tool_name: \"apply_patch\"."`

### 1.5 Compaction and session end

- **Compaction**: Reported by `PreCompact` (before compaction; `continue: false` aborts compaction) and `PostCompact` (after compaction; `continue: false` stops turn), both with `trigger: "manual" | "auto"`. Additionally, after root session compaction, `SessionStart` runs with `source: "compact"` before the next model request (even mid-turn).
- **Session end**: Reported by `SessionEnd` (`reason: "other"`). Runs only for the main thread (not subagents) on close, archive/delete while open, or 30-minute idle disconnect.
- **Whether end hook is waited for**: Yes—`SessionEnd` always runs synchronously (even if `async: true` is configured), with a `1`-second default timeout and `3`-second maximum.
- URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
- Quote: `"SessionEnd hooks always run synchronously, even when async is true."` and `"SessionEnd and Interrupt use 1 second by default and support up to 3 seconds."`

### 1.6 Transcript path, format, and token count / context size

- **Where transcript path is given**: Every hook receives `transcript_path` (`string | null`) in stdin JSON (`SubagentStop` also receives `agent_transcript_path`).
- **Format**: Example shows `.jsonl` (`rollout.jsonl`), but docs explicitly state the transcript format is not a stable hook interface.
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"transcript_path points to a chat transcript for convenience, but the transcript format isn’t a stable interface for hooks and may change over time."`
- **Where token count / context size appears**: `PostModelRequest` receives `token_usage` (`null` or `{ input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens, cache_write_input_tokens }`) for that attempt. Whether `transcript_path` contains token counts is `NOT VERIFIED` because the rollout format is undocumented/unstable.
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25` / https://raw.githubusercontent.com/openai/codex/main/codex-rs/hooks/schema/generated/model-request.command.input.schema.json | Read: `2026-12-25`
  - Quote: `"token_usage | Token counts for the attempt when available, otherwise null."`

### 1.7 Starting an installed skill by name in chat

- In Codex CLI (and IDE extension), type `$<skill-name>` (or run `/skills` to pick one); ChatGPT desktop app uses `@` or `/` slash commands.
- URL: https://learn.chatgpt.com/docs/build-skills | Read: `2026-12-25`
- Quote: `"Explicit invocation: Include the skill directly in your prompt. In ChatGPT, type @ to select a skill. In Codex CLI or the IDE extension, run /skills or type $ to mention a skill."`

### 1.8 Recognizing a subagent and a run with no person present

- **Subagent**: `SubagentStart`, `SubagentStop`, `PreModelRequest`, and `PostModelRequest` include `agent_id` and `agent_type` (`session_id` is the parent session id). Generated schemas on `main` also define optional `agent_id` and `agent_type` on `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, and `UserPromptSubmit`. `SessionEnd` and `Interrupt` never run for subagents.
  - URL: https://learn.chatgpt.com/docs/hooks | Read: `2026-12-25`
  - Quote: `"session_id | string | Current Codex session id. Subagent hooks use the parent session id."` and `"Both receive the model and turn_id, plus agent_id and agent_type when available."`
- **Run with no person present**: Non-interactive runs use `codex exec` (or `codex review`). However, whether any hook input field or environment variable identifies a `codex exec` run to hooks is `NOT VERIFIED` — neither `https://learn.chatgpt.com/docs/hooks` nor `https://learn.chatgpt.com/docs/non-interactive-mode` documents a hook field or env var for non-interactive mode (note `permission_mode` can be `"dontAsk"` or `"bypassPermissions"` when configured, and `codex exec` defaults to `--ask-for-approval never` / read-only unless overridden).
  - URL: https://learn.chatgpt.com/docs/non-interactive-mode | Read: `2026-12-25`
  - Quote: `"Non-interactive mode lets you run Codex from scripts (for example, continuous integration (CI) jobs) without opening the interactive TUI. You invoke it with codex exec."`

---

## 2. Antigravity

Sources read on `2026-12-25`:
- Hooks docs: https://antigravity.google/docs/hooks/ (and `.md`: https://antigravity.google/docs/hooks.md)
- Workspace trust: https://antigravity.google/docs/workspace-trust.md
- Skills: https://antigravity.google/docs/skills.md
- Headless mode: https://antigravity.google/docs/cli/headless/
- Subagents: https://antigravity.google/docs/subagents/
- Compact command: https://antigravity.google/docs/commands/compact.md
- Context and tokens: https://antigravity.google/docs/learn/context-and-tokens.md
- Conversations: https://antigravity.google/docs/cli/conversations.md
- CLI reference: https://antigravity.google/docs/cli/reference.md
- Status line: https://antigravity.google/docs/cli/statusline.md
- Context command: https://antigravity.google/docs/cli/commands/context.md
- Customization discovery: https://antigravity.google/docs/customization-discovery.md
- Build plugins (incl. portable hooks 1.1.0): https://antigravity.google/docs/build-plugins.md
- ACP: https://antigravity.google/docs/ide/extensions/acp.md
- Permissions and unattended runs: https://antigravity.google/docs/learn/permissions-and-unattended-runs.md

### 2.1 Hook file

- **Exact paths (project, user, plugin)**:
  - Project / Workspace level: `.agents/hooks.json` in the workspace/project root (and parent folders up to repo root per `customization-discovery`). Also legacy `.agent/hooks.json` etc.
  - User / Global level: `~/.gemini/config/hooks.json` (on Windows `%USERPROFILE%\.gemini\config\hooks.json`). Hooks in `~/.gemini/antigravity-cli/settings.json` are **not** loaded.
  - Plugin level: `hooks.json` inside an installed plugin (`~/.gemini/config/plugins/<plugin-name>/hooks.json`). Note: Antigravity App also supports Agent Plugins 1.1.0 portable `hooks.json` when `plugin.json` declares that `$schema`.
  - URL: https://antigravity.google/docs/hooks/ | Read: `2026-12-25`
  - Quote: `"Workspace level: .agents/hooks.json at your project root. Global level: ~/.gemini/config/hooks.json. Hooks in ~/.gemini/antigravity-cli/settings.json aren’t loaded."`
- **Exact JSON shape and full example**:
  - Top-level object maps arbitrary hook group names to `{ "enabled"?: boolean, <EventName>: [...] }`. `PreToolUse` and `PostToolUse` entries wrap `{ "matcher": "<regex>", "hooks": [ ... ] }`; `SessionStart`, `PreInvocation`, `PostInvocation`, and `Stop` use a list of handlers directly under the event key (without a `matcher` wrapper, or matcher is ignored).
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote:
    ```json
    {
      "my-linter-hook": {
        "PostToolUse": [
          {
            "matcher": "run_command",
            "hooks": [
              {
                "type": "command",
                "command": "./scripts/lint.sh",
                "timeout": 10
              }
            ]
          }
        ]
      },
      "safety-gate": {
        "enabled": false,
        "PreToolUse": [
          {
            "matcher": "run_command",
            "hooks": [
              {
                "command": "./scripts/safety-check.sh"
              }
            ]
          }
        ]
      },
      "reminder": {
        "PreInvocation": [
          {
            "type": "command",
            "command": "./scripts/reminder.sh"
          }
        ]
      },
      "session-init": {
        "SessionStart": [
          {
            "type": "command",
            "command": "./scripts/init-env.sh"
          }
        ]
      }
    }
    ```
- **Timeout field and unit**:
  - Field is `timeout` (integer) in **seconds**, default `30`.
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"timeout | integer | Optional. Timeout in seconds. Defaults to 30."`
- **Trust / approval for project hooks**:
  - Yes: in Antigravity App, `.agents/hooks.json` is blocked in Restricted Mode until every folder in the project is trusted; Antigravity CLI uses its own startup trust prompt (`trustedWorkspaces` in `settings.json`).
  - URL: https://antigravity.google/docs/workspace-trust.md | Read: `2026-12-25`
  - Quote: `"JSON hooks | Blocked in Restricted Mode: Repository or workspace hooks.json files | Allowed in Restricted Mode: User-global, organization-managed, and built-in hooks"` and `"(the Antigravity CLI uses its own separate startup trust prompt)"`.
- **Required setting**:
  - None required; hooks are active by default (individual hook groups default to `"enabled": true`).
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"enabled | boolean | Optional. Set to false to disable the hook without removing it. Defaults to true."`

### 2.2 Every event name, payloads, outputs, and exit codes

- **Delivery mechanism**: Hooks receive JSON on **stdin** and return JSON on **stdout** (camelCase fields).
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"Hooks receive input through stdin as JSON and return output through stdout as JSON. Field names use camelCase."`
- **Common input fields**:
  - `conversationId` (`string` UUID), `workspacePaths` (`string[]`), `transcriptPath` (`string`, `<app_data_dir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl` where `<app_data_dir>` is `~/.gemini/antigravity`, `~/.gemini/antigravity-cli`, or `~/.gemini/antigravity-ide`), `artifactDirectoryPath` (`string`), `modelName` (`string`), `lastUserInput` (`string`), `hookEventName` (`string`), `cwd` (`string`), `rootConversationId` (`string`).
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"Includes conversationId, workspacePaths, transcriptPath, artifactDirectoryPath, modelName, lastUserInput, hookEventName, cwd, and rootConversationId."`
- **Events (6 native events)**:
  1. **`SessionStart`**: Fires once when a new conversation session starts, before the first model invocation. No matcher.
     - Input: Common fields.
     - Output: `injectSteps` (array of step objects; same schema as `PreInvocation`).
     - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
     - Quote: `"SessionStart: Fires once when a new conversation session starts, before the first model invocation."`
  2. **`PreToolUse`**: Fires before a tool is executed. `matcher` filters tool name regex.
     - Input: Common fields + `toolCall` (`{ id, name, args }`), `stepIdx` (`integer`).
     - Output: `decision` (`"allow" | "auto_approve" | "deny" | "ask" | "force_ask" | "deny_unless_prior_grant"`, defaults to `"allow"`), `reason` (`string`), `overwrite` (`object`, shallow top-level merge into `toolCall.args`), `permissionOverrides` (`string[]`).
     - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
     - Quote: `"decision: Optional. Defaults to \"allow\" when omitted... \"deny\": Hard blocks execution immediately."`
  3. **`PostToolUse`**: Fires after a tool completes. `matcher` filters tool name regex.
     - Input: Common fields + `toolCall` (`{ id, name, args }`), `stepIdx` (`integer`), `result` (`string`), `error` (`string`, optional/empty if successful).
     - Output: `overwriteResult` (`string`, optional; replaces tool output before the agent sees it).
     - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
     - Quote: `"overwriteResult | string | Optional. Replaces the tool output before the agent sees it, for example to redact a secret."`
  4. **`PreInvocation`**: Fires before the model is called. No matcher.
     - Input: Common fields + `invocationNum` (`integer`), `initialNumSteps` (`integer`).
     - Output: `injectSteps` (`systemMessage: { systemMessage, metadata? }`, `userMessage`, deprecated `ephemeralMessage`, `errorMessage: { userMessage }`), `terminationBehavior` (`"terminate"` or `""`).
     - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
     - Quote: `"terminationBehavior: \"terminate\": Stops execution immediately before calling the model (pair with an injected errorMessage to display a block message)."`
  5. **`PostInvocation`**: Fires immediately after each model invocation completes. No matcher.
     - Input: Common fields + `invocationNum` (`integer`), `initialNumSteps` (`integer`).
     - Output: `injectSteps` (same schema as `PreInvocation`), `terminationBehavior` (`"force_continue" | "terminate" | ""`).
     - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
     - Quote: `"PostInvocation: Fires immediately after each model invocation completes."`
  6. **`Stop`**: Fires when the execution loop terminates. No matcher.
     - Input: Common fields + `executionNum` (`integer`), `terminationReason` (`"NO_TOOL_CALL" | "MAX_INVOCATIONS" | "MAX_FORCED_INVOCATIONS" | "MAX_TOKEN_BUDGET_EXCEEDED" | "ERROR" | "USER_CANCELED" | "TERMINAL_STEP_TYPE" | "TERMINAL_CUSTOM_HOOK" | "INJECTED_RESPONSE"`), `error` (`string`), `fullyIdle` (`boolean`), `continuationActive` (`boolean`).
     - Output: `decision` (`"continue"` to re-enter loop; any other value allows stop), `reason` (`string`, injected as a system message when `decision` is `"continue"`).
     - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
     - Quote: `"decision | string | Required. Set to \"continue\" to prevent the agent from stopping and re-enter the execution loop. Any other value allows the stop."`
  - *(Note on Portable hooks 1.1.0)*: Antigravity App also supports Agent Plugins 1.1.0 `hooks.json` with `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop` using `snake_case` payloads; `UserPromptSubmit` is only in that portable plugin format, not native `hooks.json`. (https://antigravity.google/docs/build-plugins.md)
- **Exit codes**:
  - Exit `0`: Policy decisions require exit `0` and valid JSON on stdout.
  - Non-zero exit code (or timeout, invalid JSON, missing binary, unrecognized decision): Fails open for user and workspace `hooks.json` hooks across all events (logged and ignored, agent continues as if no output). Organization-required `PreToolUse` hooks remain fail-closed.
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"For user and workspace hooks.json hooks across all event types (including PreToolUse), execution failures are logged and ignored so the agent continues as if the hook produced no output. Execution failures include a missing or non-executable binary, a non-zero exit code, a timeout, invalid JSON output, or an unrecognized decision string in PreToolUse."`

### 2.3 Which event and exact reply for UI message, model context, and tool refusal

- **Show a message to the user**: `NOT VERIFIED` for a non-error warning message. `PreInvocation` / `PostInvocation` can display an error to the user via `{"injectSteps":[{"errorMessage":{"userMessage":"..."}}],"terminationBehavior":"terminate"}`, which marks the turn as errored (non-zero exit in `-p` mode). `PreToolUse` `reason` is shown `"to the agent or to you for the decision"` alongside a tool decision.
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"errorMessage (object): Displays an error message without sending it to the model (for example, {\"userMessage\": \"Prompt blocked by policy.\"}). Marks the turn as errored with a non-zero exit code in non-interactive -p mode"`
- **Add text to the model's context**: `SessionStart`, `PreInvocation`, or `PostInvocation` returning `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}` (or `{"userMessage":"..."}`), or `Stop` returning `{"decision":"continue","reason":"..."}` (injected as a system message when continuing).
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"systemMessage (object): An out-of-band system instruction for the agent. The value is an object with its own systemMessage string and optional metadata"`
- **Refuse a tool call with a reason**: `PreToolUse` exiting `0` with `{"decision":"deny","reason":"<reason>"}`.
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"Safety gates must exit 0 with {\"decision\": \"deny\"}."` and `"reason: The explanation shown to the agent or to you for the decision."`

### 2.4 Tool names and input fields

All from `Supported tools` in https://antigravity.google/docs/hooks.md (read `2026-12-25`):
- **Shell**: `run_command` — `CommandLine`, `WaitMsBeforeAsync`, `IsDaemon` (optional), `BypassSandbox` (optional), `NotificationTimeoutSeconds` (optional), `toolSummary`.
- **File read**: `read_file` — `Path`, `StartLine` (optional), `EndLine` (optional), `ByteOffset` (optional).
- **File write / edit**:
  - `write_file` — `Path`, `Content`, `Overwrite` (optional), `Append` (optional), `ArtifactMetadata` (optional).
  - `edit_file` — `Path`, `Target`, `Replacement`, `ArtifactMetadata` (optional).
- **Patch**: `NOT VERIFIED` — no patch tool is listed in `Supported tools`.
- **Search**: `search_web` — `query`, `domain` (optional). No local code-search/grep/glob tool is listed in `Supported tools` (`NOT VERIFIED`).
- **Other listed tools**: `manage_task`, `schedule`, `call_mcp_tool` (`ServerName`, `ToolName`, `Arguments`), eager `mcp_<server>_<tool>`, `list_resources`, `read_resource`, `invoke_subagent`, `define_subagent`, `send_message`, `manage_subagents`, `ask_question`, `generate_image`.
- Quote: `"Hook matchers compare against the active tool name verbatim (read_file, write_file, edit_file) and do not rewrite retired legacy names (view_file, write_to_file, replace_file_content)."`

### 2.5 Compaction and session end

- **Compaction**: `NOT VERIFIED` — Antigravity has `/compact` and automatic compaction (`https://antigravity.google/docs/commands/compact.md`), but no compaction hook event exists in `hooks.json`.
- **Session end**: `NOT VERIFIED` — Antigravity has no `SessionEnd` hook event. Only `Stop` fires when a turn's execution loop terminates (`https://antigravity.google/docs/hooks.md`).
- **Whether end hook is waited for**: N/A (no `SessionEnd` hook exists). `Stop` runs synchronously (30 s default timeout) when a turn terminates.

### 2.6 Transcript path, format, and token count / context size

- **Where transcript path is given**: Every hook receives `transcriptPath` in stdin JSON (`<app_data_dir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`).
- **Format**: `NOT VERIFIED` — docs state the path is `transcript.jsonl` (and mention JSONL logs in `subagents.md`), but no official Antigravity doc documents the JSON line schema of `transcript.jsonl`.
- **Where token count / context size appears**: `NOT VERIFIED` for hooks and `transcript.jsonl` — no hook payload includes token counts and `transcript.jsonl` format is undocumented. (Outside hooks: `statusLine` scripts receive `context_window` JSON, and `agy -p --output-format json|stream-json` emits `usage`.)
- URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
- Quote: `"transcriptPath | string | The absolute path to the persistent transcript.jsonl conversation logs."`

### 2.7 Starting an installed skill by name in chat

- Type `/<skill-name>` in the chat/prompt box (unless `disable-slash-command: true` is set in `SKILL.md`).
- URL: https://antigravity.google/docs/skills.md | Read: `2026-12-25`
- Quote: `"Manual slash command: Type /<skill-name> in the message box to explicitly invoke a skill."` and `"Whenever you define a skill (unless it sets disable-slash-command: true), the CLI automatically converts it into a slash command inside the interactive TUI."`

### 2.8 Recognizing a subagent and a run with no person present

- **Subagent**: Compare `rootConversationId` and `conversationId` in common hook input fields: they are equal in a top-level conversation and different in a subagent.
  - URL: https://antigravity.google/docs/hooks.md | Read: `2026-12-25`
  - Quote: `"rootConversationId | string | The ID of the top-level conversation. In a subagent, this is the ID of the top-level conversation it belongs to, so you can treat a conversation and all of its subagents as one unit. Equal to conversationId in a top-level conversation."`
- **Run with no person present**: Non-interactive CLI runs use `agy -p` (`--print` / `--prompt`) or `--input-format stream-json`, and App `/automation` runs unattended. However, whether any hook input field or environment variable identifies a headless/-p run to hooks is `NOT VERIFIED` (not documented on `hooks.md` or `cli/headless/`).
  - URL: https://antigravity.google/docs/cli/headless/ | Read: `2026-12-25`
  - Quote: `"Pass a prompt with -p (or its aliases --print and --prompt) to run once and exit"`

---

## 3. Copilot CLI

Sources read on `2026-12-25`:
- Hooks reference: https://docs.github.com/en/copilot/reference/hooks-reference
- Using hooks with Copilot CLI: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-hooks
- Hooks for GitHub Copilot (concepts): https://docs.github.com/en/copilot/concepts/customizations/hooks
- Add skills: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills
- Agent skills: https://docs.github.com/en/copilot/concepts/customizations/agent-skills
- Run CLI programmatically: https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically
- CLI command reference: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference
- CLI programmatic reference: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference
- CLI config dir reference: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference
- Configuring Copilot CLI: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/configure-copilot-cli
- Context management: https://docs.github.com/en/copilot/concepts/prompting-and-context/context-management
- GitHub Copilot CLI overview: https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-cli
- Copilot SDK hook docs: https://docs.github.com/en/copilot/how-tos/copilot-sdk/hooks/pre-tool-use , .../post-tool-use , .../session-lifecycle

### 3.1 Hook file

- **Exact paths (project, user, policy, plugin)**:
  - Project / Repository level: `.github/hooks/*.json` in the repository root; inline `hooks` in `.github/copilot/settings.json` or `.github/copilot/settings.local.json`; cross-tool `.claude/settings.json` and `.claude/settings.local.json`.
  - User level: `*.json` in `~/.copilot/hooks/` (macOS/Linux) or `%USERPROFILE%\.copilot\hooks\` (Windows), or `$COPILOT_HOME/hooks/` if `COPILOT_HOME` is set; inline `hooks` in `~/.copilot/settings.json` (`~/.copilot/config.json` is no longer read for hooks).
  - Policy level: `/etc/github-copilot/policy.d/*.json` (Linux/macOS), `C:\ProgramData\GitHub\Copilot\policy.d\*.json` (Windows), or Windows Registry `HKLM\Software\Policies\GitHub\Copilot`.
  - Plugin level: `hooks.json` or `hooks/hooks.json` in the plugin install directory.
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Repository-level hook files — .github/hooks/*.json in the repository root."` and `"User-level hook files — *.json files in the user-level hooks directory. By default this is ~/.copilot/hooks/ on macOS and Linux, or %USERPROFILE%\.copilot\hooks\ on Windows. If COPILOT_HOME is set, it is $COPILOT_HOME/hooks/."`
- **Exact JSON shape and full example**:
  - Top-level `{ "version": 1, "disableAllHooks"?: boolean, "hooks": { <eventName>: [ { "type": "command"|"http"|"prompt", ... } ] } }`.
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote:
    ```json
    {
      "version": 1,
      "hooks": {
        "preToolUse": [
          {
            "type": "command",
            "bash": "YOUR_BASH_COMMAND",
            "powershell": "YOUR_POWERSHELL_COMMAND",
            "cwd": "OPTIONAL/WORKING/DIRECTORY",
            "env": { "VAR": "VALUE" },
            "timeoutSec": 30
          }
        ]
      }
    }
    ```
    (Command hooks also accept `command` cross-platform fallback, `exec` + `args` in Copilot CLI, and `timeout` alias.)
- **Timeout field and unit**:
  - Field is `timeoutSec` (alias `timeout` when `timeoutSec` is absent) in **seconds**, default `30`.
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"timeoutSec | number | No | Timeout in seconds. Default: 30."` and `"timeout | number | No | Alias for timeoutSec, in seconds. Used only when timeoutSec is absent; timeoutSec takes precedence when both are present."`
- **Trust / approval for project hooks**:
  - Yes: repository hooks require trusting the folder/directory (`trustedFolders` in `~/.copilot/config.json` interactively, or `--trust-folder` for a single non-interactive `-p`/piped session).
  - URL: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference | Read: `2026-12-25`
  - Quote: `"--trust-folder: Trust the working directory's hooks, workspace MCP servers, and repository plugin settings for a single new non-interactive session (-p or piped standard input)."`
- **Required setting**:
  - None required by default; `disableAllHooks: true` (in a hooks file or `settings.json`) disables hooks, and enterprise managed settings `strictPluginOnlyCustomization` or `allowManagedHooksOnly` can restrict standalone user/repo hooks.
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Set disableAllHooks to true at the top level to skip every hook in the file without deleting it."`

### 3.2 Every event name, payloads, outputs, and exit codes

- **Delivery mechanism**: JSON on **stdin**, single JSON object on **stdout** (after stripping any single-line `{"type":"progress","message":"..."}` lines). Two naming formats are selected by event key casing:
  - `camelCase` event names (e.g. `sessionStart`) send `camelCase` fields (`sessionId`, `timestamp` as Unix ms number, `cwd`).
  - `PascalCase` VS Code compatible event names (e.g. `SessionStart`) send `hook_event_name`, `snake_case` fields (`session_id`, `timestamp` as ISO 8601 string, `cwd`).
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"camelCase format — Configure the event name in camelCase (for example, sessionStart). Fields use camelCase. VS Code compatible format — Configure the event name in PascalCase (for example, SessionStart). Fields use snake_case to match the VS Code Copilot extension format."`
- **Events (14 total)** (note: inside subagents, inputs also include `agentId`/`agent_id`, `agentType`/`agent_type`, `parentAgentId`/`parent_agent_id`):
  1. **`sessionStart` / `SessionStart`**: Fires when a new or resumed session begins.
     - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `source` (`"startup" | "resume" | "new"`), `initialPrompt?`/`initial_prompt?`.
     - Output: `{"additionalContext"?: string}`.
  2. **`sessionEnd` / `SessionEnd`**: Fires when session terminates.
     - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `reason` (`"complete" | "error" | "abort" | "timeout" | "user_exit"`).
     - Output: Not processed (`No`).
  3. **`userPromptSubmitted` / `UserPromptSubmit`**: Fires when user submits a prompt.
     - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `prompt`.
     - Output: `modifiedPrompt?` (honored by SDK programmatic hooks only; dropped for command and HTTP hooks).
  4. **`userPromptTransformed`**: Fires after runtime transforms a submitted prompt into model-facing content.
     - Input: `sessionId`, `timestamp`, `cwd`, `prompt`, `transformedPrompt`.
     - Output: `{"modifiedTransformedPrompt"?: string}`.
  5. **`preToolUse` / `PreToolUse`**: Fires before each tool executes. `matcher` filters `toolName` (PascalCase `PreToolUse` uses Claude tool-name mapping and matcher semantics).
     - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `toolName`/`tool_name`, `toolArgs`/`tool_input`.
     - Output: `{"permissionDecision"?: "allow"|"deny"|"ask", "permissionDecisionReason"?: string, "modifiedArgs"?: object}`.
  6. **`permissionRequest` / `PermissionRequest`** (CLI only): Fires before the permission service runs. `matcher` filters `toolName`.
     - Input: Exact payload schema is `NOT VERIFIED` (the page documents `toolName`/`toolInput` and `requestSandboxBypass: true in toolInput` in prose, without a JSON block listing all fields).
     - Output: `{"behavior": "allow"|"deny", "message"?: string, "interrupt"?: boolean}`.
  7. **`postToolUse` / `PostToolUse`**: Fires after a tool completes successfully. `matcher` filters `toolName`.
     - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `toolName`/`tool_name`, `toolArgs`/`tool_input`, `toolResult` (`{ resultType: "success", textResultForLlm }`) / `tool_result` (`{ result_type: "success", text_result_for_llm }`).
     - Output: `{"modifiedResult"?: { resultType: "success", textResultForLlm }, "additionalContext"?: string}`.
  8. **`postToolUseFailure` / `PostToolUseFailure`**: Fires after a tool fails.
     - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `toolName`/`tool_name`, `toolArgs`/`tool_input`, `error` (`string`).
     - Output: `additionalContext` via exit code `2` (stdout appended to failure shown to agent).
  9. **`agentStop` / `Stop`**: Fires when the main agent finishes a turn.
     - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `transcriptPath`/`transcript_path`, `stopReason`/`stop_reason` (`"end_turn"`), `stop_hook_active` (`boolean`).
     - Output: `{"decision": "block"|"allow", "reason"?: string}` (capped at 8 consecutive blocks).
  10. **`subagentStart`**: Fires when a subagent is spawned (except built-in `general-purpose` agent). `matcher` filters `agentName`.
      - Input: `sessionId`, `timestamp`, `cwd`, `transcriptPath`, `agentName`, `agentDisplayName?`, `agentDescription?`.
      - Output: `{"additionalContext"?: string}` (prepended to subagent's first user message).
  11. **`subagentStop` / `SubagentStop`**: Fires when a subagent completes normally (except `general-purpose`).
      - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `transcriptPath`/`transcript_path`, `agentId`/`agent_id`, `agentType`/`agent_type`, `agentName`/`agent_name`, `agentDisplayName?`/`agent_display_name?`, `response` / `last_assistant_message`, `stopReason`/`stop_reason` (`"end_turn"`).
      - Output: `{"decision": "block"|"allow", "reason"?: string, "modifiedResponse"?: string}`.
  12. **`preCompact` / `PreCompact`**: Fires before manual or auto compaction. `matcher` filters `trigger`.
      - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `transcriptPath`/`transcript_path`, `trigger` (`"manual" | "auto"`), `customInstructions`/`custom_instructions`.
      - Output: Not processed (`No — notification only`).
  13. **`errorOccurred` / `ErrorOccurred`**: Fires when an error occurs during execution.
      - Input: `sessionId`/`session_id`, `timestamp`, `cwd`, `error` (`{ message, name, stack? }`), `errorContext`/`error_context` (`"model_call"|"tool_execution"|"system"|"user_input"`), `recoverable`.
      - Output: Not processed (`No`).
  14. **`notification`** (CLI only): Fires asynchronously on system notifications (`shell_completed`, `shell_detached_completed`, `agent_completed`, `agent_idle`, `permission_prompt`, `elicitation_dialog`). `matcher` filters `notification_type`.
      - Input: `sessionId`, `timestamp`, `cwd`, `hook_event_name: "Notification"`, `message`, `title?`, `notification_type`.
      - Output: `{"additionalContext"?: string}` (injected as a prepended user message).
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Hook output (stdout for command hooks, the response body for HTTP hooks) is bounded at 10 MiB per invocation"`
- **Exit codes (command hooks)**:
  - Exit `0`: Success; stdout parsed as hook output JSON if present.
  - Exit `2`: Treated as a warning by default (`stderr` surfaced to user, run continues). Exceptions: on `preToolUse` and `permissionRequest`, exit `2` denies even if stdout JSON says `"allow"`; on `postToolUseFailure`, exit `2` treats stdout as `additionalContext` appended to the failure.
  - Other non-zero: Logged as failure and run continues (fail-open), except `preToolUse` which fails closed and denies with `"Denied by preToolUse hook (hook errored)"`.
  - Timeout: Always fail-open for every event (including `preToolUse` and policy hooks); warning surfaced and processing continues.
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"2 | Treated as a warning by default. stderr is surfaced to the user but the run continues. For permissionRequest and preToolUse, exit 2 is treated as a deny... For postToolUseFailure, exit 2 is treated as additionalContext and stdout is appended to the failure shown to the agent."`

### 3.3 Which event and exact reply for UI message, model context, and tool refusal

- **Show a message to the user**:
  - Command hooks can emit single-line progress objects to stdout during execution: `{"type":"progress","message":"..."}` (add `"temporary": true` to clear when assistant responds).
  - Or exit code `2` with message on `stderr` (on events other than `preToolUse`, `permissionRequest`, `postToolUseFailure`) surfaces `stderr` as a warning to the user while continuing.
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Write a {\"type\": \"progress\", \"message\": \"...\"} JSON object to stdout before writing the final output"`
- **Add text to the model's context**:
  - `sessionStart`: `{"additionalContext":"..."}`
  - `postToolUse`: `{"additionalContext":"..."}` (capped at 10 KB across hooks)
  - `postToolUseFailure`: exit code `2` with text on stdout
  - `subagentStart`: `{"additionalContext":"..."}` (prepended to subagent's first user message)
  - `notification`: `{"additionalContext":"..."}` (injected as a prepended user message)
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Only additionalContext is consumed for sessionStart (command and HTTP variants)."` and `"additionalContext | string | Additional guidance appended to textResultForLlm so the model sees it after the tool output on the same turn."`
- **Refuse a tool call with a reason**: `preToolUse` (or `PreToolUse`) returning exit `0` and stdout `{"permissionDecision":"deny","permissionDecisionReason":"<reason>"}`.
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"permissionDecision: \"allow\", \"deny\", \"ask\" | permissionDecisionReason: string | Reason shown to the agent. Required when decision is \"deny\"."`

### 3.4 Tool names and input fields

- **Tool names in `camelCase` hooks**: `bash`, `powershell`, `view`, `create`, `edit`, `grep`, `glob`, `task`, `web_fetch`, `ask_user`, `run_program` (plus `str_replace_editor`, `apply_patch`, `rg`, `web_search`, `update_todo` listed in the Claude mapping table).
- **Tool names in `PascalCase` `PreToolUse` / `PermissionRequest` hooks**: mapped to Claude names `Bash` (`bash`, `powershell`), `Read` (`view`), `Write` (`create`), `Edit` (`edit`, `str_replace_editor`, `apply_patch`), `Grep` (`grep`, `rg`), `Glob` (`glob`), `WebFetch` (`web_fetch`), `WebSearch` (`web_search`), `AskUserQuestion` (`ask_user`), `TodoWrite` (`update_todo`), `Agent` (`task`).
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Payloads for PascalCase PreToolUse report tool_name as the Claude tool name (for example, Bash, not bash)."`
- **Input fields (`toolArgs` / `tool_input`)**:
  - `bash`: `{"command": "..."}` shown in `use-hooks` debugging example (`https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-hooks`, read `2026-12-25`: `'{"timestamp":1704614400000,"cwd":"/tmp","toolName":"bash","toolArgs":{"command":"ls"}}'`).
  - `powershell`, `view`, `create`, `edit`, `apply_patch`, `grep`, `glob`: `NOT VERIFIED` — neither `hooks-reference` nor `use-hooks` documents the exact `toolArgs` / `tool_input` schema for these CLI runtime tools. (`copilot-sdk/hooks/pre-tool-use` shows SDK examples using `shell` and `read_file`/`write_file`, not CLI `bash`/`view`/`create`/`edit`.)

### 3.5 Compaction and session end

- **Compaction**: Reported by `preCompact` / `PreCompact` (`trigger: "manual" | "auto"`, `customInstructions`, `transcriptPath`). Output is ignored (`notification only`). No `postCompact` event or `compact` `sessionStart` source is documented.
- **Session end**: Reported by `sessionEnd` / `SessionEnd` (`reason`: `"complete" | "error" | "abort" | "timeout" | "user_exit"`).
- **Whether end hook is waited for**: On CLI quit, `sessionEnd` hooks share a **`1.5`-second limit** even if `timeoutSec` is longer; on `/clear` in interactive mode, `sessionEnd` hooks dispatch **detached** in the background with their full `timeoutSec` while `/clear` returns immediately (and are terminated if still running when the CLI later exits).
  - URL: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-hooks | Read: `2026-12-25`
  - Quote: `"When you quit the CLI, the sessionEnd hooks for a session share a 1.5-second limit, even if timeoutSec is longer, so a notification might not finish."`
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Because the CLI itself isn't exiting, these hooks dispatch detached—they run in the background with their full timeoutSec while /clear returns immediately"`

### 3.6 Transcript path, format, and token count / context size

- **Where transcript path is given**: `transcriptPath` (`transcript_path` in VS Code compatible format) is provided only on `agentStop`/`Stop`, `subagentStart`, `subagentStop`/`SubagentStop`, and `preCompact`/`PreCompact` (not on `sessionStart`, `sessionEnd`, `preToolUse`, `postToolUse`, or `userPromptSubmitted`).
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"transcriptPath: string;"` (in `agentStop`, `subagentStart`, `subagentStop`, `preCompact`).
- **Format**: `cli-config-dir-reference` states session directories under `~/.copilot/session-state/` store `events.jsonl` and checkpoints, but the line format of `events.jsonl` / `transcriptPath` is `NOT VERIFIED` (not specified in Copilot docs).
  - URL: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference | Read: `2026-12-25`
  - Quote: `"Each session directory stores an event log (events.jsonl) and workspace artifacts (plans, checkpoints, tracked files)."`
- **Token count / context size**: `NOT VERIFIED` — no Copilot hook payload includes token counts, and `events.jsonl` schema is undocumented.

### 3.7 Starting an installed skill by name in chat

- Include the skill name preceded by `/` in the prompt (e.g., `Use the /<skill-name> skill ...`).
- URL: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills | Read: `2026-12-25`
- Quote: `"To tell Copilot to use a specific skill, include the skill name in your prompt, preceded by a forward slash. For example, if you have a skill named \"frontend-design\" you could use a prompt such as: Use the /frontend-design skill to create a responsive navigation bar in React."`

### 3.8 Recognizing a subagent and a run with no person present

- **Subagent**: Hooks firing inside a subagent include `agentId` (`agent_id`), `agentType` (`agent_type`), and `parentAgentId` (`parent_agent_id`) in their input payload; root-agent inputs omit them. (Note: the built-in `general-purpose` agent does not emit `subagentStart` or `subagentStop`.)
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"Hooks that fire inside a subagent include extra fields in their input. Root-agent hook inputs are unchanged."` (`agentId`/`agent_id`, `agentType`/`agent_type`, `parentAgentId`/`parent_agent_id`).
- **Run with no person present**: Non-interactive runs use `copilot -p` / `--prompt` or piped stdin (`run-cli-programmatically`), or Copilot in the cloud (`COPILOT_AGENT_PROMPT` is set in cloud agent sandboxes per `hooks-reference`). Whether CLI `-p` / piped runs expose a specific hook input field or env var to hooks is `NOT VERIFIED` (not documented on `hooks-reference` or `cli-programmatic-reference`).
  - URL: https://docs.github.com/en/copilot/reference/hooks-reference | Read: `2026-12-25`
  - Quote: `"COPILOT_AGENT_PROMPT holds the prompt the job was invoked with."` (Cloud agent only).
