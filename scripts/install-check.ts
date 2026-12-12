import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const workspaceRoot = fileURLToPath(new URL("..", import.meta.url));

// Keep every CLI write inside a throwaway home/config so a local run leaves no state behind.
const tempRoot = mkdtempSync(join(tmpdir(), "streamflow-ai-install-check-"));
const claudeHome = join(tempRoot, "claude-home");
const codexHome = join(tempRoot, "codex-home");

mkdirSync(join(claudeHome, ".claude"), { recursive: true });
mkdirSync(join(codexHome, ".codex"), { recursive: true });

const claudeEnv = {
  ...process.env,
  HOME: claudeHome,
  CLAUDE_CONFIG_DIR: join(claudeHome, ".claude"),
};
const codexEnv = {
  ...process.env,
  HOME: codexHome,
  CODEX_HOME: join(codexHome, ".codex"),
};

function hasCommand(command: string, env: NodeJS.ProcessEnv): boolean {
  const result = spawnSync(command, ["--version"], { env, stdio: "ignore", timeout: 30_000 });
  return result.error === undefined && result.status === 0;
}

function runStep(
  label: string,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): boolean {
  console.log(`\n$ ${command} ${args.join(" ")}`);

  const result = spawnSync(command, args, {
    cwd: workspaceRoot,
    env,
    encoding: "utf8",
    input: "",
    timeout: 120_000,
  });

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  if (result.error !== undefined) {
    console.error(`FAIL ${label}: ${result.error.message}`);
    return false;
  }

  if (result.status !== 0) {
    console.error(`FAIL ${label}: exit ${result.status}`);
    return false;
  }

  console.log(`PASS ${label}`);
  return true;
}

let failed = false;

if (!hasCommand("claude", claudeEnv)) {
  console.log("claude: skipped (not on PATH)");
} else {
  const pluginPath = join(workspaceRoot, "providers", "claude", "plugin");

  failed = !runStep("claude plugin validate", "claude", ["plugin", "validate", "--strict", pluginPath], claudeEnv) || failed;
  failed = !runStep("claude plugin marketplace add", "claude", ["plugin", "marketplace", "add", workspaceRoot], claudeEnv) || failed;
  failed = !runStep("claude plugin install", "claude", ["plugin", "install", "streamflow@streamflow"], claudeEnv) || failed;
  // Always attempt cleanup, even when an earlier step failed.
  failed = !runStep("claude plugin marketplace remove", "claude", ["plugin", "marketplace", "remove", "streamflow"], claudeEnv) || failed;
}

if (!hasCommand("codex", codexEnv)) {
  console.log("codex: skipped (not on PATH)");
} else {
  failed = !runStep("codex plugin marketplace add", "codex", ["plugin", "marketplace", "add", workspaceRoot], codexEnv) || failed;
  failed = !runStep("codex plugin add", "codex", ["plugin", "add", "streamflow@streamflow"], codexEnv) || failed;
  failed = !runStep("codex plugin list", "codex", ["plugin", "list"], codexEnv) || failed;
  failed = !runStep("codex plugin marketplace remove", "codex", ["plugin", "marketplace", "remove", "streamflow"], codexEnv) || failed;
}

rmSync(tempRoot, { recursive: true, force: true });

if (failed) {
  console.error("\ninstall check failed");
  process.exitCode = 1;
} else {
  console.log("\ninstall check passed");
}
