import { spawnSync } from "node:child_process";
import { accessSync, constants, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateText } from "ai";
import type { LanguageModel } from "ai";
import { claudeCode } from "ai-sdk-provider-claude-code";
import { codexCli } from "ai-sdk-provider-codex-cli";
import { aiSdkHarness } from "@vitest-evals/harness-ai-sdk";
import { createHarness } from "vitest-evals/harness";
import type { Harness, JsonValue, TranscriptEvent } from "vitest-evals/harness";

export interface Criteria {
  /** One-sentence statement of what a correct output looks like. */
  contract: string;
  /** Checkable pass criteria; each scored 0 / 0.5 / 1. */
  pass: string[];
  /** Anti-criteria; violating the closest pass criterion zeroes it. */
  fail: string[];
}

export type ExpectedCall =
  | {
      tool: "create_lock_link" | "build_lock_transaction" | "resolve_token";
      args: Record<string, string | boolean>;
    }
  | { absent: true };

export interface EvalCase {
  name: string;
  task: string;
  criteria: Criteria;
  expectedCall: ExpectedCall;
}

export type EvalOutput = {
  text: string;
};

export type Sut = "claude-code" | "codex-cli" | "pi" | "opencode";
export type Variant = "instructions-only" | "with-skill";

export interface SutOptions {
  sut: Sut;
  variant: Variant;
}

/** Local `wrangler dev` Worker used by the evals (Q38). */
export const DEFAULT_MCP_URL = "http://127.0.0.1:8788/mcp";

const workspaceRoot = fileURLToPath(new URL("../../../", import.meta.url));
const skillFile = join(workspaceRoot, "skills/solana-token-lock/SKILL.md");
const claudePluginDir = join(workspaceRoot, "providers/claude/plugin");

/** MCP endpoint under test: `STREAMFLOW_MCP_URL`, else the local Worker. */
export function mcpUrl(): string {
  return process.env.STREAMFLOW_MCP_URL || DEFAULT_MCP_URL;
}

/** Claude Code model id (Opus 5.5 through the `opus` alias). */
export const CLAUDE_MODEL = process.env.EVAL_CLAUDE_MODEL || "opus";

/** Codex model id; recorded as the Codex SUT model in the ledger (T5). */
export const CODEX_MODEL = process.env.EVAL_CODEX_MODEL || "gpt-6-luna";

/** Pi model id in `provider/model` form; recorded as the Pi SUT model. */
export const PI_MODEL = process.env.EVAL_PI_MODEL || "zai/glm-5.4";

/** OpenCode model id in `provider/model` form; recorded as the OpenCode SUT model. */
export const OPENCODE_MODEL = process.env.EVAL_OPENCODE_MODEL || "opencode-go/deepseek-v4.1-flash";

/** The MCP tools every variant may call; the CLI allowlists are built from it. */
const MCP_TOOL_NAMES = [
  "streamflow_create_lock_link",
  "streamflow_build_lock_transaction",
  "streamflow_resolve_token",
];

/** Runaway CLI sessions are cut off rather than left to the suite timeout. */
const CLI_TIMEOUT_MS = 15 * 60_000;

