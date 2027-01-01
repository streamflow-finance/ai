# ai

Streamflow AI assets: one authored skill (`solana-token-lock`), committed plugin
packages for Claude, portable Agent Plugins hosts (OpenAI Codex and Cursor), and
Gemini CLI, and the eval harness that measures whether real agent hosts load and use them.

## Layout

- `skills/solana-token-lock/SKILL.md` is the source of truth for the skill.
- `providers/claude/plugin/` is the Claude Code package: skill copy,
  `.mcp.json`, and `.claude-plugin/plugin.json`.
- `providers/agent-plugins/plugin/` is the portable Agent Plugins package for
  OpenAI Codex and Cursor: skill copy, `mcp.json`, and `plugin.json`.
- `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, and
  `.cursor-plugin/marketplace.json` are the local marketplaces.
- `gemini-extension.json` is the Gemini CLI extension manifest. It sits at the
  repository root because `gemini extensions install` and the Gemini CLI
  extension gallery read it from there.
- `server.json` is the MCP registry entry.
- `scripts/check.ts` guards the provider copies and plugin-root contents. It
  runs as `providers:check`.
- Tests live in a `__tests__/` folder beside the code they cover
  (`src/__tests__/<unit>.test.ts`) and import the unit as `../<unit>`.
- `packages/` and `evals/` hold the eval harness. See each package's README.

## Setup

```bash
pnpm install
```

## Edit the skill

Edit `skills/solana-token-lock/SKILL.md` only. Both provider packages carry a
copy. After every edit, sync the copies and run the check:

```bash
cp -R skills/solana-token-lock providers/claude/plugin/skills/
cp -R skills/solana-token-lock providers/agent-plugins/plugin/skills/
pnpm nx run providers:check
```

`providers:check` exits 1 and names the file when a provider copy differs from
`skills/`, or when a plugin root holds a file outside its allowlist
(`package.json`, `project.json`, `node_modules/`, lockfiles, and so on). The
second run is a cache hit.

## Install locally

The plugins connect to `https://mcp.streamflow.finance/mcp`.

**Pre-release channel.** `https://staging-mcp.streamflow.finance/mcp` is the
staging deployment: new features land there first and it stands in when
production is unavailable. The plugins ship the production URL, so add staging
directly:

```bash
claude mcp add --transport http streamflow https://staging-mcp.streamflow.finance/mcp
```

For other hosts, point a copy of the plugin at it — see "Point a temp copy" below.

### Claude Code

```bash
claude plugin marketplace add /path/to/ai
claude plugin install streamflow@streamflow
```

### OpenAI Codex

```bash
codex plugin marketplace add /path/to/ai
codex plugin add streamflow@streamflow
codex plugin list
```

The repo marketplace is `.agents/plugins/marketplace.json`.

### Gemini CLI

```bash
gemini extensions install /path/to/ai
```

The manifest is `gemini-extension.json` at the repository root. Once the repo is
public and tagged, the same command works with the GitHub URL
(`https://github.com/streamflow-finance/ai`) and the extension is listed in the
Gemini CLI gallery, which crawls tagged repositories with the
`gemini-cli-extension` topic daily.

### Cursor

Cursor loads the portable package in `providers/agent-plugins/plugin/`. Copy that
folder to `~/.cursor/plugins/local/streamflow` on your machine, or import the
repository as a team marketplace. There is no local Cursor install test in this
repo.

### Package the OpenAI plugin ZIP

Copy the two manifests and the root `assets/` directory into an empty directory
— no `skills/`, which OpenAI rejects — then zip it:

```bash
T=$(mktemp -d)
cp providers/agent-plugins/plugin/plugin.json providers/agent-plugins/plugin/mcp.json "$T/"
cp -R assets "$T/assets"
(cd "$T" && zip -r streamflow-plugin.zip .)
```

## Point a temp copy at a local MCP server

Never edit the committed URL. Copy the Claude plugin and replace the URL in the
copy:

```bash
T=$(mktemp -d)
cp -R providers/claude/plugin "$T/plugin"
sed -i '' "s|https://mcp.streamflow.finance/mcp|$STREAMFLOW_MCP_URL|" "$T/plugin/.mcp.json"
claude --plugin-dir "$T/plugin"
```

For the portable package, replace the same URL in `mcp.json`. On GNU
sed, drop the `''` after `-i`.

## Validate

CI runs on pull requests and on `main` pushes (`.github/workflows/ci.yml`):

- `validate` runs `pnpm install --frozen-lockfile`, `pnpm exec oxlint .`,
  `pnpm nx run-many -t typecheck test`, and `pnpm nx run providers:check`.
- `install-check` installs pinned `claude` and `codex` CLIs, then runs
  `pnpm nx run providers:install:check`.

The live tool check runs per endpoint once its repository variable is set —
`STREAMFLOW_MCP_URL` for production, `STREAMFLOW_MCP_STAGING_URL` for the staging
deployment — and stays skipped otherwise. Evals need API keys and do not run in
CI.

Locally:

```bash
pnpm exec oxlint .
pnpm nx run-many -t typecheck test
pnpm nx run providers:check
pnpm nx run providers:install:check
claude plugin validate --strict .
claude plugin validate --strict providers/claude/plugin
```

To run the workflow itself under the real runner in Docker (local-ci requires every
referenced variable; the container reaches a local MCP server at `host.docker.internal`):

```bash
npx run-local-ci run --workflow .github/workflows/ci.yml --var STREAMFLOW_MCP_URL=http://host.docker.internal:8788/mcp
```

## Gaps

- No demo recording yet, so the OpenAI manifest omits `review.demo_recording_url`.
- The MCP registry name `finance.streamflow/mcp` is provisional until namespace
  ownership is checked at publish time.
- The repository is BSD-3-Clause (see `LICENSE`).
- Evals run locally: they need LLM API keys and are not in CI.
