import { expect } from "vitest";
import { describeEval } from "vitest-evals";
import { judgeHarness, RubricJudge, ToolCallJudge } from "@ai/eval-kit/judges";
import { sutHarness, type Sut, type Variant } from "@ai/eval-kit/sut";
import { cases } from "./cases.ts";

const TRIALS = Number(process.env.EVAL_TRIALS ?? 3);

/** Every host the eval can drive; `EVAL_SUTS` picks the arms (default: the AI SDK pair). */
const ALL_SUTS: Sut[] = ["claude-code", "codex-cli", "pi", "opencode"];
const SUTS: Sut[] = (process.env.EVAL_SUTS ?? "claude-code,codex-cli")
  .split(",")
  .map((value) => value.trim())
  .filter((value): value is Sut => ALL_SUTS.includes(value as Sut));

const VARIANTS: Variant[] = ["instructions-only", "with-skill"];

// One suite per (SUT x variant): a suite binds exactly one harness.
for (const sut of SUTS) {
  for (const variant of VARIANTS) {
    describeEval(
      `${sut} ${variant}`,
      {
        harness: sutHarness({ sut, variant }),
        judgeHarness,
        judges: [ToolCallJudge, RubricJudge],
        // The evals measure; they do not gate. Scores go to the ledger.
        judgeThreshold: null,
      },
      (it) => {
        const matrix = cases.flatMap((testCase) =>
          Array.from({ length: TRIALS }, (_, trial) => ({ ...testCase, trial })),
        );
        it.for(matrix)("$name #$trial", async (testCase, { run }) => {
          const result = await run(testCase);
          expect(typeof result.output?.text).toBe("string");
        });
      },
    );
  }
}
