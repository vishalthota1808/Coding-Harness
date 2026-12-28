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
- **Config & Secrets:** Env vars are loaded via `dotenv` (`API_KEY`, `BASE_URL`, `MODEL` — currently tested against Groq's OpenAI-compatible endpoint). Never commit `.env`; keep `.env.example` in sync.

## Current Architecture (`src/`)
- `src/config.ts` — loads and exports `apiKey`, `baseUrl`, `model` from `.env`.
- `src/types.ts` — provider-agnostic types (`StopReason`, `ToolCall`, `ToolResult`, `Message`, `ToolDefinition`, `TokenUsage`, `LLMResponse`, `ToolExecutionContext`).
- `src/llm.ts` — OpenAI-compatible streaming adapter (`streamChat`) translating internal `Message`/`ToolDefinition` via `toOpenAIMessages`/`toOpenAITools`, with tool-call delta assembly, normalized `stop_reason`, token `usage`, and exponential-backoff retries (`maxRetries: 0` on the SDK).
- `src/workspace.ts` — `resolveSafePath` canonical `realpath` workspace boundary guard (blocks `..` traversal, prefix collisions, escaping symlinks, and null bytes; handles non-existent paths).
- `src/cli.ts` — Outer REPL using `node:readline/promises` and internal `Message[]` with clean `/exit` and EOF (`AbortController`) handling.
- `tests/workspace.test.ts` — `node:test` unit tests for `resolveSafePath`.

## Collaboration Workflow (Important)
- **One subtask at a time** following `v1_build_plan.md` (one conversation per milestone).
- **Before each subtask:** Give a short conceptual brief (*why* this component exists and *how* the mechanics work under the hood), then a clear checklist of what to build and "Done when" criteria. Break into smaller steps if requested.
- **User writes the code manually:** Do **not** edit or write code files unless the user explicitly asks you to.
- **Reviews:** Be direct and honest (no sugarcoating). Verify with `tsc --noEmit` and real edge-case checks, call out bugs/inaccuracies plainly, and confirm what to fix before committing.
