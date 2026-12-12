import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startVitest } from "vitest/node";
import { callModel, FALLBACK_JUDGE_MODEL, resolveJudgeModel } from "./llm.ts";
import { appendRunRow, rowsFromReport } from "./ledger.ts";

const evalRoot = fileURLToPath(new URL("../../../evals/token-lock/", import.meta.url));
const ledgerFile = join(evalRoot, "ledger.jsonl");
const configFile = join(evalRoot, "vitest.evals.config.ts");
const JUDGE_PREFLIGHT_PROMPT = "Reply with the single word: ok";
const WORKER_PATH = "/mcp";
const WORKER_HINT = "start the local Worker: pnpm --filter @streamflow/agent-mcp dev";

function mcpUrl(): string {
  return process.env.STREAMFLOW_MCP_URL || "http://127.0.0.1:8788/mcp";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Quota, rate-limit and auth failures are the only ones that switch judge. */
function isQuotaOrAuthError(error: unknown): boolean {
  return /quota|rate.?limit|too many requests|\b429\b|\b401\b|\b403\b|unauthori[sz]ed|forbidden|authentication|credit|billing|insufficient/i.test(
    messageOf(error),
  );
}

/**
 * One judge call before the run. The judge model is fixed for the whole run;
 * on quota or auth failure it falls back to another model family and the
 * override is reported (and stored in every ledger row).
 */
async function judgePreflight(): Promise<string> {
  const preferred = resolveJudgeModel();
  try {
    await callModel({ model: preferred, prompt: JUDGE_PREFLIGHT_PROMPT, timeoutMs: 120_000, retries: 1 });
    return preferred;
  } catch (error) {
    if (!isQuotaOrAuthError(error)) throw error;
    console.warn(`judge preflight: ${preferred} unavailable (${messageOf(error).slice(0, 160)})`);
    await callModel({ model: FALLBACK_JUDGE_MODEL, prompt: JUDGE_PREFLIGHT_PROMPT, timeoutMs: 120_000, retries: 1 });
    console.warn(`judge preflight: using fallback ${FALLBACK_JUDGE_MODEL}`);
    return FALLBACK_JUDGE_MODEL;
  }
}

/**
 * The Worker streams SSE for every JSON-RPC request, so the preflight checks
 * the HTTP status and that the initialize result is present — reachability is
 * the question, not protocol validation.
 */
async function workerPreflight(url: string): Promise<void> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "@ai/eval-kit", version: "0.1.0" },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.text();
    if (!response.ok || !body.includes("protocolVersion")) {
      throw new Error(`HTTP ${response.status}`);
    }
  } catch (error) {
    console.error(`Worker at ${url} did not answer: ${messageOf(error)}`);
    console.error(WORKER_HINT);
    process.exit(1);
  }
}

/** `-t/--testNamePattern <name>` plus positional file filters. */
function splitArgs(argv: string[]): { filters: string[]; testNamePattern?: string } {
  const filters: string[] = [];
  let testNamePattern: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-t" || arg === "--testNamePattern") {
      testNamePattern = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith("--testNamePattern=")) {
      testNamePattern = arg.slice("--testNamePattern=".length);
      continue;
    }
    if (arg.startsWith("-")) continue;
    filters.push(arg);
  }
  return { filters, testNamePattern };
}

async function main(): Promise<void> {
  const url = mcpUrl();
  if (!url.endsWith(WORKER_PATH)) console.warn(`STREAMFLOW_MCP_URL does not end in ${WORKER_PATH}: ${url}`);

  const judgeModel = await judgePreflight();
  process.env.EVAL_JUDGE_MODEL = judgeModel;
  console.log(`judge model: ${judgeModel}`);

  await workerPreflight(url);
  console.log(`worker: ${url}`);

  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const reportRelative = join("reports", `${runId}.json`);
  const reportAbsolute = join(evalRoot, reportRelative);
  mkdirSync(dirname(reportAbsolute), { recursive: true });

  const { filters, testNamePattern } = splitArgs(process.argv.slice(2));
  const vitest = await startVitest(filters, {
    root: evalRoot,
    config: configFile,
    run: true,
    reporters: ["vitest-evals/reporter", "json"],
    outputFile: { json: reportAbsolute },
    ...(testNamePattern ? { testNamePattern } : {}),
  });
  await vitest?.close();

  const report = JSON.parse(readFileSync(reportAbsolute, "utf8")) as { success?: boolean };
  const rows = rowsFromReport(report, {
    cwd: evalRoot,
    judgeModel,
    runId,
    reportPath: reportRelative,
  });
  for (const row of rows) appendRunRow(ledgerFile, row);
  console.log(JSON.stringify(rows, null, 2));

  if (!report.success) process.exitCode = 1;
}

await main();
