import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageSummary } from "vitest-evals/harness";
import { parseOpencodeEvents, parsePiEvents } from "./cli-events.ts";

/**
 * Judge-side model call. This file is the only process boundary in the kit: the
 * evals themselves go through the AI SDK providers, never through a CLI.
 *
 * The model string picks the backend:
 *   claude/<model>              -> Claude Code CLI (`claude -p`), isolated
 *   opencode/<provider>/<model> -> `opencode run`
 *   pi/<provider>/<model>       -> pi CLI with the `pi/` prefix stripped
 *   <provider>/<model>          -> pi CLI
 */
export const DEFAULT_JUDGE_MODEL = "opencode/opencode-go/deepseek-v4.1-flash";

/** Judge model for this run: `EVAL_JUDGE_MODEL`, else the shared default. */
export function resolveJudgeModel(): string {
  return process.env.EVAL_JUDGE_MODEL || DEFAULT_JUDGE_MODEL;
}

export interface ModelCall {
  model: string;
  system?: string;
  prompt: string;
  timeoutMs?: number;
  retries?: number;
}

export interface ModelResult {
  text: string;
  usage?: UsageSummary;
}

interface PiCallOptions {
  model: string;
  system?: string;
  prompt: string;
  timeoutMs?: number;
  retries?: number;
}

// Empty cwd so no project AGENTS.md / CLAUDE.md leaks into the call.
const isolatedCwd = mkdtempSync(join(tmpdir(), "eval-kit-"));

function exec(cmd: string, args: string[], stdin: string | undefined, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: isolatedCwd,
      stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} timed out after ${timeoutMs}ms (stderr: ${stderr.slice(0, 300)})`));
    }, timeoutMs);
    child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 || stdout) resolve(stdout);
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(0, 400)}`));
    });
    if (stdin !== undefined) {
      child.stdin!.write(stdin);
      child.stdin!.end();
    }
  });
}

async function callClaude(model: string, call: ModelCall, timeoutMs: number): Promise<ModelResult> {
  const args = [
    "-p",
    "--model",
    model,
    "--tools",
    "",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--output-format",
    "json",
  ];
  if (call.system) args.push("--system-prompt", call.system);
  const out = JSON.parse(await exec("claude", args, call.prompt, timeoutMs));
  if (out.is_error) throw new Error(`claude error: ${String(out.result).slice(0, 300)}`);
  return { text: String(out.result ?? "").trim(), usage: out.modelUsage ?? out.usage };
}

async function callOpencode(model: string, call: ModelCall, timeoutMs: number): Promise<ModelResult> {
  // `opencode run` has no system-prompt flag: prepend it to the message.
  const message = call.system ? `${call.system}\n\n---\n\n${call.prompt}` : call.prompt;
  // `--` stops option parsing: skill files start with `---` frontmatter.
  const stdout = await exec("opencode", ["run", "-m", model, "--format", "json", "--", message], undefined, timeoutMs);
  const { text, usage } = parseOpencodeEvents(stdout);
  return { text, usage };
}

async function callPi(options: PiCallOptions): Promise<ModelResult> {
  const { model, system, prompt, timeoutMs = 240_000, retries = 2 } = options;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const args = ["-p", "--no-tools", "--no-session", "--mode", "json", "--model", model];
      if (system) args.push("--system-prompt", system);
      // The prompt must arrive on stdin: with a non-TTY stdin the pi CLI reads
      // the prompt from stdin and ignores positional message arguments.
      const parsed = parsePiEvents(await exec("pi", args, prompt, timeoutMs));
      if (parsed.text) return { text: parsed.text, usage: parsed.usage };
      lastError = new Error(`pi returned no assistant text (model: ${model})`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function callModel(call: ModelCall): Promise<ModelResult> {
  const [backend, ...rest] = call.model.split("/");
  const id = rest.join("/");
  if (backend === "pi") return callPi({ ...call, model: id });
  if (backend !== "claude" && backend !== "opencode") return callPi(call);
  const timeoutMs = call.timeoutMs ?? 600_000;
  const retries = call.retries ?? 2;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const result =
        backend === "claude" ? await callClaude(id, call, timeoutMs) : await callOpencode(id, call, timeoutMs);
      if (result.text) return result;
      lastError = new Error(`${backend} returned no text`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