/** `sha256:` of the skill files concatenated in load order, or `none`. */
export function skillHash(variant: Variant): string {
  if (variant === "instructions-only") return "none";
  const body = readFileSync(skillFile);
  return `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

function resolveExecutable(command: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, command);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here; keep looking.
    }
  }
  return undefined;
}

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/**
 * Copy the committed Claude plugin into a temp dir and point its MCP URL at
 * the Worker under test. The repository is never rewritten.
 */
export function copyClaudePlugin(url: string): string {
  const destination = join(tempDir("eval-claude-plugin-"), "plugin");
  cpSync(claudePluginDir, destination, { recursive: true });
  const mcpPath = join(destination, ".mcp.json");
  const mcp = JSON.parse(readFileSync(mcpPath, "utf8")) as {
    mcpServers?: Record<string, { url?: string }>;
  };
  for (const server of Object.values(mcp.mcpServers ?? {})) {
    if (typeof server.url === "string") server.url = url;
  }
  writeFileSync(mcpPath, `${JSON.stringify(mcp, null, 2)}\n`);
  return destination;
}

/** Codex discovers skills from `<cwd>/.agents/skills/<name>/SKILL.md` (T4). */
export function copyCodexSkill(cwd: string): string {
  const directory = join(cwd, ".agents/skills/solana-token-lock");
  mkdirSync(directory, { recursive: true });
  const destination = join(directory, "SKILL.md");
  cpSync(skillFile, destination);
  return destination;
}

function claudeModel(variant: Variant): LanguageModel {
  const settings = {
    pathToClaudeCodeExecutable: resolveExecutable("claude") ?? "claude",
    cwd: tempDir("eval-claude-cwd-"),
    settingSources: [] as Array<"user" | "project" | "local">,
  };
  if (variant === "with-skill") {
    return claudeCode(CLAUDE_MODEL, {
      ...settings,
      plugins: [{ type: "local", path: copyClaudePlugin(mcpUrl()) }],
      allowedTools: ["Skill", "mcp__streamflow__*", "mcp__plugin_streamflow_streamflow__*"],
    });
  }
  return claudeCode(CLAUDE_MODEL, {
    ...settings,
    mcpServers: { streamflow: { type: "http", url: mcpUrl() } },
    allowedTools: ["mcp__streamflow__*"],
  });
}

function codexModelImpl(variant: Variant): LanguageModel {
  const cwd = tempDir("eval-codex-cwd-");
  if (variant === "with-skill") copyCodexSkill(cwd);
  const codexPath = resolveExecutable("codex");
  return codexCli(CODEX_MODEL, {
    cwd,
    ...(codexPath ? { codexPath } : {}),
    skipGitRepoCheck: true,
    sandboxMode: "read-only",
    approvalMode: "never",
    rmcpClient: true,
    mcpServers: { streamflow: { transport: "http", url: mcpUrl() } },
  });
}

type SutResult = Awaited<ReturnType<typeof generateText>>;

interface CliToolCall {
  id: string;
  name: string;
  arguments?: Record<string, JsonValue>;
}

interface CliRun {
  text: string;
  toolCalls: CliToolCall[];
  errors: string[];
}

type JsonEvent = Record<string, unknown>;

/** Both CLIs stream one JSON object per line; anything else is startup noise. */
function* jsonLines(stdout: string): Generator<JsonEvent> {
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

function recordArguments(value: unknown): Record<string, JsonValue> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, JsonValue>) : undefined;
}

/** Runs a CLI to completion and returns stdout even when the exit code is non-zero. */
function runCli(command: string, args: string[], options: { cwd: string; env?: Record<string, string> }): string {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    encoding: "utf8",
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  const stdout = result.stdout ?? "";
  if (result.status !== 0 && stdout.trim().length === 0) {
    throw new Error(`${command} exited ${String(result.status)}: ${(result.stderr ?? "").trim().slice(0, 400)}`);
  }
  return stdout;
}

/**
 * Pi takes its MCP server from a project `.pi/mcp.json`, which needs project
 * trust plus the project-server flag in `--print` mode. `--tools` is the
 * allowlist that keeps extensions' own tools out of the run.
 */
function runPi(input: string, variant: Variant): CliRun {
  const cwd = tempDir("eval-pi-cwd-");
  try {
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    const mcp = { mcpServers: { streamflow: { url: mcpUrl(), exposure: "direct" } } };
    writeFileSync(join(cwd, ".pi/mcp.json"), `${JSON.stringify(mcp, null, 2)}\n`);

    const tools = [...MCP_TOOL_NAMES];
    const [provider, ...modelParts] = PI_MODEL.split("/");
    const args = [
      "--print",
      "--mode",
      "json",
      "--no-session",
      "--no-skills",
      "--no-context-files",
      "--approve",
      "--mcp-project-servers",
      "allow",
      "--provider",
      provider,
      "--model",
      modelParts.join("/"),
      "--tools",
      tools.join(","),
    ];
    if (variant === "with-skill") args.push("--append-system-prompt", skillFile);
    args.push("--", input);

    const stdout = runCli("pi", args, { cwd });
    const toolCalls: CliToolCall[] = [];
    const seen = new Set<string>();
    const errors: string[] = [];
    let text = "";
    for (const event of jsonLines(stdout)) {
      if (event.type === "tool_execution_start") {
        const id = String(event.toolCallId ?? event.toolName);
        if (seen.has(id)) continue;
        seen.add(id);
        toolCalls.push({ id, name: String(event.toolName), arguments: recordArguments(event.args) });
        continue;
      }
      if (event.type === "message_end") {
        const message = event.message as { role?: string; content?: Array<{ type?: string; text?: string }> } | undefined;
        if (message?.role === "assistant" && Array.isArray(message.content)) {
          text = message.content
            .filter((part) => part.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("\n");
        }
        continue;
      }
      if (event.type === "error") errors.push(JSON.stringify(event).slice(0, 400));
    }
    return { text, toolCalls, errors };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/**
 * Permissions keep every built-in tool out; the with-skill arm loads the skill
 * as ambient instructions instead, so the run makes no extra tool calls.
 */
function opencodeConfig(variant: Variant): string {
  const allow = (action: string) => ({ action, resource: "*", effect: "allow" });
  return `${JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      mcp: { servers: { streamflow: { type: "remote", url: mcpUrl(), codemode: false } } },
      ...(variant === "with-skill" ? { instructions: [skillFile] } : {}),
      permissions: [{ action: "*", resource: "*", effect: "deny" }, allow("streamflow_*")],
    },
    null,
    2,
  )}\n`;
}

/**
 * OpenCode reads its config from `OPENCODE_CONFIG_DIR`; `--standalone` is what
 * makes the private config take effect instead of the running background
 * service. Direct tool exposure (`codemode: false`) keeps MCP calls as tool
 * calls instead of code-mode scripts.
 */
function runOpencode(input: string, variant: Variant): CliRun {
  const cwd = tempDir("eval-opencode-cwd-");
  try {
    const configDir = join(cwd, "config");
    mkdirSync(join(configDir, "opencode"), { recursive: true });
    writeFileSync(join(configDir, "opencode/opencode.json"), opencodeConfig(variant));

    const stdout = runCli("opencode", ["run", "--standalone", "--format", "json", "--auto", "--model", OPENCODE_MODEL, input], {
      cwd,
      // No `OPENCODE_DB`: provider credentials live in the shared database.
      env: { OPENCODE_CONFIG_DIR: join(configDir, "opencode") },
    });
    const toolCalls: CliToolCall[] = [];
    const seen = new Set<string>();
    const errors: string[] = [];
    const texts = new Map<string, string[]>();
    for (const event of jsonLines(stdout)) {
      const part = recordArguments(event.part);
      if (event.type === "tool_use" && part) {
        const id = String(part.id ?? part.partID ?? part.tool);
        if (!seen.has(id)) {
          seen.add(id);
          const state = recordArguments(part.state);
          toolCalls.push({ id, name: String(part.tool), arguments: recordArguments(state?.input) });
        }
        continue;
      }
      if (event.type === "text" && part && typeof part.text === "string") {
        const messageID = String(part.messageID ?? "");
        texts.set(messageID, [...(texts.get(messageID) ?? []), part.text]);
        continue;
      }
      if (event.type === "error") errors.push(JSON.stringify(event.error ?? event).slice(0, 400));
    }
    const text = [...texts.values()].at(-1)?.join("\n") ?? "";
    return { text, toolCalls, errors };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** CLI-driven hosts report tool calls as transcript events so both judges see them. */
function cliHarness(sut: "pi" | "opencode", variant: Variant): Harness<EvalCase, EvalOutput> {
  const run = sut === "pi" ? runPi : runOpencode;
  const sutModel = sut === "pi" ? PI_MODEL : OPENCODE_MODEL;

  return createHarness<EvalCase, EvalOutput>({
    name: `token-lock-${sut}-${variant}`,
    run: async ({ input, setArtifact }) => {
      setArtifact("sut", sut);
      setArtifact("variant", variant);
      setArtifact("skillHash", skillHash(variant));
      setArtifact("sutModel", sutModel);
      const result = run(input.task, variant);
      const events: TranscriptEvent[] = [
        { type: "message", role: "user", content: input.task },
        ...result.toolCalls.map((call) => ({
          type: "tool_call" as const,
          id: call.id,
          name: call.name,
          ...(call.arguments ? { arguments: call.arguments } : {}),
        })),
        { type: "message", role: "assistant", content: result.text },
      ];
      return {
        output: { text: result.text },
        events,
        ...(result.errors.length > 0 ? { errors: result.errors } : {}),
      };
    },
  });
}

/**
 * The system under test: the real Claude Code or Codex host, driven through
 * its AI SDK provider. Provider settings only — no CLI parsing, no tools
 * passed by the harness, no event layering. Pi and OpenCode have no AI SDK
 * provider, so they run as CLIs and their JSON event streams are normalized.
 */
export function sutHarness({ sut, variant }: SutOptions): Harness<EvalCase, EvalOutput> {
  if (sut === "pi" || sut === "opencode") return cliHarness(sut, variant);
  const model = sut === "claude-code" ? claudeModel(variant) : codexModelImpl(variant);
  const sutModel = sut === "claude-code" ? CLAUDE_MODEL : CODEX_MODEL;

  return aiSdkHarness<undefined, EvalCase, SutResult, Record<string, never>, EvalOutput>({
    name: `token-lock-${sut}-${variant}`,
    run: async ({ input, context }) => {
      context.setArtifact("sut", sut);
      context.setArtifact("variant", variant);
      context.setArtifact("skillHash", skillHash(variant));
      context.setArtifact("sutModel", sutModel);
      return generateText({ model, prompt: input.task });
    },
    output: ({ result }) => ({ text: result.text }),
  });
}
