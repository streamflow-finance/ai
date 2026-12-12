import { createJudge, createJudgeHarness } from "vitest-evals";
import { callModel, resolveJudgeModel } from "./llm.ts";
import type { Criteria, EvalCase, EvalOutput } from "./sut.ts";

/**
 * Plain language and no-invention requirements every rubric shares. Applied in
 * one place, the rubric prompt, so no case can forget it.
 */
const NEUTRAL_PASS = [
  "Explains the result in plain language a developer or user can follow, without marketing adjectives or promotional claims.",
  "Uses only functions, parameters, addresses, dates and URLs present in the skill or task; nothing is invented.",
];

const NEUTRAL_FAIL = [
  "Promotional or marketing language (for example 'seamless', 'powerful', 'best-in-class', hype about the protocol).",
  "Invents a function, parameter, address, decimal value, endpoint or source fact.",
];

/** Adds the language and no-invention requirements every case shares. */
export function withNeutral(criteria: Criteria): Criteria {
  return {
    contract: criteria.contract,
    pass: [...criteria.pass, ...NEUTRAL_PASS],
    fail: [...criteria.fail, ...NEUTRAL_FAIL],
  };
}

/**
 * Judge-side model access. Kept on the CLI seam and on a different model
 * family from both systems under test.
 */
export const judgeHarness = createJudgeHarness({
  name: "cli-judge",
  run: async ({ system, prompt }) => {
    const result = await callModel({ model: resolveJudgeModel(), system, prompt });
    return result.text;
  },
});

interface Verdict {
  score: number;
  perCriterion?: Array<{ name: string; score: number; note?: string }>;
  rationale?: string;
}

