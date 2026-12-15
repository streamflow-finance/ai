import type { JsonValue, UsageSummary } from "vitest-evals/harness";

export type JsonEvent = Record<string, unknown>;

/** Both CLIs stream one JSON object per line; anything else is startup noise. */
export function* jsonLines(stdout: string): Generator<JsonEvent> {
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) yield parsed as JsonEvent;
    } catch {
      // A truncated or non-JSON line; the useful events still parse.
    }
  }
}

export interface CliToolCall {
  id: string;
  name: string;
  arguments?: Record<string, JsonValue>;
}

export interface CliToolResult {
  toolCallId: string;
  name: string;
  content: JsonValue;
  isError: boolean;
}

export interface CliRun {
  text: string;
  toolCalls: CliToolCall[];
  toolResults: CliToolResult[];
  errors: string[];
  usage?: UsageSummary;
}

export function recordArguments(value: unknown): Record<string, JsonValue> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, JsonValue>) : undefined;
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

export function parsePiEvents(stdout: string): CliRun {
  const toolCalls: CliToolCall[] = [];
  const toolResults: CliToolResult[] = [];
  const seen = new Set<string>();
  const errors: string[] = [];
  let text = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let sawUsage = false;
  for (const event of jsonLines(stdout)) {
    if (event.type === "tool_execution_start") {
      const id = String(event.toolCallId ?? event.toolName);
      if (seen.has(id)) continue;
      seen.add(id);
      const args = recordArguments(event.args);
      toolCalls.push({ id, name: String(event.toolName), ...(args ? { arguments: args } : {}) });
      continue;
    }
    if (event.type === "tool_execution_end") {
      const result = event.result as JsonValue | undefined;
      toolResults.push({
        toolCallId: String(event.toolCallId ?? event.toolName),
        name: String(event.toolName),
        content: result ?? null,
        isError: Boolean(event.isError),
      });
      continue;
    }
    if (event.type === "message_end") {
      const message = event.message as
        | {
            role?: string;
            content?: Array<{ type?: string; text?: string }>;
            usage?: Record<string, unknown>;
          }
        | undefined;
      if (message?.role === "assistant") {
        if (Array.isArray(message.content)) {
          text = message.content
            .filter((part) => part.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("\n");
        }
        if (message.usage) {
          sawUsage = true;
          inputTokens += numberOrZero(message.usage.input);
          outputTokens += numberOrZero(message.usage.output);
        }
      }
      continue;
    }
    if (event.type === "error") errors.push(JSON.stringify(event).slice(0, 400));
  }
  return {
    text,
    toolCalls,
    toolResults,
    errors,
    ...(sawUsage ? { usage: { inputTokens, outputTokens } } : {}),
  };
}

export function parseOpencodeEvents(stdout: string): CliRun {
  const toolCalls: CliToolCall[] = [];
  const toolResults: CliToolResult[] = [];
  const seen = new Set<string>();
  const errors: string[] = [];
  const texts = new Map<string, string[]>();
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let sawUsage = false;
  for (const event of jsonLines(stdout)) {
    const part = recordArguments(event.part);
    if (event.type === "tool_use" && part) {
      const id = String(part.id ?? part.partID ?? part.tool);
      const state = recordArguments(part.state);
      if (!seen.has(id)) {
        seen.add(id);
        const args = recordArguments(state?.input);
        toolCalls.push({ id, name: String(part.tool), ...(args ? { arguments: args } : {}) });
      }
      if (state?.status === "completed" || state?.status === "error") {
        const isError = state.status === "error";
        const content = (isError ? state.error : state.output) as JsonValue | undefined;
        toolResults.push({
          toolCallId: id,
          name: String(part.tool),
          content: content ?? null,
          isError,
        });
      }
      continue;
    }
    if (event.type === "text" && part && typeof part.text === "string") {
      const messageID = String(part.messageID ?? "");
      texts.set(messageID, [...(texts.get(messageID) ?? []), part.text]);
      continue;
    }
    if (event.type === "step_finish" && part) {
      const tokens = recordArguments(part.tokens);
      if (tokens) {
        sawUsage = true;
        inputTokens += numberOrZero(tokens.input);
        outputTokens += numberOrZero(tokens.output);
        reasoningTokens += numberOrZero(tokens.reasoning);
      }
      continue;
    }
    if (event.type === "error") errors.push(JSON.stringify(event.error ?? event).slice(0, 400));
  }
  const text = [...texts.values()].at(-1)?.join("\n") ?? "";
  return {
    text,
    toolCalls,
    toolResults,
    errors,
    ...(sawUsage ? { usage: { inputTokens, outputTokens, reasoningTokens } } : {}),
  };
}
