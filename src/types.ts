export type StopReason = "stop" | "tool_calls" | "max_tokens" | "unknown";

export type ToolCall = {
  id: string;
  name: string;
  arguments: string;
};

export type ToolResult = {
  tool_call_id: string;
  content: string;
  is_error: boolean;
};

export type Message =
  | {
      role: "system";
      content: string;
    }
  | {
      role: "user";
      content: string;
    }
  | {
      role: "assistant";
      content: string;
      tool_calls?: ToolCall[];
    }
  | {
      role: "tool";
      tool_call_id: string;
      name?: string;
      content: string;
      is_error?: boolean;
    };

export type ToolDefinition = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type TokenUsage = {
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
};

export type LLMResponse = {
  content: string;
  tool_calls: ToolCall[];
  stop_reason: StopReason;
  usage: TokenUsage;
};

import type { FileStateTracker } from "./file_state.js";

export type ToolExecutionContext = {
  workspaceRoot: string;
  signal?: AbortSignal;
  fileState?: FileStateTracker;
};