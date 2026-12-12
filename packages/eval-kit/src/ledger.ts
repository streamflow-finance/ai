import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export interface RunRow {
  runId: string;
  timestamp: string;
  repo: string;
  suite: string;
  variant: string;
  skillHash: string;
  gitSha: string;
  dirty: boolean;
  sutModel: string;
  judgeModel: string;
  judgePromptHash: string;
  k: number;
  mean: Record<string, number>;
  spread: Record<string, number>;
  cases: Array<{ name: string; scores: Record<string, number[]> }>;
  report: string;
  regradeOf: string | null;
}

/** `sha256:` of the files concatenated in load order. */
export function hashFiles(paths: string[]): string {
  const hash = createHash("sha256");
  for (const path of paths) hash.update(readFileSync(path));
  return `sha256:${hash.digest("hex")}`;
}

interface AssertionResult {
  title?: string;
  ancestorTitles?: string[];
  status?: string;
  meta?: {
    harness?: {
      run?: {
        artifacts?: Record<string, unknown>;
        session?: { model?: string; events?: unknown[] };
        usage?: { model?: string };
        errors?: unknown[];
      };
    };
    eval?: {
      scores?: Array<{ name?: string; score?: number | null }>;
    };
  };
}

interface JsonReport {
  testResults?: Array<{ name?: string; assertionResults?: AssertionResult[] }>;
}

export interface ReportOptions {
  /** Directory used for git provenance and default report paths. */
  cwd?: string;
  judgeModel?: string;
  runId?: string;
  timestamp?: string;
  repo?: string;
  /** Report path relative to the eval package. */
  reportPath?: string;
  gitSha?: string;
  dirty?: boolean;
}

const TRIAL_SUFFIX = /\s#(\d+)$/;

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : round4(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function gitInfo(cwd: string): { gitSha: string; dirty: boolean } {
  try {
    const gitSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
    const status = execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
    return { gitSha, dirty: status.trim().length > 0 };
  } catch {
    return { gitSha: "unknown", dirty: false };
  }
}

interface CaseGroup {
  name: string;
  /** judge -> trial -> scores */
  scores: Map<string, Map<number, number[]>>;
  order: number;
}

/**
 * One row per (suite x variant x SUT) from a Vitest JSON report. Trials are
 * keyed by the ` #<trial>` suffix the eval declares; `mean` is the mean over
 * every case and trial, `spread` is max minus min of the k per-trial means.
 */
export function rowsFromReport(report: unknown, options: ReportOptions = {}): RunRow[] {
  const cwd = options.cwd ?? process.cwd();
  const generated = (report ?? {}) as JsonReport;
  const rows: RunRow[] = [];
  const groups = new Map<string, { suite: string; sut: string; variant: string; skillHash: string; sutModel: string; cases: Map<string, CaseGroup> }>();

  let order = 0;
  for (const testFile of generated.testResults ?? []) {
    for (const assertion of testFile.assertionResults ?? []) {
      const run = assertion.meta?.harness?.run;
      if (!run) continue;
      const artifacts = run.artifacts ?? {};
      const suite = assertion.ancestorTitles?.[0] ?? testFile.name ?? "unknown";
      const sut = String(artifacts.sut ?? "unknown");
      const variant = String(artifacts.variant ?? "unknown");
      const key = [suite, sut, variant].join("\u0000");
      let group = groups.get(key);
      if (!group) {
        group = {
          suite,
          sut,
          variant,
          skillHash: String(artifacts.skillHash ?? "none"),
          sutModel: String(artifacts.sutModel ?? run.session?.model ?? run.usage?.model ?? "unknown"),
          cases: new Map(),
        };
        groups.set(key, group);
      }

      const title = assertion.title ?? "unknown";
      const trialMatch = TRIAL_SUFFIX.exec(title);
      const childIndex = order++;
      const trial = trialMatch ? Number(trialMatch[1]) : 0;
      const name = trialMatch ? title.slice(0, trialMatch.index) : title;
      let caseGroup = group.cases.get(name);
      if (!caseGroup) {
        caseGroup = { name, scores: new Map(), order: childIndex };
        group.cases.set(name, caseGroup);
      }

      for (const score of assertion.meta?.eval?.scores ?? []) {
        if (!score?.name || typeof score.score !== "number") continue;
        let byTrial = caseGroup.scores.get(score.name);
        if (!byTrial) {
          byTrial = new Map();
          caseGroup.scores.set(score.name, byTrial);
        }
        byTrial.set(trial, [...(byTrial.get(trial) ?? []), score.score]);
      }
    }
  }

  const judgePromptHash = hashFiles([fileURLToPath(new URL("./judges.ts", import.meta.url))]);
  const { gitSha, dirty } = options.gitSha !== undefined && options.dirty !== undefined
    ? { gitSha: options.gitSha, dirty: options.dirty }
    : gitInfo(cwd);
  const runId = options.runId ?? new Date().toISOString().replace(/[:.]/g, "-");

  for (const group of groups.values()) {
    const cases = [...group.cases.values()].sort((a, b) => a.order - b.order);
    const judgeNames = [...new Set(cases.flatMap((entry) => [...entry.scores.keys()]))];
    // A failed run has no judge scores; it is a report entry, not a measurement.
    if (judgeNames.length === 0) continue;
    const k = Math.max(0, ...cases.flatMap((entry) => [...entry.scores.values()].flatMap((byTrial) => [...byTrial.keys()]))) + 1;

    const rowMean: Record<string, number> = {};
    const rowSpread: Record<string, number> = {};
    const rowCases: Array<{ name: string; scores: Record<string, number[]> }> = [];

    const perCaseScores = new Map<string, Record<string, number[]>>();
    for (const entry of cases) {
      const scores: Record<string, number[]> = {};
      for (const judgeName of judgeNames) {
        const byTrial = entry.scores.get(judgeName);
        scores[judgeName] = Array.from({ length: k }, (_, trial) => {
          const values = byTrial?.get(trial) ?? [];
          return round4(values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length);
        });
      }
      perCaseScores.set(entry.name, scores);
      rowCases.push({ name: entry.name, scores });
    }

    for (const judgeName of judgeNames) {
      const all = cases.flatMap((entry) => {
        const byTrial = entry.scores.get(judgeName);
        return byTrial ? [...byTrial.values()].flat() : [];
      });
      rowMean[judgeName] = mean(all);

      const trialMeans: number[] = [];
      for (let trial = 0; trial < k; trial += 1) {
        const trialScores = cases
          .map((entry) => perCaseScores.get(entry.name)?.[judgeName]?.[trial])
          .filter((value): value is number => typeof value === "number");
        if (trialScores.length > 0) trialMeans.push(mean(trialScores));
      }
      rowSpread[judgeName] = trialMeans.length === 0 ? 0 : round4(Math.max(...trialMeans) - Math.min(...trialMeans));
    }

    rows.push({
      runId,
      timestamp: options.timestamp ?? new Date().toISOString(),
      repo: options.repo ?? "streamflow/ai",
      suite: group.suite,
      variant: group.variant,
      skillHash: group.skillHash,
      gitSha,
      dirty,
      sutModel: group.sutModel,
      judgeModel: options.judgeModel ?? process.env.EVAL_JUDGE_MODEL ?? "unknown",
      judgePromptHash,
      k,
      mean: rowMean,
      spread: rowSpread,
      cases: rowCases,
      report: options.reportPath ?? "",
      regradeOf: null,
    });
  }

  return rows;
}

/** Append one row to the committed JSONL ledger. */
export function appendRunRow(file: string, row: RunRow): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(row)}\n`);
}
