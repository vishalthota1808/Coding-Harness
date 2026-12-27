import OpenAI from "openai";
import { apiKey, model, baseUrl } from "./config.js";
import type {
  StopReason,
  LLMResponse,
  Message,
  ToolCall,
  ToolDefinition,
  TokenUsage,
} from "./types.js";

const client = new OpenAI({
  apiKey: apiKey,
  baseURL: baseUrl,
  maxRetries: 0,
  timeout: 60_000,
});

function toOpenAIMessages(
  messages: Message[],
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  return messages.map((msg) => {
    switch (msg.role) {
      case "system":
        return { role: "system", content: msg.content };
      case "user":
        return { role: "user", content: msg.content };
      case "assistant":
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          return {
            role: "assistant",
            content: msg.content || null,
            tool_calls: msg.tool_calls.map((tc) => ({
              id: tc.id,
              type: "function" as const,
              function: {
                name: tc.name,
                arguments: tc.arguments,
              },
            })),
          };
        }
        return { role: "assistant", content: msg.content };
      case "tool":
        return {
          role: "tool",
          tool_call_id: msg.tool_call_id,
          content: msg.content,
        };
    }
  });
}

function toOpenAITools(
  tools: ToolDefinition[],
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export async function streamChat(
  messages: Message[],
  tools?: ToolDefinition[],
  onText?: (text: string) => void,
  signal?: AbortSignal,
): Promise<LLMResponse> {
  const body: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
    model: model ?? "gpt-4o-mini",
    messages: toOpenAIMessages(messages),
    ...(tools && tools.length > 0 ? { tools: toOpenAITools(tools) } : {}),
    stream: true,
    stream_options: { include_usage: true },
  };

  const maxRetries = 3;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let usage: TokenUsage = {
      input_tokens: 0,
      output_tokens: 0,
      cached_tokens: 0,
    };
    let stop_reason: StopReason = "unknown";
    const toolCallsMap = new Map<number, ToolCall>();
    let finalOutput = "";
    let hasOutput = false;

    try {
      const stream = await client.chat.completions.create(
        body,
        signal ? { signal } : undefined,
      );

      for await (const chunk of stream) {
        if (chunk.usage) {
          usage = {
            input_tokens: chunk.usage.prompt_tokens,
            output_tokens: chunk.usage.completion_tokens,
            cached_tokens:
              chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          };
        }

        const choice = chunk.choices[0];
        if (!choice) continue; //for final chunk choice = []

        if (choice.finish_reason) {
          if (choice.finish_reason === "stop") stop_reason = "stop";
          else if (choice.finish_reason === "tool_calls")
            stop_reason = "tool_calls";
          else if (choice.finish_reason === "length")
            stop_reason = "max_tokens";
          else stop_reason = "unknown";
        }

        if (choice.delta.content) {
          hasOutput = true;
          finalOutput += choice.delta.content;
          onText?.(choice.delta.content);
        }

        if (choice.delta.tool_calls) {
          hasOutput = true;
          for (const tc of choice.delta.tool_calls) {
            const existing = toolCallsMap.get(tc.index) ?? {
              id: "",
              name: "",
              arguments: "",
            }; //this is because the tool calls are fragmented across chunks.
            if (tc.id) existing.id = tc.id;
            if (tc.function?.name) existing.name += tc.function.name;
            if (tc.function?.arguments)
              existing.arguments += tc.function.arguments;
            toolCallsMap.set(tc.index, existing);
          }
        }
      } //the final content output and tool_calls get aggregated across all the chunks.

      return {
        content: finalOutput,
        tool_calls: Array.from(toolCallsMap.values()),
        stop_reason,
        usage,
      };
    } catch (err) {
      const isAborted =
        signal?.aborted || err instanceof OpenAI.APIUserAbortError;
      const isRetryable =
        (err instanceof OpenAI.APIError &&
          (err.status === 429 ||
            (err.status !== undefined && err.status >= 500))) ||
        err instanceof OpenAI.APIConnectionError ||
        err instanceof OpenAI.APIConnectionTimeoutError;

      if (hasOutput || isAborted || !isRetryable || attempt === maxRetries) {
        throw err;
      }

      const delayMs = 500 * 2 ** attempt + Math.random() * 250;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw new Error("Unreachable");
}
