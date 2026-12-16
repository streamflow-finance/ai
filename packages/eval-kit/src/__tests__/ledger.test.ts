import { describe, expect, it } from "vitest";
import { rowsFromReport } from "../ledger.ts";

function result(title: string, score: number) {
  return {
    title,
    ancestorTitles: ["claude-code with-skill"],
    status: "passed",
    meta: {
      harness: {
        name: "token-lock-claude-code-with-skill",
        run: {
          artifacts: { sut: "claude-code", variant: "with-skill", skillHash: "sha256:abc", sutModel: "opus" },
          session: { events: [] },
          usage: {},
          errors: [],
        },
      },
      eval: {
        scores: [
          { name: "ToolCallJudge", score: 1 },
          { name: "RubricJudge", score },
        ],
        avgScore: score,
      },
    },
  };
}

const report = {
  success: true,
  testResults: [
    {
      name: "/tmp/token-lock.eval.ts",
      assertionResults: [
        result("full link #0", 0.5),
        result("full link #1", 0.7),
        result("full link #2", 1),
      ],
    },
  ],
};

describe("rowsFromReport", () => {
  it("computes mean and spread over k trials", () => {
    const rows = rowsFromReport(report, {
      judgeModel: "opencode/opencode-go/deepseek-v4.1-flash",
      runId: "run-1",
      reportPath: "reports/run-1.json",
      gitSha: "abc123",
      dirty: false,
    });

    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.k).toBe(3);
    expect(row.suite).toBe("claude-code with-skill");
    expect(row.variant).toBe("with-skill");
    expect(row.skillHash).toBe("sha256:abc");
    expect(row.sutModel).toBe("opus");
    expect(row.mean.RubricJudge).toBe(0.7333);
    expect(row.spread.RubricJudge).toBe(0.5);
    expect(row.mean.ToolCallJudge).toBe(1);
    expect(row.spread.ToolCallJudge).toBe(0);
    expect(row.cases).toEqual([
      { name: "full link", scores: { ToolCallJudge: [1, 1, 1], RubricJudge: [0.5, 0.7, 1] } },
    ]);
    expect(row.judgePromptHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(row.regradeOf).toBeNull();
    expect(row.report).toBe("reports/run-1.json");
  });
});