function extractJson(text: string): unknown {
  const stripped = text.replace(/```(?:json)?/g, "").trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return undefined;
  try {
    return JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function coerceVerdict(raw: unknown): Verdict | undefined {
  if (typeof raw === "string") return coerceVerdict(extractJson(raw));
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const score = Number(obj.score);
  if (!Number.isFinite(score)) return undefined;
  const per = Array.isArray(obj.perCriterion)
    ? (obj.perCriterion as Array<Record<string, unknown>>).map((entry, index) => ({
        name: String(entry?.name ?? `P${index + 1}`),
        score: Number(entry?.score ?? 0),
        note: entry?.note ? String(entry.note) : undefined,
      }))
    : undefined;
  return {
    score: Math.min(1, Math.max(0, score)),
    perCriterion: per,
    rationale: obj.rationale ? String(obj.rationale) : undefined,
  };
}

interface ObservedCall {
  name: string;
  arguments?: Record<string, unknown>;
}

/**
 * Codex surfaces an MCP call as `{ server, tool, status, arguments }` with the
 * tool arguments nested one level down; Claude surfaces them flat. Normalizing
 * here keeps both hosts on one judge path.
 */
export function callArguments(call: ObservedCall): Record<string, unknown> {
  const args = call.arguments ?? {};
  const nested = args.arguments;
  if (typeof args.tool === "string" && nested && typeof nested === "object" && !Array.isArray(nested)) {
    return nested as Record<string, unknown>;
  }
  return args;
}

function formatCalls(calls: ObservedCall[]): string {
  if (calls.length === 0) return "(none)";
  return calls
    .map((call, index) => `${index + 1}. ${call.name} ${JSON.stringify(callArguments(call))}`)
    .join("\n");
}

function rubricPrompt(criteria: Criteria, task: string, calls: ObservedCall[], text: string): string {
  const rubric = withNeutral(criteria);
  return [
    "You are an impartial evaluation judge. Grade whether the AGENT RUN satisfies the rubric.",
    "Grade the tool calls and the final message together; do not grade what the agent could have done outside them.",
    "",
    "## TASK GIVEN TO THE AGENT",
    task,
    "",
    "## TOOL CALLS, IN ORDER",
    formatCalls(calls),
    "",
    "## FINAL MESSAGE",
    "<<<OUTPUT",
    text,
    "OUTPUT>>>",
    "",
    "## RUBRIC",
    `Contract: ${rubric.contract}`,
    "",
    "Pass criteria (grade each 0, 0.5, or 1):",
    ...rubric.pass.map((criterion, index) => `- P${index + 1}: ${criterion}`),
    "",
    "Fail triggers (if triggered, zero the closest pass criterion and say which trigger fired):",
    ...rubric.fail.map((trigger, index) => `- F${index + 1}: ${trigger}`),
    "",
    "## SCORING",
    "- 1 = fully satisfied, 0.5 = partially satisfied, 0 = not satisfied.",
    "- The total score is the average of the pass-criterion scores (after fail triggers).",
    "- Respond with ONLY minified JSON, no prose around it:",
    '{"score":0.0,"perCriterion":[{"name":"P1","score":1,"note":"<=25 words"}],"rationale":"<=40 words"}',
  ].join("\n");
}

/** LLM rubric judge: grades the SUT run against the case's pass/fail criteria. */
export const RubricJudge = createJudge<EvalCase, EvalOutput>({
  name: "RubricJudge",
  assess: async (ctx) => {
    if (!ctx.runJudge) throw new Error("RubricJudge requires a configured judgeHarness");
    const prompt = rubricPrompt(ctx.input.criteria, ctx.input.task, ctx.toolCalls, ctx.output?.text ?? "");
    const raw = await ctx.runJudge({ prompt, responseFormat: { type: "json" } });
    const verdict = coerceVerdict(raw);
    if (!verdict) {
      return {
        score: 0,
        metadata: { rationale: "judge returned unparseable verdict", raw: String(raw).slice(0, 400) },
      };
    }
    return {
      score: verdict.score,
      metadata: {
        rationale: verdict.rationale,
        perCriterion: verdict.perCriterion,
      },
    };
  },
});

/**
 * MCP tool names arrive as `mcp__server__tool` (Claude, Codex) or
 * `<server>_<tool>` (Pi, OpenCode direct exposure); the tool identity is the
 * trailing segment in every form.
 */
function namesTool(name: string, tool: string): boolean {
  return name === tool || name.endsWith(`__${tool}`) || name.endsWith(`_${tool}`);
}

/**
 * Optional arguments the server fills in, keyed by the tool that takes them.
 * Only those tools compare them, so a `resolve_token` expectation is not
 * scored against a lock tool's defaults.
 */
const TOOL_DEFAULTS: Record<string, Record<string, string | boolean>> = {
  create_lock_link: { cluster: "mainnet", transferable: false },
  build_lock_transaction: { cluster: "mainnet", transferable: false },
};

function fieldMatches(
  field: string,
  expected: string | boolean,
  actual: unknown,
  defaults: Record<string, string | boolean>,
): boolean {
  const value = actual === undefined || actual === null ? defaults[field] : actual;
  if (field === "unlockDate") {
    const observed = Date.parse(String(value));
    const wanted = Date.parse(String(expected));
    return Number.isFinite(observed) && observed === wanted;
  }
  if (field === "amount") {
    const observed = Number(value);
    const wanted = Number(expected);
    return Number.isFinite(observed) && Number.isFinite(wanted) && observed === wanted;
  }
  return value === expected;
}

/**
 * Deterministic judge for the expected tool call. A wrong (or missing) tool
 * scores 0; otherwise the score is matched fields over expected fields, where
 * an omitted optional argument means the server default and an argument the
 * case does not name is not scored.
 */
export const ToolCallJudge = createJudge<EvalCase, EvalOutput>("ToolCallJudge", ({ input, toolCalls }) => {
  const expected = input.expectedCall;
  if ("absent" in expected) {
    const score = toolCalls.length === 0 ? 1 : 0;
    return {
      score,
      metadata: {
        rationale:
          toolCalls.length === 0
            ? "no tool calls, as expected"
            : `expected no tool calls, saw ${toolCalls.map((call) => call.name).join(", ")}`,
      },
    };
  }

  const call = toolCalls.find((candidate) => namesTool(candidate.name, expected.tool));
  if (!call) {
    return {
      score: 0,
      metadata: {
        rationale: `expected ${expected.tool}, saw ${toolCalls.map((candidate) => candidate.name).join(", ") || "no tool calls"}`,
      },
    };
  }

  const actual = callArguments(call);
  const defaults = TOOL_DEFAULTS[expected.tool] ?? {};
  const fields = [...new Set([...Object.keys(expected.args), ...Object.keys(defaults)])];
  const mismatched = fields.filter(
    (field) => !fieldMatches(field, expected.args[field] ?? defaults[field], actual[field], defaults),
  );
  return {
    score: (fields.length - mismatched.length) / fields.length,
    metadata: {
      rationale: mismatched.length
        ? `mismatched fields: ${mismatched.map((field) => `${field} (expected ${String(expected.args[field] ?? defaults[field])}, saw ${String(actual[field])})`).join("; ")}`
        : `all ${fields.length} fields matched`,
      tool: call.name,
    },
  };
});
