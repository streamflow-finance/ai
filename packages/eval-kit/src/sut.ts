import { accessSync, constants, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateText } from "ai";
import type { LanguageModel } from "ai";
import { claudeCode } from "ai-sdk-provider-claude-code";
import { codexCli } from "ai-sdk-provider-codex-cli";
import { aiSdkHarness } from "@vitest-evals/harness-ai-sdk";
import type { Harness } from "vitest-evals/harness";

export interface Criteria {
  /** One-sentence statement of what a correct output looks like. */
  contract: string;
  /** Checkable pass criteria; each scored 0 / 0.5 / 1. */
  pass: string[];
  /** Anti-criteria; violating the closest pass criterion zeroes it. */
  fail: string[];
}

export type ExpectedCall =
  | { tool: "create_lock_link" | "build_lock_transaction"; args: Record<string, string | boolean> }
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

export type Sut = "claude-code" | "codex-cli";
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

/**
 * The system under test: the real Claude Code or Codex host, driven through
 * its AI SDK provider. Provider settings only — no CLI parsing, no tools
 * passed by the harness, no event layering.
 */
export function sutHarness({ sut, variant }: SutOptions): Harness<EvalCase, EvalOutput> {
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
