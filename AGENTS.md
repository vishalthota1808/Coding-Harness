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
- **Dependencies:** Keep runtime deps minimal (`openai`, `dotenv` only unless justified).
- **Config & Secrets:** Env vars are loaded via `dotenv` (`API_KEY`, `BASE_URL`, `MODEL` — tested against Groq and NVIDIA NIM OpenAI-compatible endpoints). Never commit `.env`; keep `.env.example` in sync.
- **Tests:** Keep tests minimal and high-signal—no filler, redundant boilerplate, or speculative helpers; assert precondition/setup tool calls succeed (`is_error === false`), and only include assertions that directly verify real behavior and failure branches.

## Current Architecture (`src/`)
- `src/config.ts` — loads and exports `apiKey`, `baseUrl`, `model` from `.env`.
- `src/types.ts` — provider-agnostic types (`StopReason`, `ToolCall`, `ToolResult`, `Message`, `ToolDefinition`, `TokenUsage`, `LLMResponse`, `ToolExecutionContext`).
- `src/llm.ts` — OpenAI-compatible streaming adapter (`streamChat`) translating internal `Message`/`ToolDefinition` via `toOpenAIMessages`/`toOpenAITools`, with tool-call delta assembly, normalized `stop_reason`, token `usage`, and exponential-backoff retries (`maxRetries: 0` on the SDK).
- `src/workspace.ts` — `resolveSafePath` canonical `realpath` workspace boundary guard (blocks `..` traversal, prefix collisions, escaping symlinks, and null bytes; handles non-existent paths).
- `src/tools/registry.ts` — `Tool` type and `ToolRegistry` (`register`, `getDefinitions`, `execute`) with JSON/object validation and error wrapping into `ToolResult`.
- `src/tools/list_files.ts` — `listFilesTool` recursive workspace lister skipping `.git`, `node_modules`, `dist`, and symlinks (capped at 200 files).
- `src/tools/search_text.ts` — `searchTextTool` streaming ripgrep (`rg`) literal text search with flag-injection guard (`--`), `--max-columns 200`, and 50-match cap.
- `src/tools/read_file.ts` — `readFileTool` line-numbered file reader with `start_line`/`end_line`, inline null-byte binary check, 200-line cap, and 20,000-char cap.
- `src/agent.ts` — `runAgentTurn` inner ReAct loop branching on `tool_calls.length > 0`, strict `tool_call_id` matching, `max_tokens` + `tool_calls` guard (skips truncated calls with synthetic error tool messages), cumulative `TokenUsage`, and `maxSteps` cap (default 15).
- `src/cli.ts` — Outer REPL using `node:readline/promises` registering the 3 read-only tools, invoking `runAgentTurn`, safe `messages.pop()` only on trailing `user` message, and clean `/exit` / EOF (`AbortController`) handling.
- `tests/workspace.test.ts` — `node:test` unit tests for `resolveSafePath`.
- `tests/tools.test.ts` — `node:test` unit tests for `ToolRegistry`, `list_files`, `search_text`, and `read_file` (including binary, >200-line log, and 400k-char minified file).

## Collaboration Workflow (Important)
- **One subtask at a time** following `v1_build_plan.md` (one conversation per milestone).
- **Discuss before planning (default for every subtask):** Do **not** jump straight into prescribing the implementation, file/helper names, or a finished checklist. First introduce the goal and key failure modes/edge cases, ask concrete engineering questions so the user can reason through the design and ask doubts, and discuss trade-offs together. Only lock a concrete plan, checklist, and "Done when" criteria once the user is aligned and ready to build.
- **User reasons & writes core logic first:** Before drafting or editing core logic, push the user to explain their approach first—specifically what data is stored, its lifetime, which layer owns it, and how failure modes behave—and call out gaps plainly. Do **not** write or draft code files unless the user explicitly asks you to (and nudge them to take the first stab on core files).
- **Reviews:** Be direct and honest (no sugarcoating). Verify with `tsc --noEmit` and real edge-case checks, call out bugs/inaccuracies plainly, and confirm what to fix before committing.
