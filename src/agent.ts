import { streamChat } from "./llm.js";
import type { ToolRegistry } from "./tools/registry.js";
import type {
  Message,
  StopReason,
  TokenUsage,
  ToolCall,
  ToolExecutionContext,
} from "./types.js";

export type AgentTurnOptions = {
  messages: Message[];
  registry: ToolRegistry;
  ctx: ToolExecutionContext;
  maxSteps?: number;
  onText?: (text: string) => void;
  onToolCall?: (call: ToolCall) => void;
};

export type AgentTurnResult = {
  usage: TokenUsage;
  steps: number;
  stop_reason: StopReason | "max_steps";
};

export async function runAgentTurn(
  options: AgentTurnOptions,
): Promise<AgentTurnResult> {
  const { messages, registry, ctx, maxSteps = 15, onText, onToolCall } =
    options;

  const usage: TokenUsage = {
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
  };

  for (let step = 0; step < maxSteps; step++) {
    const response = await streamChat(
      messages,
      registry.getDefinitions(),
      onText,
      ctx.signal,
    );

    usage.input_tokens += response.usage.input_tokens;
    usage.output_tokens += response.usage.output_tokens;
    usage.cached_tokens += response.usage.cached_tokens;

    if (response.tool_calls.length > 0) {
      messages.push({
        role: "assistant",
        content: response.content,
        tool_calls: response.tool_calls,
      });

      if (response.stop_reason === "max_tokens") {
        for (const call of response.tool_calls) {
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.name,
            content:
              "Error: Tool call skipped because the response hit max_tokens (arguments may be truncated).",
            is_error: true,
          });
        }

        return {
          usage,
          steps: step + 1,
          stop_reason: "max_tokens",
        };
      }

      for (const call of response.tool_calls) {
        onToolCall?.(call);
        const result = await registry.execute(call, ctx);
        messages.push({
          role: "tool",
          tool_call_id: result.tool_call_id,
          name: call.name,
          content: result.content,
          is_error: result.is_error,
        });
      }
    } else {
      messages.push({
        role: "assistant",
        content: response.content,
      });

      return {
        usage,
        steps: step + 1,
        stop_reason: response.stop_reason,
      };
    }
  }

  messages.push({
    role: "assistant",
    content: `[Stopped after reaching max steps (${maxSteps}).]`,
  });

  return {
    usage,
    steps: maxSteps,
    stop_reason: "max_steps",
  };
}
