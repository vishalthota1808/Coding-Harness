# AGENTS.md

## Project Overview
A minimal, hands-on CLI coding agent harness built in TypeScript + Node.js (`v1_build_plan.md` tracks milestones and progress; `v1_build_plan.md` is gitignored).

- **In scope (v1):** Outer REPL, inner ReAct loop, streaming OpenAI-compatible client, 6 core tools (`list_files`, `search_text`, `read_file`, `edit_file`, `write_file`, `run_command`), workspace path boundary, human approval gates, `Ctrl+C` cleanup, `/undo` checkpoints, token tracking, batch observation masking, JSONL session logging.
- **Out of scope (v1):** Subagents, MCP client, OS sandboxing (`bubblewrap`/Docker), LLM-driven compaction, TUI frameworks (Ink).

## Commands
- `npm run dev` — run the CLI (`tsx src/cli.ts`)
- `npm run typecheck` — strict type check (`tsc --noEmit`)
- Tests use Node's built-in `node:test` + `node:assert` (zero extra test frameworks).

## Tech Stack & Code Conventions
- **Runtime:** Node.js + TypeScript (ESM `"type": "module"`, `"module": "nodenext"`).
- **Local imports:** Always use `.js` extensions on relative imports (e.g., `import { streamChat } from "./llm.js"`).
- **Strict TypeScript:** `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and `verbatimModuleSyntax` are enabled. Use `import type` for type-only imports and omit optional properties rather than passing `undefined`.
- **Dependencies:** Keep runtime deps minimal (`openai`, `dotenv`, `diff` only unless justified).
- **Config & Secrets:** Env vars are loaded via `dotenv` (`API_KEY`, `BASE_URL`, `MODEL` — tested against Groq and NVIDIA NIM OpenAI-compatible endpoints). Never commit `.env`; keep `.env.example` in sync.
- **Tests:** Keep tests minimal and high-signal—no filler, redundant boilerplate, or speculative helpers; assert precondition/setup tool calls succeed (`is_error === false`), and only include assertions that directly verify real behavior and failure branches.

## Current Architecture (`src/`)
- `src/config.ts` — loads and exports `apiKey`, `baseUrl`, `model` from `.env`.
- `src/types.ts` — provider-agnostic types (`StopReason`, `ToolCall`, `ToolResult`, `Message`, `ToolDefinition`, `TokenUsage`, `LLMResponse`, `ToolExecutionContext` with optional `fileState`).
- `src/llm.ts` — OpenAI-compatible streaming adapter (`streamChat`) translating internal `Message`/`ToolDefinition` via `toOpenAIMessages`/`toOpenAITools`, with tool-call delta assembly, normalized `stop_reason`, token `usage`, and exponential-backoff retries (`maxRetries: 0` on the SDK).
- `src/workspace.ts` — `resolveSafePath` canonical `realpath` workspace boundary guard (blocks `..` traversal, prefix collisions, escaping/dangling symlinks via `lstat`, and null bytes; handles non-existent paths).
- `src/file_state.ts` — `FileStateTracker` (session-scoped SHA-256 stale-read detection via `recordRead`/`assertFresh`, plus per-turn `/undo` checkpoints with `afterHash` conflict checks) and `hashBuffer`/`hashFile` helpers.
- `src/tools/registry.ts` — `Tool` type and `ToolRegistry` (`register`, `getDefinitions`, `execute`) with JSON/object validation and error wrapping into `ToolResult`.
- `src/tools/file_io.ts` — `atomicWriteFile` shared helper (parent dir creation, same-dir unique temp file with `flag: "wx"`, `chmod` mode preservation, `rename`, cleanup on error).
- `src/tools/list_files.ts` — `listFilesTool` recursive workspace lister skipping `.git`, `node_modules`, `dist`, and symlinks (capped at 200 files).
- `src/tools/search_text.ts` — `searchTextTool` streaming ripgrep (`rg`) literal text search with flag-injection guard (`--`), `--max-columns 200`, and 50-match cap.
- `src/tools/read_file.ts` — `readFileTool` line-numbered file reader with `start_line`/`end_line`, inline null-byte binary check, 200-line/20,000-char caps, and full-file read-hash recording (including 0-byte files; skips binary files).
- `src/tools/write_file.ts` — `writeFileTool` atomic file creator/overwriter (allows `""`, rejects non-files/directories, preserves mode, stale-read/backup checks on existing files, steers partial edits to `edit_file`).
- `src/tools/edit_file.ts` — `editFileTool` surgical multi-edit search-and-replace (preferred for existing files; uniqueness rule unless `replace_all: true`, all-or-nothing in-memory apply, CRLF preservation, binary/stale-read guards, literal `$` handling, unified diff via `diff`).
- `src/tools/run_command.ts` — `runCommandTool` stateless non-interactive `bash -c` executor with `resolveSafePath`-validated `cwd`, merged UTF-8 `stdout`/`stderr`, tail-biased head+tail truncation (4k/16k chars, 40/160 lines) + lazy `/tmp` log spill with backpressure, detached process-group two-phase timeouts (`SIGTERM` → `SIGKILL`) + `ctx.signal` wiring, and sanitized child env (strips secret-like vars, sets non-interactive defaults).
- `src/agent.ts` — `runAgentTurn` inner ReAct loop branching on `tool_calls.length > 0`, strict `tool_call_id` matching, `max_tokens` + `tool_calls` guard (skips truncated calls with synthetic error tool messages), cumulative `TokenUsage`, and `maxSteps` cap (default 15).
- `src/cli.ts` — Outer REPL using `node:readline/promises` registering all 6 tools (`list_files`, `search_text`, `read_file`, `write_file`, `edit_file`, `run_command`), wiring `FileStateTracker` turn checkpoints, handling `/undo`, `/exit`, and EOF (`AbortController`), with safe `messages.pop()` only on trailing `user` message.
- `tests/workspace.test.ts` — `node:test` unit tests for `resolveSafePath` (including dangling symlinks).
- `tests/tools.test.ts` — `node:test` unit tests for `ToolRegistry`, `list_files`, `search_text`, and `read_file` (including binary, >200-line log, and 400k-char minified file).
- `tests/write_file.test.ts` — `node:test` unit tests for `write_file` (nested creation, `0o755` mode preservation, empty file, safety rejections).
- `tests/edit_file.test.ts` — `node:test` unit tests for `edit_file` (uniqueness, `replace_all`, literal `$`, multi-edit atomicity, CRLF preservation, binary guard).
- `tests/file_state.test.ts` — `node:test` unit tests for stale-read detection and `/undo` checkpoints (including read-only turns, external conflict aborts, and post-undo hash sync).
- `tests/run_command.test.ts` — `node:test` unit tests for `run_command` (stdout/stderr/non-zero exit/empty output, `stdin` EOF, `cwd`/arg validation, multi-line & single-huge-line tail-biased truncation + `/tmp` spill, background process-group timeout kill, `SIGTERM` → `SIGKILL` escalation, and env secret stripping).

## Collaboration Workflow (Important)
- **One subtask at a time** following `v1_build_plan.md` (one conversation per milestone).
- **Discuss before planning (default for every subtask):** Do **not** jump straight into prescribing the implementation, file/helper names, or a finished checklist. First introduce the goal and key failure modes/edge cases, ask concrete engineering questions so the user can reason through the design and ask doubts, and discuss trade-offs together. Only lock a concrete plan, checklist, and "Done when" criteria once the user is aligned and ready to build.
- **Design & understand first (no code dumps unless asked):** Before writing or drafting code, walk through the approach with the user—specifically what data is stored, its lifetime, which layer owns it, and how failure modes behave—and call out gaps plainly. Do **not** dump code directly or edit code files unless the user explicitly asks you to. When the user asks you to draft code, keep explanations focused on *why* each tricky decision exists and confirm they can thoroughly understand and confidently explain what they are reviewing (trade-offs, invariants, and edge cases) rather than passively skimming it.
- **Explain with analogies and concrete examples:** Whenever explaining concepts, code, or design choices, favor clear real-world analogies and concrete step-by-step examples over abstract jargon or unnecessary technical terms so everything clicks intuitively.
- **Reviews:** Be direct and honest (no sugarcoating). Verify with `tsc --noEmit` and real edge-case checks, call out bugs/inaccuracies plainly, and confirm what to fix before committing.
