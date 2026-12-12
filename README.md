# ai

Streamflow AI assets: one authored skill (`solana-token-lock`), committed plugin
packages for Claude and portable Agent Plugins hosts (OpenAI Codex and Cursor),
and the eval harness that measures whether real agent hosts load and use them.

## Layout

- `skills/solana-token-lock/SKILL.md` is the source of truth for the skill.
- `providers/claude/plugin/` is the Claude Code package: skill copy,
  `.mcp.json`, and `.claude-plugin/plugin.json`.
- `providers/agent-plugins/plugin/` is the portable Agent Plugins package for
  OpenAI Codex and Cursor: skill copy, `mcp.json`, and `plugin.json`.
- `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, and
  `.cursor-plugin/marketplace.json` are the local marketplaces.
- `server.json` is the MCP registry entry.
- `scripts/check.ts` guards the provider copies and plugin-root contents. It
  runs as `providers:check`.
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

The committed MCP URL is a placeholder, `https://mcp.streamflow.invalid/mcp`.
Installed plugins point at it until a deploy URL exists.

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

### Cursor

Cursor loads the portable package in `providers/agent-plugins/plugin/`. Copy that
folder to `~/.cursor/plugins/local/streamflow` on your machine, or import the
repository as a team marketplace. There is no local Cursor install test in this
repo.

## Point a temp copy at a local MCP server

Never edit the committed URL. Copy the Claude plugin and replace the URL in the
copy:

```bash
T=$(mktemp -d)
cp -R providers/claude/plugin "$T/plugin"
sed -i '' "s|https://mcp.streamflow.invalid/mcp|$STREAMFLOW_MCP_URL|" "$T/plugin/.mcp.json"
claude --plugin-dir "$T/plugin"
```

For the portable package, replace the same placeholder in `mcp.json`. On GNU
sed, drop the `''` after `-i`.

## Validate

```bash
pnpm nx run providers:check
pnpm exec oxlint .
claude plugin validate --strict .
claude plugin validate --strict providers/claude/plugin
```

## Gaps

- Privacy policy and terms of service URLs are unknown, so the manifests omit
  them.
- The repository URL, `https://github.com/streamflow-finance/ai`, is
  provisional.
- The MCP registry name `finance.streamflow/mcp` is provisional until namespace
  ownership is checked at publish time.
- No license is set, and there is no plugin icon. The Claude plugin directory
  profile flags both.
- No CI. Checks and evals run locally.
