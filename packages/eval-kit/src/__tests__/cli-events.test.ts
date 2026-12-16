import { describe, expect, it } from "vitest";
import type { TranscriptEvent } from "vitest-evals/harness";
import { parseOpencodeEvents, parsePiEvents } from "../cli-events.ts";
import { normalizeToolEvents } from "../sut.ts";

const PI_STDOUT = [
  "pi startup noise",
  JSON.stringify({
    type: "tool_execution_start",
    toolCallId: "call_1",
    toolName: "streamflow_resolve_token",
    args: { query: "BONK" },
  }),
  JSON.stringify({
    type: "tool_execution_end",
    toolCallId: "call_1",
    toolName: "streamflow_resolve_token",
    result: { symbol: "BONK", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
    isError: false,
    durationMs: 12,
  }),
  JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "Looking up BONK." }],
      usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 0 },
    },
  }),
  JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "BONK resolved." }],
      usage: { input: 40, output: 5, cacheRead: 0, cacheWrite: 0 },
    },
  }),
].join("\n");

const OPENCODE_STDOUT = [
  JSON.stringify({
    type: "tool_use",
    part: {
      id: "part_1",
      tool: "streamflow_resolve_token",
      state: { status: "running", input: { query: "BONK" } },
    },
  }),
  JSON.stringify({
    type: "tool_use",
    part: {
      id: "part_1",
      tool: "streamflow_resolve_token",
      state: {
        status: "completed",
        input: { query: "BONK" },
        output: { symbol: "BONK" },
      },
    },
  }),
  JSON.stringify({
    type: "tool_use",
    part: {
      id: "part_2",
      tool: "streamflow_create_lock_link",
      state: {
        status: "error",
        input: { token: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
        error: "invalid recipient",
      },
    },
  }),
  JSON.stringify({
    type: "text",
    part: { text: "BONK resolved.", messageID: "msg_1" },
  }),
  JSON.stringify({
    type: "step_finish",
    part: { cost: 0.01, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 10, write: 0 } } },
  }),
  JSON.stringify({
    type: "step_finish",
    part: { cost: 0.02, tokens: { input: 50, output: 10, reasoning: 2, cache: { read: 0, write: 0 } } },
  }),
].join("\n");

describe("parsePiEvents", () => {
  it("extracts tool calls, results, text, and summed usage", () => {
    expect(parsePiEvents(PI_STDOUT)).toEqual({
      text: "BONK resolved.",
      toolCalls: [
        {
          id: "call_1",
          name: "streamflow_resolve_token",
          arguments: { query: "BONK" },
        },
      ],
      toolResults: [
        {
          toolCallId: "call_1",
          name: "streamflow_resolve_token",
          content: { symbol: "BONK", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
          isError: false,
        },
      ],
      errors: [],
      usage: { inputTokens: 140, outputTokens: 25 },
    });
  });

  it("ignores non-JSON noise lines", () => {
    const stdout = ["starting pi", "not json", `{broken`, PI_STDOUT.split("\n").at(-1)!].join("\n");
    const parsed = parsePiEvents(stdout);
    expect(parsed.text).toBe("BONK resolved.");
    expect(parsed.toolCalls).toEqual([]);
  });
});

describe("parseOpencodeEvents", () => {
  it("extracts deduped tool calls, results, text, and summed usage", () => {
    expect(parseOpencodeEvents(OPENCODE_STDOUT)).toEqual({
      text: "BONK resolved.",
      toolCalls: [
        {
          id: "part_1",
          name: "streamflow_resolve_token",
          arguments: { query: "BONK" },
        },
        {
          id: "part_2",
          name: "streamflow_create_lock_link",
          arguments: { token: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
        },
      ],
      toolResults: [
        {
          toolCallId: "part_1",
          name: "streamflow_resolve_token",
          content: { symbol: "BONK" },
          isError: false,
        },
        {
          toolCallId: "part_2",
          name: "streamflow_create_lock_link",
          content: "invalid recipient",
          isError: true,
        },
      ],
      errors: [],
      usage: { inputTokens: 150, outputTokens: 30, reasoningTokens: 7 },
    });
  });

  it("ignores non-JSON noise lines", () => {
    const stdout = ["opencode banner", "not json", `{broken`, OPENCODE_STDOUT.split("\n").at(-1)!].join("\n");
    const parsed = parseOpencodeEvents(stdout);
    expect(parsed.usage).toEqual({ inputTokens: 50, outputTokens: 10, reasoningTokens: 2 });
    expect(parsed.toolCalls).toEqual([]);
  });
});

describe("normalizeToolEvents", () => {
  it("unwraps Codex nested arguments and leaves flat calls untouched", () => {
    const flatArguments = { query: "BONK" };
    const events: TranscriptEvent[] = [
      {
        type: "tool_call",
        id: "call_1",
        name: "create_lock_link",
        arguments: { server: "streamflow", tool: "create_lock_link", status: "in_progress", arguments: flatArguments },
      },
      {
        type: "tool_call",
        id: "call_2",
        name: "streamflow_resolve_token",
        arguments: flatArguments,
      },
      {
        type: "tool_result",
        toolCallId: "call_2",
        name: "streamflow_resolve_token",
        content: {
          server: "streamflow",
          tool: "streamflow_resolve_token",
          status: "completed",
          arguments: { query: "BONK" },
        },
      },
    ];

    expect(normalizeToolEvents(events)).toEqual([
      {
        type: "tool_call",
        id: "call_1",
        name: "create_lock_link",
        arguments: flatArguments,
      },
      {
        type: "tool_call",
        id: "call_2",
        name: "streamflow_resolve_token",
        arguments: flatArguments,
      },
      {
        type: "tool_result",
        toolCallId: "call_2",
        name: "streamflow_resolve_token",
        content: { query: "BONK" },
      },
    ]);
  });
});
