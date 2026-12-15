import { describe, expect, it } from "vitest";
import { normalizeHarnessRun, toolCalls, type JsonValue, type TranscriptEvent } from "vitest-evals";
import { ToolCallJudge } from "../judges.ts";
import { normalizeToolEvents } from "../sut.ts";
import type { EvalCase, EvalOutput, ExpectedCall } from "../sut.ts";

const TOKEN = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const RECIPIENT = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SENDER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

function makeCase(expectedCall: ExpectedCall): EvalCase {
  return {
    name: "fixture",
    task: "Today is 2026-12-10. Create a lock link.",
    criteria: { contract: "fixture", pass: [], fail: [] },
    expectedCall,
  };
}

interface ObservedCall {
  name: string;
  arguments?: Record<string, unknown>;
}

async function assessEvents(input: EvalCase, events: TranscriptEvent[]): Promise<number> {
  const run = normalizeHarnessRun<EvalCase, EvalOutput>(input, { output: { text: "" }, events });
  const result = await ToolCallJudge.assess({
    input,
    output: { text: "" },
    toolCalls: toolCalls(run),
    run,
    session: run.session,
    harness: undefined,
  });
  return result.score ?? 0;
}

async function assess(expectedCall: ExpectedCall, calls: ObservedCall[]): Promise<number> {
  const input = makeCase(expectedCall);
  const events: TranscriptEvent[] = [
    { type: "message", role: "user", content: input.task },
    ...calls.map((call, index) => ({
      type: "tool_call" as const,
      id: `call_${index}`,
      name: call.name,
      arguments: call.arguments as Record<string, JsonValue> | undefined,
    })),
  ];
  return assessEvents(input, events);
}

const FULL_ARGS = {
  token: TOKEN,
  amount: "1000",
  unlockDate: "2027-06-01T00:00:00.000Z",
  recipient: RECIPIENT,
  sender: SENDER,
  cluster: "mainnet",
  transferable: false,
};

const EXPECTED_LINK: ExpectedCall = {
  tool: "create_lock_link",
  args: FULL_ARGS,
};

describe("ToolCallJudge", () => {
  it("scores a correct MCP tool call 1", async () => {
    const score = await assess(EXPECTED_LINK, [{ name: "mcp__streamflow__create_lock_link", arguments: FULL_ARGS }]);
    expect(score).toBe(1);
  });

  it("scores a Codex MCP call after its arguments are normalised", async () => {
    const input = makeCase(EXPECTED_LINK);
    const events: TranscriptEvent[] = [
      { type: "message", role: "user", content: input.task },
      {
        type: "tool_call",
        id: "call_0",
        name: "create_lock_link",
        arguments: { server: "streamflow", tool: "create_lock_link", status: "in_progress", arguments: FULL_ARGS },
      },
    ];
    const score = await assessEvents(input, normalizeToolEvents(events));
    expect(score).toBe(1);
  });

  it("scores the wrong tool 0", async () => {
    const score = await assess(EXPECTED_LINK, [
      { name: "mcp__streamflow__build_lock_transaction", arguments: FULL_ARGS },
    ]);
    expect(score).toBe(0);
  });

  it("treats another ISO form of the same instant as a match", async () => {
    const score = await assess(EXPECTED_LINK, [
      { name: "mcp__streamflow__create_lock_link", arguments: { ...FULL_ARGS, unlockDate: "2027-06-01T00:00:00Z" } },
    ]);
    expect(score).toBe(1);
  });

  it("scores a call 0 when the case expects no call", async () => {
    const score = await assess({ absent: true }, [{ name: "mcp__streamflow__create_lock_link", arguments: FULL_ARGS }]);
    expect(score).toBe(0);
  });

  it("scores no call 1 when the case expects no call", async () => {
    const score = await assess({ absent: true }, []);
    expect(score).toBe(1);
  });

  it("treats an omitted cluster and transferable as the server defaults", async () => {
    const withoutDefaults: Record<string, string | boolean> = { ...FULL_ARGS };
    delete withoutDefaults.cluster;
    delete withoutDefaults.transferable;
    const score = await assess({ tool: "create_lock_link", args: withoutDefaults }, [
      { name: "mcp__streamflow__create_lock_link", arguments: withoutDefaults },
    ]);
    expect(score).toBe(1);
  });

  describe("resolve_token", () => {
    const EXPECTED: ExpectedCall = { tool: "resolve_token", args: { query: "BONK" } };

    it("matches the direct-exposure tool name and the query", async () => {
      const score = await assess(EXPECTED, [{ name: "streamflow_resolve_token", arguments: { query: "BONK" } }]);
      expect(score).toBe(1);
    });

    it("scores an expected owner that the call omits", async () => {
      const score = await assess({ tool: "resolve_token", args: { query: "BONK", owner: SENDER } }, [
        { name: "mcp__streamflow__resolve_token", arguments: { query: "BONK" } },
      ]);
      expect(score).toBe(0.5);
    });

    // Expectations are a subset: an owner the case does not name is graded by the
    // rubric, not by this judge.
    it("scores only the fields the case names", async () => {
      const score = await assess(EXPECTED, [
        { name: "mcp__streamflow__resolve_token", arguments: { query: "BONK", owner: SENDER } },
      ]);
      expect(score).toBe(1);
    });
  });
});
